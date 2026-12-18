import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const phpDir = join(root, "ops/zentao/custom/oztcore");
const read = readFileSync(join(phpDir, "read.php"), "utf8");
const access = readFileSync(join(phpDir, "access.php"), "utf8");
const projection = readFileSync(join(phpDir, "projection.php"), "utf8");
const detail = readFileSync(join(phpDir, "projection-detail.php"), "utf8");
const model = readFileSync(join(root, "src/core/model.ts"), "utf8");

function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `缺少方法 ${signature}`);
  const open = source.indexOf("{", start);
  assert.ok(open > start, `方法缺少方法体 ${signature}`);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`方法未闭合 ${signature}`);
}

test("普通多产品投影与单人通知投影同样返回可信最新指派时间并保留改期事实", () => {
  // Both native projections share the same assignment and deadline-history queries.
  assert.doesNotMatch(detail, /noticeProduct/);
  assert.match(detail, /SELECT a\.objectID taskId,a\.id assignmentId,a\.date FROM ' \. TABLE_ACTION/);
  assert.match(detail, /\$tasks\[\$taskId\]\['assignmentAt'\] = \$this->timestamp\(\$r\['date'\]\);/);
  assert.doesNotMatch(detail, /assignmentAt'\]\s*=[^\n]*(?:time\(\)|\?\?)/);
  assert.match(projection, /'assignmentAt'=>null/);
  // Deadline history facts (including native reschedules) are not gated by noticeProduct.
  const deadlineAt = detail.indexOf('$deadlineRows = $this->rows(');
  assert.ok(deadlineAt > detail.indexOf('$assignments ='), "改期历史查询应在指派查询之后且无条件执行");
  assert.ok(deadlineAt > 0);
  assert.match(detail.slice(deadlineAt), /h\.field='deadline'/);
  assert.match(detail.slice(deadlineAt), /TASK_DEADLINE_HISTORY_INCOMPLETE/);
  assert.ok(access.includes("a.action IN ('assigned','opened')"));
  assert.ok(!access.includes("a.action='assigned'"));
});

test("任务投影保留原生 type，并批量投影原生团队、指派与改期历史", () => {
  assert.doesNotMatch(projection, /【评审】/);
  assert.doesNotMatch(projection, /str_starts_with\(/);
  assert.match(projection, /'type'\s*=>\s*\(string\)\$r\['type'\]/);
  for (const field of ["closedReason", "moduleId", "projectId", "assignmentId", "assignmentAt", "deadlineEvents"]) {
    assert.ok(model.includes(`${field}:`), `model.ts 应冻结 ${field}`);
    assert.ok(projection.includes(`'${field}'`), `projection.php 应投影 ${field}`);
  }
  assert.match(projection, /t\.module,t\.closedReason/);
  assert.match(projection, /'team'\s*=>\s*\[\]/);
  assert.match(detail, /TABLE_TASKTEAM/);
  assert.match(detail, /SELECT id,task,account,status,storyVersion,`order` AS teamOrder FROM/);
  assert.match(detail, /isset\(\$visibleAccounts\[\$productId\]\[\$account\]\)/);
  assert.match(detail, /TASK_TEAM_PARTIAL/);
  assert.match(detail, /TASK_TEAM_UNVERIFIED/);
  assert.match(detail, /TABLE_ACTION/);
  assert.match(detail, /action IN \('assigned','opened'\)/);
  assert.match(detail, /MAX\(id\) lastId/);
  assert.match(detail, /ON recent\.lastId=a\.id/);
  assert.match(detail, /GROUP BY objectID/);
  assert.match(detail, /h\.action=a\.id AND h\.field='deadline'/);
  assert.match(detail, /h\.`old` AS oldDeadline, h\.`new` AS newDeadline/);
  assert.match(detail, /ROW_NUMBER\(\) OVER \(PARTITION BY a\.objectID ORDER BY a\.id, h\.id\)/);
  assert.match(detail, /deadlineEventLimit/);
  assert.match(detail, /TASK_DEADLINE_HISTORY_INCOMPLETE/);
  assert.match(detail, /\$list\[\$i - 1\]\['to'\] !== \$list\[\$i\]\['from'\]/);
  assert.match(detail, /\$list\[\$count - 1\]\['to'\] !== \$task\['deadline'\]/);
  assert.doesNotMatch(detail, /LIMIT\s+1\b/i);
  for (const field of ["actionId", "actor", "at", "from", "to", "reason"]) {
    assert.ok(detail.includes(`'${field}'`), `deadlineEvent 应包含 ${field}`);
  }
});

test("bug 仅在可见对象上投影 feedbackBy 原文、resolvedBy 与 Asia/Shanghai 毫秒时间", () => {
  assert.match(projection, /feedbackBy,resolvedBy,openedDate FROM ' \. TABLE_BUG/);
  for (const field of ["feedbackBy", "resolvedBy", "openedAt"]) {
    assert.ok(model.includes(`${field}:`), `model.ts 应冻结 ${field}`);
    assert.ok(projection.includes(`'${field}'`), `projection.php 应投影 ${field}`);
  }
  assert.match(projection, /'feedbackBy'\s*=>\s*\(\$r\['feedbackBy'\] === null \|\| \$r\['feedbackBy'\] === ''\) \? null : \(string\)\$r\['feedbackBy'\]/);
  assert.match(projection, /\$resolvedBy=\$this->accountName\(\$r\['resolvedBy'\]\)/);
  assert.match(projection, /'openedAt'\s*=>\s*\$this->timestamp\(\$r\['openedDate'\]\)/);
  assert.match(detail, /new DateTimeZone\('Asia\/Shanghai'\)/);
  assert.match(detail, /\(int\)\$m\[1\] <= 1970/);
  assert.match(detail, /checkdate/);
  assert.match(projection, /RESOLVED_BY_UNVERIFIED/);
});

test("story.review 只依据当前版本原生评审行与当前有效结论，不把任务评审冒充通过", () => {
  assert.match(projection, /\$this->storyReviews\(\$stories\)/);
  assert.match(detail, /TABLE_STORYREVIEW/);
  assert.match(detail, /s\.id=r\.story AND s\.version=r\.version/);
  assert.match(detail, /SELECT r\.story,r\.version,r\.reviewer,r\.result,r\.reviewDate/);
  for (const action of [
    "submitreview", "reviewed", "reviewpassed", "reviewrejected",
    "reviewclarified", "reviewreverted", "recalled", "recalledchange",
  ]) {
    assert.ok(detail.includes(`'${action}'`), `评审动作应包含 ${action}`);
  }
  assert.match(detail, /h\.action=a\.id AND h\.field='version'/);
  assert.match(detail, /reviewConclusion/);
  assert.match(detail, /superreviewer/);
  assert.match(detail, /allPass/);
  assert.match(detail, /validRows/);
  assert.match(detail, /latestIsTerminal/);
  const reviewBody = methodBody(detail, "private function storyReviews(");
  assert.doesNotMatch(reviewBody, /\btask\b|\btitle\b|任务|【评审】/i);
  assert.doesNotMatch(projection, /'review'\s*:/);
  const resultBody = methodBody(detail, "private function reviewConclusion(");
  assert.match(resultBody, /reviewpassed/);
  assert.match(resultBody, /reviewrejected/);
  assert.match(resultBody, /return 'invalid'/);
});

test("新增查询保持只读、固定批量、参数只来自已校验 ID，不逐行 SQL", () => {
  for (const source of [access, projection, detail]) {
    assert.doesNotMatch(source, /\$_(?:GET|POST|REQUEST|COOKIE|SERVER)\b/);
    assert.doesNotMatch(source, /\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|DROP\s+TABLE|ALTER\s+TABLE|TRUNCATE\s+TABLE|REPLACE\s+INTO)\b/i);
  }
  assert.match(detail, /\$taskIds = \$this->ids\(array_keys\(\$tasks\)\);/);
  assert.match(detail, /\$storyIds = \$this->ids\(array_keys\(\$stories\)\);/);
  const taskBody = methodBody(detail, "private function taskDetails(");
  assert.equal(taskBody.match(/\$this->rows\(/g)?.length ?? 0, 3);
  const reviewBody = methodBody(detail, "private function storyReviews(");
  assert.equal(reviewBody.match(/\$this->rows\(/g)?.length ?? 0, 3);
  assert.match(taskBody, /WHERE task IN \(\$taskIds\)/);
  assert.match(taskBody, /objectID IN \(\$taskIds\)/);
  assert.match(reviewBody, /WHERE r\.story IN \(\$storyIds\)/);
  assert.match(reviewBody, /objectID IN \(\$storyIds\)/);
  assert.match(detail, /`order`/);
  assert.doesNotMatch(projection, /WHERE[^"']*\.\s*\$_[A-Z]/);
});

test("原生内容变化全部进入行 revision 与实时 visibility 指纹", () => {
  assert.match(detail, /\$task\['revision'\] = hash\('sha256', json_encode\(\[/);
  assert.match(detail, /\$task\['revision'\], \$task\['status'\], \$task\['team'\], \$task\['assignmentId'\], \$task\['assignmentAt'\], \$task\['deadlineEvents'\], \$task\['gaps'\]/);
  assert.match(detail, /\$story\['revision'\] = hash\('sha256', json_encode\(\[\$story\['revision'\], \$review\]/);
  for (const marker of [
    "TABLE_TASKTEAM", "TABLE_STORYREVIEW", "TABLE_HISTORY",
    "a.action IN ('assigned','opened')", "h.field='deadline'", "h.field='version'",
    "feedbackBy,resolvedBy,openedDate", "closedReason", "reviewedBy,reviewedDate",
  ]) {
    assert.ok(access.includes(marker), `access.php revision 应覆盖 ${marker}`);
  }
  assert.match(access, /SELECT \$index source/);
  const sources = [...access.matchAll(/SELECT\s+(\d+)\s+source/g)].map((m) => Number(m[1]));
  assert.deepEqual(sources, [15, 16, 17, 18, 19, 20]);
  assert.equal(new Set(sources).size, sources.length);
  assert.match(access, /h\.`old`,h\.`new`/);
  assert.match(access, /tt\.`order`/);
});

test("读快照区分授权范围变化与普通内容变化，并保留检查接口语义", () => {
  const authorizeAt = read.indexOf("$before = $this->authorize($includeRows);");
  const policyAt = read.indexOf("$beforePolicy = $this->policyEpoch;");
  const rowsAt = read.indexOf("$payload = $includeRows ? $this->projectRows() : [];");
  assert.ok(authorizeAt >= 0 && policyAt > authorizeAt && rowsAt > policyAt);
  assert.match(read, /if \(\$beforePolicy !== \$this->policyEpoch\) \$this->fail\(409, 'read_scope_changed'\);/);
  assert.match(read, /if \(\$before !== \(\$includeRows \? \$visibility : \$this->policyEpoch\)\) \$this->fail\(503, 'read_snapshot_changed'\);/);
  const native = readFileSync(join(root, "src/api/native.ts"), "utf8");
  assert.match(native, /data\.gaps\.includes\("read_snapshot_changed"\)/);
  assert.match(native, /status===409\)changed\(\)/);
});

test("任务投影输出原生 finishedBy 且只保留可见成员，并进入 revision", () => {
  assert.ok(model.includes("finishedBy:person.nullable().optional()"));
  assert.match(projection, /t\.module,t\.closedReason,t\.finishedBy/);
  assert.match(projection, /\$finishedBy=\$this->accountName\(\$r\['finishedBy'\]\)/);
  assert.match(projection, /if \(\$finishedBy !== null && !isset\(\$visibleAccounts\[\$p\]\[\$finishedBy\]\)\) \$finishedBy = null;/);
  assert.match(projection, /'finishedBy'\s*=>\s*\$finishedBy/);
  assert.doesNotMatch(projection, /'finishedBy'\s*=>\s*\$this->accountName\(\$r\['assignedTo'\]\)/);
  assert.match(access, /closedReason,finishedBy/);
});

test("原生项目限制隐藏执行或任务时报告覆盖缺口，隐藏对象明细不出范围", () => {
  assert.match(projection, /\$productGaps = \$productRowIndex = \[\];/);
  assert.match(projection, /if \(!\$this->projectCan\(\$project, 'execution', 'view'\)\) \{/);
  assert.match(projection, /if \(!\$this->projectCan\(\$project,'task','view'\) \|\| !\$this->projectCan\(\$project,'execution','task'\)\) \{/);
  assert.match(projection, /if \(isset\(\$products\[\$p\]\)\) \$productGaps\[\$p\] = true;/);
  assert.match(projection, /\$rows\[\$index\]\['gaps'\]\[\] = 'TASK_PROGRESS_PARTIAL';/);
  assert.doesNotMatch(projection, /'TASK_PROGRESS_PARTIAL'\s*\./);
  assert.doesNotMatch(projection, /TASK_PROGRESS_PARTIAL[^;]*\$(?:r|p)\[/);
});

test("无需求和模块的独立任务，仅以完整执行关联中唯一的产品归属提供只读明细", () => {
  assert.match(projection, /SELECT project,MIN\(product\) product FROM ' \. TABLE_PROJECTPRODUCT \./);
  assert.match(projection, /WHERE project IN \(\$sprintIds\) GROUP BY project HAVING COUNT\(DISTINCT product\)=1 AND MIN\(product\)>0/);
  assert.match(projection, /soleProduct\.project=t\.execution/);
  assert.match(projection, /IF\(t\.story=0 AND t\.module=0,soleProduct\.product,\$taskProduct\)/);
  assert.match(projection, /if \(!\$p\) \{ \$gaps\[\]='TASK_PRODUCT_UNVERIFIED'; continue; \}/);
  assert.match(projection, /\$executions\[\$e\]\[\$p\]\['projectId'\] !== \$project/);
  assert.match(projection, /\$actions=\[\];\s*(?:\/\/[^\n]*\n\s*)?if \(\(int\)\$r\['story'\] > 0 \|\| \(int\)\$r\['module'\] > 0\)/);
  assert.match(access, /SELECT id,project,product,branch FROM ' \. TABLE_PROJECTPRODUCT/);
  assert.match(projection, /if \(\$unmarkedProductGaps\) \$gaps\[\] = 'TASK_PROGRESS_PARTIAL';/);
});

test("高版本需求缺少匹配版本历史边界或时间无效时不能沿用旧评审动作", () => {
  assert.match(detail, /SELECT a\.objectID AS storyId,a\.id AS actionId,h\.`new` AS newVersion,a\.date AS actionDate/);
  assert.match(detail, /private function reviewVersion/);
  assert.match(detail, /preg_match\('\/\\A\[1-9\]\\d\{0,9\}\\z\/'/);
  assert.match(detail, /if \(\$entry\['version'\] !== \$version \|\| \$entry\['id'\] < 1\) continue;/);
  assert.match(detail, /if \(\$boundary === null \|\| \$boundaryAt === null\)/);
  assert.match(detail, /PHP_INT_MAX/);
  assert.match(detail, /SELECT id,objectID,action,extra,date AS actionDate FROM/);
  assert.match(detail, /'at' => \$this->timestamp\(\$r\['actionDate'\]\)/);
  assert.match(detail, /if \(\$action\['at'\] === null\)/);
  assert.match(detail, /\$roundTimeValid = false;/);
  assert.match(detail, /if \(\$roundStartAt !== null && \$reviewAt < \$roundStartAt\) \$validRows = false;/);
  assert.match(detail, /if \(\$terminal !== null && \$latestReviewAt !== null && \$latestReviewAt > \$terminal\['at'\]\) \$validRows = false;/);
  assert.match(detail, /\$anyClarify = true/);
  assert.match(detail, /\$roundTimeValid && \$terminal !== null && \$latestIsTerminal && \$validRows/);
  assert.match(detail, /\$review = \['version' => \$version, 'result' => \$result, 'actionId' => \$actionId\];/);
});

test("版本历史动作归属与时间影响授权指纹，范围覆盖不返回隐藏执行明细",()=>{
  assert.ok(access.includes("h.`new`,a.objectID,a.date"));
  assert.ok(projection.includes("SELECT DISTINCT pp.product FROM"));
  assert.ok(projection.includes("e.id NOT IN ($sprintIds) OR e.project NOT IN ($projectIds)"));
  assert.ok(projection.includes("!isset($productRowIndex[$row['productId']])"));
});

test("普通产品空分支保留主干需求，其他分支精确匹配，需求可见性和数据版本同时复核", () => {
  assert.ok(projection.includes("$r['productType'] === 'normal' && $branch === '0'"));
  assert.ok(projection.includes("$branch === '0' || in_array($branch, explode(',', $branches), true)"));
  assert.ok(projection.includes("if (!$matches || !isset($stories[$s]))"));
  assert.ok(projection.includes("s.product=p.product"));
  assert.ok(access.includes("[TABLE_PRODUCT, 'id,name,status,type'"));
});

test("需求变更按本人确认版本标记 changed，不恢复已关闭或取消的任务，执行归属缺失则提示进度缺口", () => {
  assert.ok(detail.includes("if ($r['account'] === $this->account) $confirmedVersions[$taskId]"));
  assert.ok(detail.includes("$confirmedVersions[$taskId] ?? $task['storyVersion'] ?? 0"));
  assert.ok(detail.includes("$story = $stories[$task['storyId']] ?? null;"));
  assert.ok(detail.includes("$story['status'] === 'active'"));
  assert.ok(detail.includes("$latest > $confirmed && !in_array($task['status'], ['cancel','closed'], true)"));
  assert.ok(detail.includes("$task['status'] = 'changed';"));
  assert.ok(access.includes("tt.status,tt.storyVersion,tt.`order`"));
  assert.match(projection, /if \(!isset\(\$executions\[\$e\]\[\$p\]\) [^\n]+ \{\s*if \(isset\(\$products\[\$p\]\)\) \$productGaps\[\$p\] = true;\s*continue;/);
});

test("已删除需求只影响可见任务的待确认状态，不对外提供被删需求及其版本", () => {
  assert.ok(projection.includes("IF(s.deleted=\\'1\\' AND s.status=\\'active\\',s.version,0) deletedStoryVersion"));
  assert.ok(projection.includes("unset($r['deletedStoryVersion']);"));
  assert.ok(projection.includes("'storyId'=>isset($stories[$r['story']]) ? (int)$r['story'] : null"));
  assert.ok(detail.includes("$deletedStoryVersions[$taskId] ?? 0"));
  assert.doesNotMatch(projection, /['"]deletedStoryVersion['"]\s*=>/);
});
