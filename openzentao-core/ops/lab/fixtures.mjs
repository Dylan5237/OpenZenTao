#!/usr/bin/env node
// Isolated oztcorelab synthetic fixture loader (direct SQL only; never native write evidence).

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getLab } from "../../scripts/lab-context.mjs";

export const SCENARIO_PREFIX = "OZTFIX-SCENARIO-";
export const SCALE_PREFIX = "OZTFIX-SCALE-";
export const SCALE_STORY_COUNT = 1200;
export const SCALE_TASK_COUNT = 2400;
export const FIXTURE_NOTE = "isolated oztcorelab synthetic fixture load via direct SQL only; not evidence of native write success";

const DB_CONTAINER = "oztcorelab-db";
const MYSQL_SHELL = 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot --database=zentao --batch --raw --skip-column-names --default-character-set=utf8mb4';
const SCENARIO_INSERTED_ROWS = 17;
const SCALE_INSERTED_ROWS = 7200;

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

export function selectCommand(args) {
  if (!Array.isArray(args) || args.length !== 1 || !["scenario", "scale"].includes(args[0])) {
    throw new Error("usage: node ops/lab/fixtures.mjs <scenario|scale>");
  }
  return args[0];
}

export function fixtureIdsFromLab(lab) {
  if (!lab || lab.lab?.project !== "oztcorelab") throw new Error("unexpected lab identity");
  return normalizeIds(lab.ids);
}

function storyInsertSql(ids, { title, category, assignee, estimate, plan = "", date = "2025-01-10 09:00:00" }) {
  const { productId } = ids;
  return `INSERT INTO zt_story (product, branch, module, plan, title, type, category, pri, estimate, status, stage, openedBy, openedDate, assignedTo, assignedDate, lastEditedBy, lastEditedDate, version, vision, deleted) VALUES (${productId}, 0, 0, ${q(plan)}, ${q(title)}, 'story', ${q(category)}, 2, ${estimate}, 'active', 'planned', 'alice', ${q(date)}, ${q(assignee)}, ${q(date)}, 'alice', ${q(date)}, 1, 'rnd', 0);`;
}

function storySpecInsertSql(varName, title, spec, verify) {
  return `INSERT INTO zt_storyspec (story, version, title, spec, verify) VALUES (${varName}, 1, ${q(title)}, ${q(spec)}, ${q(verify)});`;
}

export function buildScenarioSql(rawIds) {
  const ids = normalizeIds(rawIds);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  const feature1 = `${SCENARIO_PREFIX}FEATURE-1`;
  const feature2 = `${SCENARIO_PREFIX}FEATURE-2`;
  const design = `${SCENARIO_PREFIX}DESIGN-1`;
  const reviewTask = `【评审】${SCENARIO_PREFIX}DESIGN-REVIEW`;
  const releasedBug = `${SCENARIO_PREFIX}BUG-RELEASED`;
  const unreleasedBug = `${SCENARIO_PREFIX}BUG-UNRELEASED`;
  const releasedBuild = `${SCENARIO_PREFIX}BUILD-RELEASED`;
  const unreleasedBuild = `${SCENARIO_PREFIX}BUILD-UNRELEASED`;
  const releaseName = `${SCENARIO_PREFIX}RELEASE-1`;
  const lines = [
    "START TRANSACTION;",
    storyInsertSql(ids, { title: feature1, category: "feature", assignee: "bob", estimate: "3.00" }),
    "SET @f1 = LAST_INSERT_ID();",
    storySpecInsertSql("@f1", feature1, "Synthetic active feature story 1 (isolated lab fixture).", "Synthetic feature 1 verification criteria (isolated lab fixture)."),
    storyInsertSql(ids, { title: feature2, category: "feature", assignee: "bob", estimate: "3.00" }),
    "SET @f2 = LAST_INSERT_ID();",
    storySpecInsertSql("@f2", feature2, "Synthetic active feature story 2 (isolated lab fixture).", "Synthetic feature 2 verification criteria (isolated lab fixture)."),
    storyInsertSql(ids, { title: design, category: "design", assignee: "alice", estimate: "2.00" }),
    "SET @d = LAST_INSERT_ID();",
    storySpecInsertSql("@d", design, "Synthetic active design story (isolated lab fixture).", "Synthetic design story verification criteria (isolated lab fixture)."),
    `INSERT INTO zt_projectstory (project, product, branch, story, version, \`order\`) VALUES (${e}, ${p}, 0, @f1, 1, 0), (${e}, ${p}, 0, @f2, 1, 1), (${e}, ${p}, 0, @d, 1, 2);`,
    `INSERT INTO zt_relation (project, product, execution, AType, AID, AVersion, relation, BType, BID, BVersion) VALUES (0, ${p}, 0, 'story', @f1, 1, 'linkedto', 'story', @d, 1), (0, ${p}, 0, 'story', @d, 1, 'linkedfrom', 'story', @f1, 1);`,
    `INSERT INTO zt_task (project, parent, isParent, isTpl, execution, story, storyVersion, name, type, mode, pri, estimate, consumed, \`left\`, deadline, status, openedBy, openedDate, assignedTo, assignedDate, estStarted, realStarted, finishedBy, finishedDate, lastEditedBy, lastEditedDate, vision, deleted) VALUES (${proj}, 0, 0, 0, ${e}, @d, 1, ${q(reviewTask)}, 'design', 'single', 2, 2.00, 2.00, 0.00, '2025-02-05', 'done', 'alice', '2025-02-01 09:00:00', 'alice', '2025-02-01 09:00:00', '2025-02-01', '2025-02-01 09:00:00', 'alice', '2025-02-02 17:00:00', 'alice', '2025-02-02 17:00:00', 'rnd', 0);`,
    "SELECT IFNULL(MAX(id), 0) + 1 INTO @b1 FROM zt_build;",
    "SET @b2 = @b1 + 1;",
    "SELECT IFNULL(MAX(id), 0) + 1 INTO @u1 FROM zt_bug;",
    "SET @u2 = @u1 + 1;",
    `INSERT INTO zt_build (id, project, product, branch, execution, name, system, \`date\`, bugs, builder, \`desc\`, createdBy, createdDate, deleted) VALUES (@b1, ${proj}, ${p}, '0', ${e}, ${q(releasedBuild)}, 0, '2025-10-05', CONCAT(@u1), 'alice', 'Synthetic released build (isolated lab fixture)', 'alice', '2025-10-05 10:00:00', 0);`,
    `INSERT INTO zt_build (id, project, product, branch, execution, name, system, \`date\`, bugs, builder, \`desc\`, createdBy, createdDate, deleted) VALUES (@b2, ${proj}, ${p}, '0', ${e}, ${q(unreleasedBuild)}, 0, '2025-11-01', CONCAT(@u2), 'alice', 'Synthetic unreleased build (isolated lab fixture)', 'alice', '2025-11-01 10:00:00', 0);`,
    `INSERT INTO zt_bug (id, project, product, branch, execution, plan, story, task, title, severity, pri, type, steps, status, openedBy, openedDate, openedBuild, assignedTo, assignedDate, resolvedBy, resolution, resolvedBuild, resolvedDate, lastEditedBy, lastEditedDate, deleted) VALUES (@u1, ${proj}, ${p}, 0, ${e}, ${plan}, 0, 0, ${q(releasedBug)}, 2, 2, 'codeerror', 'Synthetic released bug steps (isolated lab fixture).', 'resolved', 'alice', '2025-10-01 09:00:00', 'trunk', 'bob', '2025-10-01 10:00:00', 'bob', 'fixed', CONCAT(@b1), '2025-10-05 11:00:00', 'bob', '2025-10-05 11:00:00', 0);`,
    `INSERT INTO zt_bug (id, project, product, branch, execution, plan, story, task, title, severity, pri, type, steps, status, openedBy, openedDate, openedBuild, assignedTo, assignedDate, resolvedBy, resolution, resolvedBuild, resolvedDate, lastEditedBy, lastEditedDate, deleted) VALUES (@u2, ${proj}, ${p}, 0, ${e}, ${plan}, 0, 0, ${q(unreleasedBug)}, 2, 2, 'codeerror', 'Synthetic unreleased fixed bug steps (isolated lab fixture).', 'resolved', 'alice', '2025-10-20 09:00:00', 'trunk', 'bob', '2025-10-20 10:00:00', 'bob', 'fixed', CONCAT(@b2), '2025-11-05 11:00:00', 'bob', '2025-11-05 11:00:00', 0);`,
    `INSERT INTO zt_release (project, product, branch, shadow, build, name, system, marker, \`date\`, releasedDate, bugs, \`desc\`, status, createdBy, createdDate, deleted) VALUES (${q(String(proj))}, ${p}, '0', 0, CONCAT(@b1), ${q(releaseName)}, 0, 0, '2025-10-10', '2025-10-10 10:00:00', CONCAT(@u1), 'Synthetic normal release (isolated lab fixture)', 'normal', 'alice', '2025-10-10 10:30:00', 0);`,
    "COMMIT;",
  ];
  return `${lines.join("\n")}\n`;
}

export function buildScaleSql(rawIds) {
  const ids = normalizeIds(rawIds);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  const lines = ["START TRANSACTION;"];
  for (let i = 1; i <= SCALE_STORY_COUNT; i += 1) {
    const no = String(i).padStart(4, "0");
    const title = `${SCALE_PREFIX}STORY-${no}`;
    const storyAssignee = i % 2 === 0 ? "alice" : "bob";
    lines.push(storyInsertSql(ids, {
      title,
      category: "feature",
      assignee: storyAssignee,
      estimate: "3.00",
      plan: String(plan),
      date: "2026-01-05 09:00:00",
    }));
    lines.push("SET @sid = LAST_INSERT_ID();");
    lines.push(storySpecInsertSql(
      "@sid",
      title,
      `Synthetic scale story ${no} specification (isolated lab fixture).`,
      `Synthetic scale story ${no} verification criteria (isolated lab fixture).`,
    ));
    lines.push(`INSERT INTO zt_projectstory (project, product, branch, story, version, \`order\`) VALUES (${e}, ${p}, 0, @sid, 1, ${i});`);
    lines.push(`INSERT INTO zt_planstory (plan, story, \`order\`) VALUES (${plan}, @sid, ${i});`);
    for (let t = 1; t <= 2; t += 1) {
      const seq = (i - 1) * 2 + t;
      const name = `${SCALE_PREFIX}TASK-${no}-${t}`;
      const mod = (seq - 1) % 20;
      const status = mod < 8 ? "wait" : mod < 14 ? "doing" : mod < 18 ? "done" : mod === 18 ? "closed" : "cancel";
      const assignee = seq % 2 === 0 ? "alice" : "bob";
      const openedBy = seq % 3 === 0 ? "bob" : "alice";
      let estStarted = "2026-01-05";
      let realStarted = null;
      let deadline = null;
      let consumed = "0.00";
      let left = "4.00";
      let finishedBy = "";
      let finishedDate = null;
      let canceledBy = "";
      let canceledDate = null;
      let closedBy = "";
      let closedDate = null;
      let lastEditedDate = "2026-01-05 09:00:00";
      if (status === "wait") {
        estStarted = "2030-01-01";
        deadline = "2031-06-30";
      } else if (status === "doing") {
        realStarted = "2026-01-05 09:00:00";
        deadline = "2031-06-30";
        consumed = "1.00";
        left = "3.00";
      } else if (status === "done") {
        realStarted = "2026-01-05 09:00:00";
        consumed = "4.00";
        left = "0.00";
        finishedBy = assignee;
        finishedDate = "2026-03-01 18:00:00";
        lastEditedDate = "2026-03-01 18:00:00";
      } else if (status === "closed") {
        realStarted = "2026-01-05 09:00:00";
        consumed = "4.00";
        left = "0.00";
        finishedBy = assignee;
        finishedDate = "2026-03-01 18:00:00";
        closedBy = assignee;
        closedDate = "2026-03-02 10:00:00";
        lastEditedDate = "2026-03-02 10:00:00";
      } else {
        consumed = "0.00";
        left = "0.00";
        canceledBy = assignee;
        canceledDate = "2026-02-01 10:00:00";
        lastEditedDate = "2026-02-01 10:00:00";
      }
      const v = value => (value === null ? "NULL" : q(value));
      lines.push(`INSERT INTO zt_task (project, parent, isParent, isTpl, execution, story, storyVersion, name, type, mode, pri, estimate, consumed, \`left\`, deadline, status, openedBy, openedDate, assignedTo, assignedDate, estStarted, realStarted, finishedBy, finishedDate, canceledBy, canceledDate, closedBy, closedDate, lastEditedBy, lastEditedDate, vision, deleted) VALUES (${proj}, 0, 0, 0, ${e}, @sid, 1, ${q(name)}, 'devel', 'single', 2, 4.00, ${consumed}, ${left}, ${v(deadline)}, ${q(status)}, ${q(openedBy)}, '2026-01-05 09:00:00', ${q(assignee)}, '2026-01-05 09:00:00', ${q(estStarted)}, ${v(realStarted)}, ${q(finishedBy)}, ${v(finishedDate)}, ${q(canceledBy)}, ${v(canceledDate)}, ${q(closedBy)}, ${v(closedDate)}, 'alice', ${q(lastEditedDate)}, 'rnd', 0);`);
    }
  }
  lines.push("COMMIT;");
  return `${lines.join("\n")}\n`;
}

function jsonSelect(fields) {
  return `SELECT JSON_OBJECT(${fields.map(([key, expr]) => `${q(key)}, ${expr}`).join(", ")});`;
}

export function buildScenarioProbeSql(rawIds) {
  const ids = normalizeIds(rawIds);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  const storyByTitle = title => `(SELECT id FROM zt_story WHERE product=${p} AND title=${q(title)} AND deleted='0' LIMIT 1)`;
  const feature1 = `${SCENARIO_PREFIX}FEATURE-1`;
  const feature2 = `${SCENARIO_PREFIX}FEATURE-2`;
  const design = `${SCENARIO_PREFIX}DESIGN-1`;
  const releasedBug = `${SCENARIO_PREFIX}BUG-RELEASED`;
  const unreleasedBug = `${SCENARIO_PREFIX}BUG-UNRELEASED`;
  const releasedBuild = `${SCENARIO_PREFIX}BUILD-RELEASED`;
  const unreleasedBuild = `${SCENARIO_PREFIX}BUILD-UNRELEASED`;
  const releaseName = `${SCENARIO_PREFIX}RELEASE-1`;
  const reviewTask = `【评审】${SCENARIO_PREFIX}DESIGN-REVIEW`;
  return jsonSelect([
    ["productOk", `(SELECT COUNT(*) FROM zt_product WHERE id=${p} AND deleted='0')`],
    ["executionOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${e} AND deleted='0')`],
    ["projectOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${proj} AND deleted='0')`],
    ["executionProductLink", `(SELECT COUNT(*) FROM zt_projectproduct WHERE project=${e} AND product=${p})`],
    ["planOk", `(SELECT COUNT(*) FROM zt_productplan WHERE id=${plan} AND product=${p} AND deleted='0')`],
    ["storyCount", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title LIKE ${q(`${SCENARIO_PREFIX}%`)} AND deleted='0')`],
    ["featureActiveOwner", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title LIKE ${q(`${SCENARIO_PREFIX}FEATURE-%`)} AND status='active' AND type='story' AND category='feature' AND assignedTo IN ('alice','bob') AND openedBy='alice' AND deleted='0')`],
    ["designActiveOwner", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title=${q(design)} AND status='active' AND type='story' AND category='design' AND assignedTo IN ('alice','bob') AND openedBy='alice' AND deleted='0')`],
    ["storySpecCount", `(SELECT COUNT(*) FROM zt_storyspec sp JOIN zt_story s ON s.id=sp.story AND sp.version=s.version WHERE s.product=${p} AND s.title LIKE ${q(`${SCENARIO_PREFIX}%`)} AND s.deleted='0')`],
    ["projectStoryLinks", `(SELECT COUNT(*) FROM zt_projectstory ps JOIN zt_story s ON s.id=ps.story WHERE ps.project=${e} AND ps.product=${p} AND ps.branch=0 AND s.product=${p} AND s.title LIKE ${q(`${SCENARIO_PREFIX}%`)} AND s.deleted='0')`],
    ["relationCount", `(SELECT COUNT(*) FROM zt_relation r WHERE r.product=${p} AND r.AType='story' AND r.BType='story' AND ((r.AID=${storyByTitle(feature1)} AND r.BID=${storyByTitle(design)} AND r.relation='linkedto') OR (r.AID=${storyByTitle(design)} AND r.BID=${storyByTitle(feature1)} AND r.relation='linkedfrom')))`],
    ["taskMarkerCount", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${q(`【评审】${SCENARIO_PREFIX}%`)} AND deleted='0')`],
    ["reviewTaskDone", `(SELECT COUNT(*) FROM zt_task t WHERE t.execution=${e} AND t.project=${proj} AND t.name=${q(reviewTask)} AND t.status='done' AND t.story=${storyByTitle(design)} AND t.deleted='0')`],
    ["bugMarkerCount", `(SELECT COUNT(*) FROM zt_bug WHERE product=${p} AND title LIKE ${q(`${SCENARIO_PREFIX}%`)} AND deleted='0')`],
    ["buildMarkerCount", `(SELECT COUNT(*) FROM zt_build WHERE product=${p} AND name LIKE ${q(`${SCENARIO_PREFIX}%`)} AND deleted='0')`],
    ["releaseMarkerCount", `(SELECT COUNT(*) FROM zt_release WHERE product=${p} AND name LIKE ${q(`${SCENARIO_PREFIX}%`)} AND deleted='0')`],
    ["releasedBugStatus", `(SELECT CONCAT(status,'/',resolution,'/',openedBy) FROM zt_bug WHERE product=${p} AND title=${q(releasedBug)} AND deleted='0' LIMIT 1)`],
    ["releasedBugResolvedBuild", `(SELECT resolvedBuild FROM zt_bug WHERE product=${p} AND title=${q(releasedBug)} AND deleted='0' LIMIT 1)`],
    ["unreleasedBugStatus", `(SELECT CONCAT(status,'/',resolution,'/',openedBy) FROM zt_bug WHERE product=${p} AND title=${q(unreleasedBug)} AND deleted='0' LIMIT 1)`],
    ["unreleasedBugResolvedBuild", `(SELECT resolvedBuild FROM zt_bug WHERE product=${p} AND title=${q(unreleasedBug)} AND deleted='0' LIMIT 1)`],
    ["releasedBuildDetails", `(SELECT CONCAT(id,'/',product,'/',project,'/',execution,'/',builder,'/',bugs) FROM zt_build WHERE product=${p} AND name=${q(releasedBuild)} AND deleted='0' LIMIT 1)`],
    ["unreleasedBuildDetails", `(SELECT CONCAT(id,'/',product,'/',project,'/',execution,'/',builder,'/',bugs) FROM zt_build WHERE product=${p} AND name=${q(unreleasedBuild)} AND deleted='0' LIMIT 1)`],
    ["releaseDetails", `(SELECT CONCAT(id,'/',product,'/',project,'/',status,'/',\`date\`,'/',DATE_FORMAT(releasedDate,'%Y-%m-%d'),'/',build,'/',bugs) FROM zt_release WHERE product=${p} AND name=${q(releaseName)} AND deleted='0' LIMIT 1)`],
    ["feature1Id", storyByTitle(feature1)],
    ["feature2Id", storyByTitle(feature2)],
    ["designStoryId", storyByTitle(design)],
    ["reviewTaskId", `(SELECT id FROM zt_task WHERE execution=${e} AND name=${q(reviewTask)} AND deleted='0' LIMIT 1)`],
    ["releasedBugId", `(SELECT id FROM zt_bug WHERE product=${p} AND title=${q(releasedBug)} AND deleted='0' LIMIT 1)`],
    ["unreleasedFixedBugId", `(SELECT id FROM zt_bug WHERE product=${p} AND title=${q(unreleasedBug)} AND deleted='0' LIMIT 1)`],
    ["releasedBuildId", `(SELECT id FROM zt_build WHERE product=${p} AND name=${q(releasedBuild)} AND deleted='0' LIMIT 1)`],
    ["unreleasedBuildId", `(SELECT id FROM zt_build WHERE product=${p} AND name=${q(unreleasedBuild)} AND deleted='0' LIMIT 1)`],
    ["releaseId", `(SELECT id FROM zt_release WHERE product=${p} AND name=${q(releaseName)} AND deleted='0' LIMIT 1)`],
  ]);
}

export function buildScaleProbeSql(rawIds) {
  const ids = normalizeIds(rawIds);
  const { productId: p, executionId: e, projectId: proj, planId: plan } = ids;
  const storyPattern = q(`${SCALE_PREFIX}STORY-%`);
  const taskPattern = q(`${SCALE_PREFIX}TASK-%`);
  const linkedTaskFrom = `zt_task t JOIN zt_story s ON s.id=t.story WHERE t.execution=${e} AND t.project=${proj} AND t.name LIKE ${taskPattern} AND t.deleted='0' AND s.product=${p} AND s.title LIKE ${storyPattern} AND s.deleted='0'`;
  return jsonSelect([
    ["productOk", `(SELECT COUNT(*) FROM zt_product WHERE id=${p} AND deleted='0')`],
    ["executionOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${e} AND deleted='0')`],
    ["projectOk", `(SELECT COUNT(*) FROM zt_project WHERE id=${proj} AND deleted='0')`],
    ["executionProductLink", `(SELECT COUNT(*) FROM zt_projectproduct WHERE project=${e} AND product=${p})`],
    ["planOk", `(SELECT COUNT(*) FROM zt_productplan WHERE id=${plan} AND product=${p} AND deleted='0')`],
    ["storyCount", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title LIKE ${storyPattern} AND deleted='0')`],
    ["storyOpenAlice", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title LIKE ${storyPattern} AND status='active' AND type='story' AND category='feature' AND openedBy='alice' AND deleted='0')`],
    ["storyAssigneeAlice", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title LIKE ${storyPattern} AND assignedTo='alice' AND deleted='0')`],
    ["storyAssigneeBob", `(SELECT COUNT(*) FROM zt_story WHERE product=${p} AND title LIKE ${storyPattern} AND assignedTo='bob' AND deleted='0')`],
    ["storySpecCount", `(SELECT COUNT(*) FROM zt_storyspec sp JOIN zt_story s ON s.id=sp.story AND sp.version=s.version WHERE s.product=${p} AND s.title LIKE ${storyPattern} AND s.deleted='0')`],
    ["projectStoryLinks", `(SELECT COUNT(*) FROM zt_projectstory ps JOIN zt_story s ON s.id=ps.story WHERE ps.project=${e} AND ps.product=${p} AND ps.branch=0 AND s.product=${p} AND s.title LIKE ${storyPattern} AND s.deleted='0')`],
    ["planStoryLinks", `(SELECT COUNT(*) FROM zt_planstory ps JOIN zt_story s ON s.id=ps.story JOIN zt_productplan pl ON pl.id=ps.plan AND pl.product=s.product WHERE ps.plan=${plan} AND s.product=${p} AND s.title LIKE ${storyPattern} AND s.deleted='0' AND pl.deleted='0')`],
    ["taskMarkerCount", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND deleted='0')`],
    ["taskLinked", `(SELECT COUNT(*) FROM ${linkedTaskFrom})`],
    ["taskStoryDistinct", `(SELECT COUNT(DISTINCT t.story) FROM ${linkedTaskFrom})`],
    ["taskWait", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND status='wait' AND deleted='0')`],
    ["taskDoing", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND status='doing' AND deleted='0')`],
    ["taskDone", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND status='done' AND deleted='0')`],
    ["taskClosed", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND status='closed' AND deleted='0')`],
    ["taskCancel", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND status='cancel' AND deleted='0')`],
    ["taskAssigneeAlice", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND assignedTo='alice' AND deleted='0')`],
    ["taskAssigneeBob", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND assignedTo='bob' AND deleted='0')`],
    ["nearTermOpenTasks", `(SELECT COUNT(*) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND deleted='0' AND status IN ('wait','doing','pause') AND deadline IS NOT NULL AND deadline < '2030-01-01')`],
    ["storyIdMin", `(SELECT MIN(id) FROM zt_story WHERE product=${p} AND title LIKE ${storyPattern} AND deleted='0')`],
    ["storyIdMax", `(SELECT MAX(id) FROM zt_story WHERE product=${p} AND title LIKE ${storyPattern} AND deleted='0')`],
    ["taskIdMin", `(SELECT MIN(id) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND deleted='0')`],
    ["taskIdMax", `(SELECT MAX(id) FROM zt_task WHERE execution=${e} AND name LIKE ${taskPattern} AND deleted='0')`],
  ]);
}

function groupedExpected(expected) {
  return Object.fromEntries(Object.keys(expected).map(key => [key, Number(expected[key])]));
}

export function decideFixtureState(command, probe) {
  const count = key => Number(probe?.[key] ?? 0);
  if (command === "scenario") {
    const counts = {
      storyCount: count("storyCount"),
      taskMarkerCount: count("taskMarkerCount"),
      bugMarkerCount: count("bugMarkerCount"),
      buildMarkerCount: count("buildMarkerCount"),
      releaseMarkerCount: count("releaseMarkerCount"),
    };
    const expected = { storyCount: 3, taskMarkerCount: 1, bugMarkerCount: 2, buildMarkerCount: 2, releaseMarkerCount: 1 };
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    if (total === 0) return "load";
    if (Object.keys(expected).every(key => counts[key] === expected[key])) return "already";
    throw new Error("partial or unexpected scenario fixture state; refusing to modify existing rows");
  }
  if (command === "scale") {
    const counts = {
      storyCount: count("storyCount"),
      storySpecCount: count("storySpecCount"),
      projectStoryLinks: count("projectStoryLinks"),
      planStoryLinks: count("planStoryLinks"),
      taskMarkerCount: count("taskMarkerCount"),
    };
    const expected = { storyCount: SCALE_STORY_COUNT, storySpecCount: SCALE_STORY_COUNT, projectStoryLinks: SCALE_STORY_COUNT, planStoryLinks: SCALE_STORY_COUNT, taskMarkerCount: SCALE_TASK_COUNT };
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    if (total === 0) return "load";
    if (Object.keys(expected).every(key => counts[key] === expected[key])) return "already";
    throw new Error("partial or unexpected scale fixture state; refusing to modify existing rows");
  }
  throw new Error("unknown fixture command");
}

function requireCount(probe, key, expected, label) {
  const actual = Number(probe?.[key]);
  if (!Number.isSafeInteger(actual) || actual !== expected) {
    throw new Error(`${label} fixture verification failed: ${key} expected ${expected}, got ${probe?.[key]}`);
  }
  return actual;
}

function requireId(probe, key, label) {
  const value = Number(probe?.[key]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} fixture verification failed: ${key}`);
  return value;
}

function requireDetails(value, expectedParts, label, key) {
  const parts = String(value ?? "").split("/");
  if (parts.length !== expectedParts) throw new Error(`${label} fixture verification failed: ${key}`);
  return parts;
}

function assertPreconditions(probe, label) {
  requireCount(probe, "productOk", 1, label);
  requireCount(probe, "executionOk", 1, label);
  requireCount(probe, "projectOk", 1, label);
  requireCount(probe, "planOk", 1, label);
  const link = Number(probe?.executionProductLink);
  if (!Number.isSafeInteger(link) || link < 1) throw new Error(`${label} fixture verification failed: executionProductLink`);
}

export function verifyScenarioProbe(probe, ids) {
  const { productId: p, executionId: e, projectId: proj, planId: plan } = normalizeIds(ids);
  assertPreconditions(probe, "scenario");
  const expected = {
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
  };
  for (const [key, value] of Object.entries(expected)) requireCount(probe, key, value, "scenario");
  const feature1Id = requireId(probe, "feature1Id", "scenario");
  const feature2Id = requireId(probe, "feature2Id", "scenario");
  const designStoryId = requireId(probe, "designStoryId", "scenario");
  const reviewTaskId = requireId(probe, "reviewTaskId", "scenario");
  const releasedBugId = requireId(probe, "releasedBugId", "scenario");
  const unreleasedFixedBugId = requireId(probe, "unreleasedFixedBugId", "scenario");
  const releasedBuildId = requireId(probe, "releasedBuildId", "scenario");
  const unreleasedBuildId = requireId(probe, "unreleasedBuildId", "scenario");
  const releaseId = requireId(probe, "releaseId", "scenario");
  for (const ids of [[feature1Id,feature2Id,designStoryId],[releasedBugId,unreleasedFixedBugId],[releasedBuildId,unreleasedBuildId]]) {
    if (new Set(ids).size !== ids.length) throw new Error("scenario fixture verification failed: duplicate ids within type");
  }
  if (probe.releasedBugStatus !== "resolved/fixed/alice") throw new Error("scenario fixture verification failed: releasedBugStatus");
  if (probe.unreleasedBugStatus !== "resolved/fixed/alice") throw new Error("scenario fixture verification failed: unreleasedBugStatus");
  if (String(probe.releasedBugResolvedBuild) !== String(releasedBuildId)) throw new Error("scenario fixture verification failed: releasedBugResolvedBuild");
  if (String(probe.unreleasedBugResolvedBuild) !== String(unreleasedBuildId)) throw new Error("scenario fixture verification failed: unreleasedBugResolvedBuild");
  const b1 = requireDetails(probe.releasedBuildDetails, 6, "scenario", "releasedBuildDetails");
  if (Number(b1[0]) !== releasedBuildId || Number(b1[1]) !== p || Number(b1[2]) !== proj || Number(b1[3]) !== e || b1[4] !== "alice" || b1[5] !== String(releasedBugId)) {
    throw new Error("scenario fixture verification failed: releasedBuildDetails");
  }
  const b2 = requireDetails(probe.unreleasedBuildDetails, 6, "scenario", "unreleasedBuildDetails");
  if (Number(b2[0]) !== unreleasedBuildId || Number(b2[1]) !== p || Number(b2[2]) !== proj || Number(b2[3]) !== e || b2[4] !== "alice" || b2[5] !== String(unreleasedFixedBugId)) {
    throw new Error("scenario fixture verification failed: unreleasedBuildDetails");
  }
  const rel = requireDetails(probe.releaseDetails, 8, "scenario", "releaseDetails");
  if (Number(rel[0]) !== releaseId || Number(rel[1]) !== p || Number(rel[2]) !== proj || rel[3] !== "normal" || !/^2025-\d\d-\d\d$/.test(rel[4]) || !/^2025-\d\d-\d\d$/.test(rel[5]) || rel[6] !== String(releasedBuildId)) {
    throw new Error("scenario fixture verification failed: releaseDetails");
  }
  const releaseBugs = rel[7].split(",").filter(Boolean);
  if (releaseBugs.length !== 1 || releaseBugs[0] !== String(releasedBugId)) {
    throw new Error("scenario fixture verification failed: release bug evidence");
  }
  return {
    ids: {
      productId: p,
      executionId: e,
      projectId: proj,
      planId: plan,
      featureStoryIds: [feature1Id, feature2Id],
      designStoryId,
      designReviewTaskId: reviewTaskId,
      releasedBugId,
      unreleasedFixedBugId,
      releasedBuildId,
      unreleasedBuildId,
      releaseId,
    },
    counts: {
      stories: 3,
      storySpecs: 3,
      projectStoryLinks: 3,
      relations: 2,
      tasks: 1,
      bugs: 2,
      builds: 2,
      releases: 1,
      featureActiveOwner: 2,
      designActiveOwner: 1,
      reviewTaskDone: 1,
    },
  };
}

export function verifyScaleProbe(probe, ids) {
  const { productId: p, executionId: e, projectId: proj, planId: plan } = normalizeIds(ids);
  assertPreconditions(probe, "scale");
  const expected = {
    storyCount: SCALE_STORY_COUNT,
    storyOpenAlice: SCALE_STORY_COUNT,
    storyAssigneeAlice: 600,
    storyAssigneeBob: 600,
    storySpecCount: SCALE_STORY_COUNT,
    projectStoryLinks: SCALE_STORY_COUNT,
    planStoryLinks: SCALE_STORY_COUNT,
    taskMarkerCount: SCALE_TASK_COUNT,
    taskLinked: SCALE_TASK_COUNT,
    taskStoryDistinct: SCALE_STORY_COUNT,
    taskWait: 960,
    taskDoing: 720,
    taskDone: 480,
    taskClosed: 120,
    taskCancel: 120,
    taskAssigneeAlice: 1200,
    taskAssigneeBob: 1200,
    nearTermOpenTasks: 0,
  };
  for (const [key, value] of Object.entries(expected)) requireCount(probe, key, value, "scale");
  const storyIdMin = requireId(probe, "storyIdMin", "scale");
  const storyIdMax = requireId(probe, "storyIdMax", "scale");
  const taskIdMin = requireId(probe, "taskIdMin", "scale");
  const taskIdMax = requireId(probe, "taskIdMax", "scale");
  if (storyIdMin > storyIdMax || taskIdMin > taskIdMax) throw new Error("scale fixture verification failed: id range");
  return {
    ids: {
      productId: p,
      executionId: e,
      projectId: proj,
      planId: plan,
      storyIdMin,
      storyIdMax,
      taskIdMin,
      taskIdMax,
    },
    counts: groupedExpected(expected),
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

function runMysql(containerId, sql) {
  if (!/^[0-9a-f]{64}$/.test(containerId)) throw new Error("invalid locked container id");
  if (inspectDbContainer(containerId) !== containerId) throw new Error("locked container id mismatch");
  const result = spawnSync("docker", ["exec", "-i", containerId, "sh", "-c", MYSQL_SHELL], {
    input: sql,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 240000,
    windowsHide: true,
  });
  if (result.error) throw new Error("cannot run SQL in oztcorelab-db");
  if (result.status !== 0) {
    const detail = String(result.stderr || "").match(/ERROR \d+ [^\r\n]{1,240}/)?.[0] ?? "no valid receipt";
    throw new Error(`lab database SQL failed${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout;
}

function queryProbe(containerId, sql) {
  const output = runMysql(containerId, sql).trim();
  const lines = output.split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1) throw new Error("fixture probe returned unexpected output");
  try {
    return JSON.parse(lines[0]);
  } catch {
    throw new Error("fixture probe returned invalid JSON");
  }
}

function runScenario(containerId, ids) {
  const before = queryProbe(containerId, buildScenarioProbeSql(ids));
  assertPreconditions(before, "scenario");
  const state = decideFixtureState("scenario", before);
  if (state === "load") runMysql(containerId, buildScenarioSql(ids));
  const after = queryProbe(containerId, buildScenarioProbeSql(ids));
  const verified = verifyScenarioProbe(after, ids);
  return {
    command: "scenario",
    prefix: SCENARIO_PREFIX,
    insertedRows: state === "load" ? SCENARIO_INSERTED_ROWS : 0,
    alreadyLoaded: state === "already",
    ids: verified.ids,
    counts: verified.counts,
    note: FIXTURE_NOTE,
  };
}

function runScale(containerId, ids) {
  const before = queryProbe(containerId, buildScaleProbeSql(ids));
  assertPreconditions(before, "scale");
  const state = decideFixtureState("scale", before);
  if (state === "load") runMysql(containerId, buildScaleSql(ids));
  const after = queryProbe(containerId, buildScaleProbeSql(ids));
  const verified = verifyScaleProbe(after, ids);
  return {
    command: "scale",
    prefix: SCALE_PREFIX,
    insertedRows: state === "load" ? SCALE_INSERTED_ROWS : 0,
    alreadyLoaded: state === "already",
    ids: verified.ids,
    counts: verified.counts,
    note: FIXTURE_NOTE,
  };
}

async function main(args) {
  const command = selectCommand(args);
  const lab = getLab();
  const ids = fixtureIdsFromLab(lab);
  const containerId = lockDbContainerId();
  const result = command === "scenario" ? runScenario(containerId, ids) : runScale(containerId, ids);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const isDirectRun = Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`fixtures error: ${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  });
}
