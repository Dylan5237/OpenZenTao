<?php
declare(strict_types=1);

trait BztQueryActivity
{
    private array $hintBlocks = [];

    /** 与目录、需求列表和详情取交集。权限不足时不返回任何候选。 */
    private function canIndexStories(): bool
    {
        return $this->can('product', 'all') && $this->can('product', 'browse') && $this->storyAllowed('story');
    }

    // CR-026 固定 512 个编号一段。连续新增、删除或跨产品移动均会改变相应摘要。
    // 不依赖 lastEditedDate 单调递增，也不接受客户端传入修改时间或可见范围。
    private function indexRows(bool $summary): array
    {
        if (!$this->canIndexStories()) {
            if ($summary) return [];
            $this->fail(403, 'stories_denied');
        }
        $products = $this->ids($this->scope('products'));
        $design = "IF(s.category='design',1,0)";
        $stamp = 'SHA2(JSON_ARRAY(s.version,s.status,s.stage,s.category,s.plan,s.branch,s.parent,s.assignedDate,s.lastEditedDate),256)';
        $source = ' FROM ' . TABLE_STORY . ' s JOIN ' . TABLE_PRODUCT . " p ON p.id=s.product
            WHERE s.product IN ($products) AND s.type='story' AND s.deleted='0' AND p.shadow='0' AND FIND_IN_SET('rnd',s.vision)";
        if ($summary) {
            $blocks = $this->rows("SELECT FLOOR((s.id-1)/512)+1 block,
                SHA2(GROUP_CONCAT(CONCAT(s.id,':',s.product,':',$design,':',$stamp) ORDER BY s.id SEPARATOR '|'),256) digest
                $source GROUP BY block ORDER BY block");
            return array_map(static fn(array $row): array =>
                ['block' => (int)$row['block'], 'digest' => $row['digest']], $blocks);
        }
        $ranges = [];
        foreach ($this->hintBlocks as $number) {
            $ranges[] = 's.id BETWEEN ' . (($number-1)*512+1) . ' AND ' . ($number*512);
        }
        if (!$ranges) $this->fail(400, 'invalid_request');
        $hints = $this->rows("SELECT s.id,s.product,$design design,$stamp stamp $source AND (" .
            implode(' OR ', $ranges) . ') ORDER BY s.id');
        return array_map(static fn(array $row): array => [
            'id' => (int)$row['id'], 'product' => (int)$row['product'],
            'design' => (bool)$row['design'], 'stamp' => $row['stamp'],
        ], $hints);
    }

    // 个人部分只比对指派与待评审事实。用同一套原生可见性和多人步骤规则，不返回或落盘明细。
    private function activity(): array
    {
        $account = $this->account;
        $products = $this->ids($this->scope('products'));
        $projects = $this->ids($this->scope('projects'));
        $sprints = $this->ids($this->scope('sprints'));
        $hash = hash_init('sha256');
        if ($this->can('task', 'view')) {
            [$tasks, , $steps] = $this->taskRows(true, [], true);
            foreach ($tasks as $task) {
                if (!$this->assignedTask($task, $steps[$task['id']] ?? [])) continue;
                hash_update($hash, json_encode(['task',$task['id'],$task['status'],$task['assignedDate'],
                    $task['lastEditedDate'],$task['deadline']], JSON_THROW_ON_ERROR));
            }
        }
        $stories = $this->rows('SELECT s.id,s.type,s.status,s.assignedDate,s.lastEditedDate,s.assignedTo,
            EXISTS (SELECT 1 FROM ' . TABLE_STORYREVIEW . " r WHERE r.story=s.id AND r.version=s.version
            AND r.reviewer=? AND r.result='' AND s.status='reviewing') reviewing
            FROM " . TABLE_STORY . ' s JOIN ' . TABLE_PRODUCT . " p ON p.id=s.product
            WHERE s.product IN ($products) AND s.deleted='0' AND p.shadow='0' AND FIND_IN_SET('rnd',s.vision)
            AND (s.assignedTo=? OR s.status='reviewing') ORDER BY s.id", [$account, $account]);
        foreach ($stories as $story) {
            if (!$this->storyAllowed($story['type']) || ($story['assignedTo'] !== $account && !$story['reviewing'])) continue;
            hash_update($hash, json_encode(['story',$story], JSON_THROW_ON_ERROR));
        }
        if ($this->can('bug', 'browse')) {
            $bugs = $this->rows('SELECT id,project,status,assignedTo,assignedDate,lastEditedDate FROM ' .
                TABLE_BUG . " WHERE product IN ($products) AND (project=0 OR project IN ($projects))
                AND (execution=0 OR execution IN ($sprints)) AND deleted='0' AND assignedTo=? AND status<>'closed'
                ORDER BY id", [$account]);
            foreach ($bugs as $bug) {
                if ($bug['assignedTo'] !== $account || !$this->projectCan((int)$bug['project'], 'bug', 'browse')) continue;
                hash_update($hash, json_encode(['bug',$bug], JSON_THROW_ON_ERROR));
            }
        }
        return ['activity' => [['digest' => hash_final($hash)]], 'blocks' => $this->indexRows(true)];
    }
}
