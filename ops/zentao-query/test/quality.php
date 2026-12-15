<?php
if (!defined('TABLE_BUG')) define('TABLE_BUG', 'zt_bug');
if (!defined('TABLE_BUILD')) define('TABLE_BUILD', 'zt_build');
if (!defined('TABLE_RELEASE')) define('TABLE_RELEASE', 'zt_release');
if (!defined('TABLE_PRODUCT')) define('TABLE_PRODUCT', 'zt_product');
if (!defined('TABLE_PROJECT')) define('TABLE_PROJECT', 'zt_project');
if (!defined('TABLE_STORY')) define('TABLE_STORY', 'zt_story');
if (!defined('TABLE_TASK')) define('TABLE_TASK', 'zt_task');
if (!defined('TABLE_MODULE')) define('TABLE_MODULE', 'zt_module');

if (!trait_exists('BztQueryQuality')) require __DIR__ . '/../extension/custom/bztquery/quality.php';

final class QualityReadFailure extends RuntimeException
{
    public function __construct(public int $status, public string $reason)
    {
        parent::__construct($reason);
    }
}

final class QualityHarness
{
    use BztQueryQuality;

    public object $app;
    public string $account = 'reader';
    /** @var string[] */
    public array $executedSql = [];
    /** @var array<int, array{int, string}> */
    public array $failed = [];
    public array $deniedProjects = [];
    public $collection = null;
    private array $scopes;
    private array $perms;
    private $responder;

    public function __construct(array $scopes, array $perms, callable $responder, string $timezone = 'UTC')
    {
        $this->app = (object) ['config' => (object) ['timezone' => $timezone]];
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
        throw new QualityReadFailure($status, $genericReason);
    }

    public function readBugs(bool $projectLabels = false): array
    {
        return $this->bugs(false, $projectLabels);
    }

    public function readReleases(): array
    {
        return $this->releases();
    }
}

$GLOBALS['quality_test_count'] = 0;
$GLOBALS['quality_failed_count'] = 0;

function qualityTest(string $name, callable $run): void
{
    $GLOBALS['quality_test_count']++;
    try {
        $run();
        echo "ok {$GLOBALS['quality_test_count']} - $name\n";
    } catch (Throwable $error) {
        $GLOBALS['quality_failed_count']++;
        echo "not ok {$GLOBALS['quality_test_count']} - $name\n";
        echo '  ' . str_replace("\n", "\n  ", $error->getMessage()) . "\n";
    }
}

function qualitySame($expected, $actual, string $message = ''): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(
            ($message !== '' ? $message . "\n" : '')
            . 'expected: ' . var_export($expected, true) . "\n"
            . 'actual:   ' . var_export($actual, true)
        );
    }
}

function qualityTrue(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function qualityRowsResponder(array $tables): callable
{
    return static function (string $sql, array $params) use ($tables): array {
        if (str_contains($sql, 'FROM ' . TABLE_BUG)) return $tables['bugs'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_RELEASE)) return $tables['releases'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_BUILD)) return $tables['builds'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_STORY)) return $tables['stories'] ?? [];
        if (str_contains($sql, 'FROM ' . TABLE_TASK)) return $tables['tasks'] ?? [];
        throw new RuntimeException('Unexpected SQL: ' . $sql);
    };
}

function qualityAssertSafeSql(QualityHarness $harness, int $maximumQueries = 2): void
{
    qualityTrue(count($harness->executedSql) > 0, 'expected at least one SQL query');
    qualityTrue(count($harness->executedSql) <= $maximumQueries, 'expected at most ' . $maximumQueries . ' batched SQL queries');
    foreach ($harness->executedSql as $sql) {
        qualityTrue(!str_contains($sql, ';'), 'SQL must not contain semicolons');
        qualityTrue(!preg_match('/\bLIMIT\s+\d+\s*$/i', $sql), 'SQL must not carry an outer LIMIT');
        qualityTrue(!str_contains($sql, 'reader'), 'SQL must not embed the account');
        qualityTrue(!str_contains($sql, 'malicious'), 'SQL must not embed external text');
    }
}

function qualityBugRow(array $overrides = []): array
{
    return array_merge([
        'id' => 101,
        'product' => 11,
        'project' => 21,
        'module' => 3,
        'execution' => 31,
        'story' => 41,
        'task' => 51,
        'title' => 'Synthetic bug',
        'status' => 'active',
        'severity' => 2,
        'pri' => 1,
        'feedbackBy' => 'acct_fb',
        'openedBy' => 'acct_open',
        'assignedTo' => 'acct_dev',
        'openedDate' => '2026-11-23 09:24:28',
        'assignedDate' => '2026-11-24 10:00:00',
        'deadline' => '2026-12-01',
        'resolvedBy' => 'acct_res',
        'resolution' => 'fixed',
        'resolvedBuild' => '301',
        'resolvedBuildName' => 'Build A',
        'resolvedDate' => '2026-11-25 11:00:00',
        'closedBy' => 'acct_close',
        'closedDate' => '2026-11-26 12:00:00',
        'lastEditedDate' => '2026-11-27 13:00:00',
        'deleted' => 0,
        'steps' => '<p>private steps</p>',
        'keywords' => 'not in dto',
    ], $overrides);
}

function qualityReleaseRow(array $overrides = []): array
{
    return array_merge([
        'id' => 501,
        'product' => 11,
        'name' => 'Version 1',
        'date' => '2026-11-30',
        'releasedDate' => '2026-11-30 08:15:00',
        'status' => 'normal',
        'deleted' => 0,
        'build' => '301,302',
        'desc' => 'private release desc',
        'stories' => 'secret-story-list',
    ], $overrides);
}

function qualityBuildRow(array $overrides = []): array
{
    return array_merge([
        'id' => 301,
        'product' => 11,
        'project' => 21,
        'execution' => 31,
        'name' => 'Build A',
        'deleted' => 0,
    ], $overrides);
}

function qualityExpectedBugList(array $overrides = []): array
{
    return array_merge([
        'id' => 101,
        'product' => 11,
        'project' => 21,
        'module' => 3,
        'execution' => 31,
        'story' => 41,
        'task' => 51,
        'title' => 'Synthetic bug',
        'status' => 'active',
        'severity' => 2,
        'pri' => 1,
        'feedbackBy' => 'acct_fb',
        'openedBy' => 'acct_open',
        'assignedTo' => 'acct_dev',
        'openedDate' => '2026-11-23T09:24:28Z',
        'assignedDate' => '2026-11-24T10:00:00Z',
        'deadline' => '2026-12-01',
        'resolvedDate' => '2026-11-25T11:00:00Z',
        'closedDate' => '2026-11-26T12:00:00Z',
        'lastEditedDate' => '2026-11-27T13:00:00Z',
        'deleted' => false,
        'resolvedBuild' => 'Build A',
    ], $overrides);
}

function qualityExpectedBugDetail(array $overrides = []): array
{
    return array_merge([
        'id' => 101,
        'product' => 11,
        'project' => 21,
        'title' => 'Synthetic bug',
        'module' => 3,
        'status' => 'active',
        'resolution' => 'fixed',
        'resolvedBuild' => ['id' => '301', 'title' => 'Build A'],
        'feedbackBy' => 'acct_fb',
        'resolvedBy' => 'acct_res',
        'closedBy' => 'acct_close',
        'openedDate' => '2026-11-23T09:24:28Z',
        'lastEditedDate' => '2026-11-27T13:00:00Z',
        'deleted' => false,
    ], $overrides);
}

qualityTest('bugs whitelist projection for list and details', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => [qualityBugRow()], 'builds' => [qualityBuildRow()]])
    );
    $result = $harness->readBugs();
    qualitySame(['bugs', 'details', 'incomplete', 'projectIncomplete', 'unverifiedMine'], array_keys($result));
    qualitySame([qualityExpectedBugList(['story' => 0, 'task' => 0, 'unverifiedStory' => true, 'unverifiedTask' => true])], $result['bugs']);
    qualitySame([qualityExpectedBugDetail()], $result['details']);
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([], $result['projectIncomplete']);
    qualitySame(['assignedTo' => false, 'openedBy' => false], $result['unverifiedMine']);
    qualitySame(3, count($harness->executedSql));
    qualityAssertSafeSql($harness, 3);
    $bugSql = $harness->executedSql[0];
    $buildSql = $harness->executedSql[1];
    $probeSql = $harness->executedSql[2];
    qualityTrue(str_contains($probeSql, 'FROM ' . TABLE_BUG), 'probe uses bug table');
    qualityTrue(str_contains($bugSql, 'zt_bug'), 'bug table constant used');
    qualityTrue(str_contains($buildSql, 'zt_build'), 'build table constant used');
    qualityTrue(!str_contains($bugSql, 'zt_build'), 'bug SQL must not join build table');
    qualityTrue(stripos($bugSql, 'CAST(') === false, 'bug SQL must not CAST build ids');
    qualityTrue(str_contains($buildSql, 'b.id IN (301)'), 'resolved build queried by ID');
    qualityTrue(!str_contains($bugSql, 'steps'), 'SQL must not select steps');
    qualityTrue(str_contains($bugSql, 'b.product IN (11)'), 'product scope in SQL');
    qualityTrue(str_contains($bugSql, 'b.project IN (21)'), 'project scope in SQL');
    qualityTrue(str_contains($bugSql, 'b.execution IN (31)'), 'sprint scope in SQL');
});

qualityTest('bugs filter hidden product, project, execution and deleted rows', function (): void {
    $rows = [
        qualityBugRow(),
        qualityBugRow(['id' => 104, 'deleted' => 1]),
        qualityBugRow(['id' => 201, 'product' => 99]),
        qualityBugRow(['id' => 202, 'project' => 88]),
        qualityBugRow(['id' => 203, 'execution' => 77]),
        qualityBugRow(['id' => 204, 'project' => 0, 'execution' => 0, 'resolvedBuild' => '', 'resolvedBuildName' => null]),
        qualityBugRow(['id' => 205, 'status' => 'closed']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $result = $harness->readBugs();
    qualitySame([101, 204, 205], array_column($result['bugs'], 'id'));
    qualitySame([101, 104, 204, 205], array_column($result['details'], 'id'));
    qualitySame([false, true, false, false], array_column($result['details'], 'deleted'));
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([], $result['projectIncomplete']);
    qualitySame(['assignedTo' => false, 'openedBy' => false], $result['unverifiedMine']);
});

qualityTest('browse-only hides details and SQL excludes deleted rows', function (): void {
    $rows = [qualityBugRow(), qualityBugRow(['id' => 104, 'deleted' => 1])];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true],
        qualityRowsResponder(['bugs' => $rows, 'builds' => [qualityBuildRow()]])
    );
    $result = $harness->readBugs();
    qualitySame([101], array_column($result['bugs'], 'id'));
    qualitySame([], $result['details']);
    qualityTrue(str_contains($harness->executedSql[0], 'b.deleted = 0'), 'browse-only SQL filters deleted');
    qualityAssertSafeSql($harness, 3);
    qualitySame(3, count($harness->executedSql));
});

qualityTest('view-only returns details including deleted without list', function (): void {
    $rows = [qualityBugRow(), qualityBugRow(['id' => 104, 'deleted' => 1])];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $result = $harness->readBugs();
    qualitySame([], $result['bugs']);
    qualitySame([101, 104], array_column($result['details'], 'id'));
    qualitySame([false, true], array_column($result['details'], 'deleted'));
    qualityTrue(!str_contains($harness->executedSql[0], 'b.deleted = 0'), 'view-only SQL keeps deleted rows');
});

qualityTest('project bug permission lists only visible-project bugs', function (): void {
    $rows = [
        qualityBugRow(),
        qualityBugRow(['id' => 204, 'project' => 0]),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['project.bug' => true],
        qualityRowsResponder(['bugs' => $rows, 'builds' => [qualityBuildRow()]])
    );
    $result = $harness->readBugs();
    qualitySame([101], array_column($result['bugs'], 'id'));
    qualitySame([], $result['details']);
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([['project' => 21]], $result['projectIncomplete']);
});

qualityTest('no bug permission fails closed without SQL', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        [],
        qualityRowsResponder(['bugs' => [qualityBugRow()]])
    );
    try {
        $harness->readBugs();
        throw new RuntimeException('expected failure');
    } catch (QualityReadFailure $failure) {
        qualitySame(403, $failure->status);
        qualitySame('native_feature_denied', $failure->reason);
    }
    qualitySame([], $harness->executedSql);
});

qualityTest('empty product scope uses safe 0 IN list and filters rows', function (): void {
    $harness = new QualityHarness(
        ['products' => [], 'projects' => [], 'sprints' => []],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => [qualityBugRow(['product' => 99])]])
    );
    $result = $harness->readBugs();
    qualitySame([], $result['bugs']);
    qualitySame([], $result['details']);
    qualityTrue(str_contains($harness->executedSql[0], 'b.product IN (0)'), 'empty scope becomes IN (0)');
    qualityAssertSafeSql($harness, 1);
});

qualityTest('datetime conversion follows app timezone and null sentinels', function (): void {
    $row = qualityBugRow([
        'openedDate' => '2026-11-23 17:24:28',
        'assignedDate' => '0000-00-00 00:00:00',
        'deadline' => '0000-00-00',
        'resolvedDate' => null,
        'closedDate' => null,
        'lastEditedDate' => null,
    ]);
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => [$row]]),
        'Asia/Shanghai'
    );
    $result = $harness->readBugs();
    qualitySame('2026-11-23T09:24:28Z', $result['bugs'][0]['openedDate']);
    qualitySame(null, $result['bugs'][0]['assignedDate']);
    qualitySame(null, $result['bugs'][0]['deadline']);
    qualitySame(null, $result['bugs'][0]['resolvedDate']);
    qualitySame('2026-11-23T09:24:28Z', $result['details'][0]['openedDate']);
    qualitySame(null, $result['details'][0]['lastEditedDate']);
});

qualityTest('resolvedBuild edge cases keep string list and object detail shapes', function (): void {
    $rows = [
        qualityBugRow(['id' => 301, 'resolvedBuild' => '', 'resolvedBuildName' => '']),
        qualityBugRow(['id' => 302, 'resolvedBuild' => 'trunk', 'resolvedBuildName' => null]),
        qualityBugRow(['id' => 303, 'resolvedBuild' => '0', 'resolvedBuildName' => 'zero']),
        qualityBugRow(['id' => 304, 'resolvedBuild' => '555', 'resolvedBuildName' => null, 'resolvedBy' => '', 'closedBy' => '']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $result = $harness->readBugs();
    qualitySame(['', '', '', ''], array_column($result['bugs'], 'resolvedBuild'));
    qualitySame('', $result['details'][0]['resolvedBuild']);
    qualitySame(['id' => 'trunk', 'title' => ''], $result['details'][1]['resolvedBuild']);
    qualitySame('', $result['details'][2]['resolvedBuild']);
    qualitySame('', $result['details'][3]['resolvedBuild']);
    qualitySame(null, $result['details'][3]['resolvedBy']);
    qualitySame(null, $result['details'][3]['closedBy']);
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame(3, count($harness->executedSql));
    qualityAssertSafeSql($harness, 3);
});

qualityTest('releases expand builds, merge full association and include deleted details', function (): void {
    $releases = [
        qualityReleaseRow(),
        qualityReleaseRow(['id' => 502, 'name' => 'Version 2', 'date' => null, 'releasedDate' => null, 'status' => 'wait', 'build' => '']),
        qualityReleaseRow(['id' => 503, 'name' => 'Deleted', 'deleted' => 1, 'build' => '302']),
        qualityReleaseRow(['id' => 504, 'product' => 99]),
    ];
    $builds = [
        ['id' => 301, 'product' => 11, 'name' => 'Build A'],
        ['id' => 302, 'product' => 11, 'name' => 'Build B'],
    ];
    $harness = new QualityHarness(
        ['products' => [11]],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => $builds])
    );
    $result = $harness->readReleases();
    qualitySame(['releases', 'details', 'incomplete'], array_keys($result));
    qualitySame([], $result['incomplete']);
    qualitySame(2, count($harness->executedSql));
    qualityAssertSafeSql($harness, 2);
    qualityTrue(str_contains($harness->executedSql[0], 'r.product IN (11)'), 'release product scope in SQL');
    qualityTrue(str_contains($harness->executedSql[1], 'b.id IN (301,302)'), 'build batch query uses referenced ids');

    $base = [
        'id' => 501,
        'name' => 'Version 1',
        'product' => 11,
        'date' => '2026-11-30',
        'releasedDate' => '2026-11-30',
        'status' => 'normal',
        'deleted' => false,
    ];
    $allBuilds = [
        ['id' => 301, 'name' => 'Build A'],
        ['id' => 302, 'name' => 'Build B'],
    ];
    qualitySame([
        array_merge($base, ['build' => ['id' => 301, 'name' => 'Build A'], 'builds' => $allBuilds]),
        array_merge($base, ['build' => ['id' => 302, 'name' => 'Build B'], 'builds' => $allBuilds]),
        array_merge($base, [
            'id' => 502,
            'name' => 'Version 2',
            'date' => null,
            'releasedDate' => null,
            'status' => 'wait',
            'build' => '',
            'builds' => [],
        ]),
    ], $result['releases']);

    qualitySame([
        array_merge($base, ['build' => '301,302', 'builds' => $allBuilds]),
        array_merge($base, [
            'id' => 502,
            'name' => 'Version 2',
            'date' => null,
            'releasedDate' => null,
            'status' => 'wait',
            'build' => '',
            'builds' => [],
        ]),
        array_merge($base, [
            'id' => 503,
            'name' => 'Deleted',
            'deleted' => true,
            'build' => '302',
            'builds' => [['id' => 302, 'name' => 'Build B']],
        ]),
    ], $result['details']);
});

qualityTest('release browse-only excludes deleted and returns no details', function (): void {
    $releases = [
        qualityReleaseRow(),
        qualityReleaseRow(['id' => 503, 'deleted' => 1, 'build' => '']),
    ];
    $harness = new QualityHarness(
        ['products' => [11]],
        ['release.browse' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => [['id' => 301, 'product' => 11, 'name' => 'Build A'], ['id' => 302, 'product' => 11, 'name' => 'Build B']]])
    );
    $result = $harness->readReleases();
    qualityTrue(str_contains($harness->executedSql[0], 'r.deleted = 0'), 'browse-only SQL filters deleted releases');
    qualitySame([501, 501], array_column($result['releases'], 'id'));
    qualitySame([], $result['details']);
});

qualityTest('release view-only returns details including deleted and no list', function (): void {
    $releases = [
        qualityReleaseRow(),
        qualityReleaseRow(['id' => 503, 'deleted' => 1, 'build' => '302']),
    ];
    $harness = new QualityHarness(
        ['products' => [11]],
        ['release.view' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => [['id' => 301, 'product' => 11, 'name' => 'Build A'], ['id' => 302, 'product' => 11, 'name' => 'Build B']]])
    );
    $result = $harness->readReleases();
    qualityTrue(!str_contains($harness->executedSql[0], 'r.deleted = 0'), 'view-only SQL keeps deleted releases');
    qualitySame([], $result['releases']);
    qualitySame([501, 503], array_column($result['details'], 'id'));
    qualitySame([false, true], array_column($result['details'], 'deleted'));
});

qualityTest('no release permission fails closed without SQL', function (): void {
    $harness = new QualityHarness(
        ['products' => [11]],
        [],
        qualityRowsResponder(['releases' => [qualityReleaseRow()]])
    );
    try {
        $harness->readReleases();
        throw new RuntimeException('expected failure');
    } catch (QualityReadFailure $failure) {
        qualitySame(403, $failure->status);
        qualitySame('native_feature_denied', $failure->reason);
    }
    qualitySame([], $harness->executedSql);
});

qualityTest('release empty product scope skips build query and filters rows', function (): void {
    $harness = new QualityHarness(
        ['products' => []],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder(['releases' => [qualityReleaseRow(['product' => 99])]])
    );
    $result = $harness->readReleases();
    qualitySame([], $result['releases']);
    qualitySame([], $result['details']);
    qualitySame(1, count($harness->executedSql));
    qualityTrue(str_contains($harness->executedSql[0], 'r.product IN (0)'), 'empty scope becomes IN (0)');
});

qualityTest('release build list drops missing, zero and duplicate references', function (): void {
    $releases = [
        qualityReleaseRow(['id' => 601, 'build' => '999,303,303,0']),
    ];
    $harness = new QualityHarness(
        ['products' => [11]],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => [['id' => 303, 'product' => 11, 'name' => 'Build C']]])
    );
    $result = $harness->readReleases();
    qualityTrue(str_contains($harness->executedSql[1], 'b.id IN (999,303)'), 'only unique positive numeric build ids queried');
    qualitySame([
        [
            'id' => 601,
            'name' => 'Version 1',
            'product' => 11,
            'date' => '2026-11-30',
            'releasedDate' => '2026-11-30',
            'status' => 'normal',
            'deleted' => false,
            'build' => ['id' => 303, 'name' => 'Build C'],
            'builds' => [['id' => 303, 'name' => 'Build C']],
        ],
    ], $result['releases']);
    qualitySame('303,303,0', $result['details'][0]['build']);
    qualitySame([['id' => 303, 'name' => 'Build C']], $result['details'][0]['builds']);
    qualitySame([['product' => 11]], $result['incomplete']);
});

qualityTest('bug resolved builds stay within product and visible object scope without CAST join', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'product' => 11, 'project' => 21, 'execution' => 31, 'resolvedBuild' => '301']),
        qualityBugRow(['id' => 102, 'product' => 12, 'project' => 22, 'execution' => 32, 'resolvedBuild' => '301']),
        qualityBugRow(['id' => 103, 'product' => 11, 'resolvedBuild' => '302']),
        qualityBugRow(['id' => 104, 'product' => 11, 'resolvedBuild' => '303']),
        qualityBugRow(['id' => 105, 'product' => 11, 'resolvedBuild' => '304']),
        qualityBugRow(['id' => 106, 'product' => 11, 'resolvedBuild' => '305']),
        qualityBugRow(['id' => 107, 'product' => 11, 'resolvedBuild' => '306']),
        qualityBugRow(['id' => 108, 'product' => 11, 'resolvedBuild' => 'trunk']),
        qualityBugRow(['id' => 109, 'product' => 11, 'resolvedBuild' => '0']),
        qualityBugRow(['id' => 110, 'product' => 11, 'resolvedBuild' => '555']),
    ];
    $builds = [
        qualityBuildRow(),
        qualityBuildRow(['id' => 302, 'project' => 88, 'name' => 'Private project build']),
        qualityBuildRow(['id' => 303, 'execution' => 77, 'name' => 'Private execution build']),
        qualityBuildRow(['id' => 304, 'deleted' => 1, 'name' => 'Deleted build']),
        qualityBuildRow(['id' => 305, 'product' => 99, 'name' => 'Hidden product build']),
        qualityBuildRow(['id' => 306, 'project' => 0, 'execution' => 0, 'name' => 'Product build']),
    ];
    $harness = new QualityHarness(
        ['products' => [11, 12], 'projects' => [21, 22], 'sprints' => [31, 32]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows, 'builds' => $builds])
    );
    $result = $harness->readBugs();
    qualitySame(
        [101 => 'Build A', 102 => '', 103 => '', 104 => '', 105 => '', 106 => '',
            107 => 'Product build', 108 => '', 109 => '', 110 => ''],
        array_column($result['bugs'], 'resolvedBuild', 'id')
    );
    $detailBuilds = [];
    foreach ($result['details'] as $detail) {
        $value = $detail['resolvedBuild'];
        $detailBuilds[$detail['id']] = is_array($value) ? $value['title'] : '';
    }
    qualitySame(
        [101 => 'Build A', 102 => '', 103 => '', 104 => '', 105 => '', 106 => '',
            107 => 'Product build', 108 => '', 109 => '', 110 => ''],
        $detailBuilds
    );
    qualitySame(['id' => 'trunk', 'title' => ''], $result['details'][7]['resolvedBuild']);
    qualitySame('', $result['details'][8]['resolvedBuild']);
    qualitySame('', $result['details'][9]['resolvedBuild']);
    qualitySame([['product' => 11], ['product' => 12]], $result['incomplete']);

    qualitySame(3, count($harness->executedSql));
    qualityAssertSafeSql($harness, 3);
    $bugSql = $harness->executedSql[0];
    $buildSql = $harness->executedSql[1];
    qualityTrue(stripos($bugSql, 'CAST(') === false, 'bug SQL must not CAST build ids');
    qualityTrue(stripos($bugSql, 'JOIN') === false, 'bug SQL must not join build table');
    qualityTrue(str_contains($buildSql, 'b.id IN (301,302,303,304,305,306,555)'), 'bug builds queried in one batch');
    qualityTrue(str_contains($buildSql, 'b.deleted = 0'), 'deleted builds excluded in SQL');
    qualityTrue(str_contains($buildSql, 'b.product IN (11,12)'), 'build product scope in SQL');
    qualityTrue(str_contains($buildSql, 'b.project IN (21,22)'), 'build project scope in SQL');
    qualityTrue(str_contains($buildSql, 'b.execution IN (31,32)'), 'build execution scope in SQL');
    qualityTrue(stripos($buildSql, 'CAST(') === false, 'build SQL must not CAST');
});

qualityTest('bug list and detail apply per-project permission after scope filter', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'project' => 21, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 102, 'project' => 22, 'execution' => 32, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 103, 'project' => 0, 'execution' => 0, 'resolvedBuild' => '']),
    ];
    $scopes = ['products' => [11], 'projects' => [21, 22], 'sprints' => [31, 32]];

    $projectBrowse = new QualityHarness($scopes, ['project.bug' => true], qualityRowsResponder(['bugs' => $rows]));
    $projectBrowse->deniedProjects['project.bug'][21] = true;
    $projectResult = $projectBrowse->readBugs();
    qualitySame([102], array_column($projectResult['bugs'], 'id'));
    qualitySame([], $projectResult['details']);
    qualitySame([['product' => 11]], $projectResult['incomplete']);
    qualitySame([['project' => 22]], $projectResult['projectIncomplete']);

    $viewOnly = new QualityHarness($scopes, ['bug.view' => true], qualityRowsResponder(['bugs' => $rows]));
    $viewOnly->deniedProjects['bug.view'][21] = true;
    $viewResult = $viewOnly->readBugs();
    qualitySame([], $viewResult['bugs']);
    qualitySame([102, 103], array_column($viewResult['details'], 'id'));
    qualitySame([['product' => 11]], $viewResult['incomplete']);
    qualitySame([], $viewResult['projectIncomplete']);
});

qualityTest('release builds require same product and visible project, execution and nondeleted build', function (): void {
    $releases = [
        qualityReleaseRow(['id' => 501, 'product' => 11, 'project' => '21', 'build' => '301,302,303,304,305,306,0,301']),
        qualityReleaseRow(['id' => 502, 'product' => 11, 'project' => '0', 'build' => '305']),
        qualityReleaseRow(['id' => 503, 'product' => 11, 'project' => '88', 'build' => '301']),
        qualityReleaseRow(['id' => 504, 'product' => 11, 'project' => '', 'build' => '']),
    ];
    $builds = [
        qualityBuildRow(),
        qualityBuildRow(['id' => 302, 'product' => 12, 'name' => 'Cross product build']),
        qualityBuildRow(['id' => 303, 'project' => 88, 'name' => 'Private project build']),
        qualityBuildRow(['id' => 304, 'execution' => 77, 'name' => 'Private execution build']),
        qualityBuildRow(['id' => 305, 'deleted' => 1, 'name' => 'Deleted build']),
        qualityBuildRow(['id' => 306, 'project' => 0, 'execution' => 0, 'name' => 'Product build']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => $builds])
    );
    $result = $harness->readReleases();
    qualitySame(['releases', 'details', 'incomplete'], array_keys($result));
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame(2, count($harness->executedSql));
    qualityAssertSafeSql($harness, 2);
    $buildSql = $harness->executedSql[1];
    qualityTrue(str_contains($buildSql, 'b.id IN (301,302,303,304,305,306)'), 'release builds queried in one batch');
    qualityTrue(str_contains($buildSql, 'b.deleted = 0'), 'deleted builds excluded in SQL');
    qualityTrue(str_contains($buildSql, 'b.product IN (11)'), 'build product scope in SQL');
    qualityTrue(str_contains($buildSql, 'b.project IN (21)'), 'build project scope in SQL');
    qualityTrue(str_contains($buildSql, 'b.execution IN (31)'), 'build execution scope in SQL');
    qualityTrue(stripos($harness->executedSql[0], 'CAST(') === false, 'release SQL must not CAST');

    $base = [
        'id' => 501,
        'name' => 'Version 1',
        'product' => 11,
        'date' => '2026-11-30',
        'releasedDate' => '2026-11-30',
        'status' => 'normal',
        'deleted' => false,
    ];
    $verified = [
        ['id' => 301, 'name' => 'Build A'],
        ['id' => 306, 'name' => 'Product build'],
    ];
    $emptyBuild = [
        'id' => 502,
        'name' => 'Version 1',
        'product' => 11,
        'date' => '2026-11-30',
        'releasedDate' => '2026-11-30',
        'status' => 'normal',
        'deleted' => false,
    ];
    $blankBuild = [
        'id' => 504,
        'name' => 'Version 1',
        'product' => 11,
        'date' => '2026-11-30',
        'releasedDate' => '2026-11-30',
        'status' => 'normal',
        'deleted' => false,
    ];
    qualitySame([
        array_merge($base, ['build' => ['id' => 301, 'name' => 'Build A'], 'builds' => $verified]),
        array_merge($base, ['build' => ['id' => 306, 'name' => 'Product build'], 'builds' => $verified]),
        array_merge($emptyBuild, ['build' => '', 'builds' => []]),
        array_merge($blankBuild, ['build' => '', 'builds' => []]),
    ], $result['releases']);
    qualitySame([
        array_merge($base, ['build' => '301,306,0,301', 'builds' => $verified]),
        array_merge($emptyBuild, ['build' => '', 'builds' => []]),
        array_merge($blankBuild, ['build' => '', 'builds' => []]),
    ], $result['details']);
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['Cross product build', 'Private project build', 'Private execution build', 'Deleted build'] as $leak) {
        qualityTrue(!str_contains($encoded, $leak), 'must not leak ' . $leak);
    }
});

qualityTest('release details apply per-project permission while list follows browse permission', function (): void {
    $releases = [
        qualityReleaseRow(['id' => 501, 'product' => 11, 'project' => '21', 'build' => '301']),
        qualityReleaseRow(['id' => 502, 'product' => 11, 'project' => '22', 'build' => '301']),
        qualityReleaseRow(['id' => 503, 'product' => 11, 'project' => '88', 'build' => '301']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21, 22], 'sprints' => [31]],
        ['release.view' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => [qualityBuildRow()]])
    );
    $harness->deniedProjects['release.view'][21] = true;
    $result = $harness->readReleases();
    qualitySame([], $result['releases']);
    qualitySame([502], array_column($result['details'], 'id'));
    qualitySame([['product' => 11]], $result['incomplete']);
});

qualityTest('release status and dates match 22.6 data', function (): void {
    $releases = [
        qualityReleaseRow([
            'id' => 701, 'status' => 'terminate', 'date' => '2026-10-01',
            'releasedDate' => '2026-10-02 12:34:56', 'build' => '',
        ]),
        qualityReleaseRow([
            'id' => 702, 'status' => 'wait', 'date' => '2026-12-01',
            'releasedDate' => null, 'build' => '',
        ]),
        qualityReleaseRow([
            'id' => 703, 'status' => 'normal', 'date' => '0000-00-00',
            'releasedDate' => '0000-00-00 00:00:00', 'build' => '',
        ]),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [], 'sprints' => []],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder(['releases' => $releases])
    );
    $result = $harness->readReleases();
    qualitySame([
        [701, 'terminate', '2026-10-01', '2026-10-02'],
        [702, 'wait', '2026-12-01', null],
        [703, 'normal', null, null],
    ], array_map(
        static fn(array $row): array => [$row['id'], $row['status'], $row['date'], $row['releasedDate']],
        $result['details']
    ));
    qualitySame([
        [701, 'terminate', '2026-10-01', '2026-10-02'],
        [702, 'wait', '2026-12-01', null],
        [703, 'normal', null, null],
    ], array_map(
        static fn(array $row): array => [$row['id'], $row['status'], $row['date'], $row['releasedDate']],
        $result['releases']
    ));
});

qualityTest('bugs report hidden scope gaps without leaking restricted bug data', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'title' => 'Visible bug', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 102, 'project' => 88, 'title' => 'SECRET-PROJECT', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 103, 'execution' => 77, 'title' => 'SECRET-EXECUTION', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 104, 'project' => 88, 'deleted' => 1, 'title' => 'SECRET-DELETED', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 105, 'product' => 99, 'title' => 'SECRET-PRODUCT', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 106, 'project' => 0, 'execution' => 0, 'title' => 'Visible unassociated', 'resolvedBuild' => '']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $result = $harness->readBugs();
    qualitySame([101, 106], array_column($result['bugs'], 'id'));
    qualitySame([101, 106], array_column($result['details'], 'id'));
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([], $result['projectIncomplete']);
    qualitySame(['assignedTo' => false, 'openedBy' => false], $result['unverifiedMine']);
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach (['SECRET-PROJECT', 'SECRET-EXECUTION', 'SECRET-DELETED', 'SECRET-PRODUCT'] as $leak) {
        qualityTrue(!str_contains($encoded, $leak), 'must not leak hidden bug');
    }
    qualitySame(2, count($harness->executedSql));
    qualityAssertSafeSql($harness, 2);
    qualityTrue(!str_contains($harness->executedSql[1], 'title'), 'gap probe must not select titles');
});

qualityTest('projectIncomplete only includes visible projects with project.bug permission', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'project' => 21, 'execution' => 31, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 102, 'project' => 21, 'execution' => 77, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 103, 'project' => 22, 'execution' => 77, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 104, 'project' => 88, 'execution' => 31, 'resolvedBuild' => '']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21, 22], 'sprints' => [31]],
        ['bug.browse' => true, 'project.bug' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $harness->deniedProjects['project.bug'][22] = true;
    $result = $harness->readBugs();
    qualitySame([101], array_column($result['bugs'], 'id'));
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([['project' => 21]], $result['projectIncomplete']);
});

qualityTest('unverifiedMine flags assigned list for hidden nonclosed personal bugs only', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'assignedTo' => 'reader', 'status' => 'active', 'openedBy' => 'other', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 201, 'project' => 88, 'assignedTo' => 'reader', 'status' => 'active', 'openedBy' => 'other', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 202, 'execution' => 77, 'assignedTo' => 'reader', 'status' => 'closed', 'openedBy' => 'other', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 203, 'execution' => 77, 'assignedTo' => 'other', 'status' => 'active', 'openedBy' => 'other', 'resolvedBuild' => '']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $result = $harness->readBugs();
    qualitySame([101], array_column($result['bugs'], 'id'));
    qualitySame(['assignedTo' => true, 'openedBy' => false], $result['unverifiedMine']);
    $encodedMine = json_encode($result['unverifiedMine'], JSON_THROW_ON_ERROR);
    qualityTrue(!preg_match('/[0-9]/', $encodedMine), 'unverifiedMine must not carry ids or counts');
});

qualityTest('unverifiedMine flags opened list without exposing ignored products or deleted rows', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'assignedTo' => 'other', 'status' => 'active', 'openedBy' => 'other', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 201, 'project' => 88, 'assignedTo' => 'other', 'status' => 'closed', 'openedBy' => 'reader', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 202, 'project' => 88, 'deleted' => 1, 'assignedTo' => 'reader', 'status' => 'active', 'openedBy' => 'reader', 'resolvedBuild' => '']),
        qualityBugRow(['id' => 203, 'product' => 99, 'assignedTo' => 'reader', 'status' => 'active', 'openedBy' => 'reader', 'resolvedBuild' => '']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $result = $harness->readBugs();
    qualitySame([101], array_column($result['bugs'], 'id'));
    qualitySame(['assignedTo' => false, 'openedBy' => true], $result['unverifiedMine']);
});

qualityTest('bug empty, zero, trunk and verified numeric builds are not gaps', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'story' => 0, 'task' => 0, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 102, 'story' => 0, 'task' => 0, 'resolvedBuild' => 'trunk']),
        qualityBugRow(['id' => 103, 'story' => 0, 'task' => 0, 'resolvedBuild' => '0']),
        qualityBugRow(['id' => 104, 'story' => 0, 'task' => 0, 'resolvedBuild' => '301']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows, 'builds' => [qualityBuildRow()]])
    );
    $result = $harness->readBugs();
    qualitySame([101, 102, 103, 104], array_column($result['bugs'], 'id'));
    qualitySame([], $result['incomplete']);
    qualitySame('', $result['details'][0]['resolvedBuild']);
    qualitySame(['id' => 'trunk', 'title' => ''], $result['details'][1]['resolvedBuild']);
    qualitySame('', $result['details'][2]['resolvedBuild']);
    qualitySame(['id' => '301', 'title' => 'Build A'], $result['details'][3]['resolvedBuild']);
    qualitySame(3, count($harness->executedSql));
    qualityAssertSafeSql($harness, 3);
});

qualityTest('release gaps mark visible product and never expose restricted build ids', function (): void {
    $releases = [
        qualityReleaseRow(['id' => 601, 'product' => 11, 'project' => '21', 'name' => 'Visible 601',
            'build' => '301,302,303,304,305,306,0,301']),
        qualityReleaseRow(['id' => 602, 'product' => 11, 'project' => '88', 'name' => 'Hidden project release', 'build' => '']),
        qualityReleaseRow(['id' => 603, 'product' => 11, 'project' => '21', 'name' => 'Deleted visible',
            'deleted' => 1, 'build' => '301']),
        qualityReleaseRow(['id' => 604, 'product' => 11, 'project' => '21', 'name' => 'Pending release',
            'status' => 'wait', 'build' => '']),
        qualityReleaseRow(['id' => 605, 'product' => 11, 'project' => '21', 'name' => 'Trunk release',
            'status' => 'wait', 'build' => 'trunk']),
        qualityReleaseRow(['id' => 606, 'product' => 99, 'project' => '21', 'name' => 'Hidden product release', 'build' => '301']),
    ];
    $builds = [
        qualityBuildRow(['id' => 301, 'product' => 11, 'project' => 21, 'execution' => 31, 'name' => 'Build A']),
        qualityBuildRow(['id' => 302, 'product' => 12, 'name' => 'Cross product build']),
        qualityBuildRow(['id' => 303, 'product' => 11, 'project' => 88, 'name' => 'Private project build']),
        qualityBuildRow(['id' => 304, 'product' => 11, 'project' => 21, 'execution' => 77, 'name' => 'Private execution build']),
        qualityBuildRow(['id' => 305, 'product' => 11, 'deleted' => 1, 'name' => 'Deleted build']),
        qualityBuildRow(['id' => 306, 'product' => 11, 'project' => 0, 'execution' => 0, 'name' => 'Product build']),
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21, 22], 'sprints' => [31]],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder(['releases' => $releases, 'builds' => $builds])
    );
    $result = $harness->readReleases();
    qualitySame(['releases', 'details', 'incomplete'], array_keys($result));
    qualitySame([['product' => 11]], $result['incomplete']);
    $verified = [
        ['id' => 301, 'name' => 'Build A'],
        ['id' => 306, 'name' => 'Product build'],
    ];
    qualitySame([
        [601, 301], [601, 306], [604, ''], [605, 'trunk'],
    ], array_map(
        static fn(array $row): array => [$row['id'], is_array($row['build']) ? $row['build']['id'] : $row['build']],
        $result['releases']
    ));
    qualitySame([601, 603, 604, 605], array_column($result['details'], 'id'));
    qualitySame([
        601 => '301,306,0,301',
        603 => '301',
        604 => '',
        605 => 'trunk',
    ], array_column($result['details'], 'build', 'id'));
    qualitySame($verified, $result['details'][0]['builds']);
    $encoded = json_encode($result, JSON_THROW_ON_ERROR);
    foreach ([
        'Hidden project release', 'Hidden product release', 'Cross product build',
        'Private project build', 'Private execution build', 'Deleted build',
    ] as $leak) {
        qualityTrue(!str_contains($encoded, $leak), 'must not leak ' . $leak);
    }
    qualityTrue(!str_contains($encoded, '302'), 'must not expose restricted build id 302');
    qualityTrue(!str_contains($encoded, '303'), 'must not expose restricted build id 303');
    qualityTrue(!str_contains($encoded, '304'), 'must not expose restricted build id 304');
    qualityTrue(!str_contains($encoded, '305'), 'must not expose restricted build id 305');
    qualitySame(2, count($harness->executedSql));
    qualityAssertSafeSql($harness, 2);
});

qualityTest('release browse-only without detail permission is complete', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['release.browse' => true],
        qualityRowsResponder([
            'releases' => [qualityReleaseRow(['id' => 501, 'product' => 11, 'project' => '21', 'build' => '301'])],
            'builds' => [qualityBuildRow()],
        ])
    );
    $result = $harness->readReleases();
    qualitySame([501], array_column($result['releases'], 'id'));
    qualitySame([], $result['details']);
    qualitySame([], $result['incomplete']);
});

qualityTest('release project-level detail denial retains product gap while list stays visible', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['release.browse' => true, 'release.view' => true],
        qualityRowsResponder([
            'releases' => [qualityReleaseRow(['id' => 501, 'product' => 11, 'project' => '21', 'build' => ''])],
        ])
    );
    $harness->deniedProjects['release.view'][21] = true;
    $result = $harness->readReleases();
    qualitySame([501], array_column($result['releases'], 'id'));
    qualitySame([], $result['details']);
    qualitySame([['product' => 11]], $result['incomplete']);
});

qualityTest('deleted release hidden build is masked without marking a product gap', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21]],
        ['release.view' => true],
        qualityRowsResponder([
            'releases' => [qualityReleaseRow([
                'id' => 601, 'product' => 11, 'project' => '21', 'deleted' => 1, 'build' => '999',
            ])],
        ])
    );
    $result = $harness->readReleases();
    qualitySame([], $result['releases']);
    qualitySame([601], array_column($result['details'], 'id'));
    qualitySame('', $result['details'][0]['build']);
    qualitySame([], $result['details'][0]['builds']);
    qualitySame([], $result['incomplete']);
    qualitySame(2, count($harness->executedSql));
});

qualityTest('bug story and task foreign keys are masked unless referenced objects are accessible', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 41, 'task' => 51, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 102, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 42, 'task' => 52, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 103, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 43, 'task' => 53, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 104, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 44, 'task' => 54, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 105, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 45, 'task' => 55, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 106, 'product' => 11, 'project' => 22, 'execution' => 32, 'story' => 46, 'task' => 54, 'resolvedBuild' => '']),
    ];
    $stories = [
        ['id' => 41, 'product' => 11, 'type' => 'story', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
        ['id' => 42, 'product' => 11, 'type' => 'story', 'deleted' => 1, 'vision' => 'rnd', 'shadow' => 0],
        ['id' => 43, 'product' => 11, 'type' => 'epic', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
        ['id' => 44, 'product' => 11, 'type' => 'requirement', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
        ['id' => 45, 'product' => 99, 'type' => 'story', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
        ['id' => 46, 'product' => 11, 'type' => 'story', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
    ];
    $tasks = [
        ['id' => 51, 'project' => 21, 'execution' => 31, 'owner' => 21, 'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd'],
        ['id' => 52, 'project' => 21, 'execution' => 33, 'owner' => 21, 'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd'],
        ['id' => 53, 'project' => 22, 'execution' => 31, 'owner' => 21, 'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd'],
        ['id' => 54, 'project' => 22, 'execution' => 32, 'owner' => 22, 'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd'],
        ['id' => 55, 'project' => 21, 'execution' => 31, 'owner' => 21, 'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd'],
    ];
    $harness = new QualityHarness(
        ['products' => [11, 12], 'projects' => [21, 22], 'sprints' => [31, 32]],
        ['bug.browse' => true, 'bug.view' => true, 'story.view' => true, 'task.view' => true],
        qualityRowsResponder(['bugs' => $rows, 'stories' => $stories, 'tasks' => $tasks])
    );
    $harness->deniedProjects['task.view'][22] = true;
    $result = $harness->readBugs();
    $keys = [];
    foreach ($result['bugs'] as $bug) {
        $keys[$bug['id']] = [
            $bug['story'], $bug['task'],
            $bug['unverifiedStory'] ?? false, $bug['unverifiedTask'] ?? false,
        ];
    }
    qualitySame([
        101 => [41, 51, false, false],
        102 => [0, 0, true, true],
        103 => [0, 0, true, true],
        104 => [0, 0, true, true],
        105 => [0, 55, true, false],
        106 => [46, 0, false, true],
    ], $keys);
    qualitySame([['product' => 11]], $result['incomplete']);
});

qualityTest('feature permission hiding one granted collection keeps the product gap visible', function (): void {
    $rows = [
        qualityBugRow([
            'id' => 101, 'product' => 11, 'project' => 21, 'execution' => 31,
            'assignedTo' => 'reader', 'status' => 'active', 'openedBy' => 'other',
            'resolvedBuild' => '',
        ]),
    ];
    $scopes = ['products' => [11], 'projects' => [21], 'sprints' => [31]];

    $detailDenied = new QualityHarness(
        $scopes,
        ['bug.browse' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $detailDenied->deniedProjects['bug.view'][21] = true;
    $detailResult = $detailDenied->readBugs();
    qualitySame([101], array_column($detailResult['bugs'], 'id'));
    qualitySame([], $detailResult['details']);
    qualitySame([['product' => 11]], $detailResult['incomplete']);
    qualitySame(['assignedTo' => false, 'openedBy' => false], $detailResult['unverifiedMine']);

    $listDenied = new QualityHarness(
        $scopes,
        ['project.bug' => true, 'bug.view' => true],
        qualityRowsResponder(['bugs' => $rows])
    );
    $listDenied->deniedProjects['project.bug'][21] = true;
    $listResult = $listDenied->readBugs();
    qualitySame([], $listResult['bugs']);
    qualitySame([101], array_column($listResult['details'], 'id'));
    qualitySame([['product' => 11]], $listResult['incomplete']);
    qualitySame([], $listResult['projectIncomplete']);
    qualitySame(['assignedTo' => true, 'openedBy' => false], $listResult['unverifiedMine']);
});

qualityTest('project browse reset conceals bug and release lists, scoped detail privilege remains independent', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true, 'release.browse' => true, 'release.view' => true],
        qualityRowsResponder([
            'bugs' => [qualityBugRow(['product'=>11,'project'=>21,'execution'=>31,'resolvedBuild'=>''])],
            'releases' => [qualityReleaseRow(['product'=>11,'project'=>21,'build'=>''])],
        ])
    );
    $harness->deniedProjects['bug.browse'][21] = true;
    $harness->deniedProjects['release.browse'][21] = true;
    foreach (['bugs'=>$harness->readBugs(), 'releases'=>$harness->readReleases()] as $key=>$result) {
        qualitySame([], $result[$key]);
        qualitySame(1, count($result['details']));
        qualitySame([['product'=>11]], $result['incomplete']);
    }
});

qualityTest('unverified story and task flags carry gaps without leaking hidden ids', function (): void {
    $rows = [
        qualityBugRow(['id' => 111, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 41, 'task' => 51, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 112, 'product' => 11, 'project' => 21, 'execution' => 31, 'story' => 0, 'task' => 0, 'resolvedBuild' => '']),
    ];
    $stories = [
        ['id' => 41, 'product' => 12, 'type' => 'story', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
    ];
    $tasks = [
        ['id' => 51, 'project' => 21, 'execution' => 31, 'owner' => 21, 'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd',
            'story' => 41, 'product' => 12, 'storyVision' => 'rnd', 'moduleProduct' => 0],
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true, 'project.bug' => true, 'story.view' => true, 'task.view' => true],
        qualityRowsResponder(['bugs' => $rows, 'stories' => $stories, 'tasks' => $tasks])
    );
    $result = $harness->readBugs();
    $rowsById = [];
    foreach ($result['bugs'] as $bug) $rowsById[$bug['id']] = $bug;
    qualitySame(0, $rowsById[111]['story']);
    qualitySame(0, $rowsById[111]['task']);
    qualitySame(true, $rowsById[111]['unverifiedStory'] ?? false);
    qualitySame(true, $rowsById[111]['unverifiedTask'] ?? false);
    qualitySame(0, $rowsById[112]['story']);
    qualitySame(0, $rowsById[112]['task']);
    qualityTrue(!array_key_exists('unverifiedStory', $rowsById[112]), 'unlinked bug has no unverifiedStory');
    qualityTrue(!array_key_exists('unverifiedTask', $rowsById[112]), 'unlinked bug has no unverifiedTask');
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([['project' => 21]], $result['projectIncomplete']);
    $encoded = json_encode($result['bugs'], JSON_THROW_ON_ERROR);
    qualityTrue(!str_contains($encoded, '41'), 'hidden story id must not leak');
    qualityTrue(!str_contains($encoded, '51'), 'hidden task id must not leak');
});

qualityTest('bug linked task visibility follows tasks product execution project and feature scope', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'story' => 0, 'task' => 61, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 102, 'story' => 0, 'task' => 62, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 103, 'story' => 0, 'task' => 63, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 104, 'story' => 0, 'task' => 64, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 105, 'story' => 0, 'task' => 65, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 106, 'story' => 0, 'task' => 66, 'resolvedBuild' => '']),
        qualityBugRow(['id' => 107, 'story' => 0, 'task' => 67, 'resolvedBuild' => '']),
    ];
    $tasks = [
        ['id' => 61, 'story' => 0, 'moduleProduct' => 11, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 0, 'storyVision' => ''],
        ['id' => 62, 'story' => 0, 'moduleProduct' => 12, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 0, 'storyVision' => ''],
        ['id' => 63, 'story' => 72, 'moduleProduct' => 0, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 11, 'storyVision' => 'oa'],
        ['id' => 64, 'story' => 73, 'moduleProduct' => 0, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 11, 'storyVision' => 'rnd,oa'],
        ['id' => 65, 'story' => 74, 'moduleProduct' => 0, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 12, 'storyVision' => 'rnd'],
        ['id' => 66, 'story' => 0, 'moduleProduct' => 0, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 0, 'storyVision' => ''],
        ['id' => 67, 'story' => 0, 'moduleProduct' => 11, 'project' => 21, 'execution' => 32, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 0, 'storyVision' => ''],
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true, 'project.bug' => true, 'task.view' => true],
        qualityRowsResponder(['bugs' => $rows, 'tasks' => $tasks])
    );
    $result = $harness->readBugs();
    $byId = [];
    foreach ($result['bugs'] as $bug) $byId[$bug['id']] = $bug;
    qualitySame(61, $byId[101]['task']);
    qualityTrue(!array_key_exists('unverifiedTask', $byId[101]), 'visible product task verified');
    qualitySame(64, $byId[104]['task']);
    qualityTrue(!array_key_exists('unverifiedTask', $byId[104]), 'rnd story vision task verified');
    qualitySame(66, $byId[106]['task']);
    qualityTrue(!array_key_exists('unverifiedTask', $byId[106]), 'independent task without module keeps tasks.php behavior');
    foreach ([102, 103, 105, 107] as $id) {
        qualitySame(0, $byId[$id]['task']);
        qualitySame(true, $byId[$id]['unverifiedTask'] ?? false);
    }
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([['project' => 21]], $result['projectIncomplete']);
});

qualityTest('collector bug scan skips relation diagnostics and keeps build gaps only', function (): void {
    $rows = [
        qualityBugRow(['id' => 101, 'story' => 41, 'task' => 51, 'resolvedBuild' => '']),
    ];
    $stories = [
        ['id' => 41, 'product' => 11, 'type' => 'story', 'deleted' => 0, 'vision' => 'rnd', 'shadow' => 0],
    ];
    $tasks = [
        ['id' => 51, 'story' => 0, 'moduleProduct' => 11, 'project' => 21, 'execution' => 31, 'owner' => 21,
            'deleted' => 0, 'isTpl' => 0, 'vision' => 'rnd', 'product' => 0, 'storyVision' => ''],
    ];
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true, 'project.bug' => true, 'story.view' => true, 'task.view' => true],
        qualityRowsResponder(['bugs' => $rows, 'stories' => $stories, 'tasks' => $tasks])
    );
    $harness->collection = ['products' => [11], 'projects' => [21]];
    $result = $harness->readBugs();
    qualitySame([], $result['incomplete']);
    qualitySame([], $result['projectIncomplete']);
    qualitySame(0, $result['bugs'][0]['story']);
    qualitySame(0, $result['bugs'][0]['task']);
    qualityTrue(!array_key_exists('unverifiedStory', $result['bugs'][0]), 'collector scan drops relation diagnostics');
    qualityTrue(!array_key_exists('unverifiedTask', $result['bugs'][0]), 'collector scan drops task diagnostics');
    qualitySame(2, count($harness->executedSql));
    foreach ($harness->executedSql as $sql) {
        qualityTrue(stripos($sql, TABLE_STORY) === false, 'collector scan must not query stories');
        qualityTrue(stripos($sql, TABLE_TASK) === false, 'collector scan must not query tasks');
    }
});

qualityTest('collector bug scan keeps build gaps for lifecycle facts', function (): void {
    $harness = new QualityHarness(
        ['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'bug.view' => true, 'project.bug' => true],
        qualityRowsResponder([
            'bugs' => [qualityBugRow(['id' => 101, 'product' => 11, 'project' => 21, 'execution' => 31,
                'story' => 41, 'task' => 51, 'resolvedBuild' => '301'])],
            'builds' => [],
        ])
    );
    $harness->collection = ['products' => [11], 'projects' => [21]];
    $result = $harness->readBugs();
    qualitySame([['product' => 11]], $result['incomplete']);
    qualitySame([['project' => 21]], $result['projectIncomplete']);
    qualitySame('', $result['bugs'][0]['resolvedBuild']);
});

qualityTest('project API status matches 22.6 while lifecycle and product keep the original status', function (): void {
    $rows = [];
    foreach ([
        ['active', 1, '', null, null],
        ['active', 1, 'postponed', null, null],
        ['active', 1, 'postponed', '2001-01-01', null],
        ['resolved', 0, '', '2025-10-06', '2025-10-07 00:01:00'],
        ['resolved', 0, '', '2025-10-06', '2025-10-06 23:59:00'],
        ['closed', 0, '', '0000-00-00', '2025-10-06 23:59:00'],
    ] as $i => [$status, $confirmed, $resolution, $deadline, $resolvedDate]) {
        $rows[] = qualityBugRow(compact('status','confirmed','resolution','deadline','resolvedDate') + ['id' => 101 + $i]);
    }
    $h = new QualityHarness(['products' => [11], 'projects' => [21], 'sprints' => [31]],
        ['bug.browse' => true, 'project.bug' => true, 'bug.view' => true], qualityRowsResponder(['bugs' => $rows]));
    $result = $h->readBugs(true);
    qualitySame(['confirmed', 'postponed', 'delay', 'delay', 'resolved', 'closed'], array_column($result['bugs'], 'projectStatus'));
    qualitySame(array_column($rows, 'status'), array_column($result['bugs'], 'status'));
    qualitySame(array_column($rows, 'status'), array_column($result['details'], 'status'));
    qualitySame([], array_column($h->readBugs()['bugs'], 'projectStatus'));
});

qualityTest('v1 bug title decodes native special characters', function (): void {
    $h = new QualityHarness(['products'=>[11],'projects'=>[21],'sprints'=>[31]],
        ['bug.browse'=>true,'bug.view'=>true],
        qualityRowsResponder(['bugs'=>[qualityBugRow(['title'=>'A &amp; B'])]]));
    $data=$h->readBugs();
    qualitySame('A & B', $data['bugs'][0]['title']);
    qualitySame('A & B', $data['details'][0]['title']);
});

if ($GLOBALS['quality_failed_count'] > 0) {
    echo "FAILED {$GLOBALS['quality_failed_count']} of {$GLOBALS['quality_test_count']} tests\n";
    exit(1);
}
echo "PASS {$GLOBALS['quality_test_count']} tests\n";
exit(0);
