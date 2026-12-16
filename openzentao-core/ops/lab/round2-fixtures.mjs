#!/usr/bin/env node
// Isolated oztcorelab round2 synthetic fixture loader (direct SQL INSERT only; never native write evidence).

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { getLab } from "../../scripts/lab-context.mjs";

export const ROUND2_NOTE = "isolated oztcorelab round2 synthetic fixture load via direct SQL INSERT only; not evidence of native write success";

const DB_CONTAINER = "oztcorelab-db";
const MYSQL_SHELL = 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot --database=zentao --batch --raw --skip-column-names --default-character-set=utf8mb4';
const NOW_UTC8 = "DATE_FORMAT(UTC_TIMESTAMP() + INTERVAL 8 HOUR, '%Y-%m-%d %H:%i:%s')";
const PREFIX_HEAD = "OZTR2-";
const PREFIX_BYTES = 16;
const FEEDBACK_BY = "sample-b,sample-a,sample-b";
const BUG_COLUMNS = "id, project, product, branch, execution, plan, story, task, title, severity, pri, type, steps, status, openedBy, openedDate, openedBuild, assignedTo, assignedDate, resolvedBy, resolution, resolvedBuild, resolvedDate, closedBy, closedDate, feedbackBy, confirmed, lastEditedBy, lastEditedDate, deleted";
const TASK_COLUMNS = "project, parent, isParent, isTpl, execution, module, story, storyVersion, name, type, mode, pri, estimate, consumed, `left`, deadline, status, openedBy, openedDate, assignedTo, assignedDate, estStarted, realStarted, finishedBy, finishedDate, canceledBy, canceledDate, closedBy, closedDate, closedReason, lastEditedBy, lastEditedDate, vision, deleted";
const TEAM_COLUMNS = "task, account, estimate, consumed, `left`, transfer, status, storyVersion, `order`";

function q(value) {
  return `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

function positiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`invalid lab id: ${name}`);
  return value;
}

function normalizeIds(ids) {
  if (!ids || typeof ids !== "object") throw new Error("missing lab ids");
  return {
    productId: positiveInt(ids.productId, "productId"),
    executionId: positiveInt(ids.executionId, "executionId"),
    projectId: positiveInt(ids.projectId, "projectId"),
    planId: positiveInt(ids.planId, "planId"),
  };
}

function normalizePrefix(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{16,32}$/.test(value)) {
    throw new Error("invalid round2 fixture prefix");
  }
  return value;
}

function fixtureIdsFromLab(lab) {
  if (!lab || lab.lab?.project !== "oztcorelab") throw new Error("unexpected lab identity");
  return normalizeIds(lab.ids);
}

function jsonSelect(fields) {
  return `SELECT JSON_OBJECT(${fields.map(([key, expr]) => `${q(key)}, ${expr}`).join(", ")});`;
}

function taskSql(ids, tag, title, spec) {
  const { productId: p, executionId: e, projectId: proj } = ids;
  const v = (value) => (value === null ? "NULL" : q(value));
  return `INSERT INTO zt_task (${TASK_COLUMNS}) VALUES (${proj}, 0, 0, 0, ${e}, ${spec.module ?? "0"}, ${spec.story ?? "@story"}, 1, ${q(`${tag}${title}`)}, 'devel', ${q(spec.mode)}, 2, ${spec.estimate ?? "2.00"}, ${spec.consumed ?? "0.00"}, ${spec.left ?? "0.00"}, NULL, ${q(spec.status)}, 'alice', '2025-06-02 09:00:00', ${q(spec.assignedTo)}, '2025-06-02 09:00:00', '2025-06-02', ${v(spec.realStarted ?? null)}, ${q(spec.finishedBy ?? "")}, ${v(spec.finishedDate ?? null)}, ${q(spec.canceledBy ?? "")}, ${v(spec.canceledDate ?? null)}, ${q(spec.closedBy ?? "")}, ${v(spec.closedDate ?? null)}, ${q(spec.closedReason ?? "")}, 'alice', ${q(spec.lastEditedDate ?? "2025-06-05 18:00:00")}, 'rnd', 0);`;
}

function bugSql(ids, tag, spec) {
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  return `INSERT INTO zt_bug (${BUG_COLUMNS}) VALUES (${spec.idExpr}, ${proj}, ${p}, 0, ${e}, ${plan}, 0, 0, ${q(`${tag}${spec.title}`)}, 2, 2, 'codeerror', ${q(`${tag}synthetic bug steps (isolated lab fixture).`)}, ${q(spec.status)}, 'alice', ${NOW_UTC8}, 'trunk', 'alice', ${NOW_UTC8}, ${q(spec.resolvedBy ?? "")}, ${q(spec.resolution ?? "")}, ${spec.resolvedBuildExpr ?? "''"}, ${spec.resolved ? NOW_UTC8 : "NULL"}, '', NULL, ${q(spec.feedbackBy)}, 0, 'alice', ${NOW_UTC8}, 0);`;
}

export function buildRound2Sql(rawIds, rawPrefix) {
  const ids = normalizeIds(rawIds);
  const prefix = normalizePrefix(rawPrefix);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  const tag = `${PREFIX_HEAD}${prefix}-`;
  const lines = [
    "START TRANSACTION;",
    `INSERT INTO zt_story (product, branch, module, plan, title, type, category, pri, estimate, status, stage, openedBy, openedDate, assignedTo, assignedDate, lastEditedBy, lastEditedDate, version, vision, deleted) VALUES (${p}, 0, 0, ${q(String(plan))}, ${q(`${tag}STORY`)}, 'story', 'feature', 2, '3.00', 'active', 'planned', 'alice', '2025-06-01 09:00:00', 'alice', '2025-06-01 09:00:00', 'alice', '2025-06-01 09:00:00', 1, 'rnd', 0);`,
    "SET @story = LAST_INSERT_ID();",
    `INSERT INTO zt_storyspec (story, version, title, spec, verify) VALUES (@story, 1, ${q(`${tag}STORY`)}, ${q(`${tag}synthetic active feature story (isolated lab fixture).`)}, ${q(`${tag}synthetic verification criteria (isolated lab fixture).`)});`,
    `INSERT INTO zt_projectstory (project, product, branch, story, version, \`order\`) VALUES (${e}, ${p}, 0, @story, 1, 0);`,
    `INSERT INTO zt_planstory (plan, story, \`order\`) VALUES (${plan}, @story, 0);`,
    `INSERT INTO zt_module (root, branch, name, parent, path, grade, \`order\`, type, owner, deleted) VALUES (${p}, 0, ${q(`${tag}MODULE`)}, 0, '0,', 1, 0, 'story', 'alice', 0);`,
    "SET @mod = LAST_INSERT_ID();",
    taskSql(ids, tag, "TASK-DONE", { mode: "single", status: "done", assignedTo: "alice", consumed: "2.00", left: "0.00", finishedBy: "alice", finishedDate: "2025-06-05 18:00:00", realStarted: "2025-06-02 09:00:00", lastEditedDate: "2025-06-05 18:00:00" }),
    "SET @t1 = LAST_INSERT_ID();",
    taskSql(ids, tag, "TASK-CANCEL", { mode: "single", status: "cancel", assignedTo: "alice", canceledBy: "alice", canceledDate: "2025-06-05 18:00:00", lastEditedDate: "2025-06-05 18:00:00" }),
    "SET @t2 = LAST_INSERT_ID();",
    taskSql(ids, tag, "TASK-CLOSED-CANCEL", { mode: "single", status: "closed", assignedTo: "alice", closedBy: "alice", closedDate: "2025-06-06 10:00:00", closedReason: "cancel", lastEditedDate: "2025-06-06 10:00:00" }),
    "SET @t3 = LAST_INSERT_ID();",
    taskSql(ids, tag, "TASK-CLOSED-EMPTY", { mode: "single", status: "closed", assignedTo: "alice", closedBy: "alice", closedDate: "2025-06-06 10:00:00", closedReason: "", lastEditedDate: "2025-06-06 10:00:00" }),
    "SET @t4 = LAST_INSERT_ID();",
    taskSql(ids, tag, "TASK-MULTI", { mode: "multi", status: "doing", assignedTo: "alice", story: "0", module: "@mod", estimate: "4.00", consumed: "1.00", left: "3.00", realStarted: "2025-06-02 09:00:00" }),
    "SET @multi = LAST_INSERT_ID();",
    taskSql(ids, tag, "TASK-LINEAR", { mode: "linear", status: "doing", assignedTo: "bob", story: "0", module: "@mod", estimate: "4.00", consumed: "1.00", left: "3.00", realStarted: "2025-06-02 09:00:00" }),
    "SET @linear = LAST_INSERT_ID();",
    `INSERT INTO zt_taskteam (${TEAM_COLUMNS}) VALUES (@multi, 'alice', 4.00, 1.00, 3.00, '', 'doing', 1, 0), (@multi, 'bob', 4.00, 0.00, 4.00, '', 'doing', 1, 1);`,
    `INSERT INTO zt_taskteam (${TEAM_COLUMNS}) VALUES (@linear, 'bob', 4.00, 1.00, 3.00, '', 'doing', 1, 0), (@linear, 'alice', 4.00, 0.00, 4.00, '', 'wait', 1, 1);`,
    "SELECT IFNULL(MAX(id), 0) + 1 INTO @bb FROM zt_build;",
    "SELECT IFNULL(MAX(id), 0) + 1 INTO @u1 FROM zt_bug;",
    "SET @u2 = @u1 + 1;",
    "SET @u3 = @u1 + 2;",
    "SET @u4 = @u1 + 3;",
    bugSql(ids, tag, { idExpr: "@u1", title: "BUG-RELEASED", status: "resolved", resolvedBy: "alice", resolution: "fixed", resolvedBuildExpr: "CONCAT(@bb)", resolved: true, feedbackBy: FEEDBACK_BY }),
    bugSql(ids, tag, { idExpr: "@u2", title: "BUG-UNRELEASED", status: "resolved", resolvedBy: "alice", resolution: "fixed", resolved: true, feedbackBy: FEEDBACK_BY }),
    bugSql(ids, tag, { idExpr: "@u3", title: "BUG-ACTIVE", status: "active", feedbackBy: "sample-b" }),
    bugSql(ids, tag, { idExpr: "@u4", title: "BUG-MISSING", status: "active", feedbackBy: "" }),
    `INSERT INTO zt_build (id, project, product, branch, execution, name, system, \`date\`, bugs, builder, \`desc\`, createdBy, createdDate, deleted) VALUES (@bb, ${proj}, ${p}, '0', ${e}, ${q(`${tag}BUILD`)}, 0, '2025-06-10', CONCAT(@u1), 'alice', ${q(`${tag}synthetic released build (isolated lab fixture).`)}, 'alice', '2025-06-10 09:00:00', 0);`,
    `INSERT INTO zt_release (project, product, branch, shadow, build, name, system, marker, \`date\`, releasedDate, bugs, \`desc\`, status, createdBy, createdDate, deleted) VALUES (${q(String(proj))}, ${p}, '0', 0, CONCAT(@bb), ${q(`${tag}RELEASE`)}, 0, 0, '2025-06-15', '2025-06-15 10:00:00', CONCAT(@u1), ${q(`${tag}synthetic normal release (isolated lab fixture).`)}, 'normal', 'alice', '2025-06-15 10:30:00', 0);`,
    "COMMIT;",
  ];
  return `${lines.join("\n")}\n`;
}

export function buildRound2PreconditionSql(rawIds) {
  const ids = normalizeIds(rawIds);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  return jsonSelect([
    ["productOk", `(SELECT COUNT(*) FROM zt_product WHERE id=${p} AND deleted='0')`],
    ["executionOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${e} AND deleted='0')`],
    ["projectOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${proj} AND deleted='0')`],
    ["executionProductLink", `(SELECT COUNT(*) FROM zt_projectproduct WHERE project=${e} AND product=${p})`],
    ["planOk", `(SELECT COUNT(*) FROM zt_productplan WHERE id=${plan} AND product=${p} AND deleted='0')`],
  ]);
}

export function buildRound2ProbeSql(rawIds, rawPrefix) {
  const ids = normalizeIds(rawIds);
  const prefix = normalizePrefix(rawPrefix);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  const tag = `${PREFIX_HEAD}${prefix}-`;
  const storyTitle = `${tag}STORY`;
  const moduleTitle = `${tag}MODULE`;
  const buildName = `${tag}BUILD`;
  const releaseName = `${tag}RELEASE`;
  const taskNames = {
    done: `${tag}TASK-DONE`,
    cancel: `${tag}TASK-CANCEL`,
    closedCancel: `${tag}TASK-CLOSED-CANCEL`,
    closedEmpty: `${tag}TASK-CLOSED-EMPTY`,
    multi: `${tag}TASK-MULTI`,
    linear: `${tag}TASK-LINEAR`,
  };
  const bugTitles = {
    released: `${tag}BUG-RELEASED`,
    unreleased: `${tag}BUG-UNRELEASED`,
    active: `${tag}BUG-ACTIVE`,
    missing: `${tag}BUG-MISSING`,
  };
  const storyId = `(SELECT id FROM zt_story WHERE product=${p} AND title=${q(storyTitle)} AND deleted='0' LIMIT 1)`;
  const moduleId = `(SELECT id FROM zt_module WHERE root=${p} AND name=${q(moduleTitle)} AND type='story' AND deleted='0' LIMIT 1)`;
  const taskId = (name) => `(SELECT id FROM zt_task WHERE execution=${e} AND name=${q(name)} AND deleted='0' LIMIT 1)`;
  const bugId = (title) => `(SELECT id FROM zt_bug WHERE product=${p} AND title=${q(title)} AND deleted='0' LIMIT 1)`;
  const buildId = `(SELECT id FROM zt_build WHERE product=${p} AND name=${q(buildName)} AND deleted='0' LIMIT 1)`;
  const releaseId = `(SELECT id FROM zt_release WHERE product=${p} AND name=${q(releaseName)} AND deleted='0' LIMIT 1)`;
  return jsonSelect([
    ["productOk", `(SELECT COUNT(*) FROM zt_product WHERE id=${p} AND deleted='0')`],
    ["executionOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${e} AND deleted='0')`],
    ["projectOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${proj} AND deleted='0')`],
    ["executionProductLink", `(SELECT COUNT(*) FROM zt_projectproduct WHERE project=${e} AND product=${p})`],
    ["planOk", `(SELECT COUNT(*) FROM zt_productplan WHERE id=${plan} AND product=${p} AND deleted='0')`],
    ["storyId", storyId],
    ["storyCount", `(SELECT COUNT(*) FROM zt_story WHERE id=${storyId} AND product=${p} AND status='active' AND type='story' AND category='feature' AND vision='rnd' AND deleted='0')`],
    ["storySpecCount", `(SELECT COUNT(*) FROM zt_storyspec sp JOIN zt_story s ON s.id=sp.story AND sp.version=s.version WHERE s.id=${storyId} AND s.title=${q(storyTitle)} AND s.deleted='0')`],
    ["projectStoryLinks", `(SELECT COUNT(*) FROM zt_projectstory ps WHERE ps.project=${e} AND ps.product=${p} AND ps.branch=0 AND ps.story=${storyId})`],
    ["planStoryLinks", `(SELECT COUNT(*) FROM zt_planstory ps WHERE ps.plan=${plan} AND ps.story=${storyId})`],
    ["moduleId", moduleId],
    ["moduleCount", `(SELECT COUNT(*) FROM zt_module WHERE id=${moduleId} AND root=${p} AND type='story' AND deleted='0')`],
    ["taskMarkerCount", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND project=${proj} AND name LIKE ${q(`${tag}TASK-%`)} AND deleted='0')`],
    ["taskDoneId", taskId(taskNames.done)],
    ["taskDone", `(SELECT COUNT(*) FROM zt_task WHERE id=${taskId(taskNames.done)} AND story=${storyId} AND execution=${e} AND project=${proj} AND isParent=0 AND parent=0 AND mode='single' AND assignedTo='alice' AND status='done' AND deleted='0')`],
    ["taskCancelId", taskId(taskNames.cancel)],
    ["taskCancel", `(SELECT COUNT(*) FROM zt_task WHERE id=${taskId(taskNames.cancel)} AND story=${storyId} AND execution=${e} AND project=${proj} AND isParent=0 AND parent=0 AND mode='single' AND assignedTo='alice' AND status='cancel' AND deleted='0')`],
    ["taskClosedCancelId", taskId(taskNames.closedCancel)],
    ["taskClosedCancel", `(SELECT COUNT(*) FROM zt_task WHERE id=${taskId(taskNames.closedCancel)} AND story=${storyId} AND execution=${e} AND project=${proj} AND isParent=0 AND parent=0 AND mode='single' AND assignedTo='alice' AND status='closed' AND closedReason='cancel' AND deleted='0')`],
    ["taskClosedEmptyId", taskId(taskNames.closedEmpty)],
    ["taskClosedEmpty", `(SELECT COUNT(*) FROM zt_task WHERE id=${taskId(taskNames.closedEmpty)} AND story=${storyId} AND execution=${e} AND project=${proj} AND isParent=0 AND parent=0 AND mode='single' AND assignedTo='alice' AND status='closed' AND closedReason='' AND deleted='0')`],
    ["multiId", taskId(taskNames.multi)],
    ["multiTaskDetails", `(SELECT CONCAT(id,'/',mode,'/',assignedTo,'/',status,'/',story,'/',module) FROM zt_task WHERE id=${taskId(taskNames.multi)} AND deleted='0' LIMIT 1)`],
    ["multiTeamCount", `(SELECT COUNT(*) FROM zt_taskteam WHERE task=${taskId(taskNames.multi)} AND account IN ('alice','bob') AND status NOT IN ('done','cancel','cancelled','canceled'))`],
    ["multiTeamDetails", `(SELECT GROUP_CONCAT(CONCAT(account,':',status,':',\`order\`) ORDER BY \`order\`, id SEPARATOR ',') FROM zt_taskteam WHERE task=${taskId(taskNames.multi)})`],
    ["linearId", taskId(taskNames.linear)],
    ["linearTaskDetails", `(SELECT CONCAT(id,'/',mode,'/',assignedTo,'/',status,'/',story,'/',module) FROM zt_task WHERE id=${taskId(taskNames.linear)} AND deleted='0' LIMIT 1)`],
    ["linearTeamCount", `(SELECT COUNT(*) FROM zt_taskteam WHERE task=${taskId(taskNames.linear)} AND account IN ('bob','alice') AND status IN ('doing','wait'))`],
    ["linearTeamDetails", `(SELECT GROUP_CONCAT(CONCAT(account,':',status,':',\`order\`) ORDER BY \`order\`, id SEPARATOR ',') FROM zt_taskteam WHERE task=${taskId(taskNames.linear)})`],
    ["bugMarkerCount", `(SELECT COUNT(*) FROM zt_bug WHERE product=${p} AND title LIKE ${q(`${tag}BUG-%`)} AND deleted='0')`],
    ["bugOpenedUtc8Count", `(SELECT COUNT(*) FROM zt_bug WHERE product=${p} AND title LIKE ${q(`${tag}BUG-%`)} AND deleted='0' AND openedDate IS NOT NULL AND TIMESTAMPDIFF(SECOND, openedDate, UTC_TIMESTAMP() + INTERVAL 8 HOUR) BETWEEN -5 AND 300)`],
    ["releasedBugId", bugId(bugTitles.released)],
    ["releasedBugState", `(SELECT CONCAT(status,'/',resolution,'/',openedBy,'/',resolvedBy,'/',resolvedBuild,'/',feedbackBy,'/',confirmed) FROM zt_bug WHERE id=${bugId(bugTitles.released)} AND deleted='0' LIMIT 1)`],
    ["unreleasedBugId", bugId(bugTitles.unreleased)],
    ["unreleasedBugState", `(SELECT CONCAT(status,'/',resolution,'/',openedBy,'/',resolvedBy,'/',resolvedBuild,'/',feedbackBy,'/',confirmed) FROM zt_bug WHERE id=${bugId(bugTitles.unreleased)} AND deleted='0' LIMIT 1)`],
    ["activeBugId", bugId(bugTitles.active)],
    ["activeBugState", `(SELECT CONCAT(status,'/',openedBy,'/',resolvedBy,'/',IF(feedbackBy='','EMPTY',feedbackBy),'/',confirmed) FROM zt_bug WHERE id=${bugId(bugTitles.active)} AND deleted='0' LIMIT 1)`],
    ["missingBugId", bugId(bugTitles.missing)],
    ["missingBugState", `(SELECT CONCAT(status,'/',openedBy,'/',resolvedBy,'/',IF(feedbackBy='','EMPTY',feedbackBy),'/',confirmed) FROM zt_bug WHERE id=${bugId(bugTitles.missing)} AND deleted='0' LIMIT 1)`],
    ["releasedBuildId", buildId],
    ["releasedBuildDetails", `(SELECT CONCAT(id,'/',product,'/',project,'/',execution,'/',builder,'/',bugs) FROM zt_build WHERE id=${buildId} AND deleted='0' LIMIT 1)`],
    ["releaseId", releaseId],
    ["releaseDetails", `(SELECT CONCAT(id,'/',product,'/',project,'/',status,'/',\`date\`,'/',DATE_FORMAT(releasedDate,'%Y-%m-%d'),'/',build,'/',bugs) FROM zt_release WHERE id=${releaseId} AND deleted='0' LIMIT 1)`],
  ]);
}

function requireCount(probe, key, expected, label) {
  const actual = Number(probe?.[key]);
  if (!Number.isSafeInteger(actual) || actual !== expected) {
    throw new Error(`${label} verification failed: ${key}`);
  }
  return actual;
}

function requireId(probe, key) {
  const value = Number(probe?.[key]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`round2 verification failed: ${key}`);
  return value;
}

function requireDetails(value, expectedParts, key) {
  const parts = String(value ?? "").split("/");
  if (parts.length !== expectedParts) throw new Error(`round2 verification failed: ${key}`);
  return parts;
}

function assertPreconditions(probe) {
  requireCount(probe, "productOk", 1, "round2");
  requireCount(probe, "executionOk", 1, "round2");
  requireCount(probe, "projectOk", 1, "round2");
  requireCount(probe, "planOk", 1, "round2");
  const link = Number(probe?.executionProductLink);
  if (!Number.isSafeInteger(link) || link < 1) throw new Error("round2 verification failed: executionProductLink");
}

export function verifyRound2Probe(probe, rawIds) {
  const ids = normalizeIds(rawIds);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  assertPreconditions(probe);
  const expected = {
    storyCount: 1,
    storySpecCount: 1,
    projectStoryLinks: 1,
    planStoryLinks: 1,
    moduleCount: 1,
    taskMarkerCount: 6,
    taskDone: 1,
    taskCancel: 1,
    taskClosedCancel: 1,
    taskClosedEmpty: 1,
    multiTeamCount: 2,
    linearTeamCount: 2,
    bugMarkerCount: 4,
    bugOpenedUtc8Count: 4,
  };
  for (const [key, value] of Object.entries(expected)) requireCount(probe, key, value, "round2");
  const storyId = requireId(probe, "storyId");
  const taskDoneId = requireId(probe, "taskDoneId");
  const taskCancelId = requireId(probe, "taskCancelId");
  const taskClosedCancelId = requireId(probe, "taskClosedCancelId");
  const taskClosedEmptyId = requireId(probe, "taskClosedEmptyId");
  const multiId = requireId(probe, "multiId");
  const linearId = requireId(probe, "linearId");
  const moduleId = requireId(probe, "moduleId");
  const releasedBugId = requireId(probe, "releasedBugId");
  const unreleasedBugId = requireId(probe, "unreleasedBugId");
  const activeBugId = requireId(probe, "activeBugId");
  const missingBugId = requireId(probe, "missingBugId");
  const buildId = requireId(probe, "releasedBuildId");
  const releaseId = requireId(probe, "releaseId");
  const tasks = [taskDoneId, taskCancelId, taskClosedCancelId, taskClosedEmptyId];
  if (new Set([...tasks, multiId, linearId]).size !== 6) throw new Error("round2 verification failed: duplicate task ids");
  if (new Set([releasedBugId, unreleasedBugId, activeBugId, missingBugId]).size !== 4) throw new Error("round2 verification failed: duplicate bug ids");
  if (probe.multiTeamDetails !== "alice:doing:0,bob:doing:1") throw new Error("round2 verification failed: multiTeamDetails");
  if (probe.linearTeamDetails !== "bob:doing:0,alice:wait:1") throw new Error("round2 verification failed: linearTeamDetails");
  if (probe.multiTaskDetails !== `${multiId}/multi/alice/doing/0/${moduleId}`) throw new Error("round2 verification failed: multiTaskDetails");
  if (probe.linearTaskDetails !== `${linearId}/linear/bob/doing/0/${moduleId}`) throw new Error("round2 verification failed: linearTaskDetails");
  if (probe.releasedBugState !== `resolved/fixed/alice/alice/${buildId}/${FEEDBACK_BY}/0`) throw new Error("round2 verification failed: releasedBugState");
  if (probe.unreleasedBugState !== `resolved/fixed/alice/alice//${FEEDBACK_BY}/0`) throw new Error("round2 verification failed: unreleasedBugState");
  if (probe.activeBugState !== "active/alice//sample-b/0") throw new Error("round2 verification failed: activeBugState");
  if (probe.missingBugState !== "active/alice//EMPTY/0") throw new Error("round2 verification failed: missingBugState");
  const build = requireDetails(probe.releasedBuildDetails, 6, "releasedBuildDetails");
  if (Number(build[0]) !== buildId || Number(build[1]) !== p || Number(build[2]) !== proj || Number(build[3]) !== e || build[4] !== "alice" || build[5] !== String(releasedBugId)) {
    throw new Error("round2 verification failed: releasedBuildDetails");
  }
  const release = requireDetails(probe.releaseDetails, 8, "releaseDetails");
  if (Number(release[0]) !== releaseId || Number(release[1]) !== p || Number(release[2]) !== proj || release[3] !== "normal" || release[4] !== "2025-06-15" || release[5] !== "2025-06-15" || release[6] !== String(buildId)) {
    throw new Error("round2 verification failed: releaseDetails");
  }
  const releaseBugs = release[7].split(",").filter(Boolean);
  if (releaseBugs.length !== 1 || releaseBugs[0] !== String(releasedBugId)) {
    throw new Error("round2 verification failed: release bug evidence");
  }
  return {
    ids: {
      storyId,
      taskIds: tasks,
      multiId,
      linearId,
      releasedBugId,
      unreleasedBugId,
      activeBugId,
      missingBugId,
      releaseId,
      buildId,
      productId: p,
      executionId: e,
      projectId: proj,
      planId: plan,
    },
    counts: expected,
  };
}

function inspectDbContainer(ref) {
  const result = spawnSync("docker", [
    "inspect",
    "--format",
    '{{.Id}}\t{{.Config.Image}}\t{{index .Config.Labels "com.docker.compose.project"}}\t{{index .Config.Labels "oztcorelab.lab"}}\t{{.State.Status}}',
    ref,
  ], { encoding: "utf8", timeout: 15000, windowsHide: true });
  if (result.error) throw new Error("cannot inspect oztcorelab-db container");
  if (result.status !== 0) throw new Error("cannot inspect oztcorelab-db container");
  const [id, image, project, labLabel, status] = result.stdout.trim().split("\t");
  if (!/^[0-9a-f]{64}$/.test(id ?? "") || image !== "mariadb:10.6.20" || project !== "oztcorelab" || labLabel !== "true" || status !== "running") {
    throw new Error("oztcorelab-db identity check failed");
  }
  return id;
}

function lockDbContainerId() {
  const byName = inspectDbContainer(DB_CONTAINER);
  const byId = inspectDbContainer(byName);
  if (byId !== byName) throw new Error("oztcorelab-db container id changed");
  return byId;
}

function isSafeReadOnlySql(sql) {
  if (typeof sql !== "string") return false;
  const trimmed = sql.trim();
  if (!/^SELECT [\s\S]*;$/.test(trimmed)) return false;
  if (trimmed.slice(0, -1).includes(";")) return false;
  return !/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|GRANT|CREATE|LOAD|CALL|SET|INTO|OUTFILE|INFILE|LOCK|UNLOCK)\b/i.test(trimmed);
}

function runMysql(containerId, sql, { readOnly = false } = {}) {
  if (!/^[0-9a-f]{64}$/.test(containerId)) throw new Error("invalid locked container id");
  if (inspectDbContainer(containerId) !== containerId) throw new Error("locked container id mismatch");
  if (readOnly && !isSafeReadOnlySql(sql)) throw new Error("read-only SQL required");
  const result = spawnSync("docker", ["exec", "-i", containerId, "sh", "-c", MYSQL_SHELL], {
    input: sql,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: readOnly ? 30000 : 240000,
    windowsHide: true,
  });
  if (result.error) throw new Error("cannot run SQL in oztcorelab-db");
  if (result.status !== 0) throw new Error("lab database SQL failed");
  return result.stdout;
}

function queryProbe(containerId, sql) {
  const output = runMysql(containerId, sql, { readOnly: true }).trim();
  const lines = output.split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1) throw new Error("fixture probe returned unexpected output");
  try {
    return JSON.parse(lines[0]);
  } catch {
    throw new Error("fixture probe returned invalid JSON");
  }
}

export function buildReasonCountSql(taskId, actionId, reason, actor="alice") {
  if (actor!=="alice" && actor!=="bob") throw new Error("invalid lab actor");
  const task = positiveInt(taskId, "taskId");
  const action = positiveInt(actionId, "actionId");
  if (typeof reason !== "string" || reason.length < 1 || reason.length > 300) throw new Error("invalid reason");
  const expected = `改期原因（动作 #${action}）：${reason}`;
  const hex = Buffer.from(expected, "utf8").toString("hex");
  if (!/^[0-9a-f]+$/.test(hex)) throw new Error("invalid reason");
  return `SELECT COUNT(*) FROM zt_action WHERE id>${action} AND objectType='task' AND objectID=${task} AND actor='${actor}' AND action='commented' AND LOCATE(0x${hex}, BINARY comment) > 0;`;
}

export function loadRound2() {
  const lab = getLab();
  const ids = fixtureIdsFromLab(lab);
  const containerId = lockDbContainerId();
  const before = queryProbe(containerId, buildRound2PreconditionSql(ids));
  assertPreconditions(before);
  const prefix = randomBytes(PREFIX_BYTES).toString("hex");
  runMysql(containerId, buildRound2Sql(ids, prefix));
  const after = queryProbe(containerId, buildRound2ProbeSql(ids, prefix));
  const verified = verifyRound2Probe(after, ids);
  return {
    storyId: verified.ids.storyId,
    taskIds: verified.ids.taskIds,
    multiId: verified.ids.multiId,
    linearId: verified.ids.linearId,
    releasedBugId: verified.ids.releasedBugId,
    unreleasedBugId: verified.ids.unreleasedBugId,
    activeBugId: verified.ids.activeBugId,
    missingBugId: verified.ids.missingBugId,
    releaseId: verified.ids.releaseId,
    buildId: verified.ids.buildId,
    productId: verified.ids.productId,
    executionId: verified.ids.executionId,
    projectId: verified.ids.projectId,
    planId: verified.ids.planId,
    note: ROUND2_NOTE,
  };
}

export function verifyReason(taskId, actionId, reason, actor="alice") {
  const sql = buildReasonCountSql(taskId, actionId, reason, actor);
  const lab = getLab();
  fixtureIdsFromLab(lab);
  const containerId = lockDbContainerId();
  const output = runMysql(containerId, sql, { readOnly: true }).trim();
  if (!/^\d+$/.test(output)) throw new Error("reason verification returned unexpected output");
  const count = Number(output);
  if (!Number.isSafeInteger(count) || count < 0 || count > 1) throw new Error("reason verification returned unexpected output");
  return count === 1;
}
