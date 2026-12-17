<?php
declare(strict_types=1);

trait BztQueryTasks
{
    /**
     * 任务从可见执行出发。不能用需求内连接丢掉独立任务，也不能从项目余下的一个
     * 可见产品推断任务归属。多人待办以 taskteam 步骤为准，保留原生直接指派。
     */
    private function taskRows(bool $personal = false, array $onlyIds = [], bool $activity = false): array
    {
        if (!$this->can('task', 'view')) $this->fail(403, 'task_denied');
        $sprints = $this->ids($this->scope('sprints'));
        $products = array_flip($this->scope('products'));
        $filter = $personal ? ' AND (t.openedBy=? OR t.assignedTo=? OR t.finishedBy=? OR EXISTS
            (SELECT 1 FROM ' . TABLE_TASKTEAM . ' mt WHERE mt.task=t.id AND mt.account=?))' : '';
        if ($activity) $filter = ' AND (t.assignedTo=? OR EXISTS
            (SELECT 1 FROM ' . TABLE_TASKTEAM . ' mt WHERE mt.task=t.id AND mt.account=?))';
        $taskText = $activity ? "'' name" : 't.name,t.`desc`';
        $storyText = $activity ? "''" : 's.title';
        if ($onlyIds) $filter .= ' AND t.id IN (' . $this->ids($onlyIds) . ')';
        $rows = $this->rows('SELECT t.id,t.project,t.execution,t.module,t.story,t.parent,t.isParent,' . $taskText . ',t.type,t.mode,
            t.status,t.pri,t.assignedTo,t.openedBy,t.finishedBy,t.closedReason,t.estStarted,t.deadline,t.estimate,
            t.consumed,t.left,t.openedDate,t.assignedDate,t.realStarted,t.finishedDate,t.closedDate,t.lastEditedDate,t.deleted,
            e.project owner,e.status executionStatus,p.status projectStatus,s.product,s.type storyType,' . $storyText . ' storyTitle,
            s.deleted storyDeleted,s.vision storyVision,m.root moduleProduct,mp.deleted moduleProductDeleted,
            t.storyVersion,s.status storyStatus,s.version latestStoryVersion
            FROM ' . TABLE_TASK . ' t JOIN ' . TABLE_PROJECT . ' e ON e.id=t.execution
            JOIN ' . TABLE_PROJECT . ' p ON p.id=e.project LEFT JOIN ' . TABLE_STORY . ' s ON s.id=t.story
            LEFT JOIN ' . TABLE_MODULE . " m ON m.id=t.module AND m.type='story' AND m.deleted='0'
            LEFT JOIN " . TABLE_PRODUCT . " mp ON mp.id=m.root
            WHERE t.execution IN ($sprints) AND t.isTpl='0' AND t.vision='rnd' AND t.deleted='0' $filter
            ORDER BY t.id DESC", $personal ? array_fill(0, $activity ? 2 : 4, $this->account) : []);
        $tasks = [];
        $incomplete = [];
        $today = date('Y-m-d');
        // 原版 processTasks 使用本人的步骤确认版本，执行列表另按步骤状态显示本人指派。
        // 一次取齐当前成员的步骤，不在每条任务上重复加载成员表。
        $steps = $versions = [];
        $ids = [];
        foreach ($rows as $task) {
            if ($personal || !empty($task['mode']) || !empty($task['storyStatus'])) $ids[] = (int)$task['id'];
        }
        if ($ids) {
            foreach ($this->rows('SELECT task,status,storyVersion FROM ' . TABLE_TASKTEAM . ' WHERE account=? AND task IN (' .
                $this->ids($ids) . ') ORDER BY `order`,id', [$this->account]) as $step) {
                $steps[$step['task']][$step['status']] = true;
                $versions[$step['task']] = $step['storyVersion'] ?? null;
            }
        }
        foreach ($rows as $row) {
            $project = (int)$row['project'];
            $execution = (int)$row['execution'];
            $hasStory = (int)$row['story'] > 0;
            // 22.6 execution.task 返回 story/product 归属，读取任务不依赖 story.view。
            // 采集集合仅含纳管产品和纳管项目的交集，独立任务不凭项目猜产品。
            $binding = (int)($hasStory ? $row['product'] : $row['moduleProduct']);
            if (!empty($this->collection) && $binding && !isset($this->collection['products'][$binding])) continue;
            if (!empty($this->collection) && !$this->projectCan($project, 'execution', 'task')) {
                $incomplete[$execution] = ['execution' => $execution];
                continue;
            }
            if ($project !== (int)$row['owner'] || !$this->projectCan($project, 'task', 'view')
                || ($hasStory && (!isset($products[$row['product']])
                    || !in_array('rnd', explode(',', (string)$row['storyVision']), true)))) {
                $incomplete[$execution] = ['execution' => $execution];
                continue;
            }
            if (!empty($this->collection)) unset($row['storyTitle']);
            elseif (!$hasStory) $row['storyTitle'] = '';
            elseif ($row['storyDeleted'] || !$this->storyAllowed((string)$row['storyType'])) unset($row['storyTitle']);
            // 原生执行保留独立任务。模块的根产品已删除时，仅保留本人可读的任务并标明归属缺口。
            if (!$hasStory && $row['moduleProduct'] && !empty($row['moduleProductDeleted']) && empty($this->collection)) {
                $incomplete[$execution] = ['execution' => $execution];
                $row['module'] = 0;
                $row['product'] = null;
            } elseif (!$hasStory && $row['moduleProduct']) {
                if (!isset($products[$row['moduleProduct']])) {
                    $incomplete[$execution] = ['execution' => $execution];
                    continue;
                }
                $row['product'] = (int)$row['moduleProduct'];
            }
            // task::processTask 用 isZeroDate 排除历史占位日期，真实起止时间不能推断。
            foreach (['assignedDate','finishedDate','closedDate','lastEditedDate','deadline','openedDate','realStarted','estStarted'] as $field) {
                if (isset($row[$field]) && substr((string)$row[$field], 0, 4) <= '1970') $row[$field] = null;
            }
            $row['name'] = htmlspecialchars_decode((string)$row['name'], ENT_QUOTES);
            if ($personal) $row['suspended'] = $row['executionStatus'] === 'suspended' && $row['projectStatus'] === 'suspended';
            $row['delayed'] = in_array($row['status'], ['wait', 'doing'], true)
                && $row['deadline'] > '1970-01-01' && $row['deadline'] < $today;
            $version = $versions[$row['id']] ?? $row['storyVersion'] ?? 0;
            if (($row['storyStatus'] ?? '') === 'active' && !in_array($row['status'], ['cancel','closed'], true)
                && (int)$row['latestStoryVersion'] > (int)$version) {
                if (!$personal) $row['filterStatus'] = $row['status'];
                $row['status'] = 'changed';
            }
            if (!$personal && $row['mode'] === 'multi' && !in_array($row['status'], ['done','closed','cancel'], true)) {
                $pending = array_diff(array_keys($steps[$row['id']] ?? []), ['done']);
                $row['executionAssignedTo'] = $pending ? $this->account : null;
            }
            unset($row['storyVersion'], $row['storyStatus'], $row['latestStoryVersion']);
            unset($row['owner'], $row['executionStatus'], $row['projectStatus'], $row['storyType'], $row['storyVision'],
                $row['storyDeleted'], $row['moduleProduct'], $row['moduleProductDeleted']);
            $tasks[$row['id']] = $row;
        }
        return [$tasks, array_values($incomplete), $steps];
    }

    private function taskTeams(string $ids): array
    {
        $team = [];
        foreach ($this->rows('SELECT task,account,estimate,consumed,`left`,status,`order` FROM ' . TABLE_TASKTEAM .
            " WHERE task IN ($ids) ORDER BY task,`order`,id") as $member) {
            $task = $member['task'];
            unset($member['task']);
            $team[$task][] = $member;
        }
        return $team;
    }

    private function taskList(bool $family = false): array
    {
        [$rows, $incomplete] = $this->taskRows();
        $this->addV1Accounts($rows, 'task');
        $teams = $family ? $this->taskTeams($this->ids(array_keys($rows))) : [];
        $gaps = [];
        foreach ($incomplete as $gap) $gaps[(int)$gap['execution']] = ['execution' => (int)$gap['execution']];
        foreach ($rows as &$row) {
            $this->addUtcTimes($row, ['openedDate','assignedDate','realStarted','finishedDate','closedDate','lastEditedDate']);
            // execution::task 额外解码一次任务名，不覆盖详情里的名称。
            $name = htmlspecialchars_decode($row['name'], ENT_QUOTES);
            if ($name !== $row['name']) $row['executionName'] = $name;
            if ($family) $row['team'] = $teams[$row['id']] ?? [];
            $parent = (int)$row['parent'];
            if ($parent && !isset($rows[$parent])) {
                $row['parent'] = 0;
                $row['unverifiedParent'] = true;
                $gaps[(int)$row['execution']] = ['execution' => (int)$row['execution']];
            }
        }
        unset($row);
        // execution.task 列表权限由 TS 按 catalog.taskScopes 独立核对；这里只保留 task.view 口径。
        return ['tasks' => array_values($rows), 'incomplete' => array_values($gaps)];
    }

    private function taskDetails(): array
    {
        [$tasks] = $this->taskRows();
        $ids = $this->ids(array_keys($tasks));
        unset($tasks);
        $rows = $this->rows('SELECT id,execution,story,`desc` FROM ' . TABLE_TASK . " WHERE id IN ($ids) ORDER BY id");
        $team = $this->taskTeams($ids);
        $actions = $this->actions('task', $ids);
        foreach ($rows as &$row) {
            $row['team'] = $team[$row['id']] ?? [];
            $row['actions'] = $actions[$row['id']] ?? [];
        }
        unset($row);
        return ['details' => $rows];
    }

    private function assignedTask(array $task, array $steps): bool
    {
        return !$task['suspended'] && !in_array($task['status'], ['closed', 'cancel'], true)
            && ($task['assignedTo'] === $this->account || ($task['mode'] === 'multi' && array_diff(array_keys($steps), ['done'])));
    }

    private function mine(): array
    {
        $account = $this->account;
        $contribute = $this->can('my', 'contribute');
        $data = [];
        $counts = [];
        $gaps = [];
        $taskGap = false;
        if ($this->can('task', 'view')) {
            [$tasks, $incomplete, $mine] = $this->taskRows(true);
            $parentIds = [];
            foreach ($tasks as $task) {
                $parent = (int)$task['parent'];
                if ($parent > 0 && !isset($tasks[$parent])) $parentIds[$parent] = $parent;
            }
            $parents = [];
            if ($parentIds) [$parents] = $this->taskRows(false, array_values($parentIds));
            $assigned = $opened = $finished = [];
            foreach ($tasks as $task) {
                $parent = (int)$task['parent'];
                if ($parent > 0 && !isset($tasks[$parent]) && !isset($parents[$parent])) {
                    $task['parent'] = 0;
                    $task['unverifiedParent'] = true;
                }
                $steps = $mine[$task['id']] ?? [];
                $isAssigned = $this->assignedTask($task, $steps);
                unset($task['suspended']);
                if ($isAssigned) {
                    $assigned[] = $task;
                    if (!empty($task['unverifiedParent'])) $gaps['task_assignedTo'] = true;
                }
                if ($task['openedBy'] === $account) {
                    $opened[] = $task;
                    if ($contribute && !empty($task['unverifiedParent'])) $gaps['task_openedBy'] = true;
                }
                if ($task['finishedBy'] === $account || isset($steps['done'])) {
                    $finished[] = $task;
                    if ($contribute && !empty($task['unverifiedParent'])) $gaps['task_finishedBy'] = true;
                }
            }
            if ($incomplete) {
                $gaps['task_assignedTo'] = true;
                if ($contribute) {
                    $gaps['task_openedBy'] = true;
                    $gaps['task_finishedBy'] = true;
                }
            }
            $taskGap = isset($gaps['task_assignedTo']) || isset($gaps['task_openedBy']) || isset($gaps['task_finishedBy']);
            $counts['task'] = count($assigned);
            $data['task_assignedTo'] = $assigned;
            $data['task_openedBy'] = $contribute ? $opened : null;
            $data['task_finishedBy'] = $contribute ? $finished : null;
        } else {
            $data['task_assignedTo'] = null;
            $data['task_openedBy'] = null;
            $data['task_finishedBy'] = null;
        }
        $types = [];
        foreach (['story', 'epic', 'requirement'] as $type) {
            if ($this->storyAllowed($type)) $types[] = $type;
        }
        if ($types) {
            $review = $this->rows('SELECT DISTINCT r.story FROM ' . TABLE_STORYREVIEW . ' r JOIN ' . TABLE_STORY .
                " s ON r.story=s.id AND r.version=s.version WHERE r.reviewer=? AND r.result='' AND s.status='reviewing'", [$account]);
            $pending = array_flip(array_column($review, 'story'));
            $stories = $this->storyRows();
            foreach (['story', 'epic', 'requirement'] as $type) {
                if (!$this->storyAllowed($type)) {
                    $data[$type . '_assignedTo'] = null;
                    $data[$type . '_reviewBy'] = null;
                    if ($type === 'story') {
                        $data['story_openedBy'] = null;
                        $data['story_reviewedBy'] = null;
                    }
                    continue;
                }
                $assigned = $reviewing = $opened = $reviewed = [];
                foreach ($stories as $story) {
                    if ($story['type'] !== $type) continue;
                    $relationGap = !empty($story['unverifiedRelations']);
                    if ($story['assignedTo'] === $account) {
                        $assigned[] = $story;
                        if ($relationGap) $gaps[$type . '_assignedTo'] = true;
                    }
                    if (isset($pending[$story['id']])) {
                        $reviewing[] = $story;
                        if ($relationGap) $gaps[$type . '_reviewBy'] = true;
                    }
                    if ($story['openedBy'] === $account) {
                        $opened[] = $story;
                        if ($relationGap && $type === 'story' && $contribute) $gaps['story_openedBy'] = true;
                    }
                    if (in_array($account, explode(',', $story['reviewedBy']), true)) {
                        $reviewed[] = $story;
                        if ($relationGap && $type === 'story' && $contribute) $gaps['story_reviewedBy'] = true;
                    }
                }
                $counts[$type] = count($assigned) + count($reviewing);
                $data[$type . '_assignedTo'] = $assigned;
                $data[$type . '_reviewBy'] = $reviewing;
                if ($type === 'story') {
                    $data['story_openedBy'] = $contribute ? $opened : null;
                    $data['story_reviewedBy'] = $contribute ? $reviewed : null;
                }
            }
            $this->mineStoryEvidence($types, $contribute, $gaps);
        } else {
            foreach (['story', 'epic', 'requirement'] as $type) {
                $data[$type . '_assignedTo'] = null;
                $data[$type . '_reviewBy'] = null;
            }
            $data['story_openedBy'] = null;
            $data['story_reviewedBy'] = null;
        }
        if ($this->can('bug', 'browse')) {
            $bugData = $this->bugs(true);
            $assigned = $opened = [];
            foreach ($bugData['bugs'] as $bug) {
                if ($bug['project'] && !$this->projectCan((int)$bug['project'], 'bug', 'browse')) continue;
                if ($bug['assignedTo'] === $account && $bug['status'] !== 'closed') $assigned[] = $bug;
                if ($bug['openedBy'] === $account) $opened[] = $bug;
            }
            $byIdDesc = static fn(array $a, array $b): int => (int)$b['id'] <=> (int)$a['id'];
            usort($assigned, $byIdDesc);
            usort($opened, $byIdDesc);
            $counts['bug'] = count($assigned);
            $data['bug_assignedTo'] = $assigned;
            $data['bug_openedBy'] = $contribute ? $opened : null;
            if (!empty($bugData['unverifiedMine']['assignedTo'])) $gaps['bug_assignedTo'] = true;
            if ($contribute && !empty($bugData['unverifiedMine']['openedBy'])) $gaps['bug_openedBy'] = true;
            $this->mineBugEvidence($account, $contribute, $gaps);
        } else {
            $data['bug_assignedTo'] = null;
            $data['bug_openedBy'] = null;
        }
        $data['unverifiedTasks'] = $taskGap ? [['incomplete' => true]] : [];
        $incomplete = [];
        foreach ([
            'task_assignedTo', 'task_openedBy', 'task_finishedBy',
            'story_assignedTo', 'story_reviewBy', 'story_openedBy', 'story_reviewedBy',
            'requirement_assignedTo', 'requirement_reviewBy',
            'epic_assignedTo', 'epic_reviewBy',
            'bug_assignedTo', 'bug_openedBy',
        ] as $key) {
            if (isset($gaps[$key])) $incomplete[] = ['key' => $key];
        }
        $data['incomplete'] = $incomplete;
        $data['counts'] = [$counts];
        return $data;
    }

    private function mineStoryEvidence(array $types, bool $contribute, array &$gaps): void
    {
        $account = $this->account;
        $productIds = $this->ids($this->scope('products'));
        $typeIn = "'" . implode("','", $types) . "'";
        $sql = 'SELECT s.type, s.assignedTo, s.openedBy, s.reviewedBy,'
            . " (s.status = 'reviewing' AND EXISTS (SELECT 1 FROM " . TABLE_STORYREVIEW . ' r'
            . " WHERE r.story = s.id AND r.version = s.version AND r.reviewer = ? AND r.result = '')) reviewing"
            . ' FROM ' . TABLE_STORY . ' s JOIN ' . TABLE_PRODUCT . ' p ON p.id = s.product'
            . " WHERE s.deleted = '0' AND p.deleted = '0' AND FIND_IN_SET('rnd', s.vision)"
            . ' AND s.type IN (' . $typeIn . ')'
            . ' AND (s.product NOT IN (' . $productIds . ") OR p.shadow <> '0')"
            . ' AND (s.assignedTo = ? OR s.openedBy = ?'
            . " OR FIND_IN_SET(?, s.reviewedBy)"
            . " OR (s.status = 'reviewing' AND EXISTS (SELECT 1 FROM " . TABLE_STORYREVIEW . ' r2'
            . " WHERE r2.story = s.id AND r2.version = s.version AND r2.reviewer = ? AND r2.result = '')))";
        foreach ($this->rows($sql, array_fill(0, 5, $account)) as $row) {
            $type = (string)($row['type'] ?? '');
            if (!in_array($type, $types, true)) continue;
            if ((string)($row['assignedTo'] ?? '') === $account) $gaps[$type . '_assignedTo'] = true;
            if ((int)($row['reviewing'] ?? 0) === 1) $gaps[$type . '_reviewBy'] = true;
            if ($type === 'story' && $contribute) {
                if ((string)($row['openedBy'] ?? '') === $account) $gaps['story_openedBy'] = true;
                if (in_array($account, explode(',', (string)($row['reviewedBy'] ?? '')), true)) $gaps['story_reviewedBy'] = true;
            }
        }
    }

    private function mineBugEvidence(string $account, bool $contribute, array &$gaps): void
    {
        $productIds = $this->ids($this->scope('products'));
        $projectIds = $this->ids($this->scope('projects'));
        $sprintIds = $this->ids($this->scope('sprints'));
        $sql = 'SELECT b.status, b.assignedTo, b.openedBy FROM ' . TABLE_BUG . ' b'
            . ' JOIN ' . TABLE_PRODUCT . ' p ON p.id = b.product'
            . ' WHERE b.deleted = 0 AND p.deleted = 0'
            . " AND ((b.assignedTo = ? AND b.status <> 'closed') OR b.openedBy = ?)"
            . ' AND (b.product NOT IN (' . $productIds . ')'
            . ' OR (b.project <> 0 AND b.project NOT IN (' . $projectIds . '))'
            . ' OR (b.execution <> 0 AND b.execution NOT IN (' . $sprintIds . ')))';
        foreach ($this->rows($sql, [$account, $account]) as $row) {
            if ((string)($row['assignedTo'] ?? '') === $account && (string)($row['status'] ?? '') !== 'closed') {
                $gaps['bug_assignedTo'] = true;
            }
            if ($contribute && (string)($row['openedBy'] ?? '') === $account) $gaps['bug_openedBy'] = true;
        }
    }
}
