import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildReasonCountSql,
  buildRound2PreconditionSql,
  buildRound2ProbeSql,
  buildRound2Sql,
  loadRound2,
  ROUND2_NOTE,
  verifyReason,
  verifyRound2Probe,
} from "../../ops/lab/round2-fixtures.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = readFileSync(join(root, "ops/lab/round2-fixtures.mjs"), "utf8");
const ids = { productId: 1, executionId: 2, projectId: 1, planId: 1 };
const prefix = "0123456789abcdef0123456789abcdef";
const tag = `OZTR2-${prefix}-`;
const forbiddenSql = /\b(UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|GRANT|CREATE|LOAD|CALL|OUTFILE|INFILE|LOAD_FILE)\b/i;
const statementAllowed = /^(?:START TRANSACTION;|COMMIT;|INSERT INTO |SET @|SELECT )/;

function assertStaticSqlSafe(sql, label) {
  for (const line of sql.split(/\r?\n/).filter(Boolean)) {
    assert.ok(statementAllowed.test(line), `${label} 出现非固定语句: ${line.slice(0, 80)}`);
    assert.doesNotMatch(line, forbiddenSql, `${label} 出现禁止语句: ${line.slice(0, 80)}`);
  }
}

function validRound2Probe() {
  return {
    productOk: 1,
    executionOk: 1,
    projectOk: 1,
    executionProductLink: 1,
    planOk: 1,
    storyId: 10,
    storyCount: 1,
    storySpecCount: 1,
    projectStoryLinks: 1,
    planStoryLinks: 1,
    moduleId: 41,
    moduleCount: 1,
    taskMarkerCount: 6,
    taskDoneId: 11,
    taskDone: 1,
    taskCancelId: 12,
    taskCancel: 1,
    taskClosedCancelId: 13,
    taskClosedCancel: 1,
    taskClosedEmptyId: 14,
    taskClosedEmpty: 1,
    multiId: 31,
    multiTaskDetails: "31/multi/alice/doing/0/41",
    multiTeamCount: 2,
    multiTeamDetails: "alice:doing:0,bob:doing:1",
    linearId: 32,
    linearTaskDetails: "32/linear/bob/doing/0/41",
    linearTeamCount: 2,
    linearTeamDetails: "bob:doing:0,alice:wait:1",
    bugMarkerCount: 4,
    bugOpenedUtc8Count: 4,
    releasedBugId: 51,
    releasedBugState: "resolved/fixed/alice/alice/61/sample-b,sample-a,sample-b/0",
    unreleasedBugId: 52,
    unreleasedBugState: "resolved/fixed/alice/alice//sample-b,sample-a,sample-b/0",
    activeBugId: 53,
    activeBugState: "active/alice//sample-b/0",
    missingBugId: 54,
    missingBugState: "active/alice//EMPTY/0",
    releasedBuildId: 61,
    releasedBuildDetails: "61/1/1/2/alice/51",
    releaseId: 71,
    releaseDetails: "71/1/1/normal/2025-06-15/2025-06-15/61/51",
  };
}

test("仅导出函数与固定构造器，无 CLI 参数或通用 SQL 入口，运行时保护与 fixtures 一致", () => {
  assert.equal(typeof loadRound2, "function");
  assert.equal(loadRound2.length, 0);
  assert.equal(typeof verifyReason, "function");
  assert.equal(verifyReason.length, 3);
  assert.match(source, /import \{ getLab \} from "\.\.\/\.\.\/scripts\/lab-context\.mjs";/);
  assert.match(source, /const lab = getLab\(\);/);
  assert.ok(source.indexOf("const lab = getLab();") < source.indexOf("const containerId = lockDbContainerId();"));
  assert.match(source, /function lockDbContainerId\(\)[\s\S]*inspectDbContainer\(DB_CONTAINER\)[\s\S]*inspectDbContainer\(byName\)/);
  assert.match(source, /\["exec", "-i", containerId, "sh", "-c", MYSQL_SHELL\]/);
  assert.match(source, /input: sql/);
  assert.match(source, /MYSQL_PWD="\$MARIADB_ROOT_PASSWORD" exec mariadb -uroot --database=zentao/);
  assert.doesNotMatch(source, /process\.env/);
  assert.doesNotMatch(source, /node:fs|readFile|writeFile|\.local|db\.env|runtime\.json|credentials\.json/);
  assert.doesNotMatch(source, /mysql:host|--host|--password|(?:^|\s)-p\s|-e\s+MARIADB|--env/);
  assert.doesNotMatch(source, /"run"|"rm"|"network"|"compose"|"volume"|"kill"/);
  assert.doesNotMatch(source, /spawn\(/);
  assert.doesNotMatch(source, /JSON\.stringify\(lab\)/);
  assert.doesNotMatch(source, /process\.(?:argv|stdout|stderr)|console\./);
  assert.doesNotMatch(source, /export\s+(?:async\s+)?function\s+(?:runSql|execSql|executeSql|runMysql|main)\b/);
  assert.match(ROUND2_NOTE, /not evidence of native write success/);
  const loadBody = source.slice(source.indexOf("export function loadRound2("), source.indexOf("export function verifyReason("));
  assert.match(loadBody, /const lab = getLab\(\);/);
  assert.match(loadBody, /randomBytes\(PREFIX_BYTES\)\.toString\("hex"\)/);
  assert.match(loadBody, /buildRound2Sql\(ids, prefix\)/);
  assert.match(loadBody, /note: ROUND2_NOTE/);
  const reasonBody = source.slice(source.indexOf("export function verifyReason("));
  assert.match(reasonBody, /const lab = getLab\(\);/);
  assert.match(reasonBody, /lockDbContainerId\(\)/);
  assert.match(reasonBody, /readOnly: true/);
  assert.match(reasonBody, /return count === 1;/);
  assert.doesNotMatch(reasonBody, /console\.|process\.stdout|process\.stderr/);
});

test("round2 固定 SQL 仅事务 INSERT，包含指定合成数据并满足原生投影关联", () => {
  const sql = buildRound2Sql(ids, prefix);
  assertStaticSqlSafe(sql, "round2");
  assert.doesNotMatch(sql, /\b(zt_storyreview|zt_bugreview|zt_action|zt_history)\b/i);
  const lines = sql.split("\n").filter(Boolean);
  const count = (start) => lines.filter((line) => line.startsWith(start)).length;
  assert.equal(count("INSERT INTO zt_story ("), 1);
  assert.equal(count("INSERT INTO zt_storyspec "), 1);
  assert.equal(count("INSERT INTO zt_projectstory "), 1);
  assert.equal(count("INSERT INTO zt_planstory "), 1);
  assert.equal(count("INSERT INTO zt_module "), 1);
  assert.equal(count("INSERT INTO zt_task ("), 6);
  assert.equal(count("INSERT INTO zt_taskteam ("), 2);
  assert.equal(count("INSERT INTO zt_bug ("), 4);
  assert.equal(count("INSERT INTO zt_build ("), 1);
  assert.equal(count("INSERT INTO zt_release "), 1);
  assert.equal(lines[0], "START TRANSACTION;");
  assert.equal(lines[lines.length - 1], "COMMIT;");

  const storyLine = lines.find((line) => line.startsWith("INSERT INTO zt_story ("));
  assert.match(storyLine, new RegExp(`'${tag}STORY'`));
  assert.match(storyLine, /, 'story', 'feature', 2, '3\.00', 'active', 'planned', 'alice', /);
  assert.match(storyLine, /, 1, 'rnd', 0\);$/);
  assert.match(sql, new RegExp(`INSERT INTO zt_projectstory [^\\n]*VALUES \\(2, 1, 0, @story, 1, 0\\);`));
  assert.match(sql, new RegExp(`INSERT INTO zt_planstory [^\\n]*VALUES \\(1, @story, 0\\);`));
  assert.match(sql, new RegExp(`INSERT INTO zt_module [^\\n]*VALUES \\(1, 0, '${tag}MODULE', 0, '0,', 1, 0, 'story', 'alice', 0\\);`));

  const taskLine = (name) => lines.find((line) => line.startsWith("INSERT INTO zt_task (") && line.includes(`'${tag}TASK-${name}'`));
  const done = taskLine("DONE");
  assert.match(done, new RegExp(`, 0, @story, 1, '${tag}TASK-DONE', 'devel', 'single', 2, 2\.00, 2\.00, 0\.00, NULL, 'done', 'alice', `));
  assert.match(done, /'alice', '2025-06-05 18:00:00', '', NULL, '', NULL, '', 'alice', '2025-06-05 18:00:00', 'rnd', 0\);/);
  const cancel = taskLine("CANCEL");
  assert.match(cancel, new RegExp(`, 0, @story, 1, '${tag}TASK-CANCEL', 'devel', 'single', 2, 2\\.00, 0\\.00, 0\\.00, NULL, 'cancel', 'alice', `));
  assert.match(cancel, /, '', NULL, 'alice', '2025-06-05 18:00:00', '', NULL, '', 'alice', '2025-06-05 18:00:00', 'rnd', 0\);/);
  const closedCancel = taskLine("CLOSED-CANCEL");
  assert.match(closedCancel, new RegExp(`, 0, @story, 1, '${tag}TASK-CLOSED-CANCEL', 'devel', 'single', 2, 2\\.00, 0\\.00, 0\\.00, NULL, 'closed', 'alice', `));
  assert.match(closedCancel, /, '', NULL, '', NULL, 'alice', '2025-06-06 10:00:00', 'cancel', 'alice', '2025-06-06 10:00:00', 'rnd', 0\);/);
  const closedEmpty = taskLine("CLOSED-EMPTY");
  assert.match(closedEmpty, new RegExp(`, 0, @story, 1, '${tag}TASK-CLOSED-EMPTY', 'devel', 'single', 2, 2\\.00, 0\\.00, 0\\.00, NULL, 'closed', 'alice', `));
  assert.match(closedEmpty, /, '', NULL, '', NULL, 'alice', '2025-06-06 10:00:00', '', 'alice', '2025-06-06 10:00:00', 'rnd', 0\);/);
  for (const line of [done, cancel, closedCancel, closedEmpty]) {
    assert.match(line, new RegExp(`, 0, 0, 0, 2, 0, @story, 1, '${tag}TASK-`), "line 字段未按预期");
    assert.match(line, /, 'alice', /);
  }

  const multi = lines.find((line) => line.includes(`'${tag}TASK-MULTI'`));
  assert.match(multi, new RegExp(`, @mod, 0, 1, '${tag}TASK-MULTI', 'devel', 'multi', 2, 4\\.00, 1\\.00, 3\\.00, NULL, 'doing', 'alice', '2025-06-02 09:00:00', 'alice', `));
  const linear = lines.find((line) => line.includes(`'${tag}TASK-LINEAR'`));
  assert.match(linear, new RegExp(`, @mod, 0, 1, '${tag}TASK-LINEAR', 'devel', 'linear', 2, 4\\.00, 1\\.00, 3\\.00, NULL, 'doing', 'alice', '2025-06-02 09:00:00', 'bob', `));
  assert.match(sql, /INSERT INTO zt_taskteam \([^)]*\) VALUES \(@multi, 'alice', [^\n]*'doing', 1, 0\), \(@multi, 'bob', [^\n]*'doing', 1, 1\);/);
  assert.match(sql, /INSERT INTO zt_taskteam \([^)]*\) VALUES \(@linear, 'bob', [^\n]*'doing', 1, 0\), \(@linear, 'alice', [^\n]*'wait', 1, 1\);/);

  const bugLines = lines.filter((line) => line.startsWith("INSERT INTO zt_bug ("));
  assert.equal(bugLines.length, 4);
  for (const [index, line] of bugLines.entries()) {
    assert.ok(line.includes("'alice'"), "bug openedBy alice");
    assert.ok(line.includes("UTC_TIMESTAMP() + INTERVAL 8 HOUR"), "bug openedDate 当前 UTC+8");
    assert.ok(!line.includes("'rnd'"));
    const title = ["BUG-RELEASED", "BUG-UNRELEASED", "BUG-ACTIVE", "BUG-MISSING"][index];
    assert.ok(line.includes(`'${tag}${title}'`));
  }
  assert.match(bugLines[0], /'resolved', 'alice', DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR, '%Y-%m-%d %H:%i:%s'\), 'trunk', 'alice', /);
  assert.match(bugLines[0], /'alice', 'fixed', CONCAT\(@bb\), DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR/);
  assert.match(bugLines[0], /'sample-b,sample-a,sample-b', 0, 'alice', /);
  assert.match(bugLines[1], /'alice', 'fixed', '', DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR/);
  assert.match(bugLines[1], /'sample-b,sample-a,sample-b', 0, 'alice', /);
  assert.match(bugLines[2], /'active', 'alice', DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR/);
  assert.match(bugLines[2], /'trunk', 'alice', DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR, '%Y-%m-%d %H:%i:%s'\), '', '', '', NULL, '', NULL, 'sample-b', 0, 'alice', /);
  assert.match(bugLines[3], /'active', 'alice', DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR/);
  assert.match(bugLines[3], /'trunk', 'alice', DATE_FORMAT\(UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR, '%Y-%m-%d %H:%i:%s'\), '', '', '', NULL, '', NULL, '', 0, 'alice', /);

  const build = lines.find((line) => line.startsWith("INSERT INTO zt_build ("));
  assert.match(build, new RegExp(`VALUES \\(@bb, 1, 1, '0', 2, '${tag}BUILD', 0, '2025-06-10', CONCAT\\(@u1\\), 'alice', `));
  const release = lines.find((line) => line.startsWith("INSERT INTO zt_release "));
  assert.match(release, new RegExp(`VALUES \\('1', 1, '0', 0, CONCAT\\(@bb\\), '${tag}RELEASE', 0, 0, '2025-06-15', '2025-06-15 10:00:00', CONCAT\\(@u1\\), [^\\n]+, 'normal', 'alice', `));
  assert.doesNotMatch(release, /@u2|@u3|@u4/);
  assert.doesNotMatch(build, /@u2|@u3|@u4/);
  assert.match(sql, /SELECT IFNULL\(MAX\(id\), 0\) \+ 1 INTO @bb FROM zt_build;/);
  assert.match(sql, /SELECT IFNULL\(MAX\(id\), 0\) \+ 1 INTO @u1 FROM zt_bug;/);
  assert.match(sql, /SET @u2 = @u1 \+ 1;/);
  assert.match(sql, /SET @u3 = @u1 \+ 2;/);
  assert.match(sql, /SET @u4 = @u1 \+ 3;/);
});

test("round2 前缀校验避免未授权字符与超长模块名，不同前缀生成独立标识", () => {
  for (const bad of ["", "short", "ABCDEF0123456789abcdef0123456789", "0123456789abcdef0123456789abcde-", "z".repeat(32), "a".repeat(64)]) {
    assert.throws(() => buildRound2Sql(ids, bad), /invalid round2 fixture prefix/);
    assert.throws(() => buildRound2ProbeSql(ids, bad), /invalid round2 fixture prefix/);
  }
  assert.throws(() => buildRound2Sql({ ...ids, productId: 0 }, prefix), /invalid lab id/);
  assert.throws(() => buildRound2Sql({ ...ids, executionId: "2 OR 1=1" }, prefix), /invalid lab id/);
  assert.throws(() => buildRound2ProbeSql({ ...ids, planId: 1.5 }, prefix), /invalid lab id/);
  assert.throws(() => buildRound2PreconditionSql(null), /missing lab ids/);
  const other = "fedcba9876543210fedcba9876543210";
  assert.notEqual(buildRound2Sql(ids, prefix), buildRound2Sql(ids, other));
  assert.ok(buildRound2Sql(ids, prefix).includes(`${tag}MODULE`));
  assert.ok((`${tag}MODULE`).length <= 60);
});

test("round2 回查 SQL 只读固定模板，校验返回正整数并拒绝异常探针", () => {
  const precondition = buildRound2PreconditionSql(ids);
  assert.match(precondition, /^SELECT JSON_OBJECT\(/);
  assert.ok(precondition.endsWith(";"));
  assert.match(precondition, /'productOk'/);
  assert.match(precondition, /'planOk'/);
  const probeSql = buildRound2ProbeSql(ids, prefix);
  assert.match(probeSql, /^SELECT JSON_OBJECT\(/);
  assert.match(probeSql, /UTC_TIMESTAMP\(\) \+ INTERVAL 8 HOUR/);
  assert.match(probeSql, new RegExp(tag));
  assert.ok(probeSql.includes("closedReason=''"));
  assert.match(probeSql, /GROUP_CONCAT/);

  const verified = verifyRound2Probe(validRound2Probe(), ids);
  assert.deepEqual(verified.ids.taskIds, [11, 12, 13, 14]);
  assert.equal(verified.ids.multiId, 31);
  assert.equal(verified.ids.linearId, 32);
  assert.equal(verified.ids.releaseId, 71);
  assert.equal(verified.ids.buildId, 61);
  assert.equal(verified.ids.productId, 1);
  assert.equal(verified.ids.planId, 1);
  for (const [key, value] of Object.entries(verified.ids)) {
    if (key === "taskIds") {
      assert.equal(value.length, 4);
      assert.ok(value.every((entry) => Number.isSafeInteger(entry) && entry > 0));
    } else {
      assert.ok(Number.isSafeInteger(value) && value > 0, key);
    }
  }

  const mutations = [
    [{ executionProductLink: 0 }, /executionProductLink/],
    [{ taskDone: 0 }, /taskDone/],
    [{ taskClosedEmpty: 2 }, /taskClosedEmpty/],
    [{ bugMarkerCount: 3 }, /bugMarkerCount/],
    [{ bugOpenedUtc8Count: 3 }, /bugOpenedUtc8Count/],
    [{ multiTeamDetails: "alice:doing:0,bob:done:1" }, /multiTeamDetails/],
    [{ linearTeamDetails: "alice:wait:0,bob:doing:1" }, /linearTeamDetails/],
    [{ multiTaskDetails: "31/multi/alice/doing/0/999" }, /multiTaskDetails/],
    [{ releasedBugState: "resolved/fixed/alice/alice/999/sample-b,sample-a,sample-b/0" }, /releasedBugState/],
    [{ unreleasedBugState: "resolved/fixed/alice/alice/61/sample-b,sample-a,sample-b/0" }, /unreleasedBugState/],
    [{ activeBugState: "active/alice//EMPTY/0" }, /activeBugState/],
    [{ missingBugState: "active/alice//sample-b/0" }, /missingBugState/],
    [{ releaseDetails: "71/1/1/draft/2025-06-15/2025-06-15/61/51" }, /releaseDetails/],
    [{ releaseDetails: "71/1/1/normal/2025-06-15/2025-06-15/61/51,52" }, /release bug evidence/],
    [{ releasedBuildDetails: "61/1/1/2/alice/51,52" }, /releasedBuildDetails/],
    [{ taskCancelId: 11 }, /duplicate task ids/],
    [{ missingBugId: 51 }, /duplicate bug ids/],
    [{ storyId: 0 }, /storyId/],
  ];
  for (const [patch, pattern] of mutations) {
    assert.throws(() => verifyRound2Probe({ ...validRound2Probe(), ...patch }, ids), pattern);
  }
});

test("verifyReason 只读聚合 SQL 仅接受正整数 ID 与安全 hex 原文，不输出备注或 SQL", () => {
  const reason = "客户调整上线";
  const sql = buildReasonCountSql(201, 88, reason);
  assert.match(buildReasonCountSql(201, 88, reason, "bob"), /actor='bob'/);
  assert.throws(()=>buildReasonCountSql(201, 88, reason, "bob'"), /invalid lab actor/);
  assert.match(sql, /^SELECT COUNT\(\*\) FROM zt_action /);
  assert.ok(sql.endsWith(";"));
  assert.equal(sql.split(";").filter(Boolean).length, 1);
  assert.match(sql, /WHERE id>88 AND objectType='task' AND objectID=201 AND actor='alice' AND action='commented'/);
  const expectedHex = Buffer.from(`改期原因（动作 #88）：${reason}`, "utf8").toString("hex");
  assert.ok(sql.includes(`LOCATE(0x${expectedHex}, BINARY comment) > 0`));
  assert.ok(!sql.includes(reason));
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|GRANT|CREATE|LOAD|CALL|SET|INTO|OUTFILE|INFILE)\b/i);
  const injection = "' OR 1=1 -- 改期";
  const safe = buildReasonCountSql(7, 9, injection);
  const injectionHex = Buffer.from(`改期原因（动作 #9）：${injection}`, "utf8").toString("hex");
  assert.ok(safe.includes(`0x${injectionHex}`));
  assert.ok(!safe.includes(injection));
  assert.doesNotMatch(safe, /--|\bOR\b/i);

  for (const [taskId, actionId] of [[0, 1], [1, 0], [-1, 1], [1, -1], [1.5, 1], [1, 1.5], ["1", 1], [1, "1"], [Number.NaN, 1], [1, Infinity], [null, 1], [1, undefined]]) {
    assert.throws(() => buildReasonCountSql(taskId, actionId, "x"), /invalid lab id/);
    assert.throws(() => verifyReason(taskId, actionId, "x"), /invalid lab id/);
  }
  for (const badReason of ["", "x".repeat(301), null, 123, undefined, {}, ["x"]]) {
    assert.throws(() => buildReasonCountSql(1, 1, badReason), /invalid reason/);
    assert.throws(() => verifyReason(1, 1, badReason), /invalid reason/);
  }
  const reasonBody = source.slice(source.indexOf("export function verifyReason("));
  assert.doesNotMatch(reasonBody, /console\.|process\.stdout|process\.stderr/);
  assert.match(reasonBody, /readOnly: true/);
  assert.match(source, /if \(result\.status !== 0\) throw new Error\("lab database SQL failed"\);/);
});
