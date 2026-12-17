<?php
declare(strict_types=1);

require_once __DIR__ . '/access.php';
require_once __DIR__ . '/projection.php';

final class OztDenied extends RuntimeException {}

/** One fixed projection and one independent current-authorization check. */
final class OztNative
{
    use OztNativeAccess, OztProjection;
    private readonly string $account;
    private array $scopes = [];
    private array $privileges = [];
    private string $policyEpoch;
    private ?int $noticeProduct = null;
    private array $feedbackKeys = [];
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
        if (isset($_SERVER['HTTP_X_OZT_NOTICE_PRODUCT'])) {
            $value = $_SERVER['HTTP_X_OZT_NOTICE_PRODUCT'];
            if (!preg_match('/\A[1-9][0-9]{0,9}\z/', $value) || (int)$value > 4294967295) $this->fail(400, 'invalid_product');
            $this->noticeProduct = (int)$value;
        }
        if ($app->config->edition !== 'open' || $app->config->version !== '22.6'
            || $app->config->vision !== 'rnd' || $app->config->db->driver !== 'mysql'
            || !empty($app->slaveDBH)) $this->fail(503, 'unsupported_runtime');
    }

    public static function run(object $app): void
    {
        $uri = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH);
        if (($app->apiVersion ?? '') !== 'v2' || !is_string($uri) || !str_ends_with($uri, '/api.php/v2/my/oztcore')) {
            http_response_code(404);
            return;
        }
        header('Cache-Control: no-store, private');
        header('Content-Type: application/json');
        $started = hrtime(true);
        try {
            $reader = new self($app);
            $query = $_SERVER['QUERY_STRING'] ?? '';
            if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET' || !empty($_SERVER['HTTP_COOKIE'])
                || !empty($_SERVER['CONTENT_LENGTH']) || !empty($_SERVER['HTTP_TRANSFER_ENCODING'])
                || !in_array($query, ['part=check', 'part=snapshot'], true)) $reader->fail(400, 'invalid_request');
            // 仅在该请求的原生权限模型上禁用 DAO 结果复用。外部更新可能未触发
            // 22.6 的表缓存时戳；仍须把实时授权范围与原生会话交叉检查。
            $original = [];
            try {
                foreach (['user', 'product', 'project', 'execution', 'stakeholder', 'holiday', 'common'] as $module) {
                    $dao = $app->control->loadModel($module)->dao;
                    $original[spl_object_id($dao)] ??= [$dao, $dao->cache];
                    $dao->cache = null;
                }
                $data = $reader->batch($query === 'part=snapshot');
            } finally {
                foreach ($original as [$dao, $cache]) $dao->cache = $cache;
            }
            $body = json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG);
            if (strlen($body) > 33554432 || hrtime(true) - $started > 9000000000) $reader->fail(503, 'response_budget');
            if ($reader->noticeProduct !== null) header('X-OZT-Notice-Product: ' . $reader->noticeProduct);
            $status = 200;
        } catch (Throwable $error) {
            $denied = $error instanceof OztDenied;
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


    private function batch(bool $includeRows): array
    {
        $db = $this->app->dbh;
        if ($db->inTransaction() || $db->exec('START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT') === false) {
            $this->fail(503, 'read_snapshot_unavailable');
        }
        try {
            $before = $this->authorize($includeRows);
            $beforePolicy = $this->policyEpoch;
            $payload = $includeRows ? $this->projectRows() : [];
        } finally {
            if (!$db->rollBack()) $this->fail(503, 'read_snapshot_unavailable');
        }
        // A snapshot needs a matching object digest on both sides of the projection.
        // A check returns no rows. Keep both policy checks and compute its live
        // object digest once, after the transaction. Core compares that digest
        // to the original snapshot before releasing any page or receipt.
        $visibility = $this->revision();
        if ($beforePolicy !== $this->policyEpoch) $this->fail(409, 'read_scope_changed');
        if ($before !== ($includeRows ? $visibility : $this->policyEpoch)) $this->fail(503, 'read_snapshot_changed');
        return ['account' => $this->account, 'revision' => $this->policyEpoch, 'visibility' => $visibility] + $payload;
    }

    private function rows(string $sql, array $params = [], bool $objectProof = false): array
    {
        if (!str_starts_with(ltrim($sql), 'SELECT ')) $this->fail(503, 'invalid_projection');
        $db = $this->app->dbh;
        // The single live proof covers 21 sources. Keep it atomic and bounded separately.
        $seconds = $objectProof ? '3.5' : '1.5';
        $statement = $db->prepare("SET STATEMENT max_statement_time=$seconds, lock_wait_timeout=1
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
        throw new OztDenied($reason, $status);
    }
}
