<?php
if (!defined('TABLE_STORY')) define('TABLE_STORY', 'zt_story');
if (!defined('TABLE_STORYSPEC')) define('TABLE_STORYSPEC', 'zt_storyspec');
if (!defined('TABLE_STORYREVIEW')) define('TABLE_STORYREVIEW', 'zt_storyreview');
if (!defined('TABLE_RELATION')) define('TABLE_RELATION', 'zt_relation');
if (!defined('TABLE_PRODUCT')) define('TABLE_PRODUCT', 'zt_product');
if (!defined('TABLE_PROJECT')) define('TABLE_PROJECT', 'zt_project');
if (!defined('TABLE_PROJECTPRODUCT')) define('TABLE_PROJECTPRODUCT', 'zt_projectproduct');
if (!defined('TABLE_PROJECTSTORY')) define('TABLE_PROJECTSTORY', 'zt_projectstory');
if (!defined('TABLE_TASK')) define('TABLE_TASK', 'zt_task');
if (!defined('TABLE_BUG')) define('TABLE_BUG', 'zt_bug');
if (!defined('TABLE_MODULE')) define('TABLE_MODULE', 'zt_module');
if (!defined('TABLE_ACTION')) define('TABLE_ACTION', 'zt_action');
if (!defined('TABLE_HISTORY')) define('TABLE_HISTORY', 'zt_history');
if (!defined('TABLE_USER')) define('TABLE_USER', 'zt_user');

if (!trait_exists('BztQueryStories')) require __DIR__ . '/../extension/custom/bztquery/stories.php';

final class StoryReadFailure extends RuntimeException
{
    public function __construct(public int $status, public string $reason)
    {
        parent::__construct($reason);
    }
}

final class StoryHarness
{
    use BztQueryStories;

    public array $scopes;
    public array $perms;
    public array $deniedProjects = [];
    public array $executedSql = [];
    public array $executedParams = [];
    public array $failed = [];
    private $responder;

    public function __construct(array $scopes, array $perms, callable $responder)
    {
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
        $this->executedParams[] = $params;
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

    public function modules(string $products): array
    {
        return [];
    }

    public function fail(int $status, string $genericReason): never
    {
        $this->failed[] = [$status, $genericReason];
        throw new StoryReadFailure($status, $genericReason);
    }

    public function readStories(): array
    {
        return $this->storyRows();
    }

    public function readDetails(int $product = 0, bool $evidenceOnly = false): array
    {
        return $this->details($product, $evidenceOnly);
    }

    public function readStoryList(): array
    {
        return $this->stories();
    }
}

$GLOBALS['story_test_count'] = 0;
$GLOBALS['story_failed_count'] = 0;

function storyTest(string $name, callable $run): void
{
    $GLOBALS['story_test_count']++;
    try {
        $run();
        echo "ok {$GLOBALS['story_test_count']} - $name\n";
    } catch (Throwable $error) {
        $GLOBALS['story_failed_count']++;
        echo "not ok {$GLOBALS['story_test_count']} - $name\n";
        echo '  ' . str_replace("\n", "\n  ", $error->getMessage()) . "\n";
    }
}

function storySame($expected, $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(
            ($message !== '' ? $message . "\n" : '')
            . 'expected: ' . var_export($expected, true) . "\n"
            . 'actual:   ' . var_export($actual, true)
        );
    }
}

function storyTrue(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function storyResponder(array $tables): callable
{
    return static function (string $sql, array $params) use ($tables): array {
        if (str_contains($sql, 'FROM ' . TABLE_USER)) return $tables['users'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_STORYREVIEW)) return $tables['reviews'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_RELATION)) return $tables['links'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_PROJECTSTORY)) return $tables['projectStories'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_TASK)) return $tables['tasks'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_BUG)) return $tables['bugs'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_ACTION)) return $tables['actions'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_HISTORY)) return $tables['history'] ?? [];
        if (str_contains($sql, TABLE_STORYSPEC)) return $tables['detailStories'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_STORY)) {
            if (str_contains($sql, 'CASE WHEN s.product IN')) {
                return $tables['relations'] ?? [];
            }
            return $tables['stories'] ?? [];
        }
        throw new RuntimeException('Unexpected SQL: ' . $sql);
    };
}

function storyListRow(array $overrides = []): array
{
    return array_merge([
        'id' => 101,
        'type' => 'story',
        'version' => 1,
        'product' => 11,
        'branch' => 0,
        'title' => 'Synthetic story',
        'status' => 'active',
        'module' => 0,
        'parent' => 0,
        'isParent' => 0,
        'plan' => 0,
        'category' => '',
        'source' => '',
        'feedbackBy' => '',
        'pri' => 1,
        'stage' => 'wait',
        'assignedTo' => 'dev',
        'openedBy' => 'po',
        'closedBy' => '',
        'lastEditedBy' => 'dev',
        'reviewedBy' => '',
        'changedBy' => '',
        'openedDate' => '2026-12-01 10:00:00',
        'assignedDate' => '',
        'closedDate' => '',
        'lastEditedDate' => '',
        'reviewedDate' => '',
        'closedReason' => '',
        'keywords' => '',
        'deleted' => 0,
        'fromStory' => 0,
        'linkStories' => '',
        'linkRequirements' => '',
        'estimate' => 0,
        'path' => ',101,',
    ], $overrides);
}

function storyDetailRow(array $overrides = []): array
{
    return array_merge([
        'id' => 201,
        'type' => 'story',
        'product' => 11,
        'module' => 0,
        'version' => 1,
        'twins' => '',
        'parent' => 0,
        'status' => 'active',
        'title' => 'Synthetic detail story',
        'specId' => 1,
        'spec' => '',
        'verify' => '',
        'path' => ',201,',
    ], $overrides);
}

function storyRelationRow(array $overrides = []): array
{
    return array_merge([
        'id' => 201,
        'product' => 11,
        'type' => 'story',
        'status' => 'active',
        'title' => 'Synthetic relation story',
        'parent' => 0,
        'path' => ',201,',
        'deleted' => 0,
        'vision' => 'rnd',
        'shadow' => 0,
    ], $overrides);
}

function storyLinkRow(array $overrides = []): array
{
    return array_merge([
        'owner' => 201,
        'ownerType' => 'story',
        'targetID' => 301,
        'targetType' => 'story',
        'id' => 301,
        'product' => 11,
        'title' => 'Linked story',
        'status' => 'active',
        'type' => 'story',
        'vision' => 'rnd',
        'deleted' => 0,
        'shadow' => 0,
    ], $overrides);
}

function storyPerms(array $overrides = []): array
{
    return array_merge([
        'product.browse' => true,
        'story.view' => true,
        'requirement.view' => true,
        'epic.view' => true,
        'task.view' => true,
        'bug.view' => true,
        'execution.view' => true,
    ], $overrides);
}

storyTest('storyRows presents path ancestors for every row and masks hidden ancestors', function (): void {
    $rows = [
        storyListRow(['id' => 10, 'path' => ',10,', 'parent' => 0]),
        storyListRow(['id' => 20, 'path' => ',10,20,', 'parent' => 10]),
        storyListRow(['id' => 30, 'path' => ',10,20,30,', 'parent' => 20]),
        storyListRow(['id' => 40, 'path' => ',10,987654,40,', 'parent' => 987654]),
        storyListRow(['id' => 50, 'path' => ',999999,50,', 'parent' => 999999]),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder(['stories' => $rows])
    );
    $result = $harness->readStories();
    $byId = [];
    foreach ($result as $row) $byId[$row['id']] = $row;
    storySame([10, 20, 30, 40, 50], array_column($result, 'id'));
    storySame([], $byId[10]['parent']);
    storySame([10], $byId[20]['parent']);
    storySame([10, 20], $byId[30]['parent']);
    storySame([10], $byId[40]['parent']);
    storySame([], $byId[50]['parent']);
    storyTrue(!array_key_exists('unverifiedRelations', $byId[30]), 'visible ancestor chain is complete');
    storyTrue(($byId[40]['unverifiedRelations'] ?? false) === true, 'hidden ancestor must be marked');
    storyTrue(($byId[50]['unverifiedRelations'] ?? false) === true, 'all hidden ancestors must be marked');
    foreach ($result as $row) {
        storyTrue(is_array($row['parent']), 'parent must always be an array');
        storyTrue(!array_key_exists('path', $row), 'raw path must not be returned');
    }
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    storyTrue(!str_contains($encoded, '987654'), 'hidden ancestor id 987654 leaked');
    storyTrue(!str_contains($encoded, '999999'), 'hidden ancestor id 999999 leaked');
    storyTrue(str_contains($harness->executedSql[0], 's.path'), 'story query must select path');
    storyTrue(str_contains($harness->executedSql[0], 's.product IN (11)'), 'product scope preserved');
    storyTrue(str_contains($harness->executedSql[0], "p.shadow='0'"), 'shadow product filter preserved');
    storyTrue(str_contains($harness->executedSql[0], "s.deleted='0'"), 'deleted filter preserved');
});

storyTest('storyRows still masks hidden relations lists', function (): void {
    $rows = [
        storyListRow(['id' => 101, 'path' => ',101,', 'fromStory' => 987650, 'linkStories' => '101,987651', 'linkRequirements' => '987652']),
        storyListRow(['id' => 102, 'path' => ',101,102,', 'parent' => 101, 'linkStories' => '101', 'linkRequirements' => '']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder(['stories' => $rows])
    );
    $result = $harness->readStories();
    $byId = [];
    foreach ($result as $row) $byId[$row['id']] = $row;
    storySame(0, $byId[101]['fromStory']);
    storySame('101', $byId[101]['linkStories']);
    storySame('', $byId[101]['linkRequirements']);
    storyTrue(($byId[101]['unverifiedRelations'] ?? false) === true, 'hidden relation must be marked');
    storySame([101], $byId[102]['parent']);
    storySame('101', $byId[102]['linkStories']);
    storyTrue(!isset($byId[102]['unverifiedRelations']), 'visible relations are verified');
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['987650', '987651', '987652'] as $hidden) {
        storyTrue(!str_contains($encoded, $hidden), 'hidden relation leaked ' . $hidden);
    }
});

storyTest('details returns scalar parent override and masks hidden parent or ancestor', function (): void {
    $main = [
        storyDetailRow(['id' => 201, 'product' => 11, 'parent' => 987654, 'path' => ',150,987654,201,']),
        storyDetailRow(['id' => 202, 'product' => 11, 'parent' => 201, 'path' => ',150,201,202,']),
        storyDetailRow(['id' => 203, 'product' => 11, 'parent' => 150, 'path' => ',150,203,']),
    ];
    $relations = [
        storyRelationRow(['id' => 150, 'product' => 11, 'path' => ',150,']),
        storyRelationRow(['id' => 201, 'product' => 11, 'path' => ',150,201,']),
        storyRelationRow(['id' => 202, 'product' => 11, 'path' => ',150,201,202,']),
        storyRelationRow(['id' => 203, 'product' => 11, 'path' => ',150,203,']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder(['detailStories' => $main, 'relations' => $relations])
    );
    $result = $harness->readDetails(11);
    $byId = [];
    foreach ($result['details'] as $row) $byId[$row['id']] = $row;
    storySame(0, $byId[201]['parent'], 'hidden direct parent must be masked');
    storyTrue(($byId[201]['unverifiedRelations'] ?? false) === true, 'hidden parent or ancestor must be marked');
    storySame(201, $byId[202]['parent']);
    storyTrue(!isset($byId[202]['unverifiedRelations']), 'visible ancestor chain is verified');
    storySame(150, $byId[203]['parent']);
    foreach ($result['details'] as $row) {
        storyTrue(!is_array($row['parent']), 'details parent must be scalar');
    }
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    storyTrue(!str_contains($encoded, '987654'), 'hidden parent id leaked');
});

storyTest('details children include visible other-product descendants and hide hidden children', function (): void {
    $main = [
        storyDetailRow(['id' => 210, 'product' => 11, 'parent' => 0, 'path' => ',210,']),
        storyDetailRow(['id' => 220, 'product' => 11, 'parent' => 0, 'path' => ',220,']),
    ];
    $relations = [
        storyRelationRow(['id' => 210, 'product' => 11, 'title' => 'Parent 210', 'path' => ',210,']),
        storyRelationRow(['id' => 220, 'product' => 11, 'title' => 'Parent 220', 'path' => ',220,']),
        storyRelationRow([
            'id' => 301, 'product' => 12, 'title' => 'Cross product child',
            'parent' => 210, 'path' => ',210,301,',
        ]),
        storyRelationRow([
            'id' => 303, 'product' => 12, 'title' => 'Cross product grandchild',
            'parent' => 301, 'path' => ',210,301,303,',
        ]),
        storyRelationRow([
            'id' => 987301, 'product' => 99, 'title' => 'SECRET-HIDDEN-PRODUCT',
            'parent' => 210, 'path' => ',210,987301,',
        ]),
        storyRelationRow([
            'id' => 987302, 'product' => 11, 'title' => 'SECRET-DELETED', 'deleted' => 1,
            'parent' => 210, 'path' => ',210,987302,',
        ]),
        storyRelationRow([
            'id' => 987303, 'product' => 12, 'type' => 'epic', 'title' => 'SECRET-TYPE',
            'parent' => 210, 'path' => ',210,987303,',
        ]),
        storyRelationRow([
            'id' => 987304, 'product' => 11, 'title' => 'SECRET-SHADOW', 'shadow' => 1,
            'parent' => 210, 'path' => ',210,987304,',
        ]),
        storyRelationRow([
            'id' => 987305, 'product' => 99, 'title' => 'SECRET-NO-PATH',
            'parent' => 210, 'path' => '',
        ]),
        storyRelationRow([
            'id' => 302, 'product' => 12, 'title' => 'Visible child 302',
            'parent' => 220, 'path' => ',220,302,',
        ]),
    ];
    $perms = storyPerms(['epic.view' => false]);
    $harness = new StoryHarness(
        ['products' => [11, 12]],
        $perms,
        storyResponder(['detailStories' => $main, 'relations' => $relations])
    );
    $result = $harness->readDetails(11);
    $byId = [];
    foreach ($result['details'] as $row) $byId[$row['id']] = $row;
    foreach ($harness->executedSql as $sql) {
        storyTrue(substr_count($sql, 's.path LIKE') <= 1, 'must not expand a LIKE predicate per story');
    }
    storySame([303, 301], array_column($byId[210]['children'], 'id'));
    storySame('Cross product child', $byId[210]['children'][1]['title']);
    storyTrue(($byId[210]['unverifiedRelations'] ?? false) === true, 'hidden children must be marked');
    storySame([302], array_column($byId[220]['children'], 'id'));
    storyTrue(!isset($byId[220]['unverifiedRelations']), 'visible child only is verified');
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['SECRET-HIDDEN-PRODUCT', 'SECRET-DELETED', 'SECRET-TYPE', 'SECRET-SHADOW', 'SECRET-NO-PATH', '987301', '987302', '987303', '987304', '987305'] as $leak) {
        storyTrue(!str_contains($encoded, $leak), 'hidden child leaked ' . $leak);
    }
});

storyTest('storyWork verifies project, product and branch authorization and surfaces hidden links', function (): void {
    $main = [
        storyDetailRow(['id' => 201, 'product' => 11, 'path' => ',201,']),
        storyDetailRow(['id' => 202, 'product' => 11, 'path' => ',202,']),
        storyDetailRow(['id' => 203, 'product' => 11, 'path' => ',203,']),
        storyDetailRow(['id' => 204, 'product' => 11, 'path' => ',204,']),
    ];
    $refs = [
        ['story' => 201, 'id' => 401, 'name' => 'Sprint A', 'type' => 'sprint', 'project' => 701,
            'status' => 'doing', 'deleted' => 0, 'verified' => 1],
        ['story' => 202, 'id' => 402, 'name' => 'SECRET-HIDDEN-SPRINT', 'type' => 'sprint', 'project' => 701,
            'status' => 'doing', 'deleted' => 0, 'verified' => 1],
        ['story' => 203, 'id' => 403, 'name' => 'SECRET-DENIED-PROJECT', 'type' => 'sprint', 'project' => 702,
            'status' => 'doing', 'deleted' => 0, 'verified' => 1],
        ['story' => 204, 'id' => 404, 'name' => 'SECRET-BRANCH-MISMATCH', 'type' => 'sprint', 'project' => 701,
            'status' => 'doing', 'deleted' => 0, 'verified' => 0],
    ];
    $harness = new StoryHarness(
        ['products' => [11], 'projects' => [701, 702], 'sprints' => [401, 403, 404]],
        storyPerms(),
        storyResponder(['detailStories' => $main, 'projectStories' => $refs])
    );
    $harness->deniedProjects['execution.view'][702] = true;
    $result = $harness->readDetails(11);
    $byId = [];
    foreach ($result['details'] as $row) $byId[$row['id']] = $row;
    storySame([
        ['id' => 401, 'name' => 'Sprint A', 'type' => 'sprint', 'project' => 701, 'status' => 'doing'],
    ], $byId[201]['executions']);
    storyTrue(!isset($byId[201]['unverifiedExecutions']), 'verified execution has no gap');
    foreach ([202, 203, 204] as $id) {
        storySame([], $byId[$id]['executions']);
        storyTrue(($byId[$id]['unverifiedExecutions'] ?? false) === true, 'hidden execution link must be marked for ' . $id);
    }
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['SECRET-HIDDEN-SPRINT', 'SECRET-DENIED-PROJECT', 'SECRET-BRANCH-MISMATCH'] as $leak) {
        storyTrue(!str_contains($encoded, $leak), 'hidden execution leaked ' . $leak);
    }
    $refSql = '';
    foreach ($harness->executedSql as $sql) {
        if (str_contains($sql, 'FROM ' . TABLE_PROJECTSTORY)) $refSql = $sql;
    }
    storyTrue($refSql !== '', 'projectstory query expected');
    storyTrue(str_contains($refSql, 'ps.product=s.product'), 'projectstory product must match story product');
    storyTrue(str_contains($refSql, 'ps.branch=s.branch'), 'story branch must match the project-story row');
    storyTrue(str_contains($refSql, 'pp.branch=s.branch'), 'story branch must match the binding');
    storyTrue(!str_contains($refSql, 'OR ps.branch=0') && !str_contains($refSql, 'OR pp.branch=0')
        && !str_contains($refSql, 'OR s.branch=0'), 'branch zero cannot prove a different branch');
    storyTrue(str_contains($refSql, 'pp.product=s.product'), 'project product binding must match story product');
});

storyTest('storyWork keeps deleted execution handling and flags active tasks on deleted iteration', function (): void {
    $main = [
        storyDetailRow(['id' => 201, 'product' => 11, 'path' => ',201,']),
        storyDetailRow(['id' => 202, 'product' => 11, 'path' => ',202,']),
    ];
    $refs = [
        ['story' => 201, 'id' => 402, 'name' => 'Deleted idle sprint', 'type' => 'sprint', 'project' => 702,
            'status' => 'closed', 'deleted' => 1, 'verified' => 1],
        ['story' => 202, 'id' => 403, 'name' => 'Deleted busy sprint', 'type' => 'sprint', 'project' => 703,
            'status' => 'closed', 'deleted' => 1, 'verified' => 1],
    ];
    $tasks = [
        ['id' => 901, 'story' => 202, 'execution' => 403, 'project' => 703, 'name' => 'SECRET-TASK',
            'type' => 'dev', 'status' => 'doing', 'assignedTo' => 'dev', 'owner' => 703,
            'deleted' => 0, 'executionDeleted' => 1],
    ];
    $harness = new StoryHarness(
        ['products' => [11], 'projects' => [702, 703], 'sprints' => [402, 403]],
        storyPerms(),
        storyResponder(['detailStories' => $main, 'projectStories' => $refs, 'tasks' => $tasks])
    );
    $result = $harness->readDetails(11);
    $byId = [];
    foreach ($result['details'] as $row) $byId[$row['id']] = $row;
    storySame([], $byId[201]['executions']);
    storyTrue(!isset($byId[201]['unverifiedExecutions']), 'deleted iteration without active tasks stays ignored');
    storySame([], $byId[202]['executions']);
    storyTrue(($byId[202]['unverifiedExecutions'] ?? false) === true, 'active task on deleted iteration must surface a gap');
    storySame([], $byId[202]['tasks']);
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    storyTrue(!str_contains($encoded, 'SECRET-TASK'), 'hidden task leaked');
});

storyTest('storyRelations verifies target visibility, deletion, object type and missing lookup', function (): void {
    $ids = [201, 202, 203, 204, 205, 206, 207, 208, 209];
    $main = [];
    foreach ($ids as $id) $main[] = storyDetailRow(['id' => $id, 'product' => 11, 'path' => ",$id,"]);
    $links = [
        storyLinkRow(['owner' => 201, 'targetID' => 301, 'id' => 301, 'product' => 11,
            'title' => 'Visible story', 'type' => 'story']),
        storyLinkRow(['owner' => 201, 'targetID' => 302, 'id' => 302, 'product' => 12,
            'targetType' => 'requirement', 'type' => 'requirement', 'title' => 'Cross product requirement']),
        storyLinkRow(['owner' => 201, 'targetID' => 303, 'id' => 303, 'product' => 12,
            'targetType' => 'epic', 'type' => 'epic', 'title' => 'Visible epic']),
        storyLinkRow(['owner' => 202, 'targetID' => 310, 'id' => 310, 'product' => 11, 'shadow' => 1,
            'title' => 'SECRET-SHADOW-TITLE', 'status' => 'secretstatus']),
        storyLinkRow(['owner' => 203, 'targetID' => 987650, 'id' => null, 'product' => null,
            'title' => null, 'status' => null, 'type' => null, 'vision' => null, 'deleted' => null, 'shadow' => null]),
        storyLinkRow(['owner' => 204, 'targetID' => 311, 'id' => 311, 'product' => 11, 'deleted' => 1,
            'title' => 'SECRET-DELETED', 'status' => 'secretdeleted']),
        storyLinkRow(['owner' => 205, 'targetID' => 312, 'id' => 312, 'product' => 11, 'targetType' => 'task',
            'title' => 'SECRET-OTHER', 'status' => 'secretother']),
        storyLinkRow(['owner' => 206, 'targetID' => 313, 'id' => 313, 'product' => 11, 'targetType' => 'story',
            'type' => 'requirement', 'title' => 'Mismatched type requirement']),
        storyLinkRow(['owner' => 207, 'targetID' => 314, 'id' => 314, 'product' => 99, 'targetType' => 'requirement',
            'type' => 'requirement', 'title' => 'SECRET-HIDDEN-PRODUCT']),
        storyLinkRow(['owner' => 208, 'targetID' => 315, 'id' => 315, 'product' => 11, 'vision' => 'lite',
            'title' => 'SECRET-VISION', 'status' => 'secretvision']),
        storyLinkRow(['owner' => 209, 'targetID' => 330, 'id' => 330, 'product' => 11,
            'title' => 'Visible with hidden sibling']),
        storyLinkRow(['owner' => 209, 'targetID' => 331, 'id' => 331, 'product' => 11, 'shadow' => 1,
            'title' => 'SECRET-SIBLING']),
        storyLinkRow(['owner' => 201, 'ownerType' => 'requirement', 'targetID' => 332, 'id' => 332,
            'product' => 11, 'title' => 'SECRET-OWNER-TYPE']),
        storyLinkRow(['owner' => 999, 'targetID' => 333, 'id' => 333, 'product' => 11,
            'title' => 'SECRET-UNKNOWN-OWNER']),
    ];
    $harness = new StoryHarness(
        ['products' => [11, 12]],
        storyPerms(),
        storyResponder(['detailStories' => $main, 'links' => $links])
    );
    $result = $harness->readDetails(11);
    $byId = [];
    foreach ($result['details'] as $row) $byId[$row['id']] = $row;
    storySame([301, 302, 303], array_column($byId[201]['relations'], 'id'));
    storySame([302], array_column($byId[201]['requirements'], 'id'));
    storyTrue(!isset($byId[201]['unverifiedRelations']), 'visible relations are verified');
    storySame([], $byId[202]['relations']);
    storyTrue(($byId[202]['unverifiedRelations'] ?? false) === true, 'shadow product target must be marked');
    storySame([], $byId[203]['relations']);
    storyTrue(($byId[203]['unverifiedRelations'] ?? false) === true, 'missing target must be marked');
    storySame([], $byId[204]['relations']);
    storyTrue(!isset($byId[204]['unverifiedRelations']), 'deleted target is ignored like native lookup');
    storySame([], $byId[205]['relations']);
    storyTrue(!isset($byId[205]['unverifiedRelations']), 'other object type must not be marked as a gap');
    storySame([313], array_column($byId[206]['relations'], 'id'));
    storySame('requirement', $byId[206]['relations'][0]['type']);
    storySame([313], array_column($byId[206]['requirements'], 'id'));
    storyTrue(!isset($byId[206]['unverifiedRelations']), 'visible target row type wins over stale relation type');
    storySame([], $byId[207]['relations']);
    storyTrue(($byId[207]['unverifiedRelations'] ?? false) === true, 'out of scope product target must be marked');
    storySame([], $byId[208]['relations']);
    storyTrue(($byId[208]['unverifiedRelations'] ?? false) === true, 'non rnd target must be marked');
    storySame([330], array_column($byId[209]['relations'], 'id'));
    storyTrue(($byId[209]['unverifiedRelations'] ?? false) === true, 'hidden sibling must be marked alongside visible one');
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach ([
        '310', '311', '312', '314', '315', '331', '332', '333', '987650',
        'SECRET-SHADOW-TITLE', 'SECRET-DELETED', 'SECRET-OTHER', 'SECRET-HIDDEN-PRODUCT', 'SECRET-VISION',
        'SECRET-SIBLING', 'SECRET-OWNER-TYPE', 'SECRET-UNKNOWN-OWNER',
        'secretstatus', 'secretdeleted', 'secretother', 'secretvision',
    ] as $leak) {
        storyTrue(!str_contains($encoded, $leak), 'unverified relation leaked ' . $leak);
    }
    $relationSql = [];
    foreach ($harness->executedSql as $sql) {
        if (!str_contains($sql, 'FROM ' . TABLE_RELATION)) continue;
        $relationSql[] = $sql;
        storyTrue(str_contains($sql, 'LEFT JOIN ' . TABLE_STORY), 'relation target must be left joined');
        storyTrue(str_contains($sql, TABLE_PRODUCT), 'relation target product must be joined');
        storyTrue(str_contains($sql, 'shadow'), 'relation target shadow must be inspected');
        storyTrue(!str_contains($sql, "s.deleted='0'"), 'deleted target cannot be filtered silently');
    }
    storySame(2, count($relationSql));
});

storyTest('storyRelations marks permission-hidden type target without leaking it', function (): void {
    $main = [storyDetailRow(['id' => 201, 'product' => 11, 'path' => ',201,'])];
    $links = [
        storyLinkRow(['owner' => 201, 'targetID' => 320, 'id' => 320, 'targetType' => 'epic',
            'type' => 'epic', 'title' => 'SECRET-EPIC', 'status' => 'secretstatus']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(['epic.view' => false]),
        storyResponder(['detailStories' => $main, 'links' => $links])
    );
    $result = $harness->readDetails(11);
    $row = $result['details'][0];
    storySame([], $row['relations']);
    storySame([], $row['requirements']);
    storyTrue(($row['unverifiedRelations'] ?? false) === true, 'type permission gap must be marked');
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['320', 'SECRET-EPIC', 'secretstatus'] as $leak) {
        storyTrue(!str_contains($encoded, $leak), 'permission-hidden relation leaked ' . $leak);
    }
});

storyTest('details children ignores deleted child like native without marking a gap', function (): void {
    $main = [storyDetailRow(['id' => 210, 'product' => 11, 'parent' => 0, 'path' => ',210,'])];
    $relations = [
        storyRelationRow(['id' => 987302, 'product' => 11, 'title' => 'SECRET-DELETED', 'deleted' => 1,
            'parent' => 210, 'path' => ',210,987302,']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder(['detailStories' => $main, 'relations' => $relations])
    );
    $result = $harness->readDetails(11);
    $row = $result['details'][0];
    storySame([], $row['children']);
    storyTrue(!isset($row['unverifiedRelations']), 'deleted child must not surface a relation gap');
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    storyTrue(!str_contains($encoded, 'SECRET-DELETED') && !str_contains($encoded, '987302'), 'deleted child leaked');
});

storyTest('storyWork hides unauthorized bugs and marks relation gaps', function (): void {
    $main = [
        storyDetailRow(['id' => 201, 'product' => 11, 'path' => ',201,']),
        storyDetailRow(['id' => 202, 'product' => 11, 'path' => ',202,']),
        storyDetailRow(['id' => 203, 'product' => 11, 'path' => ',203,']),
    ];
    $bugs = [
        ['id' => 801, 'product' => 11, 'story' => 201, 'project' => 701, 'execution' => 401,
            'title' => 'Visible bug', 'status' => 'active', 'severity' => 1],
        ['id' => 802, 'product' => 11, 'story' => 202, 'project' => 999, 'execution' => 0,
            'title' => 'SECRET-BUG-PROJECT', 'status' => 'secretstatus', 'severity' => 2],
        ['id' => 803, 'product' => 11, 'story' => 202, 'project' => 701, 'execution' => 999,
            'title' => 'SECRET-BUG-EXECUTION', 'status' => 'secretstatus', 'severity' => 3],
        ['id' => 804, 'product' => 99, 'story' => 203, 'project' => 701, 'execution' => 401,
            'title' => 'SECRET-BUG-PRODUCT', 'status' => 'secretstatus', 'severity' => 4],
    ];
    $harness = new StoryHarness(
        ['products' => [11], 'projects' => [701], 'sprints' => [401]],
        storyPerms(),
        storyResponder(['detailStories' => $main, 'bugs' => $bugs])
    );
    $result = $harness->readDetails(11);
    $byId = [];
    foreach ($result['details'] as $row) $byId[$row['id']] = $row;
    storySame([[
        'id' => 801, 'title' => 'Visible bug', 'status' => 'active', 'severity' => 1,
    ]], $byId[201]['bugs']);
    storyTrue(!isset($byId[201]['unverifiedRelations']), 'visible bug is verified');
    foreach ([202, 203] as $id) {
        storySame([], $byId[$id]['bugs']);
        storyTrue(($byId[$id]['unverifiedRelations'] ?? false) === true, 'hidden bug must mark relation gap for ' . $id);
    }
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['802', '803', '804', 'SECRET-BUG-PROJECT', 'SECRET-BUG-EXECUTION', 'SECRET-BUG-PRODUCT', 'secretstatus'] as $leak) {
        storyTrue(!str_contains($encoded, $leak), 'hidden bug leaked ' . $leak);
    }
});

storyTest('stories projects v1 accounts for story rows only with one account-only query', function (): void {
    $rows = [
        storyListRow([
            'id' => 101, 'path' => ',101,', 'openedBy' => 'po', 'assignedTo' => 'dev',
            'reviewedBy' => ',dev,', 'lastEditedBy' => 'dev', 'closedBy' => '',
            'changedBy' => 'editor', 'feedbackBy' => 'fb',
        ]),
        storyListRow([
            'id' => 102, 'path' => ',102,', 'openedBy' => 'ghost', 'assignedTo' => 'closed',
            'reviewedBy' => ',dev,po', 'lastEditedBy' => '0', 'closedBy' => 'po',
        ]),
        storyListRow(['id' => 103, 'type' => 'requirement', 'path' => ',103,',
            'assignedTo' => 'reqonly', 'openedBy' => 'reqonly']),
        storyListRow(['id' => 104, 'type' => 'epic', 'path' => ',104,',
            'assignedTo' => 'reqonly', 'openedBy' => 'reqonly']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder([
            'stories' => $rows,
            'users' => [['account' => 'po'], ['account' => 'dev']],
        ])
    );
    $result = $harness->readStoryList();
    $byId = [];
    foreach ($result['stories'] as $row) $byId[$row['id']] = $row;
    storySame([
        'openedBy' => 'po',
        'assignedTo' => 'dev',
        'reviewedBy' => 'dev',
        'lastEditedBy' => 'dev',
        'closedBy' => null,
    ], $byId[101]['v1Accounts']);
    storySame([
        'openedBy' => null,
        'assignedTo' => null,
        'reviewedBy' => null,
        'lastEditedBy' => null,
        'closedBy' => 'po',
    ], $byId[102]['v1Accounts']);
    storyTrue(!array_key_exists('v1Accounts', $byId[103]), 'requirement rows keep no v1 account projection');
    storyTrue(!array_key_exists('v1Accounts', $byId[104]), 'epic rows keep no v1 account projection');
    storySame('editor', $byId[101]['changedBy']);
    storySame('fb', $byId[101]['feedbackBy']);
    storySame('reqonly', $byId[103]['assignedTo']);
    storyTrue(isset($byId[101]['utc']['openedDate'])
        && preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/', $byId[101]['utc']['openedDate']) === 1,
        'utc projection remains present');
    storySame([['type' => 'story'], ['type' => 'requirement'], ['type' => 'epic']], $result['types']);

    $userSql = [];
    $userParams = [];
    foreach ($harness->executedSql as $index => $sql) {
        if (!str_contains($sql, 'FROM ' . TABLE_USER)) continue;
        $userSql[] = $sql;
        $userParams[] = $harness->executedParams[$index];
    }
    storySame(1, count($userSql), 'at most one batch account query');
    storySame('SELECT account FROM ' . TABLE_USER . ' WHERE account IN (?,?,?,?,?)', $userSql[0]);
    foreach (['*', 'id', 'realname', 'password', 'avatar', 'role', 'dept'] as $forbidden) {
        storyTrue(!str_contains(strtolower($userSql[0]), $forbidden), 'account query must not select ' . $forbidden);
    }
    storySame(['po', 'dev', 'ghost', 'closed', 'dev,po'], $userParams[0]);
    storyTrue(!in_array('reqonly', $userParams[0], true), 'non-story account values are never verified');
});

storyTest('stories skips account query when no story account token needs verification', function (): void {
    $rows = [
        storyListRow([
            'id' => 101, 'path' => ',101,', 'openedBy' => '', 'assignedTo' => '0',
            'reviewedBy' => ',', 'lastEditedBy' => '', 'closedBy' => ',',
        ]),
        storyListRow(['id' => 103, 'type' => 'requirement', 'path' => ',103,', 'openedBy' => 'reqonly']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder(['stories' => $rows])
    );
    $result = $harness->readStoryList();
    storySame([
        'openedBy' => null,
        'assignedTo' => null,
        'reviewedBy' => null,
        'lastEditedBy' => null,
        'closedBy' => null,
    ], $result['stories'][0]['v1Accounts']);
    foreach ($harness->executedSql as $sql) {
        storyTrue(!str_contains($sql, TABLE_USER), 'no account query should run without candidates');
    }
    storySame(1, count($harness->executedSql));
});

storyTest('stories resolves closed only when it is an actual account like native :user', function (): void {
    $rows = [
        storyListRow(['id' => 101, 'path' => ',101,', 'assignedTo' => 'closed', 'openedBy' => ',po,']),
    ];
    $harness = new StoryHarness(
        ['products' => [11]],
        storyPerms(),
        storyResponder(['stories' => $rows, 'users' => [['account' => 'closed'], ['account' => 'po']]])
    );
    $result = $harness->readStoryList();
    storySame([
        'openedBy' => 'po',
        'assignedTo' => 'closed',
        'reviewedBy' => null,
        'lastEditedBy' => null,
        'closedBy' => null,
    ], $result['stories'][0]['v1Accounts']);
});

storyTest('progress reads all comment and activation evidence, full detail keeps every action', function (): void {
    $h = new StoryHarness(['products' => [29]], storyPerms(), storyResponder([]));
    foreach ([true, false] as $evidenceOnly) {
        $h->executedSql = [];
        $h->readDetails(0, $evidenceOnly);
        $queries = array_values(array_filter($h->executedSql, fn($sql) => str_contains($sql, 'FROM ' . TABLE_ACTION)));
        storySame(1, count($queries));
        storySame($evidenceOnly, str_contains($queries[0], "LOWER(action) IN ('commented','activated')"));
    }
});

storyTest('v1 story title decodes the additional entry escaping without interpreting markup', function (): void {
    $h = new StoryHarness(['products'=>[11]], storyPerms(), storyResponder([
        'stories'=>[storyListRow(['id'=>101,'path'=>',101,','title'=>'A &amp;amp; B'])],
    ]));
    storySame('A & B', $h->readStoryList()['stories'][0]['title']);
    storySame('A &amp; B', $h->readStories()[0]['title']);
});

if ($GLOBALS['story_failed_count'] > 0) {
    echo "FAILED {$GLOBALS['story_failed_count']} of {$GLOBALS['story_test_count']} tests\n";
    exit(1);
}
echo "PASS {$GLOBALS['story_test_count']} tests\n";
exit(0);
