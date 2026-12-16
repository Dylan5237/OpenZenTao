import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTIONS, ALL_KINDS, grant, makeCtx, row, standardGrant } from "./helpers.mjs";

import { query } from "../../dist/domain/query.js";

function task(id, productId = 1, extra = {}) {
  return row("task", id, productId, {
    title: `任务${id}`,
    status: "wait",
    storyId: 1,
    executionId: productId === 1 ? 10 : 11,
    parentId: null,
    assignedTo: "alice",
    openedBy: "alice",
    type: "devel",
    deadline: null,
    estimate: 1,
    ...extra,
  });
}

function bug(id, productId = 1, extra = {}) {
  return row("bug", id, productId, {
    title: `缺陷${id}`,
    status: "active",
    storyId: null,
    taskId: null,
    severity: 2,
    resolution: null,
    resolvedBuildId: null,
    assignedTo: "alice",
    openedBy: "alice",
    ...extra,
  });
}

function base(extra = []) {
  return [
    row("product", 1, 1, { title: "产品一" }),
    row("product", 2, 2, { title: "产品二" }),
    row("member", 1, 1, { title: "Alice", account: "alice" }),
    row("member", 2, 1, { title: "Bob", account: "bob" }),
    row("member", 3, 1, { title: "Carol", account: "carol" }),
    row("member", 4, 2, { title: "Dave", account: "dave" }),
    row("execution", 10, 1, {
      title: "执行10", status: "active", projectId: 1,
      begin: "2026-12-01", end: "2026-12-31", storyIds: [1, 2],
      memberAccounts: ["alice", "bob", "carol"],
    }),
    row("execution", 11, 2, {
      title: "执行11", status: "active", projectId: 2,
      begin: "2026-12-01", end: "2026-12-31", storyIds: [3],
      memberAccounts: ["dave"],
    }),
    row("story", 1, 1, {
      title: "需求1", status: "active", openedBy: "alice", assignedTo: "alice",
      type: "story", category: "feature", stage: "dev", storyVersion: 1,
      planIds: [20], executionIds: [10], relatedIds: [],
    }),
    row("story", 2, 1, {
      title: "需求2", status: "active", openedBy: "alice", assignedTo: "alice",
      type: "story", category: "feature", stage: "dev", storyVersion: 1,
      planIds: [20], executionIds: [10], relatedIds: [],
    }),
    row("story", 3, 2, {
      title: "他产品需求", status: "active", openedBy: "dave", assignedTo: "dave",
      type: "story", category: "feature", stage: "dev", storyVersion: 1,
      planIds: [], executionIds: [11], relatedIds: [],
    }),
    row("plan", 20, 1, {
      title: "计划20", status: "active",
      begin: "2026-12-01", end: "2026-12-31", storyIds: [1, 2],
    }),
    ...extra,
  ];
}

function progressOf(item) {
  return [item.leafTaskCount, item.doneLeafTaskCount, item.openLeafTaskCount];
}

test("复现并修复：计划 done + cancel 由 2/1/1 修正为 1/1/0，且计划/执行/成员/需求/详情一致", () => {
  const rows = base([
    task(1, 1, { status: "done", closedReason: "done" }),
    task(2, 1, { status: "cancel", closedReason: "cancel" }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const plan = query(ctx, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20);
  assert.deepEqual(progressOf(plan), [1, 1, 0]);

  const storyList = query(ctx, "query_stories", { productId: 1 }).data.items;
  const story1 = storyList.find((x) => x.id === 1);
  const story2 = storyList.find((x) => x.id === 2);
  assert.deepEqual(progressOf(story1), [1, 1, 0]);
  assert.deepEqual(progressOf(story2), [0, 0, 0]);

  const exec = query(ctx, "query_executions", { productId: 1 }).data.items.find((x) => x.id === 10);
  assert.deepEqual(progressOf(exec), [1, 1, 0]);

  const members = query(ctx, "query_members", { productId: 1 }).data.items;
  assert.deepEqual(progressOf(members.find((x) => x.account === "alice")), [1, 1, 0]);
  assert.deepEqual(progressOf(members.find((x) => x.account === "bob")), [0, 0, 0]);

  const planDetail = query(ctx, "get_detail", { kind: "plan", id: 20 }).data;
  const storyDetail = query(ctx, "get_detail", { kind: "story", id: 1 }).data;
  const execDetail = query(ctx, "get_detail", { kind: "execution", id: 10 }).data;
  const memberDetail = query(ctx, "get_detail", { kind: "member", id: 1 }).data;
  assert.deepEqual(progressOf(planDetail), [1, 1, 0]);
  assert.deepEqual(progressOf(storyDetail), [1, 1, 0]);
  assert.deepEqual(progressOf(execDetail), [1, 1, 0]);
  assert.deepEqual(progressOf(memberDetail), [1, 1, 0]);
  assert.equal(planDetail.gaps.includes("TASK_CLOSE_REASON_UNKNOWN"), false);

  // 取消任务明细仍保留，不参与进度
  const cancelled = query(ctx, "query_tasks", { productId: 1, ids: [2] }).data.items[0];
  assert.equal(cancelled.closedReason, "cancel");
  assert.deepEqual(cancelled.responsibleAccounts, []);
});

test("关闭原因与未知状态：closed+done 完成，closed+cancel/cancel 排除，未核实与未知只报缺口不猜测", () => {
  const rows = base([
    task(1, 1, { status: "done" }),
    task(2, 1, { status: "closed", closedReason: "done" }),
    task(3, 1, { status: "cancel", closedReason: "cancel" }),
    task(4, 1, { status: "closed", closedReason: "cancel" }),
    task(5, 1, { status: "closed", closedReason: null }),
    task(6, 1, { status: "closed", closedReason: "other" }),
    task(7, 1, { status: "mystery" }),
    task(8, 1, { status: "wait" }),
    task(9, 1, { status: "wait", isParent: true }),
    task(10, 1, { status: "doing", parentId: 9 }),
    task(11, 1, { status: "wait" }),
    task(12, 1, { status: "wait", parentId: 11 }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const expected = [5, 2, 3];
  const plan = query(ctx, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20);
  const story = query(ctx, "query_stories", { productId: 1 }).data.items.find((x) => x.id === 1);
  const exec = query(ctx, "query_executions", { productId: 1 }).data.items.find((x) => x.id === 10);
  const alice = query(ctx, "query_members", { productId: 1 }).data.items.find((x) => x.account === "alice");
  const bob = query(ctx, "query_members", { productId: 1 }).data.items.find((x) => x.account === "bob");
  assert.deepEqual(progressOf(plan), expected);
  assert.deepEqual(progressOf(story), expected);
  assert.deepEqual(progressOf(exec), expected);
  assert.deepEqual(progressOf(alice), expected);
  assert.deepEqual(progressOf(bob), [0, 0, 0]);
  for (const item of [plan, story, exec, alice]) {
    assert.ok(item.gaps.includes("TASK_CLOSE_REASON_UNKNOWN"), JSON.stringify(item));
    assert.ok(item.gaps.includes("TASK_STATUS_UNKNOWN"), JSON.stringify(item));
  }

  // 取消与父任务明细均保留
  const allTasks = query(ctx, "query_tasks", { productId: 1 }).data.items;
  assert.equal(allTasks.length, 12);
  assert.deepEqual(allTasks.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const byId = new Map(allTasks.map((x) => [x.id, x]));

  assert.equal(byId.get(2).closedReason, "done");
  assert.equal(byId.get(2).gaps.includes("TASK_CLOSE_REASON_UNKNOWN"), false);
  assert.equal(byId.get(3).closedReason, "cancel");
  assert.equal(byId.get(3).gaps.includes("TASK_CLOSE_REASON_UNKNOWN"), false);
  assert.equal(byId.get(4).closedReason, "cancel");
  assert.equal(byId.get(4).gaps.includes("TASK_CLOSE_REASON_UNKNOWN"), false);
  assert.equal(byId.get(5).closedReason, null);
  assert.ok(byId.get(5).gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  assert.ok(byId.get(6).gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  assert.ok(byId.get(7).gaps.includes("TASK_STATUS_UNKNOWN"));
  assert.deepEqual(byId.get(7).responsibleAccounts, []);
  assert.equal(byId.get(9).isParent, true);
  assert.equal(byId.get(10).parentId, 9);
  assert.equal(byId.get(11).parentId, null);
  assert.equal(byId.get(12).parentId, 11);
});

test("聚合按产品+任务 id 去重：重复行不重复计数，同编号不同产品分别计算", () => {
  const rows = base([
    task(1, 1, { status: "done", closedReason: "done" }),
    task(1, 1, { status: "done", closedReason: "done" }),
    task(1, 2, { status: "wait", storyId: 3, executionId: 11, assignedTo: "dave", openedBy: "dave" }),
  ]);
  rows.find((x) => x.kind === "plan" && x.id === 20).storyIds = [1, 1];
  rows.splice(rows.findIndex((x) => x.kind === "plan" && x.id === 20), 0,
    row("plan", 21, 2, {
      title: "计划21", status: "active",
      begin: "2026-12-01", end: "2026-12-31", storyIds: [3, 3],
    }));
  const ctx = makeCtx({ rows, grants: [standardGrant(1), standardGrant(2)] });

  assert.deepEqual(progressOf(query(ctx, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20)), [1, 1, 0]);
  assert.deepEqual(progressOf(query(ctx, "query_stories", { productId: 1 }).data.items.find((x) => x.id === 1)), [1, 1, 0]);
  assert.deepEqual(progressOf(query(ctx, "query_executions", { productId: 1 }).data.items.find((x) => x.id === 10)), [1, 1, 0]);

  assert.deepEqual(progressOf(query(ctx, "query_plans", { productId: 2 }).data.items.find((x) => x.id === 21)), [1, 0, 1]);
  assert.deepEqual(progressOf(query(ctx, "query_stories", { productId: 2 }).data.items.find((x) => x.id === 3)), [1, 0, 1]);
  assert.deepEqual(progressOf(query(ctx, "query_executions", { productId: 2 }).data.items.find((x) => x.id === 11)), [1, 0, 1]);
  assert.deepEqual(progressOf(query(ctx, "query_members", { productId: 1 }).data.items.find((x) => x.account === "alice")), [1, 1, 0]);
  assert.deepEqual(progressOf(query(ctx, "query_members", { productId: 2 }).data.items.find((x) => x.account === "dave")), [1, 0, 1]);
});

test("多人任务：按当前责任人计在办，完成归属依据团队状态，任务级只计一次", () => {
  const rows = base([
    task(1, 1, {
      status: "doing", mode: "multi", storyId: 1, assignedTo: "alice",
      team: [
        { account: "alice", status: "doing", order: 0 },
        { account: "bob", status: "wait", order: 1 },
        { account: "carol", status: "done", order: 2 },
        { account: "dave", status: "cancel", order: 3 },
      ],
    }),
    task(2, 1, {
      status: "wait", mode: "multi", storyId: 1, assignedTo: "alice",
      team: [
        { account: "alice", status: "wait", order: 0 },
        { account: "bob", status: "done", order: 1 },
      ],
    }),
    task(3, 1, {
      status: "done", mode: "multi", storyId: 1, assignedTo: "carol",
      team: [
        { account: "alice", status: "done", order: 0 },
        { account: "bob", status: "done", order: 1 },
        { account: "carol", status: "doing", order: 2 },
      ],
    }),
    task(4, 1, { status: "done", mode: "single", storyId: 2, assignedTo: "carol" }),
    task(5, 1, {
      status: "doing", mode: "linear", storyId: 2, assignedTo: "bob",
      team: [
        { account: "alice", status: "done", order: 0 },
        { account: "bob", status: "doing", order: 1 },
        { account: "carol", status: "wait", order: 2 },
      ],
    }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  assert.deepEqual(progressOf(query(ctx, "query_stories", { productId: 1 }).data.items.find((x) => x.id === 1)), [3, 1, 2]);
  assert.deepEqual(progressOf(query(ctx, "query_stories", { productId: 1 }).data.items.find((x) => x.id === 2)), [2, 1, 1]);
  assert.deepEqual(progressOf(query(ctx, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20)), [5, 2, 3]);
  assert.deepEqual(progressOf(query(ctx, "query_executions", { productId: 1 }).data.items.find((x) => x.id === 10)), [5, 2, 3]);

  const members = query(ctx, "query_members", { productId: 1 }).data.items;
  assert.deepEqual(progressOf(members.find((x) => x.account === "alice")), [4, 2, 2]);
  assert.deepEqual(progressOf(members.find((x) => x.account === "bob")), [4, 2, 2]);
  assert.deepEqual(progressOf(members.find((x) => x.account === "carol")), [2, 2, 0]);

  const tasks = new Map(query(ctx, "query_tasks", { productId: 1 }).data.items.map((x) => [x.id, x]));
  assert.deepEqual(tasks.get(1).responsibleAccounts, ["alice", "bob"]);
  assert.deepEqual(tasks.get(2).responsibleAccounts, ["alice"]);
  assert.deepEqual(tasks.get(3).responsibleAccounts, []);
  assert.deepEqual(tasks.get(5).responsibleAccounts, ["bob"]);
  assert.equal(tasks.get(3).assignedTo, "carol");
  assert.equal(JSON.stringify([...tasks.values()]).includes('"team"'), false);
});

test("任务 responsibleAccounts 按同产品可见成员过滤，隐藏成员加缺口且不外露团队原文", () => {
  const rows = base([
    task(1, 1, {
      status: "doing", mode: "multi", assignedTo: "alice",
      team: [
        { account: "alice", status: "doing", order: 0 },
        { account: "hiddenbob", status: "wait", order: 1 },
      ],
    }),
  ]).filter((x) => !(x.kind === "member" && x.account === "bob"));
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });
  const out = query(ctx, "query_tasks", { productId: 1, ids: [1] }).data.items[0];
  assert.deepEqual(out.responsibleAccounts, ["alice"]);
  assert.ok(out.gaps.includes("RESPONSIBLE_ACCOUNTS_HIDDEN"));
  const text = JSON.stringify(out);
  assert.equal(text.includes("hiddenbob"), false);
  assert.equal(text.includes('"team"'), false);

  // 无成员读取权限时同样不披露
  const noMember = makeCtx({
    rows: base([task(1, 1, { status: "doing", mode: "multi", assignedTo: "alice",
      team: [{ account: "alice", status: "doing", order: 0 }] })]),
    grants: [grant(1, ALL_KINDS.filter((k) => k !== "member"), ALL_ACTIONS)],
  });
  const hidden = query(noMember, "query_tasks", { productId: 1, ids: [1] }).data.items[0];
  assert.deepEqual(hidden.responsibleAccounts, []);
  assert.ok(hidden.gaps.includes("RESPONSIBLE_ACCOUNTS_HIDDEN"));
});

test("assignedToMe 与 my_work 纳入多人当前实际责任，同时保留原生指派", () => {
  const rows = base([
    task(1, 1, {
      status: "doing", mode: "multi", assignedTo: "alice",
      team: [{ account: "alice", status: "wait", order: 0 }, { account: "bob", status: "doing", order: 1 }],
    }),
    task(2, 1, {
      status: "doing", mode: "multi", assignedTo: "alice",
      team: [{ account: "alice", status: "doing", order: 0 }, { account: "bob", status: "done", order: 1 }],
    }),
    task(3, 1, {
      status: "done", mode: "multi", assignedTo: "alice",
      team: [{ account: "alice", status: "done", order: 0 }, { account: "bob", status: "done", order: 1 }],
    }),
    task(4, 1, { status: "wait", mode: "single", assignedTo: "carol", openedBy: "bob" }),
  ]);
  const bobCtx = makeCtx({ rows, grants: [standardGrant(1)], account: "bob" });
  assert.deepEqual(
    query(bobCtx, "query_tasks", { productId: 1, assignedToMe: true }).data.items.map((x) => x.id),
    [1],
  );
  assert.deepEqual(
    query(bobCtx, "my_work", { productId: 1, kind: "task" }).data.items.map((x) => x.id),
    [1],
  );
  const bobTask = query(bobCtx, "get_detail", { kind: "task", id: 1 }).data;
  assert.equal(bobTask.assignedTo, "alice");
  assert.deepEqual(bobTask.responsibleAccounts, ["alice", "bob"]);

  const aliceCtx = makeCtx({ rows, grants: [standardGrant(1)], account: "alice" });
  assert.deepEqual(
    query(aliceCtx, "query_tasks", { productId: 1, assignedToMe: true }).data.items.map((x) => x.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    query(aliceCtx, "my_work", { productId: 1, kind: "task" }).data.items.map((x) => x.id),
    [1, 2, 3],
  );

  const carolCtx = makeCtx({ rows, grants: [standardGrant(1)], account: "carol" });
  assert.deepEqual(
    query(carolCtx, "query_tasks", { productId: 1, assignedToMe: true }).data.items.map((x) => x.id),
    [4],
  );
});

test("story 输出必有进度与 reviewResult，列表、详情、my_work 一致，版本不符为 unverified", () => {
  const cases = [
    [undefined, 1, "unverified"],
    [{ version: 1, result: "pass", actionId: 11 }, 1, "pass"],
    [{ version: 1, result: "pending", actionId: null }, 1, "pending"],
    [{ version: 1, result: "reject", actionId: 12 }, 1, "reject"],
    [{ version: 1, result: "unverified", actionId: null }, 1, "unverified"],
    [{ version: 1, result: "pass", actionId: 13 }, 2, "unverified"],
  ];
  for (const [review, storyVersion, expected] of cases) {
    const rows = base([
      task(1, 1, { status: "done", closedReason: "done" }),
      task(2, 1, { status: "wait" }),
    ]);
    const story = rows.find((x) => x.kind === "story" && x.id === 1);
    story.storyVersion = storyVersion;
    if (review !== undefined) story.review = review;
    const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

    const list = query(ctx, "query_stories", { productId: 1, ids: [1] }).data.items[0];
    const detail = query(ctx, "get_detail", { kind: "story", id: 1 }).data;
    const mine = query(ctx, "my_work", { productId: 1, kind: "story" }).data.items.find((x) => x.id === 1);
    for (const item of [list, detail, mine]) {
      assert.ok(item !== undefined);
      assert.deepEqual(progressOf(item), [2, 1, 1]);
      assert.equal(item.reviewResult, expected);
      assert.equal("review" in item, false);
    }
    assert.deepEqual(detail, list);
    assert.deepEqual(mine, list);
  }
});

test("可见部分不冒充完整：隐藏故事/隐藏任务/范围收窄加 partial，任务不可用为 null 与缺口，不泄露隐藏编号或数量", () => {
  const hiddenStoryId = 777;
  const hiddenTaskId = 98765;
  const rows = base([
    task(1, 1, { status: "done", closedReason: "done" }),
    task(hiddenTaskId, 1, { status: "wait", executionId: 11, storyId: hiddenStoryId }),
    row("story", hiddenStoryId, 2, {
      title: "隐藏需求", status: "active", openedBy: "dave", assignedTo: "dave",
      type: "story", category: "feature", stage: "dev", planIds: [], executionIds: [11], relatedIds: [],
    }),
  ]);
  rows.find((x) => x.kind === "plan" && x.id === 20).storyIds = [1, hiddenStoryId];
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const plan = query(ctx, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20);
  assert.deepEqual(plan.storyIds, [1]);
  assert.deepEqual(progressOf(plan), [1, 1, 0]);
  assert.ok(plan.gaps.includes("STORY_IDS_HIDDEN"));
  assert.ok(plan.gaps.includes("TASK_PROGRESS_PARTIAL"));
  const planText = JSON.stringify(plan);
  assert.equal(planText.includes(String(hiddenStoryId)), false);
  assert.equal(planText.includes(String(hiddenTaskId)), false);

  // 仅授权执行 10 时，执行 11 的隐藏任务只让可见部分标 partial，不把隐藏数量算入
  const scoped = makeCtx({
    rows,
    grants: [grant(1, ALL_KINDS, ALL_ACTIONS, { executionIds: [10] })],
  });
  const story = query(scoped, "query_stories", { productId: 1, ids: [1] }).data.items[0];
  assert.deepEqual(progressOf(story), [1, 1, 0]);
  assert.ok(story.gaps.includes("TASK_PROGRESS_PARTIAL"));
  const storyText = JSON.stringify(story);
  assert.equal(storyText.includes(String(hiddenTaskId)), false);

  // mineOnly 的成员进度也只能统计可见任务并标记 partial
  const mine = makeCtx({
    rows: base([
      task(1, 1, { status: "wait", assignedTo: "alice", openedBy: "alice" }),
      task(hiddenTaskId, 1, { status: "wait", assignedTo: "bob", openedBy: "bob" }),
    ]),
    grants: [grant(1, ["member", "task"], [], { mineOnly: true })],
    account: "alice",
  });
  const member = query(mine, "query_members", { productId: 1 }).data.items[0];
  assert.equal(member.account, "alice");
  assert.deepEqual(progressOf(member), [1, 0, 1]);
  assert.ok(member.gaps.includes("TASK_PROGRESS_PARTIAL"));
  assert.equal(JSON.stringify(member).includes(String(hiddenTaskId)), false);

  // 任务数据源不可用：计数为 null，不当作 0
  const unavailable = makeCtx({ rows, grants: [standardGrant(1)], unavailable: ["task"] });
  const blockedStory = query(unavailable, "query_stories", { productId: 1, ids: [1] }).data.items[0];
  const blockedPlan = query(unavailable, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20);
  const blockedExec = query(unavailable, "query_executions", { productId: 1 }).data.items[0];
  const blockedMember = query(unavailable, "query_members", { productId: 1 }).data.items[0];
  for (const item of [blockedStory, blockedPlan, blockedExec, blockedMember]) {
    assert.deepEqual(progressOf(item), [null, null, null]);
    assert.ok(item.gaps.includes("TASK_PROGRESS_UNAVAILABLE"));
  }
});

test("bug resolvedBy 按成员过滤，隐藏为 null 加缺口，feedbackBy 永不对外", () => {
  const rows = base([
    bug(1, 1, { resolvedBy: "bob", feedbackBy: "carol" }),
    bug(2, 1, { resolvedBy: "dave", feedbackBy: "bob" }),
    bug(3, 1, { resolvedBy: null, feedbackBy: "bob" }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const bugs = new Map(query(ctx, "query_bugs", { productId: 1 }).data.items.map((x) => [x.id, x]));
  assert.equal(bugs.get(1).resolvedBy, "bob");
  assert.equal(JSON.stringify(bugs.get(1)).includes("feedbackBy"), false);
  assert.equal(JSON.stringify(bugs.get(1)).includes("carol"), false);

  assert.equal(bugs.get(2).resolvedBy, null);
  assert.ok(bugs.get(2).gaps.includes("RESOLVED_BY_HIDDEN"));
  const b2Text = JSON.stringify(bugs.get(2));
  assert.equal(b2Text.includes("dave"), false);
  assert.equal(b2Text.includes('"feedbackBy"'), false);

  assert.equal(bugs.get(3).resolvedBy, null);
  assert.equal(bugs.get(3).gaps.includes("RESOLVED_BY_HIDDEN"), false);
  assert.equal(JSON.stringify(bugs.get(3)).includes("bob"), false);

  // 详情与 my_work 一致
  const detail = query(ctx, "get_detail", { kind: "bug", id: 1 }).data;
  assert.deepEqual(detail, bugs.get(1));
  const mine = query(ctx, "my_work", { productId: 1, kind: "bug" }).data.items;
  assert.equal(mine.length, 3);
  for (const item of mine) {
    assert.ok("resolvedBy" in item);
    assert.equal(JSON.stringify(item).includes("feedbackBy"), false);
  }

  // 成员不可见时过滤
  const narrow = makeCtx({
    rows,
    grants: [grant(1, ALL_KINDS, ALL_ACTIONS, { mineOnly: true })],
    account: "alice",
  });
  // mineOnly 下 bug 指派/提出均为 alice，成员仅 alice 可见，bob 被过滤
  const narrowedBug = query(narrow, "query_bugs", { productId: 1, ids: [1] }).data.items[0];
  assert.equal(narrowedBug.resolvedBy, null);
  assert.ok(narrowedBug.gaps.includes("RESOLVED_BY_HIDDEN"));
});

test("历史无关联任务与未指派任务保留明细，按各自索引参与对应聚合而不猜测归属", () => {
  const rows = base([
    task(1, 1, { status: "wait", storyId: null, executionId: 10, assignedTo: "alice" }),
    task(2, 1, { status: "wait", storyId: null, executionId: 10, assignedTo: null }),
    task(3, 1, { status: "done", closedReason: "done", storyId: 2, executionId: 10, assignedTo: "bob" }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });
  const tasks = new Map(query(ctx, "query_tasks", { productId: 1 }).data.items.map((x) => [x.id, x]));
  assert.equal(tasks.get(1).storyId, null);
  assert.deepEqual(tasks.get(1).responsibleAccounts, ["alice"]);
  assert.equal(tasks.get(2).storyId, null);
  assert.deepEqual(tasks.get(2).responsibleAccounts, []);
  assert.ok(tasks.get(2).gaps.includes("ASSIGNED_TO_UNKNOWN"));
  for (const item of tasks.values()) {
    assert.ok("closedReason" in item);
    assert.ok(Array.isArray(item.responsibleAccounts));
  }

  // 无关联任务不进入需求和计划，但仍进入执行与成员
  assert.deepEqual(progressOf(query(ctx, "query_stories", { productId: 1 }).data.items.find((x) => x.id === 1)), [0, 0, 0]);
  assert.deepEqual(progressOf(query(ctx, "query_stories", { productId: 1 }).data.items.find((x) => x.id === 2)), [1, 1, 0]);
  assert.deepEqual(progressOf(query(ctx, "query_plans", { productId: 1 }).data.items.find((x) => x.id === 20)), [1, 1, 0]);
  assert.deepEqual(progressOf(query(ctx, "query_executions", { productId: 1 }).data.items.find((x) => x.id === 10)), [3, 1, 2]);
  const alice = query(ctx, "query_members", { productId: 1 }).data.items.find((x) => x.account === "alice");
  assert.deepEqual(progressOf(alice), [1, 0, 1]);

  // 历史无关联任务仍可按本人工作查询
  assert.deepEqual(
    query(ctx, "my_work", { productId: 1, kind: "task" }).data.items.map((x) => x.id),
    [1],
  );
});

test("详情与列表在成员、执行、需求、任务、计划、缺陷上保持一致", () => {
  const rows = base([
    task(1, 1, {
      status: "doing", mode: "multi", storyId: 1, closedReason: null,
      team: [{ account: "alice", status: "doing", order: 0 }, { account: "bob", status: "wait", order: 1 }],
    }),
    task(2, 1, { status: "cancel", closedReason: "cancel", storyId: 1 }),
    task(3, 1, { status: "closed", closedReason: "done", storyId: 2 }),
    bug(1, 1, { resolvedBy: "bob" }),
  ]);
  rows.find((x) => x.kind === "story" && x.id === 1).review =
    { version: 1, result: "pass", actionId: 1 };
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const compare = (kind, listResult, id) => {
    const fromList = listResult.data.items.find((x) => x.id === id);
    const detail = query(ctx, "get_detail", { kind, id, productId: 1 }).data;
    assert.deepEqual(detail, fromList, kind);
  };
  compare("member", query(ctx, "query_members", { productId: 1 }), 1);
  compare("execution", query(ctx, "query_executions", { productId: 1 }), 10);
  compare("story", query(ctx, "query_stories", { productId: 1 }), 1);
  compare("task", query(ctx, "query_tasks", { productId: 1 }), 1);
  compare("plan", query(ctx, "query_plans", { productId: 1 }), 20);
  compare("bug", query(ctx, "query_bugs", { productId: 1 }), 1);

  const mine = query(ctx, "my_work", { productId: 1 }).data.items;
  const story = query(ctx, "query_stories", { productId: 1, ids: [1] }).data.items[0];
  const taskItem = query(ctx, "query_tasks", { productId: 1, ids: [1] }).data.items[0];
  const bugItem = query(ctx, "query_bugs", { productId: 1, ids: [1] }).data.items[0];
  assert.deepEqual(mine.find((x) => x.kind === "story" && x.id === 1), story);
  assert.deepEqual(mine.find((x) => x.kind === "task" && x.id === 1), taskItem);
  assert.deepEqual(mine.find((x) => x.kind === "bug" && x.id === 1), bugItem);
});

test("closed 单人任务缺少可用 finishedBy 时不归给 closed 哨兵，完成归属未知报缺口", () => {
  const rows = base([
    task(1, 1, { status: "closed", closedReason: "done", assignedTo: "closed", storyId: 1 }),
    task(2, 1, { status: "closed", closedReason: "done", assignedTo: "closed", finishedBy: "bob", storyId: 2 }),
    task(3, 1, { status: "done", assignedTo: "alice", storyId: 2 }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const story1 = query(ctx, "query_stories", { productId: 1, ids: [1] }).data.items[0];
  const story2 = query(ctx, "query_stories", { productId: 1, ids: [2] }).data.items[0];
  assert.deepEqual(progressOf(story1), [1, 1, 0]);
  assert.deepEqual(progressOf(story2), [2, 2, 0]);

  const members = new Map(query(ctx, "query_members", { productId: 1 }).data.items.map((x) => [x.account, x]));
  assert.deepEqual(progressOf(members.get("alice")), [1, 1, 0]);
  assert.deepEqual(progressOf(members.get("bob")), [1, 1, 0]);
  assert.deepEqual(progressOf(members.get("carol")), [0, 0, 0]);
  assert.ok(members.get("alice").gaps.includes("TASK_COMPLETION_OWNER_UNKNOWN"));
  assert.ok(members.get("bob").gaps.includes("TASK_COMPLETION_OWNER_UNKNOWN"));
  assert.equal(JSON.stringify([...members.values()]).includes('"closed"'), false);

  // 有可用 finishedBy 的 closed+done 仍可正常归属，不报完成归属未知
  const known = makeCtx({
    rows: base([
      task(1, 1, { status: "closed", closedReason: "done", assignedTo: "closed", finishedBy: "bob" }),
    ]),
    grants: [standardGrant(1)],
  });
  const knownMembers = new Map(query(known, "query_members", { productId: 1 }).data.items.map((x) => [x.account, x]));
  assert.deepEqual(progressOf(knownMembers.get("bob")), [1, 1, 0]);
  assert.deepEqual(progressOf(knownMembers.get("alice")), [0, 0, 0]);
  for (const item of knownMembers.values()) {
    assert.equal(item.gaps.includes("TASK_COMPLETION_OWNER_UNKNOWN"), false);
  }
});

test("closed 无原因时单人任务的 finishedBy 候选成员也见关闭原因未知缺口", () => {
  const rows = base([
    task(1, 1, { status: "closed", closedReason: null, assignedTo: "closed", finishedBy: "alice" }),
    task(2, 1, { status: "closed", closedReason: "other", assignedTo: "bob", finishedBy: "carol", storyId: 2 }),
  ]);
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  const members = new Map(query(ctx, "query_members", { productId: 1 }).data.items.map((x) => [x.account, x]));
  assert.ok(members.get("alice").gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  assert.deepEqual(progressOf(members.get("alice")), [0, 0, 0]);
  assert.ok(members.get("bob").gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  assert.ok(members.get("carol").gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  assert.equal(JSON.stringify([...members.values()]).includes('"closed"'), false);
  for (const item of query(ctx, "query_stories", { productId: 1 }).data.items) {
    assert.ok(item.gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  }
});

test("mineOnly 下未标 isParent 的父任务有已知不可见子任务时不计为叶子，不泄露子任务", () => {
  const hiddenChildId = 98765;
  const rows = base([
    task(1, 1, { status: "doing", assignedTo: "alice", openedBy: "alice", storyId: 1, isParent: undefined }),
    task(hiddenChildId, 1, {
      title: "隐藏子任务", status: "wait", assignedTo: "bob", openedBy: "bob",
      storyId: 1, parentId: 1,
    }),
  ]);
  const ctx = makeCtx({
    rows,
    grants: [grant(1, ["member", "task", "story"], [], { mineOnly: true })],
    account: "alice",
  });

  const story = query(ctx, "query_stories", { productId: 1, ids: [1] }).data.items[0];
  assert.deepEqual(progressOf(story), [0, 0, 0]);
  assert.ok(story.gaps.includes("TASK_PROGRESS_PARTIAL"));
  const member = query(ctx, "query_members", { productId: 1 }).data.items[0];
  assert.equal(member.account, "alice");
  assert.deepEqual(progressOf(member), [0, 0, 0]);
  assert.ok(member.gaps.includes("TASK_PROGRESS_PARTIAL"));
  const text = JSON.stringify([story, member]);
  assert.equal(text.includes(String(hiddenChildId)), false);
  assert.equal(text.includes("隐藏子任务"), false);

  const tasks = query(ctx, "query_tasks", { productId: 1 }).data.items;
  assert.deepEqual(tasks.map((x) => x.id), [1]);
});

test("故事隐藏执行关联时补 TASK_PROGRESS_PARTIAL 并传递给关联计划", () => {
  const hiddenExecutionId = 777;
  const rows = base([
    task(1, 1, { status: "done", closedReason: "done", storyId: 1 }),
  ]);
  const storyRow = rows.find((x) => x.kind === "story" && x.id === 1);
  storyRow.executionIds = [10, hiddenExecutionId];
  const ctx = makeCtx({ rows, grants: [standardGrant(1)] });

  for (const item of [
    query(ctx, "query_stories", { productId: 1, ids: [1] }).data.items[0],
    query(ctx, "get_detail", { kind: "story", id: 1 }).data,
    query(ctx, "my_work", { productId: 1, kind: "story" }).data.items.find((x) => x.id === 1),
  ]) {
    assert.ok(item.gaps.includes("EXECUTION_IDS_HIDDEN"));
    assert.ok(item.gaps.includes("TASK_PROGRESS_PARTIAL"));
    assert.equal(JSON.stringify(item).includes(String(hiddenExecutionId)), false);
  }

  const plan = query(ctx, "query_plans", { productId: 1, ids: [20] }).data.items[0];
  const planDetail = query(ctx, "get_detail", { kind: "plan", id: 20 }).data;
  for (const item of [plan, planDetail]) {
    assert.ok(item.gaps.includes("TASK_PROGRESS_PARTIAL"));
    assert.equal(JSON.stringify(item).includes(String(hiddenExecutionId)), false);
  }

  const clean = makeCtx({
    rows: base([task(1, 1, { status: "done", closedReason: "done", storyId: 1 })]),
    grants: [standardGrant(1)],
  });
  const cleanPlan = query(clean, "query_plans", { productId: 1, ids: [20] }).data.items[0];
  assert.equal(cleanPlan.gaps.includes("TASK_PROGRESS_PARTIAL"), false);
});

test("同产品同编号任务状态或关闭原因互斥时排除统计并标部分，不依赖行顺序", () => {
  const conflictRows = (reverse) => {
    const first = task(1, 1, { status: "done", closedReason: "done", storyId: 1 });
    const second = task(1, 1, { status: "wait", closedReason: null, storyId: 1 });
    const closedDone = task(2, 1, { status: "closed", closedReason: "done", storyId: 2 });
    const closedCancel = task(2, 1, { status: "closed", closedReason: "cancel", storyId: 2 });
    const pairA = reverse ? [second, first] : [first, second];
    const pairB = reverse ? [closedCancel, closedDone] : [closedDone, closedCancel];
    return base([...pairA, ...pairB]);
  };

  for (const reverse of [false, true]) {
    const ctx = makeCtx({ rows: conflictRows(reverse), grants: [standardGrant(1)] });
    const story1 = query(ctx, "query_stories", { productId: 1, ids: [1] }).data.items[0];
    const story2 = query(ctx, "query_stories", { productId: 1, ids: [2] }).data.items[0];
    assert.deepEqual(progressOf(story1), [0, 0, 0]);
    assert.deepEqual(progressOf(story2), [0, 0, 0]);
    assert.ok(story1.gaps.includes("TASK_PROGRESS_PARTIAL"));
    assert.ok(story2.gaps.includes("TASK_PROGRESS_PARTIAL"));

    const plan = query(ctx, "query_plans", { productId: 1, ids: [20] }).data.items[0];
    const exec = query(ctx, "query_executions", { productId: 1, ids: [10] }).data.items[0];
    const alice = query(ctx, "query_members", { productId: 1 }).data.items.find((x) => x.account === "alice");
    for (const item of [plan, exec, alice]) {
      assert.deepEqual(progressOf(item), [0, 0, 0]);
      assert.ok(item.gaps.includes("TASK_PROGRESS_PARTIAL"));
    }
  }

  // 完全相同重复行仍按产品+编号去重，不标部分
  const same = makeCtx({
    rows: base([
      task(1, 1, { status: "done", closedReason: "done" }),
      task(1, 1, { status: "done", closedReason: "done" }),
    ]),
    grants: [standardGrant(1)],
  });
  const story = query(same, "query_stories", { productId: 1, ids: [1] }).data.items[0];
  assert.deepEqual(progressOf(story), [1, 1, 0]);
  assert.equal(story.gaps.includes("TASK_PROGRESS_PARTIAL"), false);
});

test("任务自身的执行缺失向需求和计划报告部分可见，同号同状态却归属冲突时不任选一行", () => {
  const queries = ["query_stories","query_plans","query_members"];
  const missing = makeCtx({rows:base([task(9,1,{status:"done",executionId:777})]),grants:[standardGrant(1)]});
  for (const name of queries) {
    const records = query(missing,name,{productId:1}).data.items;
    assert.ok(records[0].gaps.includes("TASK_PROGRESS_PARTIAL"), name);
    assert.equal(JSON.stringify(records).includes("777"),false);
  }
  for (const patch of [{storyId:2},{executionId:777},{parentId:8},{finishedBy:"bob"}]) {
    const pair = [task(15,1,{status:"done"}),task(15,1,{status:"done",...patch})];
    for (const order of [pair, [...pair].reverse()]) {
      const ctx = makeCtx({rows:base(order),grants:[standardGrant(1)]});
      for (const name of queries) {
        const records = query(ctx,name,{productId:1}).data.items;
        for (const item of records) {
          assert.deepEqual(progressOf(item), [0,0,0]);
          assert.ok(item.gaps.includes("TASK_PROGRESS_PARTIAL"));
        }
      }
    }
  }
});
