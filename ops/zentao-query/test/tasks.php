<?php
if (!defined('TABLE_USER')) define('TABLE_USER', 'zt_user');
if (!defined('TABLE_BUG')) define('TABLE_BUG', 'zt_bug');
if (!defined('TABLE_BUILD')) define('TABLE_BUILD', 'zt_build');
if (!defined('TABLE_RELEASE')) define('TABLE_RELEASE', 'zt_release');
if (!defined('TABLE_PRODUCT')) define('TABLE_PRODUCT', 'zt_product');
if (!defined('TABLE_PROJECT')) define('TABLE_PROJECT', 'zt_project');
if (!defined('TABLE_PROJECTPRODUCT')) define('TABLE_PROJECTPRODUCT', 'zt_projectproduct');
if (!defined('TABLE_PROJECTSTORY')) define('TABLE_PROJECTSTORY', 'zt_projectstory');
if (!defined('TABLE_STORY')) define('TABLE_STORY', 'zt_story');
if (!defined('TABLE_STORYREVIEW')) define('TABLE_STORYREVIEW', 'zt_storyreview');
if (!defined('TABLE_TASK')) define('TABLE_TASK', 'zt_task');
if (!defined('TABLE_TASKTEAM')) define('TABLE_TASKTEAM', 'zt_taskteam');
if (!defined('TABLE_MODULE')) define('TABLE_MODULE', 'zt_module');
if (!defined('TABLE_ACTION')) define('TABLE_ACTION', 'zt_action');
if (!defined('TABLE_HISTORY')) define('TABLE_HISTORY', 'zt_history');
if (!defined('TABLE_RELATION')) define('TABLE_RELATION', 'zt_relation');

if (!trait_exists('BztQueryTasks')) require __DIR__ . '/../extension/custom/bztquery/tasks.php';
if (!trait_exists('BztQueryStories')) require __DIR__ . '/../extension/custom/bztquery/stories.php';
if (!trait_exists('BztQueryQuality')) require __DIR__ . '/../extension/custom/bztquery/quality.php';

final class TasksReadFailure extends RuntimeException
{
    public function __construct(public int $status, public string $reason)
    {
        parent::__construct($reason);
    }
}

final class TasksHarness
{
    use BztQueryTasks, BztQueryStories, BztQueryQuality;

    public object $app;
    public string $account = 'reader';
    /** @var string[] */
    public array $executedSql = [];
    /** @var array<int, array{0:int,1:array}> */
    public array $queries = [];
    /** @var array<int, array{int, string}> */
    public array $failed = [];
    public array $deniedProjects = [];
    private array $scopes;
    private array $perms;
    private $responder;

    public function __construct(array $scopes, array $perms, callable $responder)
    {
        $this->app = (object) ['config' => (object) ['timezone' => 'UTC']];
        $this->scopes = $scopes;
        $this->perms = $perms;
        $this->responder = $responder;
    }

    public function scope(string $kind): array
    {
        return $this->scopes[$kind] ?? [];
    }

    public function ids(array $ids): string
    {
        $clean = [];
        foreach ($ids as $id) {
            if (is_int($id) && $id > 0) $clean[$id] = $id;
        }
        return $clean ? implode(',', array_values($clean)) : '0';
    }

    public function rows(string $sql, array $params = []): array
    {
        $this->executedSql[] = $sql;
        $this->queries[] = [$sql, $params];
        return ($this->responder)($sql, $params);
    }

    public function can(string $module, string $method): bool
    {
        return !empty($this->perms[$module . '.' . $method]);
    }

    public function projectCan(int $project, string $module, string $method): bool
    {
        return $this->can($module, $method) && empty($this->deniedProjects[$module . '.' . $method][$project]);
    }

    public function fail(int $status, string $genericReason): never
    {
        $this->failed[] = [$status, $genericReason];
        throw new TasksReadFailure($status, $genericReason);
    }

    public function readMine(): array
    {
        return $this->mine();
    }

    public function usersFor(array $rows, string $projection): array
    {
        $this->addV1Accounts($rows, $projection);
        return $rows;
    }

    public function readFamily(): array { return $this->taskList(true); }

    public function readTaskList(): array
    {
        return $this->taskList();
    }

    public function readTaskDetails(): array
    {
        return $this->taskDetails();
    }
}

$GLOBALS['tasks_test_count'] = 0;
$GLOBALS['tasks_failed_count'] = 0;

function tasksTest(string $name, callable $run): void
{
    $GLOBALS['tasks_test_count']++;
    try {
        $run();
        echo "ok {$GLOBALS['tasks_test_count']} - $name\n";
    } catch (Throwable $error) {
        $GLOBALS['tasks_failed_count']++;
        echo "not ok {$GLOBALS['tasks_test_count']} - $name\n";
        echo '  ' . str_replace("\n", "\n  ", $error->getMessage()) . "\n";
    }
}

function tasksSame($expected, $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(
            ($message !== '' ? $message . "\n" : '')
            . 'expected: ' . var_export($expected, true) . "\n"
            . 'actual:   ' . var_export($actual, true)
        );
    }
}

function tasksTrue(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function tasksTaskRow(array $overrides = []): array
{
    return array_merge([
        'id' => 10,
        'project' => 21,
        'execution' => 31,
        'module' => 0,
        'story' => 0,
        'parent' => 0,
        'isParent' => 0,
        'name' => 'Synthetic task',
        'type' => 'devel',
        'mode' => '',
        'status' => 'doing',
        'pri' => 3,
        'assignedTo' => 'other',
        'openedBy' => 'other',
        'finishedBy' => '',
        'closedReason' => '',
        'estStarted' => '2026-12-01',
        'deadline' => '2030-01-01',
        'estimate' => 2,
        'consumed' => 0,
        'left' => 2,
        'openedDate' => '2026-12-01 09:00:00',
        'assignedDate' => '2026-12-01 09:00:00',
        'realStarted' => '0000-00-00 00:00:00',
        'finishedDate' => '0000-00-00 00:00:00',
        'closedDate' => '0000-00-00 00:00:00',
        'lastEditedDate' => '2026-12-02 09:00:00',
        'deleted' => 0,
        'owner' => 21,
        'executionStatus' => 'doing',
        'projectStatus' => 'doing',
        'product' => 11,
        'storyType' => '',
        'storyTitle' => '',
        'storyDeleted' => 0,
        'storyVision' => '',
        'moduleProduct' => 0,
    ], $overrides);
}

function tasksBugRow(array $overrides = []): array
{
    return array_merge([
        'id' => 101,
        'product' => 11,
        'project' => 21,
        'module' => 0,
        'execution' => 31,
        'story' => 0,
        'task' => 0,
        'title' => 'Synthetic bug',
        'status' => 'active',
        'severity' => 2,
        'pri' => 1,
        'feedbackBy' => '',
        'openedBy' => 'other',
        'assignedTo' => 'other',
        'openedDate' => '2026-11-23 09:24:28',
        'assignedDate' => '2026-11-24 10:00:00',
        'deadline' => '2030-01-01',
        'resolvedBy' => '',
        'resolution' => '',
        'resolvedBuild' => '',
        'resolvedBuildName' => '',
        'resolvedDate' => null,
        'closedBy' => '',
        'closedDate' => null,
        'lastEditedDate' => '2026-11-27 13:00:00',
        'deleted' => 0,
    ], $overrides);
}

function tasksStoryRow(array $overrides = []): array
{
    return array_merge([
        'id' => 41,
        'type' => 'story',
        'version' => 1,
        'product' => 11,
        'branch' => 0,
        'title' => 'Synthetic story',
        'status' => 'active',
        'module' => 0,
        'parent' => 0,
        'isParent' => 0,
        'plan' => '',
        'category' => 'feature',
        'source' => '',
        'feedbackBy' => '',
        'pri' => 3,
        'stage' => 'wait',
        'assignedTo' => 'other',
        'openedBy' => 'other',
        'closedBy' => '',
        'lastEditedBy' => '',
        'reviewedBy' => '',
        'changedBy' => '',
        'openedDate' => '2026-11-01 09:00:00',
        'assignedDate' => '2026-11-01 09:00:00',
        'closedDate' => '0000-00-00 00:00:00',
        'lastEditedDate' => '2026-11-02 09:00:00',
        'reviewedDate' => null,
        'closedReason' => '',
        'keywords' => '',
        'deleted' => '0',
        'fromStory' => 0,
        'linkStories' => '',
        'linkRequirements' => '',
        'estimate' => 1,
    ], $overrides);
}

function tasksResponder(array $tables): callable
{
    return static function (string $sql, array $params) use ($tables): array {
        if (str_starts_with($sql, 'SELECT account FROM ' . TABLE_USER)) return $tables['users'] ?? [];
        if (str_contains($sql, 'SELECT task,account,estimate')) return $tables['members'] ?? [];
        if (str_contains($sql, 'SELECT task,status,storyVersion FROM ' . TABLE_TASKTEAM)) return $tables['team'] ?? [];
        if (str_contains($sql, 'SELECT DISTINCT r.story FROM ' . TABLE_STORYREVIEW)) return $tables['reviews'] ?? [];
        if (str_contains($sql, 'SELECT b.status, b.assignedTo, b.openedBy FROM ')) return $tables['bugProbe'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_BUILD)) return $tables['builds'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_BUG)) {
            if (str_contains($sql, 'b.title')) return $tables['bugs'] ?? [];
            if (str_contains($sql, 'b.product, b.project, b.execution, b.status')) return $tables['qualityProbe'] ?? [];
            throw new RuntimeException('Unexpected bug SQL: ' . $sql);
        }
        if (str_contains($sql, 'SELECT s.id, s.product, s.type, s.deleted, s.vision, p.shadow')) {
            return $tables['qualityStories'] ?? [];
        }
        if (str_contains($sql, 'FROM ' . TABLE_STORY)) {
            if (str_contains($sql, 'p.shadow <>')) return $tables['storyProbe'] ?? [];
            if (str_contains($sql, 's.id,s.type,s.version,s.product')) return $tables['stories'] ?? [];
            throw new RuntimeException('Unexpected story SQL: ' . $sql);
        }
        if (str_contains($sql, 'FROM ' . TABLE_TASK . ' t JOIN ' . TABLE_PROJECT)) {
            if (str_contains($sql, 't.id IN (')) return $tables['parentTasks'] ?? [];
            return $tables['tasks'] ?? [];
        }
        if (str_contains($sql, 'SELECT id,execution,story,`desc` FROM ' . TABLE_TASK)) {
            return $tables['taskDetails'] ?? [];
        }
        if (str_contains($sql, 'SELECT task,account,estimate,consumed,`left`,status,`order` FROM ' . TABLE_TASKTEAM)) {
            return $tables['taskTeam'] ?? [];
        }
        if (str_contains($sql, 'FROM ' . TABLE_HISTORY . ' h JOIN ' . TABLE_ACTION)) {
            return $tables['history'] ?? [];
        }
        if (str_contains($sql, 'FROM ' . TABLE_ACTION)) return $tables['actions'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_PROJECTSTORY)) return $tables['projectStories'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_RELATION)) return $tables['relations'] ?? [];
        throw new RuntimeException('Unexpected SQL: ' . $sql);
    };
}

function tasksAssertSafeSql(TasksHarness $harness, int $maximumQueries = 12): void
{
    tasksTrue(count($harness->executedSql) > 0, 'expected at least one SQL query');
    tasksTrue(count($harness->executedSql) <= $maximumQueries, 'expected at most ' . $maximumQueries . ' batched SQL queries');
    foreach ($harness->executedSql as $sql) {
        tasksTrue(!str_contains($sql, ';'), 'SQL must not contain semicolons');
        tasksTrue(!preg_match('/\bLIMIT\s+\d+\s*$/i', $sql), 'SQL must not carry an outer LIMIT');
        tasksTrue(!str_contains($sql, 'reader'), 'SQL must not embed the account');
        tasksTrue(!str_contains($sql, 'malicious'), 'SQL must not embed external text');
    }
}

function tasksIncompleteKeys(array $result): array
{
    return array_map(static fn(array $item): string => (string)($item['key'] ?? ''), $result['incomplete']);
}

function tasksTaskIds(array $rows): array
{
    return array_map(static fn(array $row): int => (int)$row['id'], $rows);
}

tasksTest('family batch returns visible team steps without requiring task action history', function (): void {
    $h = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true],
        tasksResponder(['tasks' => [tasksTaskRow(['id'=>90]), tasksTaskRow(['id'=>91])],
            'members' => [['task'=>90, 'account'=>'reader', 'status'=>'doing']]])
    );
    $result = $h->readFamily();
    tasksSame([['account'=>'reader','status'=>'doing']], $result['tasks'][0]['team'] ?? null);
    tasksSame([], $result['tasks'][1]['team']);
    tasksSame(3, count($h->executedSql)); // tasks, v1 account lookup, team members
    tasksTrue(!str_contains(implode(' ', $h->executedSql), 'zt_action'), 'no historical actions in the family query');
});

tasksTest('taskList keeps independent tasks and multi-product visibility, masks hidden parent with a gap, and preserves task.view independent of execution.task', function (): void {
    $tasks = [
        tasksTaskRow(['id' => 75, 'execution' => 33, 'parent' => 999, 'name' => 'Orphan parent task']),
        tasksTaskRow(['id' => 74, 'execution' => 32, 'story' => 42, 'product' => 99, 'storyType' => 'story', 'storyTitle' => 'SECRET-STORY', 'storyVision' => 'rnd']),
        tasksTaskRow(['id' => 73, 'story' => 41, 'product' => 11, 'storyType' => 'story', 'storyTitle' => 'Visible story', 'storyVision' => 'rnd']),
        tasksTaskRow(['id' => 72, 'execution' => 32, 'story' => 0, 'module' => 6, 'product' => 0, 'moduleProduct' => 99, 'name' => 'SECRET-MODULE']),
        tasksTaskRow(['id' => 71, 'story' => 0, 'module' => 5, 'product' => 0, 'moduleProduct' => 12]),
        tasksTaskRow(['id' => 70, 'story' => 0, 'module' => 0, 'product' => 0, 'moduleProduct' => 0]),
    ];
    $harness = new TasksHarness(
        ['products' => [11, 12], 'projects' => [21], 'sprints' => [31, 32]],
        ['task.view' => true, 'story.view' => true],
        tasksResponder(['tasks' => $tasks])
    );
    $result = $harness->readTaskList();
    tasksSame([75, 73, 71, 70], tasksTaskIds($result['tasks']));
    $byId = [];
    foreach ($result['tasks'] as $task) $byId[(int)$task['id']] = $task;
    tasksSame(12, $byId[71]['product']);
    tasksSame(11, $byId[73]['product']);
    tasksSame(0, $byId[75]['parent']);
    tasksSame(true, $byId[75]['unverifiedParent']);
    tasksSame(false, isset($byId[70]['unverifiedParent']));
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['SECRET-MODULE', 'SECRET-STORY', '999'] as $leak) {
        tasksTrue(!str_contains($encoded, $leak), 'must not leak ' . $leak);
    }
    $incompleteExecutions = array_map(static fn(array $row): int => (int)$row['execution'], $result['incomplete']);
    tasksSame([32, 33], array_values(array_unique($incompleteExecutions)));
    tasksAssertSafeSql($harness, 2);
    tasksSame(gmdate('Y-m-d\TH:i:s\Z', strtotime($byId[70]['openedDate'])), $byId[70]['utc']['openedDate'] ?? '');
    tasksTrue(str_contains($harness->executedSql[0], 't.`desc`'), 'preserve task stage evidence in lists');
    tasksSame(2, count($harness->executedSql)); // tasks and a single account lookup
});

tasksTest('taskList does not mark tasks incomplete solely for missing execution.task, while task.view stays required for list and details', function (): void {
    $tasks = [tasksTaskRow(['id' => 80, 'assignedTo' => 'reader'])];
    $harness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true],
        tasksResponder(['tasks' => $tasks])
    );
    $harness->deniedProjects['execution.task'][21] = true;
    $result = $harness->readTaskList();
    tasksSame([80], tasksTaskIds($result['tasks']));
    tasksSame([], $result['incomplete']);

    $denied = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['execution.task' => true],
        tasksResponder(['tasks' => $tasks])
    );
    foreach (['readTaskList', 'readTaskDetails'] as $method) {
        try {
            $denied->$method();
            throw new RuntimeException('expected failure');
        } catch (TasksReadFailure $failure) {
            tasksSame(403, $failure->status);
            tasksSame('task_denied', $failure->reason);
        }
    }
    tasksSame([], $denied->executedSql);
});

tasksTest('taskDetails only exposes verified visible base tasks and keeps independent tasks and multi-product scope', function (): void {
    $tasks = [
        tasksTaskRow(['id' => 90, 'story' => 0, 'module' => 5, 'moduleProduct' => 12]),
        tasksTaskRow(['id' => 91, 'story' => 0, 'module' => 6, 'moduleProduct' => 99]),
        tasksTaskRow(['id' => 92, 'story' => 41, 'product' => 11, 'storyType' => 'story', 'storyVision' => 'rnd']),
    ];
    $harness = new TasksHarness(
        ['products' => [11, 12], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'story.view' => true],
        tasksResponder([
            'tasks' => $tasks,
            'taskDetails' => [
                ['id' => 90, 'execution' => 31, 'story' => 0, 'desc' => 'independent'],
                ['id' => 92, 'execution' => 31, 'story' => 41, 'desc' => 'linked'],
            ],
            'taskTeam' => [],
            'actions' => [],
            'history' => [],
        ])
    );
    $result = $harness->readTaskDetails();
    tasksSame([90, 92], array_map(static fn(array $row): int => (int)$row['id'], $result['details']));
    $detailSql = '';
    foreach ($harness->executedSql as $sql) {
        if (str_contains($sql, 'SELECT id,execution,story,`desc` FROM ' . TABLE_TASK)) $detailSql = $sql;
    }
    tasksTrue($detailSql !== '', 'detail query must run');
    tasksTrue(str_contains($detailSql, 'WHERE id IN (90,92)'), 'detail query only uses visible task ids');
    tasksTrue(!str_contains($detailSql, '91'), 'hidden task id must not be queried');
    foreach ($harness->executedSql as $sql) {
        if (str_contains($sql, 'SELECT task,account,estimate,consumed,`left`,status,`order` FROM ' . TABLE_TASKTEAM)) {
            tasksTrue(str_contains($sql, 'WHERE task IN (90,92)'), 'team query only uses visible task ids');
        }
        if (str_contains($sql, 'FROM ' . TABLE_ACTION . ' WHERE objectType IN')) {
            tasksTrue(str_contains($sql, 'objectID IN (90,92)'), 'actions query only uses visible task ids');
        }
    }
    tasksAssertSafeSql($harness, 6);
});

tasksTest('mine preserves visible nonpersonal parent, masks hidden parent, and reports key-only gaps', function (): void {
    $tasks = [
        tasksTaskRow(['id' => 103, 'parent' => 0, 'assignedTo' => 'reader', 'openedBy' => 'other']),
        tasksTaskRow(['id' => 102, 'parent' => 99, 'assignedTo' => 'reader', 'openedBy' => 'other']),
        tasksTaskRow(['id' => 101, 'parent' => 20, 'assignedTo' => 'reader', 'openedBy' => 'other']),
    ];
    $parentTasks = [tasksTaskRow(['id' => 20, 'parent' => 0, 'assignedTo' => 'other', 'openedBy' => 'other'])];
    $harness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true],
        tasksResponder([
            'tasks' => $tasks,
            'parentTasks' => $parentTasks,
            'team' => [],
            'reviews' => [],
            'stories' => [],
            'storyProbe' => [],
            'bugs' => [],
            'qualityProbe' => [],
            'bugProbe' => [],
        ])
    );
    $result = $harness->readMine();
    tasksSame([103, 102, 101], tasksTaskIds($result['task_assignedTo']));
    $byId = [];
    foreach ($result['task_assignedTo'] as $task) $byId[(int)$task['id']] = $task;
    tasksSame(20, $byId[101]['parent']);
    tasksSame(false, isset($byId[101]['unverifiedParent']));
    tasksSame(0, $byId[102]['parent']);
    tasksSame(true, $byId[102]['unverifiedParent']);
    tasksSame(['task_assignedTo'], tasksIncompleteKeys($result));
    tasksSame([['incomplete' => true]], $result['unverifiedTasks']);
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    tasksTrue(!str_contains($encoded, '99'), 'hidden parent id must not leak');
    $encodedIncomplete = json_encode($result['incomplete'], JSON_THROW_ON_ERROR);
    tasksTrue(!preg_match('/[0-9]/', $encodedIncomplete), 'incomplete must not carry ids or counts');
    tasksAssertSafeSql($harness, 12);
});

tasksTest('mine covers all business mode_browseType keys with key-only incomplete entries and no restricted data', function (): void {
    $tasks = [
        tasksTaskRow(['id' => 110, 'project' => 21, 'owner' => 21, 'story' => 0]),
        tasksTaskRow(['id' => 111, 'project' => 21, 'owner' => 99, 'execution' => 31, 'assignedTo' => 'reader', 'openedBy' => 'reader']),
    ];
    $storyProbe = [
        ['type' => 'story', 'assignedTo' => 'reader', 'openedBy' => 'reader', 'reviewedBy' => 'reader', 'reviewing' => '1'],
        ['type' => 'requirement', 'assignedTo' => 'reader', 'openedBy' => 'other', 'reviewedBy' => '', 'reviewing' => '1'],
        ['type' => 'epic', 'assignedTo' => 'reader', 'openedBy' => 'other', 'reviewedBy' => '', 'reviewing' => '1'],
    ];
    $bugProbe = [
        ['status' => 'active', 'assignedTo' => 'reader', 'openedBy' => 'reader'],
    ];
    $harness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true, 'bug.browse' => true, 'story.view' => true, 'requirement.view' => true, 'epic.view' => true],
        tasksResponder([
            'tasks' => $tasks,
            'parentTasks' => [],
            'team' => [],
            'reviews' => [],
            'stories' => [],
            'storyProbe' => $storyProbe,
            'bugs' => [],
            'qualityProbe' => [],
            'bugProbe' => $bugProbe,
        ])
    );
    $result = $harness->readMine();
    tasksSame([
        'task_assignedTo', 'task_openedBy', 'task_finishedBy',
        'story_assignedTo', 'story_reviewBy', 'story_openedBy', 'story_reviewedBy',
        'requirement_assignedTo', 'requirement_reviewBy',
        'epic_assignedTo', 'epic_reviewBy',
        'bug_assignedTo', 'bug_openedBy',
    ], tasksIncompleteKeys($result));
    foreach ($result['incomplete'] as $item) {
        tasksSame(['key'], array_keys($item));
    }
    $encoded = json_encode($result['incomplete'], JSON_THROW_ON_ERROR);
    tasksTrue(!preg_match('/[0-9]/', $encoded), 'incomplete must not carry ids or counts');
    tasksSame([['incomplete' => true]], $result['unverifiedTasks']);
    tasksSame(null, $result['unverifiedTasks'][0]['id'] ?? null);
    tasksTrue(!str_contains(json_encode($result, JSON_THROW_ON_ERROR), 'Synthetic'), 'no restricted titles exposed');
    tasksAssertSafeSql($harness, 12);
});

tasksTest('mine aligns review and ownership checks and probes hidden or shadow stories without exposing them', function (): void {
    $stories = [
        tasksStoryRow(['id' => 50, 'type' => 'story', 'assignedTo' => 'reader', 'openedBy' => 'reader', 'reviewedBy' => 'other']),
        tasksStoryRow(['id' => 51, 'type' => 'requirement', 'assignedTo' => 'other']),
        tasksStoryRow(['id' => 52, 'type' => 'epic', 'assignedTo' => 'other']),
    ];
    $reviews = [
        ['story' => 50],
        ['story' => 51],
        ['story' => 52],
    ];
    $harness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true, 'story.view' => true, 'requirement.view' => true, 'epic.view' => true],
        tasksResponder([
            'tasks' => [],
            'team' => [],
            'reviews' => $reviews,
            'stories' => $stories,
            'storyProbe' => [],
        ])
    );
    $result = $harness->readMine();
    tasksSame([50], tasksTaskIds($result['story_assignedTo']));
    tasksSame([50], tasksTaskIds($result['story_reviewBy']));
    tasksSame([50], tasksTaskIds($result['story_openedBy']));
    tasksSame([], $result['story_reviewedBy']);
    tasksSame([], tasksTaskIds($result['requirement_assignedTo']));
    tasksSame([51], tasksTaskIds($result['requirement_reviewBy']));
    tasksSame([], $result['incomplete']);

    $probeHarness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true, 'story.view' => true, 'requirement.view' => true, 'epic.view' => true],
        tasksResponder([
            'tasks' => [],
            'team' => [],
            'reviews' => [],
            'stories' => [],
            'storyProbe' => [
                ['type' => 'story', 'assignedTo' => 'reader', 'openedBy' => 'other', 'reviewedBy' => '', 'reviewing' => '0'],
                ['type' => 'story', 'assignedTo' => 'other', 'openedBy' => 'other', 'reviewedBy' => 'reader', 'reviewing' => '0'],
                ['type' => 'requirement', 'assignedTo' => 'other', 'openedBy' => 'other', 'reviewedBy' => '', 'reviewing' => '1'],
            ],
        ])
    );
    $probeResult = $probeHarness->readMine();
    tasksSame(['story_assignedTo', 'story_reviewedBy', 'requirement_reviewBy'], tasksIncompleteKeys($probeResult));
    $probeSql = '';
    foreach ($probeHarness->queries as [$sql, $params]) {
        if (str_contains($sql, 'p.shadow <>')) {
            $probeSql = $sql;
            tasksTrue(count($params) === 5, 'story probe uses bound account placeholders');
        }
    }
    tasksTrue(str_contains($probeSql, 'FIND_IN_SET(?, s.reviewedBy)'), 'reviewedBy must match a complete account in CSV');
    tasksTrue($probeSql !== '', 'story probe must run');
    tasksTrue(!str_contains($probeSql, 's.title'), 'story probe must not select titles');
    tasksTrue(!str_contains($probeSql, 'reader'), 'story probe must not embed account');

    $relationHarness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true, 'story.view' => true],
        tasksResponder([
            'tasks' => [],
            'team' => [],
            'reviews' => [['story' => 60]],
            'stories' => [tasksStoryRow([
                'id' => 60, 'type' => 'story', 'parent' => 999,
                'assignedTo' => 'reader', 'openedBy' => 'reader', 'reviewedBy' => 'reader',
            ])],
            'storyProbe' => [],
        ])
    );
    $relationResult = $relationHarness->readMine();
    tasksSame(true, $relationResult['story_assignedTo'][0]['unverifiedRelations']);
    tasksSame([], $relationResult['story_assignedTo'][0]['parent']);
    tasksSame(['story_assignedTo', 'story_reviewBy', 'story_openedBy', 'story_reviewedBy'], tasksIncompleteKeys($relationResult));
    $relationEncoded = json_encode($relationResult, JSON_THROW_ON_ERROR);
    tasksTrue(!str_contains($relationEncoded, '999'), 'hidden story parent must not leak');
});

tasksTest('mine personal bugs are sorted by id desc and consume quality unverifiedMine warnings', function (): void {
    $bugs = [
        tasksBugRow(['id' => 101, 'product' => 11, 'assignedTo' => 'reader', 'openedBy' => 'reader', 'status' => 'active']),
        tasksBugRow(['id' => 108, 'product' => 11, 'assignedTo' => 'reader', 'openedBy' => 'other', 'status' => 'closed']),
        tasksBugRow(['id' => 109, 'product' => 12, 'assignedTo' => 'other', 'openedBy' => 'reader', 'status' => 'resolved']),
        tasksBugRow(['id' => 110, 'product' => 11, 'assignedTo' => 'reader', 'openedBy' => 'other', 'status' => 'active']),
    ];
    $qualityProbe = [
        ['id' => 201, 'product' => 11, 'project' => 88, 'execution' => 0, 'status' => 'active', 'assignedTo' => 'reader', 'openedBy' => 'reader', 'deleted' => 0],
    ];
    $harness = new TasksHarness(
        ['products' => [11, 12], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'my.contribute' => true],
        tasksResponder([
            'tasks' => [],
            'team' => [],
            'reviews' => [],
            'stories' => [],
            'storyProbe' => [],
            'bugs' => $bugs,
            'qualityProbe' => $qualityProbe,
            'bugProbe' => [],
        ])
    );
    $result = $harness->readMine();
    tasksSame([110, 101], tasksTaskIds($result['bug_assignedTo']));
    tasksSame('2026-11-23 09:24:28', $result['bug_assignedTo'][0]['openedDate']);
    tasksSame([109, 101], tasksTaskIds($result['bug_openedBy']));
    tasksSame(2, $result['counts'][0]['bug']);
    tasksSame(['bug_assignedTo', 'bug_openedBy'], tasksIncompleteKeys($result));
    $encoded = json_encode($result['incomplete'], JSON_THROW_ON_ERROR);
    tasksTrue(!preg_match('/[0-9]/', $encoded), 'bug incomplete must not carry ids or counts');
});

tasksTest('mine invisible-product bug probe marks keys without titles, ids or counts and respects contribute', function (): void {
    $harness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [77]],
        ['bug.browse' => true],
        tasksResponder([
            'tasks' => [],
            'team' => [],
            'reviews' => [],
            'stories' => [],
            'storyProbe' => [],
            'bugs' => [],
            'qualityProbe' => [],
            'bugProbe' => [
                ['status' => 'active', 'assignedTo' => 'reader', 'openedBy' => 'reader'],
                ['status' => 'active', 'assignedTo' => 'other', 'openedBy' => 'reader'],
            ],
        ])
    );
    $result = $harness->readMine();
    tasksSame(null, $result['bug_openedBy']);
    tasksSame(['bug_assignedTo'], tasksIncompleteKeys($result));
    $probeSql = '';
    foreach ($harness->queries as [$sql, $params]) {
        if (str_contains($sql, 'SELECT b.status, b.assignedTo, b.openedBy FROM ')) {
            $probeSql = $sql;
            tasksSame(['reader', 'reader'], $params);
        }
    }
    tasksTrue($probeSql !== '', 'bug probe must run');
    tasksTrue(!str_contains($probeSql, 'title'), 'bug probe must not select titles');
    tasksTrue(!str_contains($probeSql, 'b.id'), 'bug probe must not expose ids');
    tasksAssertSafeSql($harness, 12);
});

tasksTest('mine returns null for ungranted feature keys and only marks granted keys incomplete', function (): void {
    $harness = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['my.work' => true],
        tasksResponder([])
    );
    $result = $harness->readMine();
    foreach ([
        'task_assignedTo', 'task_openedBy', 'task_finishedBy',
        'story_assignedTo', 'story_reviewBy', 'story_openedBy', 'story_reviewedBy',
        'requirement_assignedTo', 'requirement_reviewBy', 'epic_assignedTo', 'epic_reviewBy',
        'bug_assignedTo', 'bug_openedBy',
    ] as $key) {
        tasksSame(null, $result[$key], $key . ' must be null without permission');
    }
    tasksSame([], $result['unverifiedTasks']);
    tasksSame([], $result['incomplete']);
    tasksSame([], $harness->executedSql);
});

tasksTest('mine uses a fixed number of batched queries independent of row counts', function (): void {
    $one = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true, 'bug.browse' => true, 'story.view' => true],
        tasksResponder([
            'tasks' => [tasksTaskRow(['id' => 1, 'parent' => 900, 'assignedTo' => 'reader'])],
            'team' => [],
            'reviews' => [],
            'stories' => [tasksStoryRow(['id' => 41, 'assignedTo' => 'reader'])],
            'storyProbe' => [['type' => 'story', 'assignedTo' => 'reader', 'openedBy' => 'other', 'reviewedBy' => '', 'reviewing' => '0']],
            'bugs' => [tasksBugRow(['id' => 101, 'assignedTo' => 'reader', 'status' => 'active'])],
            'qualityProbe' => [],
            'bugProbe' => [['status' => 'active', 'assignedTo' => 'reader', 'openedBy' => 'other']],
        ])
    );
    $many = new TasksHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true, 'my.contribute' => true, 'bug.browse' => true, 'story.view' => true],
        tasksResponder([
            'tasks' => array_map(static fn(int $i): array => tasksTaskRow(['id' => $i, 'parent' => 900 + $i, 'assignedTo' => 'reader']), range(1, 8)),
            'team' => array_map(static fn(int $i): array => ['task' => $i, 'status' => 'wait'], range(1, 8)),
            'reviews' => [['story' => 41]],
            'stories' => array_map(static fn(int $i): array => tasksStoryRow(['id' => 40 + $i, 'assignedTo' => 'reader']), range(1, 8)),
            'storyProbe' => array_map(static fn(int $i): array => ['type' => $i % 3 === 0 ? 'epic' : ($i % 3 === 1 ? 'story' : 'requirement'), 'assignedTo' => 'reader', 'openedBy' => 'other', 'reviewedBy' => '', 'reviewing' => '1'], range(1, 5)),
            'bugs' => array_map(static fn(int $i): array => tasksBugRow(['id' => 100 + $i, 'assignedTo' => 'reader', 'status' => 'active']), range(1, 8)),
            'qualityProbe' => [],
            'bugProbe' => array_map(static fn(int $i): array => ['status' => 'active', 'assignedTo' => 'reader', 'openedBy' => 'other'], range(1, 5)),
        ])
    );
    $one->readMine();
    $many->readMine();
    tasksSame(count($one->executedSql), count($many->executedSql));
    $parentQueries = array_values(array_filter($many->executedSql, static fn(string $sql): bool => str_contains($sql, 't.id IN (901,902,903,904,905,906,907,908)')));
    tasksSame(1, count($parentQueries), 'all missing parents must be checked in one batched query');
    tasksTrue(count($one->executedSql) <= 10, 'expected bounded batched query count');
    tasksAssertSafeSql($many, 10);
});

tasksTest('an independent task remains visible after its module product is deleted, without assigning a product', function (): void {
    $tasks = [tasksTaskRow(['id' => 70,'story' => 0,'module' => 6,'product' => null,
        'moduleProduct' => 99, 'moduleProductDeleted' => 1]),
        tasksTaskRow(['id' => 71,'story' => 0,'module' => 7,'product' => null,
        'moduleProduct' => 98,'moduleProductDeleted' => 0])];
    $h = new TasksHarness(['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['task.view' => true], tasksResponder(['tasks' => $tasks]));
    $r = $h->readTaskList();
    tasksSame([70], tasksTaskIds($r['tasks']));
    tasksSame(null, $r['tasks'][0]['product']);
    tasksSame(0, $r['tasks'][0]['module']);
    tasksSame(false, isset($r['tasks'][0]['moduleProductDeleted']));
    tasksSame([['execution'=>31]], $r['incomplete']);
});

tasksTest('v1 uses one native account lookup and keeps v2 input intact', function (): void {
    $h = new TasksHarness(['products'=>[11],'projects'=>[21],'sprints'=>[31]], ['task.view'=>true],
        tasksResponder(['tasks'=>[
            tasksTaskRow(['id'=>13,'assignedTo'=>'closed','openedBy'=>',dev,','finishedBy'=>'dev,po']),
            tasksTaskRow(['id'=>12,'assignedTo'=>'dev','openedBy'=>'po','finishedBy'=>'po']),
        ], 'users'=>[['account'=>'dev'],['account'=>'po']]]));
    $data = $h->readTaskList()['tasks'];
    tasksSame('closed', $data[0]['assignedTo']);
    tasksSame(['openedBy'=>'dev','assignedTo'=>null,'finishedBy'=>null], $data[0]['v1Accounts'] ?? []);
    tasksSame('dev', $data[1]['assignedTo']);
    tasksSame(2, count($h->queries));
    tasksSame(['dev','closed','dev,po','po'], $h->queries[1][1]);
});

tasksTest('v1 product issue accounts and embedded task assignments use only their own fields', function (): void {
    $h = new TasksHarness([], [], tasksResponder(['users' => [['account'=>'dev']]]));
    $row = ['openedBy'=>'dev','assignedTo'=>'closed','resolvedBy'=>',dev','closedBy'=>'dev,dev'];
    tasksSame(array_replace($row,['assignedTo'=>null]), $h->usersFor([$row], 'bug')[0]);
    tasksSame(array_replace($row,['resolvedBy'=>'dev','closedBy'=>null]), $h->usersFor([$row], 'bugDetail')[0]);
    tasksSame($row + ['v1Accounts'=>['assignedTo'=>null]], $h->usersFor([$row], 'storyTask')[0]);
});

tasksTest('native changed status, active multi assignee and zero-date semantics are distinct from raw filters', function (): void {
    $base = ['story'=>7,'storyStatus'=>'active','storyVersion'=>1,'latestStoryVersion'=>2,
        'storyVision'=>'rnd','storyType'=>'story','mode'=>'multi','status'=>'wait'];
    $tasks = [
        tasksTaskRow(['id'=>100, 'name'=>'A &amp;amp; B', 'realStarted'=>'1970-01-01 08:00:00']+$base),
        tasksTaskRow(['id'=>101]+$base),
        tasksTaskRow(['id'=>102,'status'=>'closed']+$base),
        tasksTaskRow(['id'=>103,'mode'=>'','status'=>'done']+$base),
        tasksTaskRow(['id'=>104,'status'=>'cancel']+$base),
        tasksTaskRow(['id'=>105,'storyStatus'=>'draft']+$base),
        tasksTaskRow(['id'=>106,'mode'=>'linear']+$base),
    ];
    $h = new TasksHarness(['products'=>[11], 'projects'=>[21], 'sprints'=>[31]], ['task.view'=>true,'story.view'=>true],
        tasksResponder(['tasks'=>$tasks,'users'=>[['account'=>'other']], 'team'=>[
            ['task'=>100,'storyVersion'=>2,'status'=>'wait'],
            ['task'=>101,'storyVersion'=>1,'status'=>'done'],
            ['task'=>106,'storyVersion'=>2,'status'=>'doing']
        ]]));
    $rows=array_column($h->readTaskList()['tasks'], null, 'id');
    tasksSame('reader', $rows[100]['executionAssignedTo']);
    tasksSame('other', $rows[100]['assignedTo']);
    tasksSame('wait',$rows[100]['status']);
    tasksSame(null,$rows[100]['realStarted']);
    tasksSame('A &amp; B',$rows[100]['name']);
    tasksSame('A & B',$rows[100]['executionName']);
    tasksTrue(array_key_exists('executionAssignedTo',$rows[101]) && $rows[101]['executionAssignedTo'] === null, 'member finished');
    tasksSame('changed',$rows[101]['status']);
    tasksSame('wait',$rows[101]['filterStatus']);
    tasksSame('closed',$rows[102]['status']);
    tasksSame('changed',$rows[103]['status']);
    tasksSame('done',$rows[103]['filterStatus']);
    tasksSame('cancel',$rows[104]['status']);
    tasksSame('wait',$rows[105]['status']);
    tasksSame('wait',$rows[106]['status']);
    foreach ([102,103,104,106] as $id) tasksTrue(!array_key_exists('executionAssignedTo',$rows[$id]), 'no assignment override');
    foreach ($rows as $row) foreach (['storyStatus','storyVersion','latestStoryVersion'] as $field)
        tasksTrue(!array_key_exists($field,$row),'proof not public');
    tasksAssertSafeSql($h,3);
});

if ($GLOBALS['tasks_failed_count'] > 0) {
    echo "FAILED {$GLOBALS['tasks_failed_count']} of {$GLOBALS['tasks_test_count']} tests\n";
    exit(1);
}
echo "PASS {$GLOBALS['tasks_test_count']} tests\n";
exit(0);
