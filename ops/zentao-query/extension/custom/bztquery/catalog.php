<?php
declare(strict_types=1);

trait BztQueryCatalog
{
    private function catalog(): array
    {
        $productIds = $this->ids($this->scope('products'));
        $projectIds = $this->ids($this->scope('projects'));
        $executionIds = $this->ids($this->scope('sprints'));
        // 目录功能与已知编号的访问权不同。分别投影最少的范围凭据，不能用
        // product.all / execution.all 推导某个产品、执行团队或任务列表的权限。
        $productScopes = array_map(static fn($id) => ['id' => $id], $this->scope('products'));
        $products = !$this->collection && $this->can('product', 'all') ? $this->rows('SELECT p.id,p.name,p.status,p.deleted FROM ' .
            TABLE_PRODUCT . ' p LEFT JOIN ' . TABLE_PROGRAM . " g ON g.id=p.program
            WHERE p.id IN ($productIds) AND p.shadow='0' ORDER BY g.`order`,p.line DESC,p.`order`,p.id") : null;
        $projects = !$this->collection && $this->can('project', 'browse') ? $this->rows('SELECT id,parent,name,model,status,multiple,deleted FROM ' .
            TABLE_PROJECT . " WHERE id IN ($projectIds) ORDER BY `order`,id") : null;
        $projectScopes = [];
        foreach ($this->scope('projects') as $id) {
            if ($this->projectCan($id, 'project', 'bug')) $projectScopes[] = ['id' => $id];
        }
        $projectBindings = null;
        if ($this->can('project', 'view')) {
            // 隐藏产品不可被过滤成一个“唯一”产品，无法证明完整归属的项目不返回绑定。
            $bindings = [];
            foreach ($this->rows('SELECT DISTINCT project,product FROM ' . TABLE_PROJECTPRODUCT .
                " WHERE project IN ($projectIds) ORDER BY project,product") as $link) {
                $bindings[$link['project']][] = (int)$link['product'];
            }
            $projectBindings = [];
            foreach ($this->rows('SELECT id,status,multiple,deleted FROM ' . TABLE_PROJECT . " WHERE id IN ($projectIds)") as $project) {
                $id = (int)$project['id'];
                $linked = $bindings[$id] ?? [];
                if ($this->projectCan($id, 'project', 'view') && !array_diff($linked, $this->scope('products'))) {
                    $projectBindings[] = $project + ['products' => $linked];
                }
            }
        }
        $executions = $this->can('execution', 'all') ? [] : null;
        $taskScopes = $teamScopes = [];
        $incomplete = [];
        if ($this->missingExecutionScope) $incomplete[] = ['key' => 'executions'];
        foreach ($this->rows('SELECT e.id,e.project,e.parent,e.name,p.name projectName,e.multiple,
            e.type,e.status,e.begin,e.end,e.progress,e.estimate totalEstimate,e.consumed totalConsumed,e.left totalLeft,e.deleted
            FROM ' . TABLE_PROJECT . ' e JOIN ' . TABLE_PROJECT . " p ON p.id=e.project WHERE e.id IN ($executionIds) ORDER BY e.id DESC") as $row) {
            $id = (int)$row['id'];
            $project = (int)$row['project'];
            if ($this->projectCan($project, 'execution', 'task') && $this->projectCan($project, 'task', 'view')) $taskScopes[] = ['id' => $id];
            $view = $this->projectCan($project, 'execution', 'view');
            if ($view && !$this->collection) $teamScopes[] = ['id' => $id];
            if ($executions === null || !(int)$row['multiple']) continue;
            if (!$view && $this->can('execution', 'view')) {
                $incomplete[] = ['key' => 'executions'];
                continue;
            }
            unset($row['multiple']);
            $executions[] = $row;
        }
        if ($executions) $this->executionDelays($executions);
        $teamIds = $this->ids(array_column($teamScopes, 'id'));
        $teams = !$this->collection && $this->can('execution', 'view') ? $this->rows('SELECT DISTINCT t.root execution,t.account FROM ' .
            TABLE_TEAM . " t WHERE t.type='execution' AND t.root IN ($teamIds) ORDER BY t.root,t.account") : null;
        $modules = !$this->collection && $this->can('product', 'view') ? array_values($this->modules($productIds)) : null;
        if ($modules !== null) {
            foreach ($this->scope('products') as $product) $modules[] = ['product' => $product, 'id' => 0, 'name' => '/'];
        }
        return compact('products', 'projects', 'executions', 'teams', 'modules', 'productScopes', 'projectScopes',
            'projectBindings', 'taskScopes', 'teamScopes', 'incomplete');
    }

    // 对齐 22.6 execution.batchProcessExecution。节假日与调休只批读一次。
    private function executionDelays(array &$executions): void
    {
        $today = date('Y-m-d');
        $start = $today;
        foreach ($executions as $execution) {
            $end = $execution['end'];
            if ($end && $end !== '0000-00-00' && $end < $start) $start = $end;
        }
        $holiday = $this->app->control->loadModel('holiday');
        $workdays = $start < $today ? $holiday->getActualWorkingDays($start, $today) : [];
        $days = [];
        foreach ($executions as &$execution) {
            $execution['delay'] = 0;
            $end = $execution['end'];
            if (!$workdays || !$end || $end === '0000-00-00' || $end >= $today
                || in_array($execution['status'], ['done','closed','suspended'], true)) continue;
            $execution['delay'] = $days[$end] ??= max(0,
                count(array_intersect($holiday->getDaysBetween($end, $today), $workdays)) - 1);
        }
        unset($execution);
    }

    private function modules(string $products): array
    {
        $rows = $this->rows('SELECT id,root product,parent,name FROM ' . TABLE_MODULE .
            " WHERE type='story' AND deleted='0' AND root IN ($products) ORDER BY grade,`order`,id");
        $modules = [];
        foreach ($rows as $module) {
            $parent = $modules[$module['parent']] ?? null;
            $prefix = ($parent && $parent['product'] === $module['product']) ? $parent['name'] : '';
            $module['name'] = $prefix . '/' . $module['name'];
            unset($module['parent']);
            $modules[$module['id']] = $module;
        }
        return $modules;
    }

    private function directory(): array
    {
        if (!$this->can('company', 'browse')) $this->fail(403, 'directory_denied');
        $departments = $this->rows('SELECT id,parent,name FROM ' . TABLE_DEPT . ' ORDER BY grade DESC,`order`');
        $users = $this->rows('SELECT id,account,realname,role,dept,pinyin,deleted FROM ' . TABLE_USER .
            " WHERE deleted='0' AND type='inside' AND FIND_IN_SET('rnd',visions) AND account <> 'guest' ORDER BY id");
        return compact('users', 'departments');
    }

    private function plans(): array
    {
        if (!$this->can('productplan', 'view')) $this->fail(403, 'plan_denied');
        $products = $this->ids($this->scope('products'));
        $plans = array_column($this->rows('SELECT id,product,parent,title,status,`begin`,`end`,deleted FROM ' .
            TABLE_PRODUCTPLAN . " WHERE deleted='0' AND product IN ($products) ORDER BY `begin` DESC,id DESC"), null, 'id');
        $links = [];
        foreach ($this->rows('SELECT l.plan,l.story,s.type,s.deleted,
                p.branch planBranches,s.branch storyBranch,product.type productType,
                (s.product=p.product AND FIND_IN_SET(\'rnd\',s.vision)) verified
            FROM ' . TABLE_PLANSTORY . ' l JOIN ' . TABLE_PRODUCTPLAN . ' p ON p.id=l.plan
            JOIN ' . TABLE_PRODUCT . ' product ON product.id=p.product
            LEFT JOIN ' . TABLE_STORY . " s ON s.id=l.story
            WHERE p.deleted='0' AND p.product IN ($products) ORDER BY l.plan,l.`order` DESC,l.id DESC") as $link) {
            if ($link['deleted'] === '1' || (int)$link['deleted'] === 1) continue;
            // 22.6 productplan.branch 是字符串，普通产品允许空值。与整数比较会在
            // MariaDB 上触发 1292，并且会把逗号列表误判为单个分支。
            $branches = (string)$link['planBranches'];
            $branch = (string)$link['storyBranch'];
            $matches = $branches === ''
                ? ($link['productType'] === 'normal' && $branch === '0')
                : ($branch === '0' || in_array($branch, explode(',', $branches), true));
            if (!(int)$link['verified'] || !$matches || !$this->storyAllowed((string)$link['type'])) {
                $plans[$link['plan']]['incomplete'] = true;
                continue;
            }
            $links[] = ['plan' => (int)$link['plan'], 'story' => (int)$link['story']];
        }
        return ['plans' => array_values($plans), 'links' => $links];
    }

    private function qualityScope(bool $progressOnly = false): array
    {
        $data = $this->bugs(false, !$progressOnly && !$this->collection && $this->can('project', 'bug'));
        $products = $projects = [];
        foreach ($data['bugs'] as $bug) {
            if ($progressOnly && $bug['status'] === 'closed') continue;
            $project = (int)$bug['project'];
            $status = $bug['projectStatus'] ?? $bug['status'];
            unset($bug['projectStatus']);
            if (!$project || $this->projectCan($project, 'bug', 'browse')) $products[] = $bug;
            if (!$progressOnly && $project && $this->projectCan($project, 'project', 'bug')) {
                $bug['status'] = $status;
                $projects[] = $bug;
            }
        }
        // projectbugs.php 不做 :user 转换，使用独立的产品列表副本。
        $this->addV1Accounts($products, 'bug');
        if (!$progressOnly) $this->addV1Accounts($data['details'], 'bugDetail');
        if ($progressOnly) return ['incomplete' => $data['incomplete'],
            'bugs' => $this->can('bug', 'browse') ? $products : null];
        return ['incomplete' => $data['incomplete'], 'projectIncomplete' => $data['projectIncomplete'],
                'bugs' => $this->can('bug', 'browse') ? $products : null,
                'projectBugs' => $this->can('project', 'bug') ? $projects : null,
                'details' => $this->can('bug', 'view') ? $data['details'] : null];
    }

    private function releaseScope(): array
    {
        $data = $this->releases();
        return ['incomplete' => $data['incomplete'],
                'releases' => $this->can('release', 'browse') ? $data['releases'] : null,
                'details' => $this->can('release', 'view') ? $data['details'] : null];
    }
}
