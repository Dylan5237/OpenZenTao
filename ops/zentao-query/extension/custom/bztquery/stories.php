<?php
declare(strict_types=1);

trait BztQueryStories
{
    private function storyAllowed(string $type): bool
    {
        return in_array($type, ['story', 'requirement', 'epic'], true) && $this->can($type, 'view');
    }

    private function storyPathIds(string $path): array
    {
        $ids = [];
        foreach (explode(',', trim($path, ',')) as $part) {
            $part = trim($part);
            if ($part === '' || !ctype_digit($part)) continue;
            $id = (int)$part;
            if ($id > 0) $ids[] = $id;
        }
        return $ids;
    }

    private function storyRows(): array
    {
        $products = $this->ids($this->scope('products'));
        $items = $this->rows('SELECT s.id,s.type,s.version,s.product,s.branch,s.title,s.status,s.module,s.parent,s.isParent,
            s.plan,s.category,s.source,s.feedbackBy,s.pri,s.stage,s.assignedTo,s.openedBy,s.closedBy,s.lastEditedBy,
            s.reviewedBy,s.changedBy,s.openedDate,s.assignedDate,s.closedDate,s.lastEditedDate,s.reviewedDate,
            s.closedReason,s.keywords,s.deleted,s.fromStory,s.linkStories,s.linkRequirements,s.estimate,s.path
            FROM ' . TABLE_STORY . ' s JOIN ' . TABLE_PRODUCT . " p ON s.product=p.id
            WHERE s.product IN ($products) AND s.deleted='0' AND p.shadow='0' AND FIND_IN_SET('rnd',s.vision) ORDER BY s.id DESC");
        $rows = [];
        foreach ($items as $row) {
            if (!$this->storyAllowed($row['type'])) continue;
            $row['title'] = html_entity_decode($row['title'], ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $rows[$row['id']] = $row;
        }
        // 关系字段本身也受授权约束。隐藏对象不得在父级链条、来源或逗号列表中回显。
        foreach ($rows as &$row) {
            if ((int)$row['fromStory'] > 0 && !isset($rows[(int)$row['fromStory']])) {
                $row['fromStory'] = 0;
                $row['unverifiedRelations'] = true;
            }
            $owner = (int)$row['id'];
            $directParent = (int)($row['parent'] ?? 0);
            $visibleParents = [];
            $hiddenParent = false;
            foreach ($this->storyPathIds((string)($row['path'] ?? '')) as $parentID) {
                if ($parentID === $owner) continue;
                if (isset($rows[$parentID])) {
                    $visibleParents[] = $parentID;
                } else {
                    $hiddenParent = true;
                }
            }
            $row['parent'] = $visibleParents;
            if ($hiddenParent || ($directParent > 0 && $directParent !== $owner && !isset($rows[$directParent]))) {
                $row['unverifiedRelations'] = true;
            }
            unset($row['path']);
            foreach (['linkStories', 'linkRequirements'] as $field) {
                if (empty($row[$field])) continue;
                $ids = array_filter(explode(',', $row[$field]));
                $visible = array_filter($ids, static fn($id) => isset($rows[(int)$id]));
                if (count($ids) !== count($visible)) $row['unverifiedRelations'] = true;
                $row[$field] = implode(',', $visible);
            }
        }
        unset($row);
        return array_values($rows);
    }

    private function stories(): array
    {
        if (!$this->can('product', 'browse')) $this->fail(403, 'stories_denied');
        $types = [];
        foreach (['story', 'requirement', 'epic'] as $type) {
            if ($this->storyAllowed($type)) $types[] = ['type' => $type];
        }
        $rows = $this->storyRows();
        foreach ($rows as &$row) {
            if ($row['type'] !== 'story') continue;
            $row['title'] = htmlspecialchars_decode($row['title'], ENT_QUOTES);
            $this->addUtcTimes($row, ['openedDate','assignedDate','reviewedDate','lastEditedDate','closedDate']);
        }
        unset($row);
        $this->addV1Accounts($rows);
        return ['stories' => $rows, 'types' => $types];
    }

    // 22.6 entry::formatFields 的 :user 先 trim 两端逗号，再以整串查账号。
    // 字段取自对应的 v1 入口，不将 v1 的空值覆盖到 v2 个人工作或项目 Bug。
    private function addV1Accounts(array &$rows, string $kind = 'story'): void
    {
        $fields = match ($kind) {
            'story'     => ['openedBy', 'assignedTo', 'reviewedBy', 'lastEditedBy', 'closedBy'],
            'task'      => ['openedBy', 'assignedTo', 'finishedBy'],
            'storyTask' => ['assignedTo'],
            'bug'       => ['openedBy', 'assignedTo'],
            'bugDetail' => ['resolvedBy', 'closedBy'],
        };
        $candidates = [];
        foreach ($rows as $row) {
            if ($kind === 'story' && $row['type'] !== 'story') continue;
            foreach ($fields as $field) {
                $value = trim((string)($row[$field] ?? ''), ',');
                if ($value === '' || $value === '0') continue;
                $candidates[$value] = $value;
            }
        }
        $found = [];
        if ($candidates) {
            $accounts = array_values($candidates);
            $placeholders = implode(',', array_fill(0, count($accounts), '?'));
            foreach ($this->rows('SELECT account FROM ' . TABLE_USER . " WHERE account IN ($placeholders)", $accounts) as $user) {
                if (isset($user['account'])) $found[(string)$user['account']] = true;
            }
        }
        foreach ($rows as &$row) {
            if ($kind === 'story' && $row['type'] !== 'story') continue;
            $projected = [];
            foreach ($fields as $field) {
                $value = trim((string)($row[$field] ?? ''), ',');
                $projected[$field] = $value !== '' && $value !== '0' && isset($found[$value]) ? $value : null;
            }
            if ($kind === 'bug' || $kind === 'bugDetail') {
                $row = array_replace($row, $projected);
            } else {
                // 同一批任务可供 v1 和 v2 使用，只传发生转换的覆盖项。
                if ($kind !== 'story') {
                    foreach ($fields as $field) {
                        if (($row[$field] ?? null) === $projected[$field]) unset($projected[$field]);
                    }
                }
                if ($projected) $row['v1Accounts'] = $projected;
            }
        }
        unset($row);
    }

    // 22.6 framework/api/entry.class.php 的 v1 time 使用当前原生时区转成 UTC。
    // v2 仍然给出库内本地时间，计划成员和个人工作不可重用 v1 转换后的值。
    private function addUtcTimes(array &$row, array $fields): void
    {
        foreach ($fields as $field) {
            $value = $row[$field] ?? null;
            if (!$value || str_starts_with((string)$value, '0000-00-00')) continue;
            $time = strtotime((string)$value);
            if ($time === false) $this->fail(503, 'invalid_datetime');
            $row['utc'][$field] = gmdate('Y-m-d\TH:i:s\Z', $time);
        }
    }

    private function details(int $product, bool $evidenceOnly = false): array
    {
        if (!$this->can('product', 'browse')) $this->fail(403, 'stories_denied');
        $allProducts = $this->scope('products');
        $products = $this->ids($product ? [$product] : $allProducts);
        $modules = $this->modules($products);
        $stories = $this->rows('SELECT s.id,s.type,s.product,s.module,s.version,s.twins,s.parent,s.path,s.status,s.title,
            sp.id specId,sp.spec,sp.verify FROM ' . TABLE_STORY . ' s JOIN ' . TABLE_PRODUCT . ' p ON p.id=s.product LEFT JOIN ' . TABLE_STORYSPEC .
            " sp ON sp.story=s.id AND sp.version=s.version
              WHERE s.product IN ($products) AND s.deleted='0' AND p.shadow='0' AND FIND_IN_SET('rnd',s.vision) ORDER BY s.id DESC");
        $details = [];
        $paths = [];
        foreach ($stories as $row) {
            if (!$this->storyAllowed($row['type'])) continue;
            if (isset($details[$row['id']])) $this->fail(409, 'duplicate_version');
            $item = ['id' => (int)$row['id'], 'type' => $row['type'], 'product' => (int)$row['product'], 'version' => $row['version'],
                'spec' => $row['spec'], 'verify' => $row['verify'], 'tasks' => [], 'executions' => [], 'bugs' => [],
                'actions' => [], 'children' => [], 'requirements' => [], 'relations' => [], 'reviewer' => []];
            $item['moduleTitle'] = empty($row['module']) ? '/' : ltrim($modules[$row['module']]['name'] ?? '', '/');
            if (!empty($row['twins'])) $item['unverifiedExecutions'] = true;
            if (!$row['specId']) $item['unverifiedSpec'] = true;
            $details[$row['id']] = $item;
            $paths[$row['id']] = (string)$row['path'];
            $details[$row['id']]['parent'] = (int)$row['parent'];
        }
        $ids = $this->ids(array_keys($details));
        if ($details) $this->children($details, $paths);
        foreach ($this->rows('SELECT r.story,r.reviewer FROM ' . TABLE_STORYREVIEW . ' r JOIN ' . TABLE_STORY .
            " s ON r.story=s.id AND r.version=s.version WHERE r.story IN ($ids) ORDER BY r.id") as $review) {
            $details[$review['story']]['reviewer'][] = $review['reviewer'];
        }
        $this->storyRelations($details, $ids);
        $this->storyWork($details, $ids);
        foreach ($this->actions('story', $ids, $evidenceOnly) as $id => $actions) $details[$id]['actions'] = $actions;
        return ['details' => array_values($details)];
    }

    private function storyRelations(array &$details, string $ids): void
    {
        $products = array_map('intval', $this->scope('products'));
        $seen = [];
        foreach (['A' => 'B', 'B' => 'A'] as $from => $to) {
            // 22.6 getStoryRelation 按 linkedto 两侧的需求/史诗/用户需求编号回查 story，
            // 只忽略已删除目标。用 LEFT JOIN 一次带回目标及产品状态，供 PHP 区分
            // 已删除（忽略）、缺失（缺口）和授权受限（缺口，不输出内容）。
            $links = $this->rows("SELECT r.{$from}ID owner,r.{$from}Type ownerType,
                r.{$to}ID targetID,r.{$to}Type targetType,s.id,s.product,s.title,s.status,s.type,s.vision,
                s.deleted,p.shadow shadow
                FROM " . TABLE_RELATION . ' r LEFT JOIN ' . TABLE_STORY . " s ON s.id=r.{$to}ID
                LEFT JOIN " . TABLE_PRODUCT . " p ON p.id=s.product
                WHERE r.relation='linkedto' AND r.{$from}ID IN ($ids) ORDER BY s.id DESC");
            foreach ($links as $link) {
                $owner = (int)($link['owner'] ?? 0);
                if (!isset($details[$owner])) continue;
                if ($details[$owner]['type'] !== (string)($link['ownerType'] ?? '')) continue;
                $targetType = array_key_exists('targetType', $link)
                    ? (string)$link['targetType']
                    : (string)($link['type'] ?? '');
                // 原生 lookup 只处理需求/史诗/用户需求之间的 linkedto，其他对象类型不是缺口。
                if (!in_array($targetType, ['story', 'requirement', 'epic'], true)) continue;
                $storyId = $link['id'] ?? null;
                $missing = $storyId === null || $storyId === '' || (int)$storyId <= 0;
                // 原生 getStoryRelation 过滤 deleted=0，已删除目标按原生忽略。
                if (!$missing && (int)($link['deleted'] ?? 0) !== 0) continue;
                $actualType = (string)($link['type'] ?? '');
                if (!$missing) {
                    if (!in_array($actualType, ['story', 'requirement', 'epic'], true)) continue;
                }
                $relationId = $link['targetID'] ?? $storyId ?? '';
                $key = $owner . ':' . (string)$relationId;
                if (isset($seen[$key])) continue;
                $seen[$key] = true;
                if ($missing) {
                    $details[$owner]['unverifiedRelations'] = true;
                    continue;
                }
                $shadow = array_key_exists('shadow', $link) ? ($link['shadow'] ?? 0) : 0;
                if (!in_array((int)($link['product'] ?? 0), $products, true)
                    || (int)$shadow !== 0
                    || !in_array('rnd', explode(',', (string)($link['vision'] ?? '')), true)
                    || !$this->storyAllowed($actualType)) {
                    $details[$owner]['unverifiedRelations'] = true;
                    continue;
                }
                $ref = array_intersect_key($link, array_flip(['id', 'title', 'type', 'status']));
                $details[$owner]['relations'][] = $ref;
                if ($actualType === 'requirement') $details[$owner]['requirements'][] = $ref;
            }
        }
    }

    // 22.6 getAllChildId 采用 path 前缀。按每条子项的祖先查表，不生成逐需求的
    // LIKE 条件或两层全量扫描。只给已核实的产品和需求类型投影子项标题。
    private function children(array &$details, array $paths): void
    {
        $products = $this->ids($this->scope('products'));
        $types = [];
        foreach (['story', 'requirement', 'epic'] as $type) {
            if ($this->storyAllowed($type)) $types[] = "'$type'";
        }
        if (!$types) $this->fail(403, 'stories_denied');
        $allowed = implode(',', $types);
        $links = $this->rows("SELECT s.id,s.product,s.type,s.status,s.parent,s.path,s.deleted,s.vision,p.shadow,
            CASE WHEN s.product IN ($products) AND p.shadow='0' AND s.type IN ($allowed)
                AND FIND_IN_SET('rnd',s.vision) THEN s.title END title
            FROM " . TABLE_STORY . ' s LEFT JOIN ' . TABLE_PRODUCT . " p ON p.id=s.product
            WHERE s.deleted='0' ORDER BY s.id DESC");
        $visible = array_fill_keys(array_keys($details), true);
        $visibleProducts = array_flip($this->scope('products'));
        foreach ($links as $row) {
            if (!empty($row['deleted'])) continue;
            $id = (int)$row['id'];
            $path = (string)$row['path'];
            $parent = (int)$row['parent'];
            if (isset($visibleProducts[$row['product']]) && empty($row['shadow']) && isset($row['title'])
                && in_array('rnd', explode(',', $row['vision']), true) && $this->storyAllowed($row['type'])) {
                $visible[$id] = true;
            }
            $ancestors = array_flip($this->storyPathIds($path));
            if ($parent > 0) $ancestors[$parent] = true;
            unset($ancestors[$id]);
            foreach ($ancestors as $owner => $_) {
                if (!isset($details[$owner])) continue;
                if (!isset($visible[$id]) || !$paths[$owner] || !str_starts_with($path, $paths[$owner])) {
                    $details[$owner]['unverifiedRelations'] = true;
                    continue;
                }
                $details[$owner]['children'][] = array_intersect_key($row, ['id'=>1, 'title'=>1, 'type'=>1, 'status'=>1]);
            }
        }
        foreach ($details as $id => &$item) {
            if (count($item['children']) > 1) {
                usort($item['children'], static fn($a, $b) => (int)$b['id'] <=> (int)$a['id']);
            }
            $parent = $item['parent'];
            if ($parent > 0 && !isset($visible[$parent])) {
                $item['parent'] = 0;
                $item['unverifiedRelations'] = true;
            }
            foreach ($this->storyPathIds($paths[$id]) as $ancestor) {
                if (!isset($visible[$ancestor])) $item['unverifiedRelations'] = true;
            }
        }
        unset($item);
    }

    private function storyWork(array &$details, string $ids): void
    {
        $sprints = array_flip($this->scope('sprints'));
        $visibleProjects = array_flip($this->scope('projects'));
        $refs = $this->rows('SELECT ps.story,e.id,e.name,e.type,e.project,e.status,e.deleted,
            (ps.product=s.product AND ps.branch=s.branch AND EXISTS (SELECT 1 FROM ' . TABLE_PROJECTPRODUCT .
            ' pp WHERE pp.project IN (e.id,e.project) AND pp.product=s.product AND pp.branch=s.branch)) verified
            FROM ' . TABLE_PROJECTSTORY . ' ps JOIN ' . TABLE_STORY . ' s ON s.id=ps.story
            LEFT JOIN ' . TABLE_PROJECT . " e ON e.id=ps.project WHERE ps.story IN ($ids)
            AND (e.id IS NULL OR e.type IN ('sprint','stage','kanban')) ORDER BY ps.`order` DESC,ps.id");
        foreach ($refs as $ref) {
            $owner = $ref['story'];
            // 22.6 的详情引用会残留已删除迭代。另从任务正向关系独立核查有无有效任务。
            if ((int)$ref['deleted'] === 1) continue;
            if (empty($ref['verified']) || !isset($sprints[$ref['id']])
                || !isset($visibleProjects[(int)$ref['project']])
                || !$this->projectCan((int)$ref['project'], 'execution', 'view')) {
                $details[$owner]['unverifiedExecutions'] = true;
                continue;
            }
            unset($ref['story'], $ref['verified'], $ref['deleted']);
            $details[$owner]['executions'][] = $ref;
        }
        $tasks = $this->rows('SELECT t.id,t.story,t.execution,t.project,t.name,t.type,t.status,t.assignedTo,
            e.project owner,e.deleted executionDeleted
            FROM ' . TABLE_TASK . ' t LEFT JOIN ' . TABLE_PROJECT . " e ON e.id=t.execution
            WHERE t.story IN ($ids) AND t.deleted='0' AND t.isTpl='0' AND t.vision='rnd' ORDER BY t.id DESC");
        $visibleTasks = [];
        foreach ($tasks as $task) {
            $owner = $task['story'];
            if (!isset($sprints[$task['execution']]) || (int)$task['project'] !== (int)($task['owner'] ?? 0)
                || !isset($visibleProjects[(int)$task['project']])
                || ((int)($task['executionDeleted'] ?? 0)) === 1 || ((int)($task['deleted'] ?? 0)) === 1
                || !$this->projectCan((int)$task['project'], 'task', 'view')) {
                $details[$owner]['unverifiedExecutions'] = true;
                continue;
            }
            unset($task['owner'], $task['executionDeleted'], $task['deleted']);
            $visibleTasks[] = $task;
        }
        unset($tasks);
        $this->addV1Accounts($visibleTasks, 'storyTask');
        foreach ($visibleTasks as $task) {
            $owner = $task['story'];
            unset($task['story']);
            $details[$owner]['tasks'][] = $task;
        }
        $bugs = $this->rows('SELECT id,product,story,project,execution,title,status,severity FROM ' . TABLE_BUG .
            " WHERE story IN ($ids) AND deleted='0' ORDER BY id DESC");
        $projects = array_flip($this->scope('projects'));
        foreach ($bugs as $bug) {
            $owner = $bug['story'];
            if ($details[$owner]['product'] !== (int)$bug['product'] || ($bug['execution'] && !isset($sprints[$bug['execution']]))
                || ($bug['project'] && !isset($projects[$bug['project']])) || !$this->projectCan((int)$bug['project'], 'bug', 'view')) {
                $details[$owner]['unverifiedRelations'] = true;
                continue;
            }
            unset($bug['story'], $bug['product'], $bug['project'], $bug['execution']);
            $details[$owner]['bugs'][] = $bug;
        }
    }

    private function actions(string $kind, string $ids, bool $evidenceOnly = false): array
    {
        $task = $kind === 'task';
        $types = $task ? "'task'" : "'story','requirement','epic'";
        $filter = $evidenceOnly && !$task ? " AND LOWER(action) IN ('commented','activated')" : '';
        $actions = $this->rows('SELECT id,objectID,actor,LOWER(action) action,date,comment FROM ' . TABLE_ACTION .
            " WHERE objectType IN ($types) AND objectID IN ($ids) AND vision='rnd'$filter ORDER BY id");
        $history = $task ? $this->rows('SELECT h.action,h.field,h.old,h.new FROM ' . TABLE_HISTORY . ' h JOIN ' .
            TABLE_ACTION . " a ON a.id=h.action WHERE a.objectType='task' AND h.field='deadline'
                AND a.objectID IN ($ids) AND a.vision='rnd' ORDER BY h.id") : [];
        $changes = [];
        foreach ($history as $row) {
            $changes[$row['action']][] = ['field' => 'deadline', 'old' => $row['old'], 'new' => $row['new']];
        }
        $result = [];
        foreach ($actions as $action) {
            $owner = $action['objectID'];
            unset($action['objectID']);
            if ($task && isset($changes[$action['id']])) $action['history'] = $changes[$action['id']];
            $result[$owner][] = $action;
        }
        return $result;
    }
}
