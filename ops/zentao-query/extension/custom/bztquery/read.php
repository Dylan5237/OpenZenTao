<?php
declare(strict_types=1);

require_once __DIR__ . '/access.php';
require_once __DIR__ . '/activity.php';
require_once __DIR__ . '/catalog.php';
require_once __DIR__ . '/stories.php';
require_once __DIR__ . '/tasks.php';
require_once __DIR__ . '/quality.php';

final class BztQueryDenied extends RuntimeException {}

/** CR-025. 所有查询都在禅道的当前会话内，禁止传账号、SQL、表名或任意筛选字段。 */
final class BztQuery
{
    use BztQueryAccess, BztQueryCatalog, BztQueryStories, BztQueryTasks, BztQueryQuality, BztQueryActivity;

    private const PARTS = ['overview', 'progress', 'check', 'catalog', 'directory', 'plans', 'stories', 'details', 'tasks', 'taskDetails', 'bugs', 'releases', 'mine', 'activity'];
    private readonly string $account;
    private array $scopes = [];
    private array $privileges = [];
    private ?array $collection = null;

    private function __construct(private readonly object $app)
    {
        $token = $_SERVER['HTTP_TOKEN'] ?? '';
        $user = $app->user ?? null;
        if (!preg_match('/\A[a-zA-Z0-9,-]{16,128}\z/', $token) || !hash_equals(session_id(), $token)
            || empty($user->id) || empty($user->account) || $user->account === 'guest') {
            $this->fail(401, 'native_token_required');
        }
        if (commonModel::isTutorialMode() || !empty($user->admin)) $this->fail(403, 'ordinary_employee_required');
        $this->account = $user->account;
        if ($app->config->edition !== 'open' || $app->config->version !== '22.6'
            || $app->config->vision !== 'rnd' || $app->config->db->driver !== 'mysql'
            || !empty($app->slaveDBH)) $this->fail(503, 'unsupported_runtime');
    }

    public static function run(object $app, bool $collect = false): void
    {
        $uri = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH);
        if (($app->apiVersion ?? '') !== 'v2' || !is_string($uri) || !str_ends_with($uri, $collect ? '/api.php/v2/my/bztcollect' : '/api.php/v2/my/bztquery')) {
            http_response_code(404);
            return;
        }
        header('Cache-Control: no-store, private');
        header('Content-Type: application/json');
        $started = hrtime(true);
        try {
            $reader = new self($app);
            [$part, $product] = $reader->parameters($collect);
            // 仅在该请求的原生权限模型上禁用 DAO 结果复用。外部更新可能未触发
            // 22.6 的表缓存时戳；仍须把实时授权范围与原生会话交叉检查。
            $original = [];
            try {
                foreach (['user', 'product', 'project', 'execution', 'stakeholder', 'holiday', 'common'] as $module) {
                    $dao = $app->control->loadModel($module)->dao;
                    $original[spl_object_id($dao)] ??= [$dao, $dao->cache];
                    $dao->cache = null;
                }
                $data = $reader->batch($part, $product);
            } finally {
                foreach ($original as [$dao, $cache]) $dao->cache = $cache;
            }
            $body = json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG);
            if (strlen($body) > 33554432 || hrtime(true) - $started > 5000000000) $reader->fail(503, 'response_budget');
            $status = 200;
        } catch (Throwable $error) {
            $denied = $error instanceof BztQueryDenied;
            $status = $denied ? $error->getCode() : 503;
            $body = json_encode(['version' => 1, 'complete' => false, 'gaps' => [
                $denied ? $error->getMessage() : 'read_unavailable'
            ]], JSON_THROW_ON_ERROR);
        }
        http_response_code($status);
        header('Vary: Accept-Encoding');
        if ($status === 200 && strlen($body) >= 4096 && function_exists('gzencode')
            && !filter_var(ini_get('zlib.output_compression'), FILTER_VALIDATE_BOOLEAN)
            && (int)ini_get('zlib.output_compression') === 0
            && preg_match('/(?:^|,)\s*gzip\s*(?:,|$)/i', $_SERVER['HTTP_ACCEPT_ENCODING'] ?? '')) {
            $encoded = gzencode($body, 2);
            if (is_string($encoded)) {
                $body = $encoded;
                header('Content-Encoding: gzip');
            }
        }
        throw EndResponseException::create($body);
    }

    private function parameters(bool $collect): array
    {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') $this->fail(405, 'method_not_allowed');
        if (!empty($_SERVER['HTTP_COOKIE']) || !empty($_SERVER['CONTENT_LENGTH'])
            || !empty($_SERVER['HTTP_TRANSFER_ENCODING'])) $this->fail(400, 'invalid_request');
        $query = $_SERVER['QUERY_STRING'] ?? '';
        if ($collect) {
            // 数字清单只能收窄当前 Token 原有的权限，不能传入账号、SQL、表名或动态字段。
            if (strlen($query) > 4096 || !preg_match('/\Apart=(catalog|directory|tasks|taskDetails|bugs|check)&products=([0-9.]+)&projects=([0-9.]+)\z/', $query, $matches)) {
                $this->fail(400, 'invalid_request');
            }
            $this->collection = [
                'products' => $this->collectionIds($matches[2]),
                'projects' => $this->collectionIds($matches[3]),
            ];
            return [$matches[1], 0];
        }
        if (str_starts_with($query, 'part=hints&blocks=')) {
            if (strlen($query) > 1041 || !preg_match('/\Apart=hints&blocks=([1-9][0-9]{0,6}(?:\.[1-9][0-9]{0,6}){0,127})\z/', $query, $matches)) {
                $this->fail(400, 'invalid_request');
            }
            $prior = 0;
            foreach (explode('.', $matches[1]) as $value) {
                $block = (int)$value;
                if ($block <= $prior || $block > 8388608) $this->fail(400, 'invalid_request');
                $this->hintBlocks[] = $prior = $block;
            }
            return ['hints', 0];
        }
        if (strlen($query) > 64 || !preg_match('/\Apart=([a-zA-Z]+)(?:&product=([1-9][0-9]{0,9}))?\z/', $query, $matches)
            || !in_array($matches[1], self::PARTS, true)
            || ($matches[1] !== 'details' && isset($matches[2]))
            || (int)($matches[2] ?? 0) > 4294967295) $this->fail(400, 'invalid_request');
        return [$matches[1], (int)($matches[2] ?? 0)];
    }

    private function collectionIds(string $list): array
    {
        if ($list === '0') return [];
        $ids = [];
        foreach (explode('.', $list) as $id) {
            if (!preg_match('/\A[1-9][0-9]{0,9}\z/', $id) || (int)$id > 4294967295 || isset($ids[$id])) {
                $this->fail(400, 'invalid_scope');
            }
            $ids[$id] = (int)$id;
        }
        return $ids;
    }

    // 完整页面的两个固定组合分别提交同一授权快照。单个功能无权时保留 null，
    // 不影响已授权的其他来源。SQL 错误、超限和权限变化仍使整批失败。
    private function grouped(array $names): array
    {
        $result = [];
        foreach ($names as $name) {
            try {
                $result[$name] = match ($name) {
                    'catalog'   => $this->catalog(),
                    'directory' => $this->directory(),
                    'plans'     => $this->plans(),
                    'stories'   => $this->stories(),
                    'details'   => $this->details(0, true),
                    'tasks'     => $this->taskList(true),
                    'bugs'      => $this->qualityScope(true),
                };
            } catch (BztQueryDenied $error) {
                if ($error->getCode() !== 403) throw $error;
                $result[$name] = null;
            }
        }
        return $result;
    }

    private function batch(string $part, int $product): array
    {
        $db = $this->app->dbh;
        if ($db->inTransaction() || $db->exec('START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT') === false) {
            $this->fail(503, 'read_snapshot_unavailable');
        }
        try {
            $revision = $this->authorize($part);
            if ($product && !in_array($product, $this->scope('products'), true)) $this->fail(403, 'native_product_denied');
            $fullScope = $this->scopes;
            if ($this->collection && $part !== 'bugs') {
                $limited = array_values(array_intersect($this->scope('projects'), $this->collection['projects']));
                $projects = $this->ids($limited);
                $sprints = $this->ids($this->scope('sprints'));
                $this->scopes['projects'] = $limited;
                $this->scopes['sprints'] = array_map('intval', array_column($this->rows('SELECT id FROM ' . TABLE_PROJECT .
                    " WHERE id IN ($sprints) AND project IN ($projects) ORDER BY id"), 'id'));
            }
            $payload = match ($part) {
                'overview'    => $this->grouped(['directory', 'catalog', 'plans', 'stories', 'details']),
                'progress'    => $this->grouped(['tasks', 'bugs']),
                'check'       => [],
                'activity'    => $this->activity(),
                'hints'       => ['hints' => $this->indexRows(false)],
                'catalog'     => $this->catalog(),
                'directory'   => $this->directory(),
                'plans'       => $this->plans(),
                'stories'     => $this->stories(),
                'details'     => $this->details($product),
                'tasks'       => $this->taskList(),
                'taskDetails' => $this->taskDetails(),
                'bugs'        => $this->qualityScope(),
                'releases'    => $this->releaseScope(),
                'mine'        => $this->mine(),
            };
            $this->scopes = $fullScope;
        } finally {
            if (!$db->rollBack()) $this->fail(503, 'read_snapshot_unavailable');
        }
        // 退出一致性快照再检测撤权和对象迁移。复核异常不得交付刚取到的行。
        if ($revision !== $this->revision()) $this->fail(409, 'read_scope_changed');
        return ['version' => 1, 'part' => $part, 'account' => $this->account,
                'viewer' => (int)$this->app->user->id, 'revision' => $revision,
                'complete' => true, 'payload' => (object)$payload];
    }

    private function rows(string $sql, array $params = []): array
    {
        if (!str_starts_with(ltrim($sql), 'SELECT ')) $this->fail(503, 'invalid_projection');
        $db = $this->app->dbh;
        $statement = $db->prepare("SET STATEMENT max_statement_time=1.5, lock_wait_timeout=1
            FOR $sql LIMIT 100001 ROWS EXAMINED 2000000");
        if (!$statement || !$statement->execute($params)) $this->fail(503, 'read_unavailable');
        $rows = $statement->fetchAll(PDO::FETCH_ASSOC);
        $statement->closeCursor();
        $warnings = $db->query('SHOW WARNINGS');
        if (!$warnings || $warnings->fetch(PDO::FETCH_ASSOC) || count($rows) > 100000) {
            $this->fail(503, 'row_budget_or_warning');
        }
        return $rows;
    }

    private function ids(array $values): string
    {
        $ids = [];
        foreach ($values as $value) {
            if (!ctype_digit((string)$value) || (int)$value < 1 || (int)$value > 4294967295) $this->fail(409, 'invalid_scope');
            $ids[(int)$value] = (int)$value;
        }
        return $ids ? implode(',', $ids) : '0';
    }

    private function fail(int $status, string $reason): never
    {
        throw new BztQueryDenied($reason, $status);
    }
}
