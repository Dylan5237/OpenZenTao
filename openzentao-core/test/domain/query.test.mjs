import { test } from "node:test";
import assert from "node:assert/strict";
import { query } from "../../dist/domain/query.js";
import { grant, makeCtx, row, standardGrant } from "./helpers.mjs";

function fixture() {
  const rows = [
    row("product", 1, 1, { title: "产品一" }),
    row("product", 2, 2, { title: "产品二" }),
    row("member", 1, 1, { account: "alice", title: "Alice" }),
    row("member", 2, 1, { account: "bob", title: "Bob" }),
    row("member", 3, 2, { account: "dave", title: "Dave" }),
    row("execution", 10, 1, {
      title: "执行10", status: "active", projectId: 1,
      begin: "2026-12-01", end: "2026-12-31", storyIds: [1, 2], memberAccounts: ["alice", "bob"],
    }),
    row("execution", 11, 1, {
      title: "执行11", status: "active", projectId: 2,
      begin: "2026-12-05", end: "2026-12-25", storyIds: [2, 3], memberAccounts: ["alice", "carol"],
    }),
    row("story", 1, 1, {
      title: "登录需求", status: "active", openedBy: "alice", assignedTo: "bob", type: "story",
      category: "feature", stage: "development", planIds: [20], executionIds: [10], relatedIds: [2, 99],
      spec: "描述", verify: "验收",
    }),
    row("story", 2, 1, {
      title: "导出需求", status: "active", openedBy: "bob", assignedTo: null, type: "requirement",
      category: "unknown", stage: null, planIds: [21, 88], executionIds: [11, 77], relatedIds: [99],
    }),
    row("story", 3, 2, {
      title: "他产品需求", status: "active", openedBy: "alice", assignedTo: "alice", type: "story",
      category: "feature", stage: "dev", planIds: [], executionIds: [10], relatedIds: [],
    }),
    row("story", 4, 1, {
      title: "已关闭需求", status: "closed", openedBy: "alice", assignedTo: "bob", type: "story",
      category: "feature", stage: "closed", planIds: [], executionIds: [], relatedIds: [],
    }),
    row("story", 5, 1, {
      title: "本人负责需求", status: "active", openedBy: "bob", assignedTo: "alice", type: "story",
      category: "feature", stage: "development", planIds: [], executionIds: [], relatedIds: [],
    }),
    row("story", 6, 1, {
      title: "空提出人", status: "active", openedBy: null, assignedTo: null, type: "story",
      category: "feature", stage: null, planIds: [], executionIds: [], relatedIds: [],
    }),
    row("plan", 20, 1, {
      title: "计划20", status: "active", begin: "2026-12-01", end: "2026-12-31", storyIds: [1, 1, 2],
    }),
    row("plan", 21, 1, {
      title: "计划21", status: "active", begin: "2026-12-05", end: "2026-12-25", storyIds: [2, 99],
    }),
    row("task", 1, 1, {
      title: "叶子完成", status: "done", storyId: 1, executionId: 10, parentId: null,
      assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-10", estimate: 2,
    }),
    row("task", 2, 1, {
      title: "叶子进行中", status: "doing", storyId: 2, executionId: 10, parentId: null,
      assignedTo: "bob", openedBy: "bob", type: "development", deadline: "2026-12-20", estimate: 3,
    }),
    row("task", 3, 1, {
      title: "父任务", status: "doing", storyId: 1, executionId: 10, parentId: null,
      assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-20", estimate: 5, isParent: true,
    }),
    row("task", 4, 1, {
      title: "子任务", status: "wait", storyId: 1, executionId: 10, parentId: 3,
      assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-18", estimate: 1,
    }),
    row("task", 5, 1, {
      title: "隐藏关联任务", status: "wait", storyId: 3, executionId: 11, parentId: 99,
      assignedTo: "alice", openedBy: "bob", type: "development", deadline: null, estimate: null,
    }),
    row("task", 6, 1, {
      title: "Bob单独任务", status: "wait", storyId: 2, executionId: 10, parentId: null,
      assignedTo: "bob", openedBy: "bob", type: "development", deadline: "2026-12-22", estimate: null,
    }),
    row("task", 7, 2, {
      title: "他产品任务", status: "wait", storyId: 3, executionId: 10, parentId: null,
      assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-22", estimate: null,
    }),
    row("bug", 1, 1, {
      title: "已解决已发布", status: "resolved", resolution: "fixed", resolvedBuildId: 30,
      storyId: 1, taskId: 1, assignedTo: "bob", openedBy: "alice", severity: 3,
    }),
    row("bug", 2, 1, {
      title: "已验收未发布", status: "closed", resolution: "fixed", resolvedBuildId: 31,
      storyId: 2, taskId: 2, assignedTo: "bob", openedBy: "alice", severity: 2,
    }),
    row("bug", 3, 1, {
      title: "未解决", status: "active", resolution: null, resolvedBuildId: null,
      storyId: null, taskId: null, assignedTo: "alice", openedBy: "bob", severity: 1,
    }),
    row("bug", 4, 1, {
      title: "构建无发布", status: "resolved", resolution: "fixed", resolvedBuildId: 32,
      storyId: 1, taskId: null, assignedTo: "bob", openedBy: "alice", severity: 3,
    }),
    row("bug", 5, 1, {
      title: "关联均隐藏", status: "active", resolution: null, resolvedBuildId: 33,
      storyId: 3, taskId: 99, assignedTo: "alice", openedBy: "alice", severity: 1,
    }),
    row("bug", 6, 1, {
      title: "仅草稿发布", status: "resolved", resolution: "fixed", resolvedBuildId: 34,
      storyId: 1, taskId: null, assignedTo: "bob", openedBy: "alice", severity: 2,
    }),
    row("bug", 7, 1, {
      title: "本人缺陷", status: "active", resolution: null, resolvedBuildId: null,
      storyId: null, taskId: null, assignedTo: "alice", openedBy: "bob", severity: 1,
    }),
    row("build", 30, 1, { title: "构建30", status: "released", projectId: 1, bugIds: [1] }),
    row("build", 31, 1, { title: "构建31", status: "released", projectId: 1, bugIds: [2] }),
    row("build", 32, 1, { title: "构建32", status: "built", projectId: 1, bugIds: [4] }),
    row("build", 33, 2, { title: "他产品构建", status: "released", projectId: 2, bugIds: [5] }),
    row("build", 34, 1, { title: "构建34", status: "built", projectId: 1, bugIds: [6] }),
    row("build", 35, 1, { title: "构建35隐藏bug", status: "built", projectId: 2, bugIds: [1, 99] }),
    row("release", 40, 1, {
      title: "正式发布40", status: "normal", date: "2026-12-10", projectId: 1,
      buildIds: [30], bugIds: [1],
    }),
    row("release", 41, 2, {
      title: "他产品发布", status: "normal", date: "2026-12-10", projectId: 2,
      buildIds: [33], bugIds: [5],
    }),
    row("release", 42, 1, {
      title: "草稿发布", status: "draft", date: null, projectId: 1,
      buildIds: [34], bugIds: [6],
    }),
    row("release", 43, 1, {
      title: "隐藏关联发布", status: "normal", date: "2026-12-11", projectId: 1,
      buildIds: [30, 77], bugIds: [99],
    }),
    row("release", 44, 1, {
      title: "发布44", status: "normal", date: "2026-12-12", projectId: 1,
      buildIds: [30], bugIds: [1, 99],
    }),
    row("release", 45, 1, {
      title: "等待发布", status: "wait", date: "2026-12-12", projectId: 1,
      buildIds: [31], bugIds: [2],
    }),
    row("release", 46, 1, {
      title: "失败发布", status: "fail", date: "2026-12-12", projectId: 1,
      buildIds: [31], bugIds: [2],
    }),
    row("release", 47, 1, {
      title: "终止发布", status: "terminate", date: "2026-12-12", projectId: 1,
      buildIds: [31], bugIds: [2],
    }),
    row("release", 48, 1, {
      title: "未知状态发布", status: "other", date: "2026-12-12", projectId: 1,
      buildIds: [31], bugIds: [2],
    }),
    row("release", 49, 1, {
      title: "无发布日期发布", status: "normal", date: null, projectId: 1,
      buildIds: [31], bugIds: [2],
    }),
  ];
  return makeCtx({
    rows,
    grants: [standardGrant(1)],
    gaps: ["NATIVE_GAP"],
  });
}

function assertNoSensitive(out) {
  const text = JSON.stringify(out);
  assert.equal(text.includes('"allowed"'), false);
  assert.equal(text.includes('"revision"'), false);
  assert.equal(text.includes("tok-secret"), false);
  assert.equal(text.includes("sess-secret"), false);
  assert.equal(text.includes('"grants"'), false);
}

test("query_stories 本人提出严格 openedBy、保留原生环节与未知缺口", () => {
  const ctx = fixture();
  const out = query(ctx, "query_stories", { productId: 1, openedByMe: true, openOnly: true });
  assert.equal(out.data.page, 1);
  assert.equal(out.data.total, 1);
  assert.equal(out.data.hasMore, false);
  const item = out.data.items[0];
  assert.equal(item.id, 1);
  assert.equal(item.openedBy, "alice");
  assert.equal(item.assignedTo, "bob");
  assert.equal(item.stage, "development");
  assert.deepEqual(item.planIds, [20]);
  assert.deepEqual(item.executionIds, [10]);
  assert.deepEqual(item.relatedIds, [2]);
  assert.ok(item.gaps.includes("RELATED_IDS_HIDDEN"));
  assert.ok(out.gaps.includes("NATIVE_GAP"));
  assert.ok(out.gaps.includes("RELATED_IDS_HIDDEN"));
  assertNoSensitive(out);

  const all = query(ctx, "query_stories", { productId: 1 });
  assert.equal(all.data.total, 5);
  // openedBy 为 null 的人不算本人提出
  assert.equal(all.data.items.some((x) => x.openedBy === null), true);
  // 未知字段给缺口
  const s2 = all.data.items.find((x) => x.id === 2);
  assert.ok(s2.gaps.includes("STAGE_UNKNOWN"));
  assert.ok(s2.gaps.includes("ASSIGNED_TO_UNKNOWN"));
  assert.ok(s2.gaps.includes("CATEGORY_UNKNOWN"));
  assert.deepEqual(s2.executionIds, [11]);
  assert.deepEqual(s2.planIds, [21]);
  assert.ok(s2.gaps.includes("EXECUTION_IDS_HIDDEN"));
  assert.ok(s2.gaps.includes("PLAN_IDS_HIDDEN"));
  assert.ok(s2.gaps.includes("RELATED_IDS_HIDDEN"));
  const s6 = all.data.items.find((x) => x.id === 6);
  assert.ok(s6.gaps.includes("OPENED_BY_UNKNOWN"));
});

test("query_stories 不支持的产品返回 NOT_VISIBLE，且支持筛选、批量、分页", () => {
  const ctx = fixture();
  assert.throws(
    () => query(ctx, "query_stories", { productId: 2 }),
    (e) => e.code === "NOT_VISIBLE" && e.status === 403,
  );
  assert.throws(
    () => query(ctx, "query_stories", { productId: 1, ids: [1, 3] }),
    (e) => e.code === "NOT_VISIBLE",
  );
  const one = query(ctx, "query_stories", { productId: 1, ids: [1] });
  assert.deepEqual(one.data.items.map((x) => x.id), [1]);
  assert.equal(query(ctx, "query_stories", { productId: 1, keyword: "登录" }).data.total, 1);
  assert.deepEqual(
    query(ctx, "query_stories", { productId: 1, type: "requirement" }).data.items.map((x) => x.id),
    [2],
  );
  assert.equal(query(ctx, "query_stories", { productId: 1, category: "feature" }).data.total, 4);
  assert.deepEqual(
    query(ctx, "query_stories", { productId: 1, executionId: 10 }).data.items.map((x) => x.id),
    [1],
  );
  assert.deepEqual(
    query(ctx, "query_stories", { productId: 1, planId: 20 }).data.items.map((x) => x.id),
    [1],
  );
  assert.deepEqual(
    query(ctx, "query_stories", { productId: 1, relatedTo: 2 }).data.items.map((x) => x.id),
    [1],
  );
  assert.throws(
    () => query(ctx, "query_stories", { productId: 1, planId: 99 }),
    (e) => e.code === "NOT_VISIBLE",
  );
  const p1 = query(ctx, "query_stories", { productId: 1, limit: 2, page: 1 });
  assert.equal(p1.data.total, 5);
  assert.equal(p1.data.page, 1);
  assert.equal(p1.data.limit, 2);
  assert.equal(p1.data.items.length, 2);
  assert.equal(p1.data.hasMore, true);
  const p3 = query(ctx, "query_stories", { productId: 1, limit: 2, page: 3 });
  assert.deepEqual(p3.data.items.map((x) => x.id), [6]);
  assert.equal(p3.data.hasMore, false);
  const p4 = query(ctx, "query_stories", { productId: 1, limit: 2, page: 4 });
  assert.deepEqual(p4.data.items, []);
  assert.equal(p4.data.hasMore, false);
});

test("授权交集与数据源不可用", () => {
  const ctx = fixture();
  const unavailable = makeCtx({
    rows: ctx.snapshot.rows,
    grants: [standardGrant(1)],
    unavailable: ["story"],
  });
  assert.throws(
    () => query(unavailable, "query_stories", { productId: 1 }),
    (e) => e.code === "SOURCE_UNAVAILABLE" && e.status === 403,
  );

  const executionScoped = makeCtx({
    rows: ctx.snapshot.rows,
    grants: [grant(1, ["task"], ["task.create"], { executionIds: [10] })],
  });
  const tasks = query(executionScoped, "query_tasks", {});
  assert.equal(tasks.data.items.some((x) => x.id === 5), false);
  assert.deepEqual(tasks.data.items.map((x) => x.id), [1, 2, 3, 4, 6]);

  const mineOnly = makeCtx({
    rows: ctx.snapshot.rows,
    grants: [grant(1, ["member", "story"], [], { mineOnly: true })],
  });
  const members = query(mineOnly, "query_members", { productId: 1 });
  assert.deepEqual(members.data.items.map((x) => x.account), ["alice"]);
  const stories = query(mineOnly, "query_stories", { productId: 1 });
  assert.deepEqual(stories.data.items.map((x) => x.id), [1, 4, 5]);
});

test("关系脱敏：执行、任务、发布、构建隐藏权外关联并给缺口", () => {
  const ctx = fixture();
  const execs = query(ctx, "query_executions", { productId: 1 });
  const e11 = execs.data.items.find((x) => x.id === 11);
  assert.equal(e11.projectId, null);
  assert.deepEqual(e11.storyIds, [2]);
  assert.deepEqual(e11.memberAccounts, ["alice"]);
  assert.ok(e11.gaps.includes("PROJECT_HIDDEN"));
  assert.ok(e11.gaps.includes("STORY_IDS_HIDDEN"));
  assert.ok(e11.gaps.includes("MEMBER_ACCOUNTS_HIDDEN"));
  assert.equal(JSON.stringify(execs).includes("carol"), false);
  assert.equal(JSON.stringify(execs).includes('"projectId":2'), false);

  const t5 = query(ctx, "query_tasks", { productId: 1, ids: [5] }).data.items[0];
  assert.equal(t5.storyId, null);
  assert.equal(t5.parentId, null);
  assert.ok(t5.gaps.includes("STORY_HIDDEN"));
  assert.ok(t5.gaps.includes("PARENT_HIDDEN"));

  const bug5 = query(ctx, "query_bugs", { productId: 1, ids: [5] }).data.items[0];
  assert.equal(bug5.storyId, null);
  assert.equal(bug5.taskId, null);
  assert.equal(bug5.resolvedBuildId, null);
  assert.ok(bug5.gaps.includes("STORY_HIDDEN"));
  assert.ok(bug5.gaps.includes("TASK_HIDDEN"));
  assert.ok(bug5.gaps.includes("BUILD_HIDDEN"));

  const build35 = query(ctx, "query_builds", { productId: 1, ids: [35] }).data.items[0];
  assert.equal(build35.projectId, null);
  assert.deepEqual(build35.bugIds, [1]);
  assert.ok(build35.gaps.includes("PROJECT_HIDDEN"));
  assert.ok(build35.gaps.includes("BUG_IDS_HIDDEN"));

  const rel43 = query(ctx, "query_releases", { productId: 1, ids: [43] }).data.items[0];
  assert.deepEqual(rel43.buildIds, [30]);
  assert.deepEqual(rel43.bugIds, []);
  assert.ok(rel43.gaps.includes("BUILD_IDS_HIDDEN"));
  assert.ok(rel43.gaps.includes("BUG_IDS_HIDDEN"));
  assertNoSensitive(rel43);
});

test("query_tasks 筛选、排期区间与批量", () => {
  const ctx = fixture();
  assert.deepEqual(
    query(ctx, "query_tasks", { productId: 1, storyId: 1 }).data.items.map((x) => x.id),
    [1, 3, 4],
  );
  assert.deepEqual(
    query(ctx, "query_tasks", { productId: 1, executionId: 10 }).data.items.map((x) => x.id),
    [1, 2, 3, 4, 6],
  );
  assert.deepEqual(
    query(ctx, "query_tasks", { productId: 1, parentId: 3 }).data.items.map((x) => x.id),
    [4],
  );
  assert.deepEqual(
    query(ctx, "query_tasks", { productId: 1, assignedToMe: true }).data.items.map((x) => x.id),
    [1, 3, 4, 5],
  );
  assert.deepEqual(
    query(ctx, "query_tasks", { productId: 1, assignedTo: "bob" }).data.items.map((x) => x.id),
    [2, 6],
  );
  assert.deepEqual(
    query(ctx, "query_tasks", { productId: 1, dueFrom: "2026-12-18", dueTo: "2026-12-20" }).data.items.map((x) => x.id),
    [2, 3, 4],
  );
  assert.throws(
    () => query(ctx, "query_tasks", { productId: 1, ids: [1, 7] }),
    (e) => e.code === "NOT_VISIBLE",
  );
});

test("计划、成员、执行按去重叶子任务计数", () => {
  const ctx = fixture();
  const plans = query(ctx, "query_plans", { productId: 1 });
  const p20 = plans.data.items.find((x) => x.id === 20);
  assert.deepEqual(p20.storyIds, [1, 2]);
  assert.equal(p20.leafTaskCount, 4);
  assert.equal(p20.doneLeafTaskCount, 1);
  assert.equal(p20.openLeafTaskCount, 3);
  const p21 = plans.data.items.find((x) => x.id === 21);
  assert.deepEqual(p21.storyIds, [2]);
  assert.ok(p21.gaps.includes("STORY_IDS_HIDDEN"));
  assert.equal(p21.leafTaskCount, 2);
  assert.equal(p21.doneLeafTaskCount, 0);
  assert.equal(p21.openLeafTaskCount, 2);

  const members = query(ctx, "query_members", { productId: 1 });
  const alice = members.data.items.find((x) => x.account === "alice");
  const bob = members.data.items.find((x) => x.account === "bob");
  assert.equal(alice.leafTaskCount, 3);
  assert.equal(alice.doneLeafTaskCount, 1);
  assert.equal(alice.openLeafTaskCount, 2);
  assert.equal(bob.leafTaskCount, 2);
  assert.equal(bob.doneLeafTaskCount, 0);
  assert.equal(bob.openLeafTaskCount, 2);

  const execs = query(ctx, "query_executions", { productId: 1 });
  const e10 = execs.data.items.find((x) => x.id === 10);
  const e11 = execs.data.items.find((x) => x.id === 11);
  assert.equal(e10.leafTaskCount, 4);
  assert.equal(e10.doneLeafTaskCount, 1);
  assert.equal(e10.openLeafTaskCount, 3);
  assert.equal(e11.leafTaskCount, 1);
});

test("Bug 区分已解决、验收与可见构建+正式发布交叉关联", () => {
  const ctx = fixture();
  const bugs = query(ctx, "query_bugs", { productId: 1 });
  const b1 = bugs.data.items.find((x) => x.id === 1);
  assert.equal(b1.resolved, true);
  assert.equal(b1.accepted, null);
  assert.equal(b1.acceptance, "unverified");
  assert.ok(b1.gaps.includes("ACCEPTANCE_UNVERIFIED"));
  assert.equal(b1.officiallyReleased, true);
  assert.equal(b1.releaseVerified, true);
  assert.deepEqual(b1.releaseIds, [40, 43, 44]);
  assert.equal(b1.gaps.includes("RELEASE_UNVERIFIED"), false);

  const b2 = bugs.data.items.find((x) => x.id === 2);
  assert.equal(b2.resolved, true);
  // closed/闭环不能推断反馈人已验收，也不能把 wait/fail/terminate/未知或无日期发布当正式发布
  assert.equal(b2.accepted, null);
  assert.equal(b2.acceptance, "unverified");
  assert.ok(b2.gaps.includes("ACCEPTANCE_UNVERIFIED"));
  assert.equal(b2.officiallyReleased, false);
  assert.equal(b2.releaseVerified, false);
  assert.ok(b2.gaps.includes("RELEASE_UNVERIFIED"));

  const b3 = bugs.data.items.find((x) => x.id === 3);
  assert.equal(b3.resolved, false);
  assert.equal(b3.accepted, null);
  assert.equal(b3.officiallyReleased, false);
  assert.equal(b3.gaps.includes("RELEASE_UNVERIFIED"), false);

  const b4 = bugs.data.items.find((x) => x.id === 4);
  assert.equal(b4.resolved, true);
  assert.equal(b4.officiallyReleased, false);
  assert.ok(b4.gaps.includes("RELEASE_UNVERIFIED"));

  // 草稿发布不算正式发布
  const b6 = bugs.data.items.find((x) => x.id === 6);
  assert.equal(b6.resolved, true);
  assert.equal(b6.officiallyReleased, false);
  assert.ok(b6.gaps.includes("RELEASE_UNVERIFIED"));

  assert.deepEqual(
    query(ctx, "query_bugs", { productId: 1, storyId: 2 }).data.items.map((x) => x.id),
    [2],
  );
  assert.deepEqual(
    query(ctx, "query_bugs", { productId: 1, taskId: 1 }).data.items.map((x) => x.id),
    [1],
  );
  assert.deepEqual(
    query(ctx, "query_bugs", { productId: 1, assignedToMe: true }).data.items.map((x) => x.id),
    [3, 5, 7],
  );
  assert.deepEqual(
    query(ctx, "query_bugs", { productId: 1, ids: [1, 3] }).data.items.map((x) => x.id),
    [1, 3],
  );
});

test("正式发布证据需 resolvedBuildId 与 normal 发布 buildIds 交叉，且同产品项目并有实际发布日期", () => {
  const run = (options = {}) => {
    const {
      releaseStatus = "normal", releaseDate = "2026-12-10",
      releaseProduct = 1, releaseProject = 1, buildProduct = 1, buildProject = 1,
      resolvedBuildId = 50, buildIds = [50],
    } = options;
    const rows = [
      row("bug", 1, 1, {
        title: "缺陷", status: "resolved", resolution: "fixed", resolvedBuildId,
        storyId: null, taskId: null, assignedTo: "alice", openedBy: "alice", severity: 1,
      }),
      row("build", 50, buildProduct, { title: "构建50", status: "built", projectId: buildProject, bugIds: [] }),
      row("build", 51, buildProduct, { title: "构建51", status: "built", projectId: buildProject, bugIds: [] }),
      row("release", 60, releaseProduct, {
        title: "发布60", status: releaseStatus, date: releaseDate, projectId: releaseProject,
        buildIds, bugIds: [],
      }),
    ];
    const ctx = makeCtx({ rows, grants: [standardGrant(1), standardGrant(2)] });
    return query(ctx, "query_bugs", { productId: 1 }).data.items[0];
  };

  const ok = run();
  assert.equal(ok.officiallyReleased, true);
  assert.equal(ok.releaseVerified, true);
  assert.deepEqual(ok.releaseIds, [60]);

  for (const statusValue of ["wait", "fail", "terminate", "other", "draft", "released"]) {
    const bug = run({ releaseStatus: statusValue });
    assert.equal(bug.officiallyReleased, false, statusValue);
    assert.ok(bug.gaps.includes("RELEASE_UNVERIFIED"), statusValue);
  }
  assert.equal(run({ releaseDate: null }).officiallyReleased, false);
  assert.equal(run({ releaseProject: 2 }).officiallyReleased, false);
  assert.equal(run({ buildProduct: 2 }).officiallyReleased, false);
  assert.equal(run({ releaseProduct: 2 }).officiallyReleased, false);
  assert.equal(run({ buildIds: [51] }).officiallyReleased, false);
  assert.equal(run({ resolvedBuildId: 51 }).officiallyReleased, false);
  assert.equal(run({ resolvedBuildId: null }).officiallyReleased, false);
});

test("发布与构建查询及 bugId/buildId 关联交叉", () => {
  const ctx = fixture();
  assert.deepEqual(
    query(ctx, "query_releases", { productId: 1, bugId: 1 }).data.items.map((x) => x.id),
    [40, 43, 44],
  );
  assert.deepEqual(
    query(ctx, "query_releases", { productId: 1, buildId: 30 }).data.items.map((x) => x.id),
    [40, 43, 44],
  );
  assert.deepEqual(
    query(ctx, "query_builds", { productId: 1, bugId: 1 }).data.items.map((x) => x.id),
    [30, 35],
  );
  assert.throws(
    () => query(ctx, "query_builds", { productId: 1, bugId: 99 }),
    (e) => e.code === "NOT_VISIBLE",
  );
});

test("my_work 严格按当前指派本人，支持 kind 与筛选分页", () => {
  const ctx = fixture();
  const all = query(ctx, "my_work", { productId: 1 });
  assert.equal(all.data.total, 8);
  assert.ok(all.data.items.every((x) => x.assignedTo === "alice"));
  const taskOnly = query(ctx, "my_work", { productId: 1, kind: "task" });
  assert.deepEqual(taskOnly.data.items.map((x) => x.id), [1, 3, 4, 5]);
  assert.ok(taskOnly.data.items.every((x) => x.kind === "task"));
  const storyOnly = query(ctx, "my_work", { productId: 1, kind: "story" });
  assert.deepEqual(storyOnly.data.items.map((x) => x.id), [5]);
  const bugOnly = query(ctx, "my_work", { productId: 1, kind: "bug" });
  assert.deepEqual(bugOnly.data.items.map((x) => x.id), [3, 5, 7]);
  const paged = query(ctx, "my_work", { productId: 1, limit: 3, page: 3 });
  assert.equal(paged.data.total, 8);
  assert.equal(paged.data.items.length, 2);
  assert.equal(paged.data.hasMore, false);
  assertNoSensitive(all);
});

test("my_work 按请求产品核实来源覆盖，其他产品的权限不能证明零条完整", () => {
  const ctx = makeCtx({
    rows: [row("product", 1, 1), row("product", 2, 2)],
    grants: [grant(1, ["task"]), grant(2, ["story", "task", "bug"])],
  });
  const partial = query(ctx, "my_work", { productId: 1, openOnly: true });
  assert.equal(partial.data.total, 0);
  assert.deepEqual(partial.gaps, ["MY_WORK_SOURCE_PARTIAL"]);
  assert.deepEqual(query(ctx, "my_work", {}).gaps, ["MY_WORK_SOURCE_PARTIAL"]);
  assert.deepEqual(query(ctx, "my_work", { productId: 1, kind: "task" }).gaps, []);
  assert.deepEqual(query(ctx, "my_work", { productId: 2 }).gaps, []);
  assert.throws(() => query(ctx, "my_work", { productId: 1, kind: "bug" }), { code: "NOT_VISIBLE" });
  ctx.snapshot.unavailable.push("task");
  assert.throws(() => query(ctx, "my_work", { productId: 1 }), { code: "NOT_VISIBLE" });
  assert.throws(() => query(ctx, "my_work", { productId: 1, kind: "task" }), { code: "SOURCE_UNAVAILABLE" });
});

test("my_work 不将按执行授权的 Bug 读取视为已覆盖", () => {
  const ctx = makeCtx({
    rows: [row("product", 1, 1)],
    grants: [grant(1, ["story", "task", "bug"], [], { executionIds: [10] })],
  });
  assert.deepEqual(query(ctx, "my_work", { productId: 1 }).gaps, ["MY_WORK_SOURCE_PARTIAL"]);
  assert.throws(() => query(ctx, "my_work", { productId: 1, kind: "bug" }), { code: "NOT_VISIBLE" });
});

test("my_work 无可见任务时也保留执行覆盖和产品未核实的缺口", () => {
  const ctx = makeCtx({
    rows: [row("product", 1, 1, { gaps: ["TASK_PROGRESS_PARTIAL"] }), row("product", 2, 2)],
    grants: [grant(1, ["task"]), grant(2, ["task"])],
  });
  const tasks = productId => query(ctx, "my_work", { productId, kind: "task", openOnly: true });
  assert.equal(tasks(1).data.total, 0);
  assert.deepEqual(tasks(1).gaps, ["TASK_PROGRESS_PARTIAL"]);
  assert.deepEqual(tasks(2).gaps, []);
  ctx.snapshot.gaps.push("TASK_PRODUCT_UNVERIFIED");
  assert.ok(tasks(1).gaps.includes("TASK_PRODUCT_UNVERIFIED"));
});

test("get_detail 返回直接对象并严格校验可见性", () => {
  const ctx = fixture();
  const out = query(ctx, "get_detail", { kind: "story", id: 1 });
  assert.equal(out.data.kind, "story");
  assert.equal(out.data.id, 1);
  assert.equal(out.data.title, "登录需求");
  assert.ok(Array.isArray(out.data.gaps));
  assert.ok(out.gaps.includes("NATIVE_GAP"));
  assertNoSensitive(out);

  assert.throws(
    () => query(ctx, "get_detail", { kind: "story", id: 3 }),
    (e) => e.code === "NOT_VISIBLE" && e.status === 403,
  );
  assert.throws(
    () => query(ctx, "get_detail", { kind: "story", id: 999 }),
    (e) => e.code === "NOT_VISIBLE",
  );
  const bug = query(ctx, "get_detail", { kind: "bug", id: 1 });
  assert.equal(bug.data.officiallyReleased, true);
});

test("发布与构建按 Bug 下钻也包含直接修复链，不能用不可见构建猜测关联",()=>{
  const ctx=fixture();
  const rows=ctx.snapshot.rows;
  for(const row of rows)if(row.kind==="build"||row.kind==="release")row.bugIds=[];
  const ids=name=>query(ctx,name,{productId:1,bugId:1}).data.items.map(i=>i.id);
  const evidence=query(ctx,"get_detail",{kind:"bug",id:1}).data;
  assert.equal(evidence.officiallyReleased,true);
  assert.deepEqual(ids("query_builds"),[evidence.resolvedBuildId]);
  assert.deepEqual(ids("query_releases"),evidence.releaseIds);
  rows.find(r=>r.kind==="release" && r.id===40).projectId=2;
  assert.deepEqual(ids("query_releases"),[43,44]);
  ctx.snapshot.unavailable=["build"];
  const blocked=query(ctx,"query_releases",{productId:1,bugId:1});
  assert.deepEqual(blocked.data.items,[]);
  assert.ok(blocked.gaps.includes("BUILD_HIDDEN"));
});
