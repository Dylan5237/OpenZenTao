<?php
declare(strict_types=1);

require_once __DIR__ . '/projection-detail.php';

/** OpenZenTao 1.0. Every join starts with the current user's verified scope. */
trait OztProjection
{
    use OztProjectionDetail;

    private function base(string $kind, array $r, array $allowed = []): array
    {
        return ['kind' => $kind, 'id' => (int)$r['id'], 'productId' => (int)$r['product'],
            'title' => html_entity_decode((string)($r['title'] ?? $r['name'] ?? ''), ENT_QUOTES | ENT_HTML5, 'UTF-8'),
            'status' => (string)($r['status'] ?? 'active'), 'gaps' => [], 'allowed' => $allowed,
            'revision' => hash('sha256', json_encode($r, JSON_THROW_ON_ERROR))];
    }

    private function accountName(?string $name): ?string
    {
        if ($name === 'closed' || !$name || !preg_match('/\A[a-zA-Z0-9_.@-]{1,60}\z/', $name)) return null;
        return $name;
    }

    private function actor(array $r): array
    {
        return ['openedBy' => $this->accountName($r['openedBy']), 'assignedTo' => $this->accountName($r['assignedTo'])];
    }

    private function day(?string $value): ?string
    {
        if (!$value || !preg_match('/^(\d{4})-(\d\d)-(\d\d)/', $value, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) return null;
        return substr($value, 0, 10);
    }

    private function listIds(?string $s): array
    {
        $ids = [];
        foreach (explode(',', trim((string)$s, ',')) as $v) {
            if (ctype_digit($v) && (int)$v > 0) $ids[(int)$v] = (int)$v;
        }
        return array_values($ids);
    }

    private function quality(array &$rows, array $allow, string $products, array $projects,
        array $executions, array $stories, array $tasks, array &$gaps): void
    {
        $bugs = $builds = [];
        if ($allow['bug']) {
            foreach ($this->rows('SELECT id,product,project,execution,story,task,title,assignedTo,openedBy,
                status,resolution,resolvedBuild,severity,feedbackBy,resolvedBy,openedDate FROM ' . TABLE_BUG .
                " WHERE product IN ($products) AND deleted='0' ORDER BY id") as $r) {
                $p=(int)$r['product']; $project=(int)$r['project']; $e=(int)$r['execution'];
                if ($project && (!isset($projects[$project]) || !$this->projectCan($project,'bug','browse')
                    || !$this->projectCan($project,'bug','view'))) continue;
                if ($e && (!isset($executions[$e][$p]) || ($project && $executions[$e][$p]['projectId'] !== $project))) continue;
                $resolvedBy=$this->accountName($r['resolvedBy']);
                $bug=$this->base('bug',$r) + $this->actor($r) + [
                    'storyId'=>isset($stories[$r['story']]) ? (int)$r['story'] : null,
                    'taskId'=>isset($tasks[$r['task']]) ? (int)$r['task'] : null,
                    'severity'=>(int)$r['severity'], 'resolution'=>$r['resolution'] ?: null,
                    'resolvedBuildId'=>null,
                    'feedbackBy'=>($r['feedbackBy'] === null || $r['feedbackBy'] === '') ? null : (string)$r['feedbackBy'],
                    'resolvedBy'=>$resolvedBy,
                    'openedAt'=>$this->timestamp($r['openedDate'])];
                if ($this->noticeProduct !== null) {
                    $raw = (string)$r['feedbackBy'];
                    $tokens = mb_strlen($raw, 'UTF-8') < 100 ? preg_split('/[,，、;；\/\r\n]+/u', $raw) : [];
                    $bug['verifiedFeedbackAccount'] = array_intersect(array_map('trim', $tokens ?: []), $this->feedbackKeys)
                        ? $this->account : null;
                }
                if (trim((string)$r['resolvedBy']) !== '' && $resolvedBy === null) $bug['gaps'][]='RESOLVED_BY_UNVERIFIED';
                if (($r['story'] && !$bug['storyId']) || ($r['task'] && !$bug['taskId'])) $bug['gaps'][]='RELATION_UNVERIFIED';
                $bugs[$r['id']]=[$bug, $r['resolvedBuild'], $project];
            }
        }
        if ($allow['build']) {
            foreach ($this->rows('SELECT id,product,project,execution,name,bugs FROM ' . TABLE_BUILD .
                " WHERE product IN ($products) AND deleted='0' ORDER BY id") as $r) {
                $p=(int)$r['product']; $project=(int)$r['project']; $e=(int)$r['execution'];
                if (!isset($projects[$project]) || !$this->projectCan($project,'build','view')) continue;
                if ($e && (!isset($executions[$e][$p]) || $executions[$e][$p]['projectId'] !== $project)) continue;
                $item=$this->base('build',$r)+['projectId'=>$project, 'projectVisible'=>$this->projectCan($project,'project','view'), 'bugIds'=>[]];
                foreach ($this->listIds($r['bugs']) as $id) {
                    if (($bugs[$id][0]['productId'] ?? null) === $p) $item['bugIds'][]=$id;
                    else $item['gaps'][]='BUG_UNVERIFIED';
                }
                $builds[$r['id']]=$item;
                $rows[]=$item;
            }
        }
        foreach ($bugs as [$bug,$raw,$project]) {
            $id=ctype_digit((string)$raw) ? (int)$raw : 0;
            if ($id && isset($builds[$id]) && $builds[$id]['productId']===$bug['productId']
                && (!$project || $builds[$id]['projectId']===$project)) $bug['resolvedBuildId']=$id;
            elseif ($raw) $bug['gaps'][]='BUILD_UNVERIFIED';
            $rows[]=$bug;
        }
        if (!$allow['release']) return;
        foreach ($this->rows('SELECT id,product,project,name,status,releasedDate,build,bugs FROM ' . TABLE_RELEASE .
            " WHERE product IN ($products) AND deleted='0' ORDER BY id") as $r) {
            $projectIds=$this->listIds($r['project']);
            if (count($projectIds)!==1) { $gaps[]='RELEASE_PROJECT_UNVERIFIED'; continue; }
            $project=$projectIds[0]; $p=(int)$r['product'];
            if (!isset($projects[$project]) || !$this->projectCan($project,'release','browse')
                || !$this->projectCan($project,'release','view')) continue;
            $item=$this->base('release',$r)+['projectId'=>$project, 'projectVisible'=>$this->projectCan($project,'project','view'),'date'=>$this->day($r['releasedDate']),
                'buildIds'=>[],'bugIds'=>[]];
            foreach ($this->listIds($r['build']) as $id) {
                if (isset($builds[$id]) && $builds[$id]['productId']===$p && $builds[$id]['projectId']===$project)
                    $item['buildIds'][]=$id;
                else $item['gaps'][]='BUILD_UNVERIFIED';
            }
            foreach ($this->listIds($r['bugs']) as $id) {
                if (($bugs[$id][0]['productId'] ?? null)===$p) $item['bugIds'][]=$id;
                else $item['gaps'][]='BUG_UNVERIFIED';
            }
            $rows[]=$item;
        }
    }

    private function projectRows(): array
    {
        $rows = $gaps = $unavailable = [];
        $productIds = $this->ids($this->scope('products'));
        $sprintIds = $this->ids($this->scope('sprints'));
        $projects = array_flip($this->scope('projects'));
        $products = $stories = $executions = $members = $plans = $tasks = $visibleAccounts = [];
        $productGaps = $productRowIndex = [];
        $allow = [
            'product' => $this->can('product', 'all') && $this->can('product', 'view'),
            'execution' => $this->can('execution', 'all') && $this->can('execution', 'view'),
            'member' => $this->can('company', 'browse') && $this->can('execution', 'view'),
            'story' => $this->can('product', 'browse') && ($this->can('story', 'view') || $this->can('requirement', 'view')),
            'task' => $this->can('task', 'view') && $this->can('execution', 'task'),
            'plan' => $this->can('productplan', 'view'),
            'bug' => $this->can('bug', 'browse') && $this->can('bug', 'view'),
            'build' => $this->can('build', 'view'),
            'release' => $this->can('release', 'browse') && $this->can('release', 'view'),
        ];
        if (!$allow['execution']) $allow['member'] = $allow['task'] = false;
        foreach ($allow as $kind => $granted) if (!$granted) $unavailable[] = $kind;
        foreach ($this->rows('SELECT id,id product,name,status FROM ' . TABLE_PRODUCT .
            " WHERE id IN ($productIds) AND shadow='0' AND deleted='0' ORDER BY id") as $r) {
            $products[(int)$r['id']] = true;
            if ($allow['product']) {
                $productRowIndex[(int)$r['id']] = count($rows);
                $rows[] = $this->base('product', $r, $this->can('story', 'create') ? ['story.create'] : []);
            }
        }
        $productIds = $this->ids(array_keys($products));
        if ($allow['story']) {
            if (!$this->can('story','view') || !$this->can('requirement','view')) $gaps[] = 'STORY_TYPE_RESTRICTED';
            $storyData = $this->rows('SELECT s.id,s.product,s.title,s.status,s.type,s.category,s.branch,s.stage,s.version,s.openedBy,
                s.assignedTo,s.lastEditedDate,s.reviewedBy,s.reviewedDate,s.linkStories,s.linkRequirements,sp.id specId,sp.spec,sp.verify
                FROM ' . TABLE_STORY . ' s LEFT JOIN ' . TABLE_STORYSPEC . " sp ON sp.story=s.id AND sp.version=s.version
                WHERE s.product IN ($productIds) AND s.deleted='0' AND FIND_IN_SET('rnd',s.vision) ORDER BY s.id");
            foreach ($storyData as $r) {
                if (!in_array($r['type'], ['story','requirement'], true) || !$this->can($r['type'],'view')) continue;
                $actions = [];
                if ($r['type'] === 'story') {
                    if ($this->can('task','create')) $actions[] = 'task.create';
                    if ($this->can('task','edit')) $actions[] = 'task.relink';
                    if ($this->can('story','edit') && $this->can('story','change')) $actions[] = 'story.edit';
                    if ($this->can('story','assignTo')) array_push($actions, 'story.assign', 'story.handoff');
                }
                $item = $this->base('story', $r, $actions) + $this->actor($r) + [
                    'storyVersion'=>max(0, (int)$r['version']) ?: null,
                    'type'=>$r['type'], 'category'=>in_array($r['category'], ['feature','design'], true) ? $r['category'] : 'unknown',
                    'stage'=>$r['stage'] ?: null, 'planIds'=>[], 'executionIds'=>[], 'relatedIds'=>[]];
                if ($r['specId']) {
                    foreach (['spec','verify'] as $field) {
                        $text = html_entity_decode(strip_tags((string)$r[$field]), ENT_QUOTES | ENT_HTML5, 'UTF-8');
                        if (strlen($text) > 65536) $item['gaps'][] = 'TEXT_TOO_LONG';
                        else $item[$field] = $text;
                    }
                } else $item['gaps'][] = 'SPEC_MISSING';
                $stories[$r['id']] = $item;
            }
            $relate = static function(int $a, int $b) use (&$stories) {
                if (!isset($stories[$a])) return;
                if (isset($stories[$b])) $stories[$a]['relatedIds'][$b] = $b;
                else $stories[$a]['gaps'][] = 'RELATION_UNVERIFIED';
            };
            foreach ($storyData as $r) {
                foreach ($this->listIds($r['linkStories'] . ',' . $r['linkRequirements']) as $target) $relate((int)$r['id'], $target);
            }
            $storyIds = $this->ids(array_keys($stories));
            foreach ($this->rows('SELECT AID,BID,AType,BType FROM ' . TABLE_RELATION .
                " WHERE relation IN ('linkedto','linkedfrom') AND AID IN ($storyIds)") as $r) {
                $a=(int)$r['AID']; $b=(int)$r['BID'];
                if (!in_array($r['AType'], ['story','requirement'], true) || !in_array($r['BType'], ['story','requirement'], true)) continue;
                // Each row proves only its own direction. A handoff requires the reciprocal row.
                if (($stories[$a]['type'] ?? null) === $r['AType']
                    && (!isset($stories[$b]) || $stories[$b]['type'] === $r['BType'])) $relate($a,$b);
            }
            $this->storyReviews($stories);
        }

        if ($allow['execution']) {
            // Reduce coverage to a boolean per visible product. Never select a hidden execution
            // identifier, title, task or count for the response.
            if ($allow['task']) {
                $projectIds = $this->ids(array_keys($projects));
                foreach ($this->rows('SELECT DISTINCT pp.product FROM ' . TABLE_PROJECTPRODUCT .
                    ' pp JOIN ' . TABLE_PROJECT . " e ON e.id=pp.project WHERE pp.product IN ($productIds)
                    AND e.type IN ('sprint','stage','kanban') AND e.deleted='0' AND e.isTpl='0'
                    AND (e.id NOT IN ($sprintIds) OR e.project NOT IN ($projectIds))") as $r) {
                    $productGaps[(int)$r['product']] = true;
                }
            }
            $pairs = $this->rows('SELECT DISTINCT e.id,e.name,e.project,e.status,e.`begin`,e.`end`,p.product
                FROM ' . TABLE_PROJECT . ' e JOIN ' . TABLE_PROJECTPRODUCT . " p ON p.project=e.id
                WHERE e.id IN ($sprintIds) AND e.deleted='0' AND p.product IN ($productIds) ORDER BY e.id,p.product");
            foreach ($pairs as $r) {
                $project = (int)$r['project'];
                $p = (int)$r['product'];
                if (!isset($projects[$project])) continue;
                if (!$this->projectCan($project, 'execution', 'view')) {
                    if ($allow['task'] && isset($products[$p])) $productGaps[$p] = true;
                    continue;
                }
                $actions = [];
                if ($this->projectCan($project,'task','create')) $actions[] = 'task.create';
                if ($this->projectCan($project,'task','edit')) $actions[] = 'task.relink';
                $executions[$r['id']][$r['product']] = $this->base('execution', $r, $actions) + [
                    'projectId'=>$project, 'projectVisible'=>$this->projectCan($project,'project','view'),'begin'=>$this->day($r['begin']),'end'=>$this->day($r['end']),
                    'memberAccounts'=>[],'storyIds'=>[]];
            }
            $links = $this->rows('SELECT ps.project,ps.product,ps.story,s.branch FROM ' . TABLE_PROJECTSTORY . ' ps JOIN ' .
                TABLE_STORY . ' s ON s.id=ps.story AND s.product=ps.product AND ps.branch=s.branch JOIN ' . TABLE_PROJECTPRODUCT .
                " p ON p.project=ps.project AND p.product=ps.product AND p.branch=s.branch
                WHERE ps.project IN ($sprintIds) AND ps.product IN ($productIds) ORDER BY ps.id");
            foreach ($links as $r) {
                $s=(int)$r['story']; $p=(int)$r['product']; $e=(int)$r['project'];
                if (!isset($executions[$e][$p], $stories[$s])) continue;
                $executions[$e][$p]['storyIds'][$s] = $s;
                $stories[$s]['executionIds'][$e] = $e;
            }
            if ($allow['member']) {
                $teams = $this->rows('SELECT DISTINCT t.root,u.id,u.account,u.realname name FROM ' . TABLE_TEAM .
                    ' t JOIN ' . TABLE_USER . " u ON u.account=t.account AND u.deleted='0'
                    WHERE t.type='execution' AND t.root IN ($sprintIds) ORDER BY t.root,u.id");
                foreach ($teams as $r) {
                    if (!$this->accountName($r['account'])) continue;
                    foreach (array_keys($executions[$r['root']] ?? []) as $p) {
                        $visibleAccounts[$p][$r['account']] = true;
                        $executions[$r['root']][$p]['memberAccounts'][] = $r['account'];
                        $key=$p . ':' . $r['id'];
                        $members[$key] ??= $this->base('member', $r+['product'=>$p]) + ['account'=>$r['account'],'executionIds'=>[]];
                        $members[$key]['executionIds'][]=(int)$r['root'];
                    }
                }
            }
        }
        if ($allow['plan']) {
            foreach ($this->rows('SELECT id,product,title,status,`begin`,`end` FROM ' . TABLE_PRODUCTPLAN .
                " WHERE deleted='0' AND product IN ($productIds) ORDER BY id") as $r) {
                $plans[$r['id']] = $this->base('plan',$r) + ['begin'=>$this->day($r['begin']),'end'=>$this->day($r['end']),'storyIds'=>[]];
            }
            foreach ($this->rows('SELECT ps.plan,ps.story,p.branch planBranches,s.branch storyBranch,product.type productType
                FROM ' . TABLE_PLANSTORY . ' ps JOIN ' . TABLE_PRODUCTPLAN . ' p ON p.id=ps.plan JOIN ' .
                TABLE_PRODUCT . ' product ON product.id=p.product JOIN ' . TABLE_STORY . " s ON s.id=ps.story AND s.product=p.product
                WHERE p.product IN ($productIds) AND p.deleted='0' AND s.deleted='0' ORDER BY ps.id") as $r) {
                $s=(int)$r['story']; $p=(int)$r['plan'];
                if (!isset($plans[$p])) continue;
                // 22.6 normal products also use an empty plan branch. Branch zero is shared.
                $branches=(string)$r['planBranches'];
                $branch=(string)$r['storyBranch'];
                $matches=$branches === ''
                    ? ($r['productType'] === 'normal' && $branch === '0')
                    : ($branch === '0' || in_array($branch, explode(',', $branches), true));
                if (!$matches || !isset($stories[$s])) { $plans[$p]['gaps'][]='STORY_UNVERIFIED'; continue; }
                $stories[$s]['planIds'][$p]=$p;
                $plans[$p]['storyIds'][$s]=$s;
            }
        }
        if ($allow['task']) {
            // A visible task can still need confirmation after its story was deleted.
            // Keep only the version used by the native task view, never the deleted relation.
            $deletedStoryVersions = [];
            $taskProduct = 'IF(t.story>0,s.product,m.root)';
            $productJoin = $bound = '';
            if ($this->noticeProduct === null) {
                // Count every native execution/product link, including products outside the viewer's scope.
                $productJoin = ' LEFT JOIN (SELECT project,MIN(product) product FROM ' . TABLE_PROJECTPRODUCT .
                    " WHERE project IN ($sprintIds) GROUP BY project HAVING COUNT(DISTINCT product)=1 AND MIN(product)>0
                    ) soleProduct ON soleProduct.project=t.execution";
                $taskProduct = "IF(t.story=0 AND t.module=0,soleProduct.product,$taskProduct)";
            } else {
                $bound = " AND $taskProduct IN ($productIds)";
            }
            $taskData = $this->rows('SELECT t.id,t.project,t.execution,t.story,t.parent,t.isParent,t.name,t.type,t.mode,t.status,
                t.assignedTo,t.openedBy,t.estimate,t.deadline,t.estStarted,t.lastEditedDate,t.left,t.consumed,t.storyVersion,
                t.module,t.closedReason,t.finishedBy,' . $taskProduct . ' product,
                IF(s.deleted=\'1\' AND s.status=\'active\',s.version,0) deletedStoryVersion
                FROM ' . TABLE_TASK . ' t LEFT JOIN ' . TABLE_STORY . ' s ON s.id=t.story LEFT JOIN ' .
                TABLE_MODULE . " m ON m.id=t.module AND m.type='story' AND m.deleted='0' $productJoin
                WHERE t.execution IN ($sprintIds) AND t.isTpl='0' AND t.vision='rnd' AND t.deleted='0' $bound ORDER BY t.id");
            foreach ($taskData as $r) {
                $p=(int)$r['product']; $e=(int)$r['execution']; $project=(int)$r['project'];
                if (!$p) { $gaps[]='TASK_PRODUCT_UNVERIFIED'; continue; }
                if (!isset($executions[$e][$p]) || $executions[$e][$p]['projectId'] !== $project) {
                    if (isset($products[$p])) $productGaps[$p] = true;
                    continue;
                }
                if (!$this->projectCan($project,'task','view') || !$this->projectCan($project,'execution','task')) {
                    if (isset($products[$p])) $productGaps[$p] = true;
                    continue;
                }
                $actions=[];
                // Execution-level product evidence is only used for reads of standalone tasks.
                if ((int)$r['story'] > 0 || (int)$r['module'] > 0) {
                    if ($this->projectCan($project,'task','edit')) array_push($actions, 'task.reschedule','task.relink');
                    if ($this->projectCan($project,'task','assignTo') && $this->projectCan($project,'task','edit')) $actions[]='task.assign';
                }
                $closedReason=trim((string)$r['closedReason']);
                $finishedBy=$this->accountName($r['finishedBy']);
                if ($finishedBy !== null && !isset($visibleAccounts[$p][$finishedBy])) $finishedBy = null;
                if ((int)$r['deletedStoryVersion'] > 0) $deletedStoryVersions[$r['id']] = (int)$r['deletedStoryVersion'];
                unset($r['deletedStoryVersion']);
                $task = $this->base('task',$r,$actions)+$this->actor($r)+[
                    'storyVersion'=>max(0, (int)$r['storyVersion']) ?: null,
                    'type'=>(string)$r['type'], 'executionId'=>$e,
                    'parentId'=>max(0,(int)$r['parent']) ?: null, 'isParent'=>(bool)$r['isParent'],
                    'mode'=>$r['mode'] ?: 'single', 'deadline'=>$this->day($r['deadline']),'estimate'=>(float)$r['estimate'],
                    'storyId'=>isset($stories[$r['story']]) ? (int)$r['story'] : null,
                    'closedReason'=>$closedReason === '' ? null : $closedReason,
                    'finishedBy'=>$finishedBy,
                    'moduleId'=>(int)$r['module'] > 0 ? (int)$r['module'] : null,
                    'projectId'=>$project > 0 ? $project : null,
                    'team'=>[], 'assignmentId'=>null, 'deadlineEvents'=>[]];
                if (!$task['storyId']) $task['gaps'][]=$r['story'] ? 'STORY_HIDDEN' : 'STORY_UNLINKED';
                $tasks[$r['id']]=$task;
            }
            foreach ($tasks as &$task) {
                if ($task['parentId'] && !isset($tasks[$task['parentId']])) {
                    $task['parentId']=null; $task['gaps'][]='PARENT_HIDDEN';
                }
            }
            unset($task);
            $this->taskDetails($tasks, $visibleAccounts, $stories, $deletedStoryVersions);
        }
        foreach ($executions as $byProduct) foreach ($byProduct as $item) $rows[]=$item;
        foreach ([$members,$stories,$plans,$tasks] as $group) foreach ($group as $item) $rows[]=$item;
        $this->quality($rows,$allow,$productIds,$projects,$executions,$stories,$tasks,$gaps);
        $unmarkedProductGaps = array_diff_key($productGaps, $productRowIndex);
        foreach ($productRowIndex as $p => $index) {
            if (!isset($productGaps[$p])) continue;
            $rows[$index]['gaps'][] = 'TASK_PROGRESS_PARTIAL';
            $rows[$index]['revision'] = hash('sha256', json_encode([$rows[$index]['revision'], $rows[$index]['gaps']], JSON_THROW_ON_ERROR));
        }
        foreach ($rows as &$row) {
            if (isset($productGaps[$row['productId']]) && !isset($productRowIndex[$row['productId']])
                && in_array($row['kind'], ['story','plan','member','execution'], true)) {
                $row['gaps'][]='TASK_PROGRESS_PARTIAL';
                unset($unmarkedProductGaps[$row['productId']]);
            }
            foreach (['planIds','storyIds','executionIds','relatedIds','gaps'] as $key) {
                if (isset($row[$key])) $row[$key] = array_values(array_unique($row[$key]));
            }
        }
        unset($row);
        if ($unmarkedProductGaps) $gaps[] = 'TASK_PROGRESS_PARTIAL';
        if ($this->missingExecutionScope) $gaps[] = 'EXECUTION_SCOPE_INCOMPLETE';
        $gaps=array_values(array_unique($gaps));
        if ($this->noticeProduct !== null) {
            // Only verified work and feedback for the signed-in employee leave this projection.
            $rows = array_values(array_filter($rows, function ($row) {
                if ($row['kind'] === 'task') return $row['assignedTo'] === $this->account ||
                    in_array($this->account, array_column($row['team'], 'account'), true);
                if ($row['kind'] === 'bug') return $row['verifiedFeedbackAccount'] === $this->account;
                return in_array($row['kind'], ['member', 'product'], true);
            }));
            foreach ($rows as &$row) $row['allowed'] = [];
            unset($row);
            $unavailable = array_values(array_unique(array_merge($unavailable, ['execution','story','plan','build','release'])));
        }
        $nativeProducts=array_keys($products);
        return compact('rows','gaps','unavailable','nativeProducts');
    }
}
