<?php
/**
 * Read-only SQL projections for bug and release query parts.
 *
 * The main bztquery controller supplies the verified session identity,
 * visible object scopes, bounded row reader and feature privilege checks.
 * This trait only projects whitelisted fields and never accepts external
 * table names, columns, accounts or SQL fragments.
 */
trait BztQueryQuality
{
    /**
     * @return array{bugs: array<int, array<string, mixed>>, details: array<int, array<string, mixed>>, incomplete: array<int, array{product: int}>, projectIncomplete: array<int, array{project: int}>, unverifiedMine: array<string, bool>}
     */
    private function bugs(bool $personal = false, bool $projectLabels = false): array
    {
        $browseAll = $this->can('bug', 'browse');
        $projectBrowse = $this->can('project', 'bug');
        $listAllowed = $browseAll || $projectBrowse;
        $detailAllowed = $this->can('bug', 'view');
        if (!$listAllowed && !$detailAllowed) $this->fail(403, 'native_feature_denied');

        [$products, $productSet, $projects, $projectSet, $sprints, $sprintSet] = $this->qualityScopeSets();

        $sql = 'SELECT b.id, b.product, b.project, b.module, b.execution, b.story, b.task,'
            . ' b.title, b.status, b.confirmed, b.severity, b.pri, b.feedbackBy, b.openedBy, b.assignedTo,'
            . ' b.openedDate, b.assignedDate, b.deadline, b.resolvedBy, b.resolution,'
            . ' b.resolvedBuild, b.resolvedDate, b.closedBy, b.closedDate, b.lastEditedDate,'
            . ' b.deleted'
            . ' FROM ' . TABLE_BUG . ' b'
            . ' WHERE b.product IN (' . $this->qualityInList($products) . ')'
            . ' AND (b.project = 0 OR b.project IN (' . $this->qualityInList($projects) . '))'
            . ' AND (b.execution = 0 OR b.execution IN (' . $this->qualityInList($sprints) . '))';
        if (!$detailAllowed) $sql .= ' AND b.deleted = 0';
        $sql .= ' ORDER BY b.product ASC, b.id DESC';

        $rows = $this->rows($sql, []);
        $entries = [];
        $buildIds = [];
        $buildProducts = [];
        $incompleteProducts = [];
        $incompleteProjects = [];
        $unverifiedMine = ['assignedTo' => false, 'openedBy' => false];
        $account = (string)$this->account;
        foreach ($rows as $row) {
            if (!is_array($row)) $this->fail(503, 'read_projection_invalid');
            $product = (int)($row['product'] ?? 0);
            $project = (int)($row['project'] ?? 0);
            $execution = (int)($row['execution'] ?? 0);
            if ($product <= 0 || !isset($productSet[$product])) continue;
            if ($project !== 0 && !isset($projectSet[$project])) continue;
            if ($execution !== 0 && !isset($sprintSet[$execution])) continue;

            $deleted = ((int)($row['deleted'] ?? 0)) !== 0;
            $id = (int)($row['id'] ?? 0);
            if ($id <= 0) $this->fail(503, 'read_projection_invalid');

            $canBrowseProduct = $browseAll && (!$project || $this->projectCan($project, 'bug', 'browse'));
            $listVisible = $listAllowed && !$deleted && ($canBrowseProduct
                || ($project !== 0 && $this->projectCan($project, 'project', 'bug')));
            $detailVisible = $detailAllowed
                && ($project === 0 || $this->projectCan($project, 'bug', 'view'));
            $hiddenFromList = $listAllowed && (!$listVisible || ($browseAll && !$canBrowseProduct));
            $hiddenFromDetail = $detailAllowed && !$detailVisible;
            if (!$deleted && ($hiddenFromList || $hiddenFromDetail)) {
                $incompleteProducts[$product] = true;
                if ($project > 0 && isset($projectSet[$project])
                    && $this->projectCan($project, 'project', 'bug')) {
                    $incompleteProjects[$project] = true;
                }
            }
            if (!$deleted && ($hiddenFromList || (!$listAllowed && $hiddenFromDetail))) {
                $status = (string)($row['status'] ?? '');
                if ((string)($row['assignedTo'] ?? '') === $account && $status !== 'closed') {
                    $unverifiedMine['assignedTo'] = true;
                }
                if ((string)($row['openedBy'] ?? '') === $account) {
                    $unverifiedMine['openedBy'] = true;
                }
            }
            if (!$listVisible && !$detailVisible) continue;

            $resolvedBuild = trim((string)($row['resolvedBuild'] ?? ''));
            $resolvedBuildId = $this->qualityBuildId($resolvedBuild);
            if ($resolvedBuildId !== null) {
                $buildIds[$resolvedBuildId] = $resolvedBuildId;
                $buildProducts[$product] = $product;
            }
            $entries[] = [
                'id' => $id,
                'product' => $product,
                'project' => $project,
                'execution' => $execution,
                'module' => (int)($row['module'] ?? 0),
                'story' => (int)($row['story'] ?? 0),
                'task' => (int)($row['task'] ?? 0),
                'title' => $personal ? (string)($row['title'] ?? '') : htmlspecialchars_decode((string)($row['title'] ?? ''), ENT_QUOTES),
                'status' => (string)($row['status'] ?? ''),
                'severity' => (int)($row['severity'] ?? 0),
                'pri' => (int)($row['pri'] ?? 0),
                'feedbackBy' => (string)($row['feedbackBy'] ?? ''),
                'openedBy' => (string)($row['openedBy'] ?? ''),
                'assignedTo' => (string)($row['assignedTo'] ?? ''),
                'openedDate' => $this->qualityDateTime($row['openedDate'] ?? null, $personal),
                'assignedDate' => $this->qualityDateTime($row['assignedDate'] ?? null, $personal),
                'deadline' => $this->qualityDate($row['deadline'] ?? null),
                'resolvedDate' => $this->qualityDateTime($row['resolvedDate'] ?? null, $personal),
                'closedDate' => $this->qualityDateTime($row['closedDate'] ?? null, $personal),
                'lastEditedDate' => $this->qualityDateTime($row['lastEditedDate'] ?? null, $personal),
                'deleted' => $deleted,
                'resolvedBuild' => $resolvedBuild,
                'resolvedBuildId' => $resolvedBuildId,
                'resolution' => (string)($row['resolution'] ?? ''),
                'resolvedBy' => $this->qualityAccount($row['resolvedBy'] ?? null),
                'closedBy' => $this->qualityAccount($row['closedBy'] ?? null),
                'projectStatus' => $projectLabels ? $this->projectBugStatus($row) : null,
                'listVisible' => $listVisible,
                'detailVisible' => $detailVisible,
            ];
        }

        $buildMap = $this->qualityBuildMap(
            array_values($buildIds), array_values($buildProducts),
            $projects, $sprints, $productSet, $projectSet, $sprintSet
        );

        // SQL 的主查询保持严格的产品、项目和执行交集。范围外但属于可见产品
        // 的非删除 Bug 仍会留下缺口，只用窄字段探测，不取标题等业务文本。
        if ($products) {
            $probeSql = 'SELECT b.id, b.product, b.project, b.execution, b.status, b.assignedTo,'
                . ' b.openedBy, b.deleted'
                . ' FROM ' . TABLE_BUG . ' b'
                . ' WHERE b.product IN (' . $this->qualityInList($products) . ')'
                . ' AND b.deleted = 0'
                . ' AND ((b.project <> 0 AND b.project NOT IN (' . $this->qualityInList($projects) . '))'
                . ' OR (b.execution <> 0 AND b.execution NOT IN (' . $this->qualityInList($sprints) . ')))'
                . ' ORDER BY b.product ASC, b.id ASC';
            foreach ($this->rows($probeSql, []) as $row) {
                if (!is_array($row)) $this->fail(503, 'read_projection_invalid');
                $product = (int)($row['product'] ?? 0);
                if ($product <= 0 || !isset($productSet[$product])) continue;
                if (((int)($row['deleted'] ?? 0)) !== 0) continue;
                $project = (int)($row['project'] ?? 0);
                $execution = (int)($row['execution'] ?? 0);
                $projectHidden = $project !== 0 && !isset($projectSet[$project]);
                $executionHidden = $execution !== 0 && !isset($sprintSet[$execution]);
                if (!$projectHidden && !$executionHidden) continue;
                $incompleteProducts[$product] = true;
                if ($project > 0 && isset($projectSet[$project])
                    && $this->projectCan($project, 'project', 'bug')) {
                    $incompleteProjects[$project] = true;
                }
                $status = (string)($row['status'] ?? '');
                if ((string)($row['assignedTo'] ?? '') === $account && $status !== 'closed') {
                    $unverifiedMine['assignedTo'] = true;
                }
                if ((string)($row['openedBy'] ?? '') === $account) {
                    $unverifiedMine['openedBy'] = true;
                }
            }
        }

        // 通知采集只使用 Bug 和构建事实，不依赖需求/任务权限；按需跳过关联诊断，
        // 避免采集身份缺少 story.view 时把所有产品判为不完整。
        $collect = !empty($this->collection);
        $storyIds = [];
        $taskIds = [];
        if (!$collect) {
            foreach ($entries as $entry) {
                if (!$entry['listVisible']) continue;
                if ($entry['story'] > 0) $storyIds[$entry['story']] = $entry['story'];
                if ($entry['task'] > 0) $taskIds[$entry['task']] = $entry['task'];
            }
        }
        $allowedStories = $collect ? [] : $this->qualityAccessibleStoryIds(
            array_values($storyIds), $products, $productSet
        );
        $allowedTasks = $collect ? [] : $this->qualityAccessibleTaskIds(
            array_values($taskIds), $projectSet, $sprints, $sprintSet
        );

        $list = [];
        $details = [];
        foreach ($entries as $entry) {
            $buildVerified = $entry['resolvedBuildId'] !== null
                && isset($buildMap[$entry['resolvedBuildId']])
                && $buildMap[$entry['resolvedBuildId']]['product'] === $entry['product'];
            if ($entry['resolvedBuildId'] !== null && !$buildVerified && !$entry['deleted']) {
                $incompleteProducts[$entry['product']] = true;
                $project = $entry['project'];
                if ($project > 0 && isset($projectSet[$project])
                    && $this->projectCan($project, 'project', 'bug')) {
                    $incompleteProjects[$project] = true;
                }
            }
            $buildName = '';
            if ($buildVerified) {
                $buildName = $buildMap[$entry['resolvedBuildId']]['name'];
            }

            if ($entry['listVisible']) {
                $storyVerified = $entry['story'] > 0 && isset($allowedStories[$entry['story']]);
                $taskVerified = $entry['task'] > 0 && isset($allowedTasks[$entry['task']]);
                $story = $storyVerified ? $entry['story'] : 0;
                $task = $taskVerified ? $entry['task'] : 0;
                $unverifiedStory = !$collect && $entry['story'] > 0 && !$storyVerified;
                $unverifiedTask = !$collect && $entry['task'] > 0 && !$taskVerified;
                if ($unverifiedStory || $unverifiedTask) {
                    $incompleteProducts[$entry['product']] = true;
                    $project = $entry['project'];
                    if ($project > 0 && isset($projectSet[$project])
                        && $this->projectCan($project, 'project', 'bug')) {
                        $incompleteProjects[$project] = true;
                    }
                }
                $listRow = [
                    'id' => $entry['id'],
                    'product' => $entry['product'],
                    'project' => $entry['project'],
                    'module' => $entry['module'],
                    'execution' => $entry['execution'],
                    'story' => $story,
                    'task' => $task,
                    'title' => $entry['title'],
                    'status' => $entry['status'],
                    'severity' => $entry['severity'],
                    'pri' => $entry['pri'],
                    'feedbackBy' => $entry['feedbackBy'],
                    'openedBy' => $entry['openedBy'],
                    'assignedTo' => $entry['assignedTo'],
                    'openedDate' => $entry['openedDate'],
                    'assignedDate' => $entry['assignedDate'],
                    'deadline' => $entry['deadline'],
                    'resolvedDate' => $entry['resolvedDate'],
                    'closedDate' => $entry['closedDate'],
                    'lastEditedDate' => $entry['lastEditedDate'],
                    'deleted' => false,
                    'resolvedBuild' => $buildName,
                ];
                if ($projectLabels) $listRow['projectStatus'] = $entry['projectStatus'];
                if ($unverifiedStory) $listRow['unverifiedStory'] = true;
                if ($unverifiedTask) $listRow['unverifiedTask'] = true;
                $list[] = $listRow;
            }

            if ($entry['detailVisible']) {
                if ($entry['resolvedBuild'] === '' || $entry['resolvedBuild'] === '0') {
                    $resolvedBuildValue = '';
                } elseif ($entry['resolvedBuildId'] !== null) {
                    $resolvedBuildValue = $buildVerified
                        ? ['id' => $entry['resolvedBuild'], 'title' => $buildName]
                        : '';
                } else {
                    $resolvedBuildValue = ['id' => $entry['resolvedBuild'], 'title' => ''];
                }
                $details[] = [
                    'id' => $entry['id'],
                    'product' => $entry['product'],
                    'project' => $entry['project'],
                    'title' => $entry['title'],
                    'module' => $entry['module'],
                    'status' => $entry['status'],
                    'resolution' => $entry['resolution'],
                    'resolvedBuild' => $resolvedBuildValue,
                    'feedbackBy' => $entry['feedbackBy'],
                    'resolvedBy' => $entry['resolvedBy'],
                    'closedBy' => $entry['closedBy'],
                    'openedDate' => $entry['openedDate'],
                    'lastEditedDate' => $entry['lastEditedDate'],
                    'deleted' => $entry['deleted'],
                ];
            }
        }

        ksort($incompleteProducts);
        ksort($incompleteProjects);
        $incomplete = [];
        foreach (array_keys($incompleteProducts) as $product) $incomplete[] = ['product' => (int)$product];
        $projectIncomplete = [];
        foreach (array_keys($incompleteProjects) as $project) $projectIncomplete[] = ['project' => (int)$project];
        return [
            'bugs' => $list,
            'details' => $details,
            'incomplete' => $incomplete,
            'projectIncomplete' => $projectIncomplete,
            'unverifiedMine' => $unverifiedMine,
        ];
    }

    /**
     * @return array{releases: array<int, array<string, mixed>>, details: array<int, array<string, mixed>>, incomplete: array<int, array{product: int}>}
     */
    private function releases(): array
    {
        $listAllowed = $this->can('release', 'browse');
        $detailAllowed = $this->can('release', 'view');
        if (!$listAllowed && !$detailAllowed) $this->fail(403, 'native_feature_denied');

        [$products, $productSet, $projects, $projectSet, $sprints, $sprintSet] = $this->qualityScopeSets();

        $sql = 'SELECT r.id, r.product, r.name, r.date, r.releasedDate, r.status, r.deleted, r.build, r.project'
            . ' FROM ' . TABLE_RELEASE . ' r'
            . ' WHERE r.product IN (' . $this->qualityInList($products) . ')';
        if (!$detailAllowed) $sql .= ' AND r.deleted = 0';
        $sql .= ' ORDER BY r.product ASC, r.date DESC, r.id DESC';

        $rows = $this->rows($sql, []);
        $selected = [];
        $referencedBuilds = [];
        $releaseProducts = [];
        $incompleteProducts = [];
        foreach ($rows as $row) {
            if (!is_array($row)) $this->fail(503, 'read_projection_invalid');
            $id = (int)($row['id'] ?? 0);
            $product = (int)($row['product'] ?? 0);
            if ($id <= 0) $this->fail(503, 'read_projection_invalid');
            if ($product <= 0 || !isset($productSet[$product])) continue;

            $releaseProjects = $this->qualityReleaseProjects($row['project'] ?? null);
            if ($releaseProjects === null) $this->fail(503, 'read_projection_invalid');
            $projectsVisible = true;
            foreach ($releaseProjects as $projectId) {
                if (!isset($projectSet[$projectId])) {
                    $projectsVisible = false;
                    break;
                }
            }
            $deleted = ((int)($row['deleted'] ?? 0)) !== 0;
            if (!$projectsVisible) {
                if (!$deleted) $incompleteProducts[$product] = true;
                continue;
            }

            $includeList = $listAllowed && !$deleted;
            $includeDetail = $detailAllowed;
            foreach ($releaseProjects as $projectId) {
                if (!$this->projectCan($projectId, 'release', 'browse')) $includeList = false;
                if (!$this->projectCan($projectId, 'release', 'view')) $includeDetail = false;
            }
            if (!$deleted && (($listAllowed && !$includeList) || ($detailAllowed && !$includeDetail))) {
                $incompleteProducts[$product] = true;
            }
            if (!$includeList && !$includeDetail) continue;

            $buildIds = $this->qualityBuildIds($row['build'] ?? '');
            if ($buildIds) $releaseProducts[$product] = $product;
            foreach ($buildIds as $buildId) $referencedBuilds[$buildId] = $buildId;
            $selected[] = [
                'id' => $id,
                'product' => $product,
                'name' => (string)($row['name'] ?? ''),
                'date' => $this->qualityDate($row['date'] ?? null),
                'releasedDate' => $this->qualityDate($row['releasedDate'] ?? null),
                'status' => (string)($row['status'] ?? ''),
                'deleted' => $deleted,
                'buildRaw' => trim((string)($row['build'] ?? ''), ','),
                'buildIds' => $buildIds,
                'includeList' => $includeList,
                'includeDetail' => $includeDetail,
            ];
        }

        $buildMap = $this->qualityBuildMap(
            array_values($referencedBuilds), array_values($releaseProducts),
            $projects, $sprints, $productSet, $projectSet, $sprintSet
        );

        $list = [];
        $details = [];
        foreach ($selected as $release) {
            $builds = [];
            $verifiedIds = [];
            foreach ($release['buildIds'] as $buildId) {
                if (!isset($buildMap[$buildId])) continue;
                if ($buildMap[$buildId]['product'] !== $release['product']) continue;
                $verifiedIds[$buildId] = true;
                $builds[] = ['id' => $buildId, 'name' => $buildMap[$buildId]['name']];
            }
            $sanitizedTokens = [];
            foreach (explode(',', $release['buildRaw']) as $token) {
                $token = trim($token);
                if ($token === '') continue;
                $numericId = $this->qualityBuildId($token);
                if ($numericId !== null && !isset($verifiedIds[$numericId])) continue;
                $sanitizedTokens[] = $token;
            }
            $sanitizedBuild = implode(',', $sanitizedTokens);
            if (!$release['deleted']) {
                foreach ($release['buildIds'] as $buildId) {
                    if (isset($verifiedIds[$buildId])) continue;
                    $incompleteProducts[$release['product']] = true;
                    break;
                }
            }
            $base = [
                'id' => $release['id'],
                'name' => $release['name'],
                'product' => $release['product'],
                'date' => $release['date'],
                'releasedDate' => $release['releasedDate'],
                'status' => $release['status'],
                'deleted' => $release['deleted'],
            ];
            if ($release['includeList']) {
                if ($builds) {
                    foreach ($builds as $build) {
                        $list[] = array_merge($base, [
                            'build' => ['id' => $build['id'], 'name' => $build['name']],
                            'builds' => $builds,
                        ]);
                    }
                } else {
                    $list[] = array_merge($base, [
                        'build' => $sanitizedBuild,
                        'builds' => [],
                    ]);
                }
            }
            if ($release['includeDetail']) {
                $details[] = array_merge($base, [
                    'build' => $sanitizedBuild,
                    'builds' => $builds,
                ]);
            }
        }
        ksort($incompleteProducts);
        $incomplete = [];
        foreach (array_keys($incompleteProducts) as $product) $incomplete[] = ['product' => (int)$product];
        return ['releases' => $list, 'details' => $details, 'incomplete' => $incomplete];
    }

    /**
     * @param int[] $ids
     * @param int[] $products
     * @param array<int, true> $productSet
     * @return array<int, true>
     */
    private function qualityAccessibleStoryIds(array $ids, array $products, array $productSet): array
    {
        if (!$ids || !$products) return [];
        $allowedTypes = [];
        foreach (['story', 'requirement', 'epic'] as $type) {
            if ($this->can($type, 'view')) $allowedTypes[$type] = true;
        }
        if (!$allowedTypes) return [];
        $sql = 'SELECT s.id, s.product, s.type, s.deleted, s.vision, p.shadow'
            . ' FROM ' . TABLE_STORY . ' s JOIN ' . TABLE_PRODUCT . ' p ON p.id = s.product'
            . ' WHERE s.id IN (' . $this->qualityInList($ids) . ')'
            . ' AND s.product IN (' . $this->qualityInList($products) . ')'
            . " AND s.deleted = '0' AND p.shadow = '0' AND FIND_IN_SET('rnd', s.vision)"
            . ' ORDER BY s.id ASC';
        $allowed = [];
        foreach ($this->rows($sql, []) as $row) {
            if (!is_array($row)) $this->fail(503, 'read_projection_invalid');
            $id = (int)($row['id'] ?? 0);
            if ($id <= 0) $this->fail(503, 'read_projection_invalid');
            $product = (int)($row['product'] ?? 0);
            if ($product <= 0 || !isset($productSet[$product])) continue;
            if (((int)($row['deleted'] ?? 0)) !== 0) continue;
            if (((int)($row['shadow'] ?? 0)) !== 0) continue;
            $vision = is_string($row['vision'] ?? null) ? (string)$row['vision'] : '';
            if (!in_array('rnd', explode(',', $vision), true)) continue;
            $type = (string)($row['type'] ?? '');
            if (!isset($allowedTypes[$type])) continue;
            $allowed[$id] = true;
        }
        return $allowed;
    }

    /**
     * @param int[] $ids
     * @param array<int, true> $projectSet
     * @param int[] $sprints
     * @param array<int, true> $sprintSet
     * @return array<int, true>
     */
    private function qualityAccessibleTaskIds(
        array $ids,
        array $projectSet,
        array $sprints,
        array $sprintSet
    ): array {
        if (!$ids || !$sprints || !$this->can('task', 'view')) return [];
        $products = $this->qualityPositiveIds($this->scope('products'));
        $productSet = array_fill_keys($products, true);
        $productList = $this->qualityInList($products);
        // 与 tasks.php 一致：任务可见性同时受可见产品（需求产品或模块根产品）、
        // 可见执行、项目归属及 task.view 约束，禁止借 Bug 跨产品透出任务编号。
        $sql = 'SELECT t.id, t.project, t.execution, t.module, t.story, e.project owner, t.deleted, t.isTpl, t.vision,'
            . ' s.product, s.vision storyVision, m.root moduleProduct'
            . ' FROM ' . TABLE_TASK . ' t JOIN ' . TABLE_PROJECT . ' e ON e.id = t.execution'
            . ' LEFT JOIN ' . TABLE_STORY . ' s ON s.id = t.story'
            . ' LEFT JOIN ' . TABLE_MODULE . " m ON m.id = t.module AND m.type = 'story' AND m.deleted = '0'"
            . ' WHERE t.id IN (' . $this->qualityInList($ids) . ')'
            . ' AND t.execution IN (' . $this->qualityInList($sprints) . ')'
            . " AND t.deleted = '0' AND t.isTpl = '0' AND t.vision = 'rnd'"
            . ' AND ((t.story > 0 AND s.product IN (' . $productList . ") AND FIND_IN_SET('rnd', s.vision))"
            . ' OR (t.story <= 0 AND (m.root IS NULL OR m.root = 0 OR m.root IN (' . $productList . '))))'
            . ' ORDER BY t.id ASC';
        $allowed = [];
        foreach ($this->rows($sql, []) as $row) {
            if (!is_array($row)) $this->fail(503, 'read_projection_invalid');
            $id = (int)($row['id'] ?? 0);
            if ($id <= 0) $this->fail(503, 'read_projection_invalid');
            $project = (int)($row['project'] ?? 0);
            if ($project <= 0 || !isset($projectSet[$project])) continue;
            $execution = (int)($row['execution'] ?? 0);
            if ($execution <= 0 || !isset($sprintSet[$execution])) continue;
            if (((int)($row['deleted'] ?? 0)) !== 0) continue;
            if (((int)($row['isTpl'] ?? 0)) !== 0) continue;
            if ((string)($row['vision'] ?? '') !== 'rnd') continue;
            if ($project !== (int)($row['owner'] ?? 0)) continue;
            if (!empty($this->collection) && !$this->projectCan($project, 'execution', 'task')) continue;
            if (!$this->projectCan($project, 'task', 'view')) continue;
            $story = (int)($row['story'] ?? 0);
            if ($story > 0) {
                $taskProduct = (int)($row['product'] ?? 0);
                if (!isset($productSet[$taskProduct])) continue;
                if (!in_array('rnd', explode(',', (string)($row['storyVision'] ?? '')), true)) continue;
            } else {
                $moduleProduct = (int)($row['moduleProduct'] ?? 0);
                if ($moduleProduct > 0 && !isset($productSet[$moduleProduct])) continue;
            }
            $allowed[$id] = true;
        }
        return $allowed;
    }

    // api/v1/entries/projectbugs.php 与 bugTao::appendDelayedDays，按禅道本地日期判断。
    private function projectBugStatus(array $row): string
    {
        $status = (string)$row['status'];
        $deadline = $this->qualityDate($row['deadline'] ?? null);
        $resolved = $this->qualityDate($row['resolvedDate'] ?? null);
        $date = $resolved ?? ($status === 'active' ? date('Y-m-d') : null);
        if ($deadline && $date && $date > $deadline) return 'delay';
        if (($row['resolution'] ?? '') === 'postponed') return 'postponed';
        if ($status === 'active' && !empty($row['confirmed'])) return 'confirmed';
        return $status;
    }

    /**
     * @return array{0: int[], 1: array<int, true>, 2: int[], 3: array<int, true>, 4: int[], 5: array<int, true>}
     */
    private function qualityScopeSets(): array
    {
        $products = $this->qualityPositiveIds($this->scope('products'));
        $projects = $this->qualityPositiveIds($this->scope('projects'));
        $sprints = $this->qualityPositiveIds($this->scope('sprints'));
        return [$products, array_fill_keys($products, true), $projects, array_fill_keys($projects, true),
            $sprints, array_fill_keys($sprints, true)];
    }

    /**
     * @param int[] $ids
     * @param int[] $products
     * @param int[] $projects
     * @param int[] $sprints
     * @param array<int, true> $productSet
     * @param array<int, true> $projectSet
     * @param array<int, true> $sprintSet
     * @return array<int, array{product: int, name: string}>
     */
    private function qualityBuildMap(
        array $ids,
        array $products,
        array $projects,
        array $sprints,
        array $productSet,
        array $projectSet,
        array $sprintSet
    ): array {
        if (!$ids || !$products) return [];
        $sql = 'SELECT b.id, b.product, b.project, b.execution, b.name, b.deleted'
            . ' FROM ' . TABLE_BUILD . ' b'
            . ' WHERE b.id IN (' . $this->qualityInList($ids) . ')'
            . ' AND b.deleted = 0'
            . ' AND b.product IN (' . $this->qualityInList($products) . ')'
            . ' AND (b.project = 0 OR b.project IN (' . $this->qualityInList($projects) . '))'
            . ' AND (b.execution = 0 OR b.execution IN (' . $this->qualityInList($sprints) . '))'
            . ' ORDER BY b.id ASC';
        $result = [];
        foreach ($this->rows($sql, []) as $build) {
            if (!is_array($build)) $this->fail(503, 'read_projection_invalid');
            $id = (int)($build['id'] ?? 0);
            if ($id <= 0) $this->fail(503, 'read_projection_invalid');
            $product = (int)($build['product'] ?? 0);
            $project = (int)($build['project'] ?? 0);
            $execution = (int)($build['execution'] ?? 0);
            if ($product <= 0 || !isset($productSet[$product])) continue;
            if (((int)($build['deleted'] ?? 0)) !== 0) continue;
            if ($project !== 0 && !isset($projectSet[$project])) continue;
            if ($execution !== 0 && !isset($sprintSet[$execution])) continue;
            if (isset($result[$id])) $this->fail(503, 'read_projection_invalid');
            $name = $build['name'] ?? '';
            if (is_array($name) || is_object($name)) $this->fail(503, 'read_projection_invalid');
            $result[$id] = ['product' => $product, 'name' => trim((string)$name)];
        }
        return $result;
    }

    private function qualityBuildId(string $raw): ?int
    {
        $text = trim($raw);
        if ($text === '' || !ctype_digit($text)) return null;
        $id = (int)$text;
        return ($id > 0 && $id <= 4294967295) ? $id : null;
    }

    /**
     * @param mixed $raw
     * @return int[]|null null means an invalid project list
     */
    private function qualityReleaseProjects($raw): ?array
    {
        if ($raw === null) return [];
        if (is_int($raw)) {
            if ($raw === 0) return [];
            return ($raw > 0 && $raw <= 4294967295) ? [$raw] : null;
        }
        if (!is_string($raw)) return null;
        $ids = [];
        foreach (explode(',', $raw) as $token) {
            $token = trim($token);
            if ($token === '') continue;
            if (!ctype_digit($token)) return null;
            $id = (int)$token;
            if ($id === 0) continue;
            if ($id > 4294967295) return null;
            $ids[$id] = $id;
        }
        return array_values($ids);
    }

    /**
     * @param mixed $value
     * @return int[]
     */
    private function qualityPositiveIds($value): array
    {
        if (!is_array($value)) $this->fail(503, 'invalid_scope');
        $clean = [];
        foreach ($value as $item) {
            if (is_int($item) || (is_string($item) && preg_match('/\A[1-9][0-9]*\z/', $item))) {
                $id = (int)$item;
                if ($id > 0) $clean[$id] = $id;
            }
        }
        return array_values($clean);
    }

    /**
     * @param int[] $ids
     */
    private function qualityInList(array $ids): string
    {
        $list = $this->ids(array_values($ids));
        if (!is_string($list) || !preg_match('/\A(?:0|[1-9][0-9]*(?:,[1-9][0-9]*)*)\z/', $list)) {
            $this->fail(503, 'invalid_scope_ids');
        }
        return $list;
    }

    /**
     * @param mixed $raw
     * @return int[]
     */
    private function qualityBuildIds($raw): array
    {
        $ids = [];
        foreach (explode(',', (string)$raw) as $token) {
            $token = trim($token);
            if ($token !== '' && ctype_digit($token)) {
                $id = (int)$token;
                if ($id > 0 && $id <= 4294967295) $ids[$id] = $id;
            }
        }
        return array_values($ids);
    }

    /**
     * @param mixed $value
     */
    private function qualityAccount($value): ?string
    {
        $account = trim((string)$value);
        return $account === '' ? null : $account;
    }

    /**
     * @param mixed $value
     */
    private function qualityDate($value): ?string
    {
        if ($value === null) return null;
        $text = trim((string)$value);
        if ($text === '' || $text === '0' || str_starts_with($text, '0000-00-00')) return null;
        if (!preg_match('/\A([0-9]{4}-[0-9]{2}-[0-9]{2})(?:[ T].*)?\z/', $text, $matches)) {
            $this->fail(503, 'invalid_date');
        }
        return $matches[1];
    }

    /**
     * @param mixed $value
     */
    private function qualityDateTime($value, bool $personal): ?string
    {
        if ($value === null) return null;
        $text = trim((string)$value);
        if ($text === '' || $text === '0' || str_starts_with($text, '0000-00-00')) return null;
        try {
            if ($personal) return $text;
            $zone = $this->qualityTimezone();
            $date = new DateTimeImmutable($text, $zone);
            return $date->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');
        } catch (Throwable) {
            $this->fail(503, 'invalid_datetime');
        }
    }

    private function qualityTimezone(): DateTimeZone
    {
        $zone = null;
        if (isset($this->app) && is_object($this->app)
            && isset($this->app->config) && is_object($this->app->config)
            && isset($this->app->config->timezone) && is_string($this->app->config->timezone)
            && $this->app->config->timezone !== '') {
            $zone = $this->app->config->timezone;
        }
        if ($zone === null) $zone = date_default_timezone_get();
        try {
            return new DateTimeZone($zone);
        } catch (Throwable) {
            $this->fail(503, 'invalid_timezone');
        }
    }
}
