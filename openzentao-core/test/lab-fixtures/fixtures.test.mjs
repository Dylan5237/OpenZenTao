import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildScenarioProbeSql,
  buildScenarioSql,
  buildScaleProbeSql,
  buildScaleSql,
  decideFixtureState,
  fixtureIdsFromLab,
  FIXTURE_NOTE,
  SCALE_PREFIX,
  SCALE_STORY_COUNT,
  SCALE_TASK_COUNT,
  SCENARIO_PREFIX,
  selectCommand,
  verifyScenarioProbe,
  verifyScaleProbe,
} from "../../ops/lab/fixtures.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = readFileSync(join(root, "ops/lab/fixtures.mjs"), "utf8");
const ids = { productId: 1, executionId: 2, projectId: 1, planId: 1 };
const forbiddenSql = /\b(UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|GRANT|CREATE|LOAD|CALL|OUTFILE|INFILE|LOAD_FILE)\b/i;
const statementAllowed = /^(?:START TRANSACTION;|COMMIT;|INSERT INTO |SET @|SELECT )/;

function assertStaticSqlSafe(sql, label) {
  for (const line of sql.split(/\r?\n/).filter(Boolean)) {
    assert.ok(statementAllowed.test(line), `${label} 出现非固定语句: ${line.slice(0, 80)}`);
    assert.doesNotMatch(line, forbiddenSql, `${label} 出现禁止语句: ${line.slice(0, 80)}`);
  }
}

function validScenarioProbe() {
  return {
    productOk: 1,
    executionOk: 1,
    projectOk: 1,
    executionProductLink: 1,
    planOk: 1,
    storyCount: 3,
    featureActiveOwner: 2,
    designActiveOwner: 1,
    storySpecCount: 3,
    projectStoryLinks: 3,
    relationCount: 2,
    taskMarkerCount: 1,
    reviewTaskDone: 1,
    bugMarkerCount: 2,
    buildMarkerCount: 2,
    releaseMarkerCount: 1,
    releasedBugStatus: "resolved/fixed/alice",
    releasedBugResolvedBuild: "11",
    unreleasedBugStatus: "resolved/fixed/alice",
    unreleasedBugResolvedBuild: "12",
    releasedBuildDetails: "11/1/1/2/alice/21",
    unreleasedBuildDetails: "12/1/1/2/alice/22",
    releaseDetails: "31/1/1/normal/2025-10-10/2025-10-10/11/21",
    feature1Id: 1,
    feature2Id: 2,
    designStoryId: 3,
    reviewTaskId: 4,
    releasedBugId: 21,
    unreleasedFixedBugId: 22,
    releasedBuildId: 11,
    unreleasedBuildId: 12,
    releaseId: 31,
  };
}

function validScaleProbe() {
  return {
    productOk: 1,
    executionOk: 1,
    projectOk: 1,
    executionProductLink: 1,
    planOk: 1,
    storyCount: 1200,
    storyOpenAlice: 1200,
    storyAssigneeAlice: 600,
    storyAssigneeBob: 600,
    storySpecCount: 1200,
    projectStoryLinks: 1200,
    planStoryLinks: 1200,
    taskMarkerCount: 2400,
    taskLinked: 2400,
    taskStoryDistinct: 1200,
    taskWait: 960,
    taskDoing: 720,
    taskDone: 480,
    taskClosed: 120,
    taskCancel: 120,
    taskAssigneeAlice: 1200,
    taskAssigneeBob: 1200,
    nearTermOpenTasks: 0,
    storyIdMin: 100,
    storyIdMax: 1299,
    taskIdMin: 500,
    taskIdMax: 2899,
  };
}

test("CLI 仅接受 scenario/scale 单个子命令且不接收外部值", () => {
  assert.equal(selectCommand(["scenario"]), "scenario");
  assert.equal(selectCommand(["scale"]), "scale");
  for (const bad of [[], ["status"], ["scenario", "extra"], ["scenario", "--sql=SELECT 1"], ["scenario", "scale"], ["SCENARIO"]]) {
    assert.throws(() => selectCommand(bad), /usage/);
  }
  const lab = { lab: { project: "oztcorelab" }, ids };
  assert.deepEqual(fixtureIdsFromLab(lab), ids);
  assert.throws(() => fixtureIdsFromLab({ lab: { project: "other" }, ids }), /unexpected lab/);
  assert.throws(() => fixtureIdsFromLab({ lab: { project: "oztcorelab" }, ids: { ...ids, productId: "1 OR 1=1" } }), /invalid lab id/);
  assert.throws(() => buildScenarioSql({ ...ids, productId: "1 OR 1=1" }), /invalid lab id/);
  assert.throws(() => buildScaleSql({ ...ids, executionId: 0 }), /invalid lab id/);
  assert.throws(() => buildScenarioProbeSql({ ...ids, planId: 1.5 }), /invalid lab id/);
});

test("运行时安全边界：getLab 验证、锁定容器 ID、stdin SQL、无直接 .local/环境读取", () => {
  assert.match(source, /import \{ getLab \} from "\.\.\/\.\.\/scripts\/lab-context\.mjs";/);
  assert.match(source, /const lab = getLab\(\);/);
  assert.ok(source.indexOf("const lab = getLab();") < source.indexOf("const containerId = lockDbContainerId();"));
  assert.match(source, /function lockDbContainerId\(\)[\s\S]*inspectDbContainer\(DB_CONTAINER\)[\s\S]*inspectDbContainer\(byName\)/);
  assert.match(source, /\["exec", "-i", containerId, "sh", "-c", MYSQL_SHELL\]/);
  assert.match(source, /input: sql/);
  assert.match(source, /MYSQL_PWD="\$MARIADB_ROOT_PASSWORD" exec mariadb -uroot --database=zentao/);
  assert.match(source, /process\.stdout\.write\(`\$\{JSON\.stringify\(result\)\}\\n`\)/);
  assert.doesNotMatch(source, /process\.env/);
  assert.doesNotMatch(source, /node:fs|readFile|writeFile|\.local|db\.env|runtime\.json|credentials\.json/);
  assert.doesNotMatch(source, /mysql:host|--host|--password|(?:^|\s)-p\s|-e\s+MARIADB|--env/);
  assert.doesNotMatch(source, /"run"|"rm"|"network"|"compose"|"volume"|"kill"/);
  assert.doesNotMatch(source, /spawn\(/);
  assert.doesNotMatch(source, /JSON\.stringify\(lab\)/);
  assert.match(FIXTURE_NOTE, /not evidence of native write success/);
});

test("scenario 固定 SQL 满足合成数据契约且只插入不修改", () => {
  const sql = buildScenarioSql(ids);
  assertStaticSqlSafe(sql, "scenario");
  assert.doesNotMatch(sql, /\b(zt_storyreview|zt_bugreview)\b/i);
  const count = prefix => sql.split("\n").filter(line => line.startsWith(prefix)).length;
  assert.equal(count("INSERT INTO zt_story ("), 3);
  assert.equal(count("INSERT INTO zt_storyspec "), 3);
  assert.equal(count("INSERT INTO zt_projectstory "), 1);
  assert.equal(count("INSERT INTO zt_relation "), 1);
  assert.equal(count("INSERT INTO zt_task "), 1);
  assert.equal(count("INSERT INTO zt_build ("), 2);
  assert.equal(count("INSERT INTO zt_bug ("), 2);
  assert.equal(count("INSERT INTO zt_release "), 1);

  const storyLines = sql.split("\n").filter(line => line.startsWith("INSERT INTO zt_story ("));
  const features = storyLines.filter(line => line.includes(`'${SCENARIO_PREFIX}FEATURE-`));
  const designs = storyLines.filter(line => line.includes(`'${SCENARIO_PREFIX}DESIGN-1'`));
  assert.equal(features.length, 2);
  assert.equal(designs.length, 1);
  for (const line of features) {
    assert.match(line, /, 'story', 'feature', \d+, [\d.]+, 'active', '[^']+', 'alice', '[^']+', 'bob', /);
  }
  assert.match(designs[0], /, 'story', 'design', \d+, [\d.]+, 'active', '[^']+', 'alice', '[^']+', 'alice', /);
  const taskLine = sql.split("\n").find(line => line.startsWith("INSERT INTO zt_task "));
  assert.match(taskLine, new RegExp(`'\\u3010\\u8bc4\\u5ba1\\u3011${SCENARIO_PREFIX}DESIGN-REVIEW'.*'design'.*'single'.*'done'`));
  assert.match(sql, /INSERT INTO zt_relation [^\n]*@f1[^\n]*'linkedto'[^\n]*@d/);
  assert.match(sql, /INSERT INTO zt_relation [^\n]*@d[^\n]*'linkedfrom'[^\n]*@f1/);
  assert.match(sql, /INSERT INTO zt_projectstory [^\n]*@f1[^\n]*@f2[^\n]*@d/);

  const bugLines = sql.split("\n").filter(line => line.startsWith("INSERT INTO zt_bug "));
  assert.ok(bugLines.every(line => line.includes("'resolved'") && line.includes("'fixed'") && line.includes("'alice'")));
  assert.match(bugLines[0], /CONCAT\(@b1\)/);
  assert.match(bugLines[1], /CONCAT\(@b2\)/);
  const releaseLine = sql.split("\n").find(line => line.startsWith("INSERT INTO zt_release "));
  assert.match(releaseLine, /'normal'/);
  assert.match(releaseLine, /'2025-10-10', '2025-10-10 10:00:00'/);
  assert.match(releaseLine, /CONCAT\(@b1\)/);
  assert.match(releaseLine, /CONCAT\(@u1\)/);
  assert.doesNotMatch(releaseLine, /@b2|@u2/);

  const probe = buildScenarioProbeSql(ids);
  assert.match(probe, /^SELECT JSON_OBJECT\(/);
  assertStaticSqlSafe(`${probe};`, "scenario probe");
  assert.match(probe, new RegExp(`${SCENARIO_PREFIX}%`));
  assert.match(probe, /'linkedto'/);
  assert.match(probe, /'linkedfrom'/);

  const verified = verifyScenarioProbe(validScenarioProbe(), ids);
  assert.deepEqual(verified.ids.featureStoryIds, [1, 2]);
  assert.equal(verified.ids.releaseId, 31);
  assert.equal(verified.counts.builds, 2);
  assert.throws(() => verifyScenarioProbe({ ...validScenarioProbe(), releaseDetails: "31/1/1/draft/2025-10-10/2025-10-10/11/21" }, ids), /releaseDetails/);
  assert.throws(() => verifyScenarioProbe({ ...validScenarioProbe(), releaseDetails: "31/1/1/normal/2025-10-10/2025-10-10/11/21,22" }, ids), /release bug evidence/);
  assert.throws(() => verifyScenarioProbe({ ...validScenarioProbe(), unreleasedBugResolvedBuild: "999" }, ids), /unreleasedBugResolvedBuild/);
});

test("scale 固定 SQL 为 1200/2400、关联执行与计划、状态负责人分布且无临期期限", () => {
  const sql = buildScaleSql(ids);
  assertStaticSqlSafe(sql, "scale");
  const lines = sql.split("\n").filter(Boolean);
  const storyLines = lines.filter(line => line.startsWith("INSERT INTO zt_story ("));
  const specLines = lines.filter(line => line.startsWith("INSERT INTO zt_storyspec "));
  const projectStoryLines = lines.filter(line => line.startsWith("INSERT INTO zt_projectstory "));
  const planStoryLines = lines.filter(line => line.startsWith("INSERT INTO zt_planstory "));
  const taskLines = lines.filter(line => line.startsWith("INSERT INTO zt_task "));
  assert.equal(storyLines.length, SCALE_STORY_COUNT);
  assert.equal(specLines.length, SCALE_STORY_COUNT);
  assert.equal(projectStoryLines.length, SCALE_STORY_COUNT);
  assert.equal(planStoryLines.length, SCALE_STORY_COUNT);
  assert.equal(taskLines.length, SCALE_TASK_COUNT);

  const storyPattern = new RegExp(`^INSERT INTO zt_story \\([^)]*\\) VALUES \\(1, 0, 0, '1', '(${SCALE_PREFIX}STORY-\\d{4})', 'story', 'feature', \\d+, [\\d.]+, '(\\w+)', '[^']+', '(\\w+)', '[^']+', '(\\w+)', `);
  const storyTitles = new Set();
  const storyAssignees = { alice: 0, bob: 0 };
  for (const line of storyLines) {
    const match = storyPattern.exec(line);
    assert.ok(match, "story 行格式不符");
    assert.ok(!storyTitles.has(match[1]));
    storyTitles.add(match[1]);
    assert.equal(match[2], "active");
    assert.equal(match[3], "alice");
    assert.ok(match[4] === "alice" || match[4] === "bob");
    storyAssignees[match[4]] += 1;
    assert.match(line, /, '1', 'OZTFIX-SCALE-STORY-\d{4}', /);
  }
  assert.equal(storyTitles.size, SCALE_STORY_COUNT);
  assert.deepEqual(storyAssignees, { alice: 600, bob: 600 });
  for (const line of specLines) assert.match(line, /VALUES \(@sid, 1, 'OZTFIX-SCALE-STORY-\d{4}', /);
  for (const line of projectStoryLines) assert.match(line, /VALUES \(2, 1, 0, @sid, 1, \d+\);/);
  for (const line of planStoryLines) assert.match(line, /VALUES \(1, @sid, \d+\);/);

  const taskPattern = new RegExp(`^INSERT INTO zt_task \\([^)]*\\) VALUES \\(1, 0, 0, 0, 2, @sid, 1, '(${SCALE_PREFIX}TASK-\\d{4}-[12])', 'devel', 'single', 2, 4\\.00, ([\\d.]+), ([\\d.]+), (NULL|'[^']+'), '(\\w+)', '(\\w+)', '[^']+', '(\\w+)', '[^']+', '([^']+)', `);
  const taskNames = new Set();
  const statusCounts = {};
  const taskAssignees = { alice: 0, bob: 0 };
  for (const line of taskLines) {
    const match = taskPattern.exec(line);
    assert.ok(match, "task 行格式不符");
    const [, name, , , deadline, status, openedBy, assignee, estStarted] = match;
    assert.ok(!taskNames.has(name));
    taskNames.add(name);
    assert.ok(["wait", "doing", "done", "closed", "cancel"].includes(status));
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
    assert.ok(openedBy === "alice" || openedBy === "bob");
    assert.ok(assignee === "alice" || assignee === "bob");
    taskAssignees[assignee] += 1;
    if (status === "wait" || status === "doing") {
      assert.equal(deadline, "'2031-06-30'");
    } else {
      assert.equal(deadline, "NULL");
    }
    if (status === "wait") assert.equal(estStarted, "2030-01-01");
  }
  assert.equal(taskNames.size, SCALE_TASK_COUNT);
  assert.deepEqual(statusCounts, { wait: 960, doing: 720, done: 480, closed: 120, cancel: 120 });
  assert.deepEqual(taskAssignees, { alice: 1200, bob: 1200 });
  assert.match(sql, /'2030-01-01'/);
  assert.doesNotMatch(sql, /'2026-12-/);

  const probe = buildScaleProbeSql(ids);
  assert.match(probe, /^SELECT JSON_OBJECT\(/);
  assertStaticSqlSafe(`${probe};`, "scale probe");
  assert.match(probe, /OZTFIX-SCALE-STORY-%/);
  assert.match(probe, /OZTFIX-SCALE-TASK-%/);
  assert.match(probe, /nearTermOpenTasks/);

  const verified = verifyScaleProbe(validScaleProbe(), ids);
  assert.equal(verified.counts.storyCount, SCALE_STORY_COUNT);
  assert.equal(verified.counts.taskMarkerCount, SCALE_TASK_COUNT);
  assert.equal(verified.ids.storyIdMin, 100);
  assert.throws(() => verifyScaleProbe({ ...validScaleProbe(), nearTermOpenTasks: 5 }, ids), /nearTermOpenTasks/);
  assert.throws(() => verifyScaleProbe({ ...validScaleProbe(), taskLinked: SCALE_TASK_COUNT - 1 }, ids), /taskLinked/);
});

test("幂等预检：零数据装载、完整数据跳过、部分状态拒绝修改", () => {
  const scenarioZero = { storyCount: 0, taskMarkerCount: 0, bugMarkerCount: 0, buildMarkerCount: 0, releaseMarkerCount: 0 };
  const scenarioFull = { storyCount: 3, taskMarkerCount: 1, bugMarkerCount: 2, buildMarkerCount: 2, releaseMarkerCount: 1 };
  assert.equal(decideFixtureState("scenario", scenarioZero), "load");
  assert.equal(decideFixtureState("scenario", scenarioFull), "already");
  assert.throws(() => decideFixtureState("scenario", { ...scenarioFull, storyCount: 1 }), /refusing to modify existing rows/);

  const scaleZero = { storyCount: 0, storySpecCount: 0, projectStoryLinks: 0, planStoryLinks: 0, taskMarkerCount: 0 };
  const scaleFull = { storyCount: 1200, storySpecCount: 1200, projectStoryLinks: 1200, planStoryLinks: 1200, taskMarkerCount: 2400 };
  assert.equal(decideFixtureState("scale", scaleZero), "load");
  assert.equal(decideFixtureState("scale", scaleFull), "already");
  assert.throws(() => decideFixtureState("scale", { ...scaleFull, taskMarkerCount: 1 }), /refusing to modify existing rows/);
  assert.throws(() => decideFixtureState("other", scaleZero), /unknown fixture command/);
});
