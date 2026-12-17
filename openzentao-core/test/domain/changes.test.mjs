import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, verify } from "../../dist/domain/changes.js";
import { ALL_ACTIONS, ALL_KINDS, grant, makeCtx, row, standardGrant } from "./helpers.mjs";

const TODAY = "2026-12-16";

function base() {
  const product = row("product", 1, 1, { title: "产品一", allowed: ["story.create"] });
  const product2 = row("product", 2, 2, { title: "产品二", allowed: ["story.create"] });
  const members = [
    row("member", 1, 1, { account: "alice", title: "Alice" }),
    row("member", 2, 1, { account: "bob", title: "Bob" }),
    row("member", 3, 2, { account: "dave", title: "Dave" }),
  ];
  const execution = row("execution", 10, 1, {
    title: "执行10", status: "active", projectId: 1,
    begin: "2026-12-01", end: "2026-12-31", storyIds: [1, 2], memberAccounts: ["alice", "bob"],
    allowed: ["task.create", "task.relink"],
  });
  const story1 = row("story", 1, 1, {
    title: "功能需求", status: "active", type: "story", category: "feature", stage: "development",
    assignedTo: "bob", openedBy: "alice", planIds: [], executionIds: [10], relatedIds: [],
    spec: "旧描述", verify: "旧验收",
    allowed: ["task.create", "task.relink", "story.edit", "story.assign"],
  });
  const story2 = row("story", 2, 1, {
    title: "旧关联需求", status: "active", type: "story", category: "feature", stage: "development",
    assignedTo: "alice", openedBy: "alice", planIds: [], executionIds: [10], relatedIds: [],
    spec: "旧描述2", verify: "旧验收2",
    allowed: ["task.create", "task.relink"],
  });
  const parentTask = row("task", 5, 1, {
    title: "父任务", status: "doing", storyId: 1, executionId: 10, parentId: null,
    assignedTo: "bob", openedBy: "alice", type: "development", deadline: "2026-12-25", estimate: 5,
    isParent: true, allowed: [],
  });
  const templateTask = row("task", 6, 1, {
    title: "模板任务", status: "done", storyId: 1, executionId: 10, parentId: null,
    assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-10", estimate: 2,
    allowed: [],
  });
  const editableTask = row("task", 20, 1, {
    title: "可编辑任务", status: "doing", storyId: 1, executionId: 10, parentId: null,
    assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-20", estimate: 2,
    allowed: ["task.reschedule", "task.assign", "task.relink"],
  });
  const relinkTask = row("task", 30, 1, {
    title: "重连任务", status: "doing", storyId: 2, executionId: 10, parentId: null,
    assignedTo: "bob", openedBy: "alice", type: "development", deadline: "2026-12-20", estimate: 3,
    allowed: ["task.relink", "task.reschedule", "task.assign"],
  });
  return { product, product2, members, execution, story1, story2, parentTask, templateTask, editableTask, relinkTask };
}

function baseRows(b, extra = []) {
  return [
    b.product, b.product2, ...b.members, b.execution, b.story1, b.story2,
    b.parentTask, b.templateTask, b.editableTask, b.relinkTask, ...extra,
  ];
}

function ctxFor(rows, overrides = {}) {
  return makeCtx({
    rows,
    grants: [standardGrant(1)],
    account: "alice",
    purpose: "personal",
    ...overrides,
  });
}

function fails(fn, code) {
  assert.throws(fn, (e) => {
    assert.equal(e.code, code, e.message);
    return true;
  });
}

function assertClean(value) {
  const text = JSON.stringify(value);
  assert.equal(text.includes('"allowed"'), false);
  assert.equal(text.includes("tok-secret"), false);
  assert.equal(text.includes("sess-secret"), false);
  assert.equal(text.includes('"grants"'), false);
}

test("task.create 正例含 parentId 与 templateTaskId", () => {
  const b = base();
  const ctx = ctxFor(baseRows(b));
  const change = {
    kind: "task.create", storyId: 1, executionId: 10, title: "实现登录",
    assignedTo: "bob", deadline: "2026-12-20", parentId: 5, templateTaskId: 6, estimate: 3,
  };
  const p = plan(ctx, change, TODAY);
  assert.equal(p.productId, 1);
  assert.deepEqual(p.target, { kind: "story", id: 1 });
  assert.ok(p.before && typeof p.before === "object");
  assert.ok(JSON.stringify(p.before).includes('"revision"'));
  assertClean(p.before);
  assert.ok(p.impact.length > 0);
  assert.ok(Array.isArray(p.warnings));

  const simple = plan(ctx, { ...change, parentId: undefined, templateTaskId: undefined, estimate: undefined }, TODAY);
  assert.deepEqual(simple.target, { kind: "story", id: 1 });
  assert.equal("parent" in simple.before, false);
  assert.equal("template" in simple.before, false);
});

test("task.create 硬门禁与日期、成员、父任务、模板反例", () => {
  const ctxOf = (b, extra = [], overrides = {}) => ctxFor(baseRows(b, extra), overrides);
  const change = {
    kind: "task.create", storyId: 1, executionId: 10, title: "实现登录",
    assignedTo: "bob", deadline: "2026-12-20",
  };

  {
    const b = base();
    b.story1.allowed = [];
    fails(() => plan(ctxOf(b), change, TODAY), "FORBIDDEN");
  }
  {
    const b = base();
    b.execution.allowed = [];
    fails(() => plan(ctxOf(b), change, TODAY), "FORBIDDEN");
  }
  {
    const b = base();
    fails(
      () => plan(ctxOf(b, [], { grants: [grant(1, ALL_KINDS, ["story.edit"])] }), change, TODAY),
      "FORBIDDEN",
    );
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b, [], { purpose: "collector" }), change, TODAY), "FORBIDDEN");
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, storyId: 999 }, TODAY), "NOT_VISIBLE");
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, assignedTo: "carol" }, TODAY), "NOT_MEMBER");
  }
  {
    const b = base();
    b.execution.status = "closed";
    fails(() => plan(ctxOf(b), change, TODAY), "EXECUTION_UNAVAILABLE");
  }
  {
    const b = base();
    b.story1.executionIds = [];
    fails(() => plan(ctxOf(b), change, TODAY), "NO_EXECUTION_LINK");
  }
  {
    const b = base();
    b.execution.storyIds = [2];
    fails(() => plan(ctxOf(b), change, TODAY), "NO_EXECUTION_LINK");
  }
  {
    const b = base();
    b.story1.status = "closed";
    fails(() => plan(ctxOf(b), change, TODAY), "STORY_NOT_ACTIVE");
  }
  {
    const b = base();
    b.story1.category = "design";
    fails(() => plan(ctxOf(b), change, TODAY), "DESIGN_REJECTED");
  }
  {
    const b = base();
    b.story1.type = "requirement";
    fails(() => plan(ctxOf(b), change, TODAY), "TYPE_REJECTED");
  }
  {
    const b = base();
    b.story1.category = "unknown";
    fails(() => plan(ctxOf(b), change, TODAY), "CATEGORY_REJECTED");
  }
  {
    const b = base();
    b.parentTask.storyId = 2;
    fails(() => plan(ctxOf(b), { ...change, parentId: 5 }, TODAY), "PARENT_INVALID");
  }
  {
    const b = base();
    b.parentTask.executionId = 99;
    fails(() => plan(ctxOf(b), { ...change, parentId: 5 }, TODAY), "PARENT_INVALID");
  }
  {
    const b = base();
    b.parentTask.status = "done";
    fails(() => plan(ctxOf(b), { ...change, parentId: 5 }, TODAY), "PARENT_INVALID");
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, parentId: 999 }, TODAY), "NOT_VISIBLE");
  }
  {
    const b = base();
    const foreign = row("task", 7, 2, {
      storyId: 1, executionId: 10, parentId: null, assignedTo: "alice", type: "development",
      deadline: "2026-12-10", estimate: 1,
    });
    fails(
      () => plan(ctxOf(b, [foreign], { grants: [standardGrant(1), standardGrant(2)] }), { ...change, templateTaskId: 7 }, TODAY),
      "TEMPLATE_INVALID",
    );
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, templateTaskId: 999 }, TODAY), "NOT_VISIBLE");
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, deadline: "2026-12-15" }, TODAY), "INVALID_DEADLINE");
  }
  for (const statusValue of ["wait", "doing", "active"]) {
    const b = base();
    b.execution.status = statusValue;
    const p = plan(ctxOf(b), change, TODAY);
    assert.equal(p.productId, 1);
  }
  {
    const b = base();
    b.execution.status = "paused";
    fails(() => plan(ctxOf(b), change, TODAY), "EXECUTION_UNAVAILABLE");
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, deadline: "2027-01-01" }, TODAY), "DEADLINE_OUTSIDE_EXECUTION");
  }
  {
    const b = base();
    fails(() => plan(ctxOf(b), { ...change, deadline: "2026-11-30" }, TODAY), "INVALID_DEADLINE");
    fails(() => plan(ctxOf(b), { ...change, deadline: "2026-11-30" }, "2026-11-01"), "DEADLINE_OUTSIDE_EXECUTION");
  }
  {
    const b = base();
    const p = plan(ctxOf(b), { ...change, deadline: TODAY }, TODAY);
    assert.ok(p.warnings.length > 0);
  }
});

test("任务编辑要求当前可见、单人未完成；日期按 today 与执行范围提示", () => {
  const b = base();
  const ctx = ctxFor(baseRows(b));
  const reschedule = { kind: "task.reschedule",reason:"合成排期依赖", taskId: 20, deadline: "2026-12-22" };
  const p = plan(ctx, reschedule, TODAY);
  assert.equal(p.productId, 1);
  assert.deepEqual(p.target, { kind: "task", id: 20 });
  assertClean(p.before);
  assert.ok(JSON.stringify(p.before).includes('"revision"'));

  fails(() => plan(ctx, { ...reschedule, deadline: "2026-12-20" }, TODAY), "NO_CHANGE");

  {
    const b2 = base();
    b2.editableTask.status = "done";
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "TASK_NOT_EDITABLE");
  }
  {
    const b2 = base();
    b2.editableTask.status = "cancel";
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "TASK_NOT_EDITABLE");
  }
  {
    const b2 = base();
    b2.editableTask.mode = "multi";
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "TASK_MULTI");
  }
  {
    const b2 = base();
    b2.editableTask.isParent = true;
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "TASK_MULTI");
  }
  {
    const b2 = base();
    b2.editableTask.assignedTo = null;
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "TASK_NOT_EDITABLE");
  }
  {
    const b2 = base();
    b2.editableTask.assignedTo = "bob";
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "NOT_TASK_OWNER");
  }
  {
    const b2 = base();
    const child = row("task", 21, 1, {
      title: "子任务", status: "wait", storyId: 1, executionId: 10, parentId: 20,
      assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-18",
      estimate: 1, allowed: [],
    });
    fails(() => plan(ctxFor(baseRows(b2, [child])), reschedule, TODAY), "TASK_MULTI");
  }
  {
    const b2 = base();
    b2.execution.status = "paused";
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "EXECUTION_UNAVAILABLE");
  }
  {
    const b2 = base();
    b2.editableTask.allowed = [];
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "FORBIDDEN");
  }
  {
    const b2 = base();
    fails(() => plan(ctxFor(baseRows(b2)), { ...reschedule, taskId: 999 }, TODAY), "NOT_VISIBLE");
  }
  fails(() => plan(ctx, { ...reschedule, deadline: "2026-12-15" }, TODAY), "INVALID_DEADLINE");
  fails(() => plan(ctx, { ...reschedule, deadline: "2027-01-02" }, TODAY), "DEADLINE_OUTSIDE_EXECUTION");
  {
    const b2 = base();
    b2.editableTask.executionId = 999;
    fails(() => plan(ctxFor(baseRows(b2)), reschedule, TODAY), "NOT_VISIBLE");
  }

  const assign = { kind: "task.assign", taskId: 20, assignedTo: "bob" };
  const ap = plan(ctx, assign, TODAY);
  assert.deepEqual(ap.target, { kind: "task", id: 20 });
  assertClean(ap.before);
  {
    const b2 = base();
    fails(() => plan(ctxFor(baseRows(b2)), { ...assign, assignedTo: "carol" }, TODAY), "NOT_MEMBER");
    b2.editableTask.status = "closed";
    fails(() => plan(ctxFor(baseRows(b2)), assign, TODAY), "TASK_NOT_EDITABLE");
  }
});

test("task.relink 硬门禁：激活 feature、产品一致、双向执行关联、可用执行、成员与 allowed/grant", () => {
  const b = base();
  const ctx = ctxFor(baseRows(b));
  const change = { kind: "task.relink", taskId: 30, storyId: 1 };
  const p = plan(ctx, change, TODAY);
  assert.equal(p.productId, 1);
  assert.deepEqual(p.target, { kind: "task", id: 30 });
  assertClean(p.before);
  assert.ok(JSON.stringify(p.before).includes('"revision"'));

  {
    const b2 = base();
    b2.story1.status = "closed";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "STORY_NOT_ACTIVE");
  }
  {
    const b2 = base();
    b2.story1.type = "requirement";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "TYPE_REJECTED");
  }
  {
    const b2 = base();
    b2.story1.category = "design";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "DESIGN_REJECTED");
  }
  {
    const b2 = base();
    b2.story1.category = "unknown";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "CATEGORY_REJECTED");
  }
  {
    const b2 = base();
    const foreignStory = row("story", 9, 2, {
      status: "active", type: "story", category: "feature", stage: "dev",
      assignedTo: "dave", openedBy: "alice", planIds: [], executionIds: [10], relatedIds: [],
      allowed: ["task.relink"],
    });
    fails(
      () => plan(ctxFor(baseRows(b2, [foreignStory]), { grants: [standardGrant(1), standardGrant(2)] }), { ...change, storyId: 9 }, TODAY),
      "PRODUCT_MISMATCH",
    );
  }
  {
    const b2 = base();
    b2.story1.executionIds = [];
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "NO_EXECUTION_LINK");
  }
  {
    const b2 = base();
    b2.execution.storyIds = [2];
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "NO_EXECUTION_LINK");
  }
  {
    const b2 = base();
    b2.execution.status = "closed";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "EXECUTION_UNAVAILABLE");
  }
  {
    const b2 = base();
    b2.execution.status = "paused";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "EXECUTION_UNAVAILABLE");
  }
  {
    const b2 = base();
    b2.relinkTask.assignedTo = "carol";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "NOT_MEMBER");
  }
  {
    const b2 = base();
    b2.relinkTask.allowed = ["task.reschedule"];
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "FORBIDDEN");
  }
  {
    const b2 = base();
    b2.story1.allowed = ["task.create", "story.edit"];
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "FORBIDDEN");
  }
  {
    const b2 = base();
    fails(
      () => plan(ctxFor(baseRows(b2), { grants: [grant(1, ALL_KINDS, ALL_ACTIONS.filter((a) => a !== "task.relink"))] }), change, TODAY),
      "FORBIDDEN",
    );
  }
  {
    const b2 = base();
    b2.relinkTask.status = "done";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "TASK_NOT_EDITABLE");
  }
  {
    const b2 = base();
    b2.relinkTask.mode = "multi";
    fails(() => plan(ctxFor(baseRows(b2)), change, TODAY), "TASK_MULTI");
  }
});

test("story.create、story.edit、story.assign 校验成员与产品权限", () => {
  const b = base();
  const ctx = ctxFor(baseRows(b));
  const create = {
    kind: "story.create", productId: 1, title: "新需求", spec: "描述", verify: "验收",
    assignedTo: "bob", category: "feature",
  };
  const cp = plan(ctx, create, TODAY);
  assert.equal(cp.productId, 1);
  assert.deepEqual(cp.target, { kind: "product", id: 1 });
  assertClean(cp.before);
  assert.ok(JSON.stringify(cp.before).includes('"revision"'));

  {
    const b2 = base();
    b2.product2.allowed = [];
    fails(
      () => plan(ctxFor(baseRows(b2), { grants: [standardGrant(1), standardGrant(2)] }), { ...create, productId: 2, assignedTo: "dave" }, TODAY),
      "FORBIDDEN",
    );
  }
  fails(() => plan(ctx, { ...create, assignedTo: "carol" }, TODAY), "INVALID_ASSIGNEE");
  fails(() => plan(ctx, { ...create, productId: 2 }, TODAY), "NOT_VISIBLE");
  {
    const b2 = base();
    b2.product.status = "closed";
    fails(() => plan(ctxFor(baseRows(b2)), create, TODAY), "PRODUCT_CLOSED");
  }

  const edit = { kind: "story.edit", storyId: 1, title: "新标题", spec: "新描述", verify: "新验收" };
  const ep = plan(ctx, edit, TODAY);
  assert.deepEqual(ep.target, { kind: "story", id: 1 });
  assertClean(ep.before);
  assert.equal(ep.before.story.title, "功能需求");
  {
    const b2 = base();
    b2.story1.status = "closed";
    fails(() => plan(ctxFor(baseRows(b2)), edit, TODAY), "STORY_CLOSED");
  }
  {
    const b2 = base();
    b2.story1.allowed = ["story.assign"];
    fails(() => plan(ctxFor(baseRows(b2)), edit, TODAY), "FORBIDDEN");
  }

  const assign = { kind: "story.assign", storyId: 1, assignedTo: "alice" };
  const asp = plan(ctx, assign, TODAY);
  assert.deepEqual(asp.target, { kind: "story", id: 1 });
  assertClean(asp.before);
  assert.equal(asp.before.story.assignedTo, "bob");
  fails(() => plan(ctx, { ...assign, assignedTo: "carol" }, TODAY), "INVALID_ASSIGNEE");
  {
    fails(() => plan(ctx, { ...assign, assignedTo: "bob" }, TODAY), "NO_CHANGE");
  }
});

function handoffFixture() {
  const product = row("product", 1, 1, { title: "产品一", allowed: ["story.create"] });
  const members = [
    row("member", 1, 1, { account: "alice", title: "Alice" }),
    row("member", 2, 1, { account: "bob", title: "Bob" }),
  ];
  const execution = row("execution", 10, 1, {
    title: "执行10", status: "active", projectId: 1,
    begin: "2026-12-01", end: "2026-12-31", storyIds: [1, 2], memberAccounts: ["alice", "bob"],
  });
  const design = row("story", 1, 1, {
    title: "设计需求", status: "active", storyVersion: 1, type: "story", category: "design", stage: "design",
    review: {version:1,actionId:7,result:"pass"},
    assignedTo: "alice", openedBy: "alice", planIds: [], executionIds: [10], relatedIds: [2],
    spec: "设计描述", verify: "设计验收", allowed: ["story.handoff", "story.edit"],
  });
  const feature = row("story", 2, 1, {
    title: "功能需求", status: "active", type: "story", category: "feature", stage: "development",
    assignedTo: "bob", openedBy: "alice", planIds: [], executionIds: [10], relatedIds: [1],
    spec: "功能描述", verify: "功能验收", allowed: ["story.edit", "story.assign", "task.create"],
  });
  const reviewDone = row("task", 40, 1, {
    title: "设计评审", status: "done", storyId: 1, storyVersion: 1, executionId: 10, parentId: null,
    assignedTo: "bob", openedBy: "alice", type: "review", reviewActionId: 7, deadline: "2026-12-15", estimate: 1, allowed: [],
  });
  const otherTask = row("task", 41, 1, {
    title: "设计开发", status: "doing", storyId: 1, executionId: 10, parentId: null,
    assignedTo: "alice", openedBy: "alice", type: "development", deadline: "2026-12-20", estimate: 2, allowed: [],
  });
  return { product, members, execution, design, feature, reviewDone, otherTask };
}

function handoffRows(h, extra = []) {
  return [h.product, ...h.members, h.execution, h.design, h.feature, h.reviewDone, h.otherTask, ...extra];
}

test("story.handoff 已评审设计移交到同产品已核实关联的激活 feature 现有接收人", () => {
  const h = handoffFixture();
  const ctx = ctxFor(handoffRows(h));
  const change = { kind: "story.handoff", storyId: 1, featureId: 2, assignedTo: "bob" };
  const p = plan(ctx, change, TODAY);
  assert.equal(p.productId, 1);
  assert.deepEqual(p.target, { kind: "story", id: 1 });
  assertClean(p.before);
  assert.ok(JSON.stringify(p.before).includes('"revision"'));
  assert.deepEqual(p.before.reviewTasks.map((t) => t.id), [40]);

  const reject = (mut, expected) => {
    const h2 = handoffFixture();
    if (mut) mut(h2);
    fails(() => plan(ctxFor(handoffRows(h2)), change, TODAY), expected);
  };
  reject((x) => { x.reviewDone.status = "doing"; }, "REVIEW_NOT_COMPLETED");
  reject((x) => { x.reviewDone.status = "cancel"; }, "REVIEW_NOT_COMPLETED");
  reject((x) => { x.reviewDone.type = "development"; }, "REVIEW_NOT_COMPLETED");
  reject((x) => { x.design.type = "requirement"; }, "TYPE_REJECTED");
  reject((x) => { x.design.category = "feature"; }, "NOT_DESIGN");
  reject((x) => { x.design.status = "closed"; }, "STORY_CLOSED");
  reject((x) => { x.design.status = "draft"; }, "STORY_NOT_ACTIVE");
  reject((x) => { x.feature.status = "closed"; }, "FEATURE_NOT_ACTIVE");
  reject((x) => { x.feature.category = "design"; }, "FEATURE_CATEGORY");
  reject((x) => { x.feature.type = "requirement"; }, "FEATURE_TYPE");
  reject((x) => { x.feature.relatedIds = []; }, "UNVERIFIED_LINK");
  reject((x) => { x.design.relatedIds = []; }, "UNVERIFIED_LINK");
  reject((x) => { x.feature.assignedTo = "alice"; }, "INVALID_ASSIGNEE");
  reject((x) => { x.feature.assignedTo = null; }, "INVALID_ASSIGNEE");
  reject((x) => { x.design.allowed = ["story.edit"]; }, "FORBIDDEN");

  {
    const h2 = handoffFixture();
    h2.feature.productId = 2;
    fails(
      () => plan(ctxFor(handoffRows(h2), { grants: [standardGrant(1), standardGrant(2)] }), change, TODAY),
      "PRODUCT_MISMATCH",
    );
  }
  {
    const h2 = handoffFixture();
    fails(
      () => plan(ctxFor(handoffRows(h2)), { ...change, featureId: 999 }, TODAY),
      "NOT_VISIBLE",
    );
  }
  {
    const h2 = handoffFixture();
    h2.design.assignedTo = "bob";
    fails(
      () => plan(ctxFor(handoffRows(h2)), change, TODAY),
      "HANDOFF_NO_CHANGE",
    );
  }
});

test("verify 严格核对当前可见对象的预期字段，不猜测", () => {
  const b = base();
  const created = row("task", 50, 1, {
    title: "实现登录", status: "wait", storyId: 1, executionId: 10, parentId: null,
    assignedTo: "bob", openedBy: "alice", type: "development", deadline: "2026-12-20",
    estimate: 3, allowed: [],
  });
  const ctxCreate = ctxFor(baseRows(b, [created]));
  const createChange = {
    kind: "task.create", storyId: 1, executionId: 10, title: "实现登录",
    assignedTo: "bob", deadline: "2026-12-20", estimate: 3,
  };
  assert.equal(verify(ctxCreate, createChange, 50), true);
  assert.equal(verify(ctxCreate, { ...createChange, title: "别的" }, 50), false);
  assert.equal(verify(ctxCreate, { ...createChange, deadline: "2026-12-21" }, 50), false);
  assert.equal(verify(ctxCreate, { ...createChange, parentId: 5 }, 50), false);
  assert.equal(verify(ctxCreate, createChange, 5), false);
  assert.equal(verify(ctxFor(baseRows(base())), createChange, 50), false);
  assert.equal(
    verify(ctxFor(baseRows(b), { unavailable: ["task"] }), createChange, 50),
    false,
  );

  const b2 = base();
  b2.editableTask.deadline = "2026-12-22";
  const ctxReschedule = ctxFor(baseRows(b2));
  const reschedule = { kind: "task.reschedule",reason:"合成排期依赖", taskId: 20, deadline: "2026-12-22" };
  assert.equal(verify(ctxReschedule, reschedule, 20), true);
  assert.equal(verify(ctxReschedule, { ...reschedule, deadline: "2026-12-23" }, 20), false);
  assert.equal(verify(ctxReschedule, reschedule, 21), false);

  const b3 = base();
  b3.editableTask.assignedTo = "bob";
  const assign = { kind: "task.assign", taskId: 20, assignedTo: "bob" };
  assert.equal(verify(ctxFor(baseRows(b3)), assign, 20), true);
  assert.equal(verify(ctxFor(baseRows(base())), assign, 20), false);

  const b4 = base();
  b4.relinkTask.storyId = 1;
  const relink = { kind: "task.relink", taskId: 30, storyId: 1 };
  assert.equal(verify(ctxFor(baseRows(b4)), relink, 30), true);
  assert.equal(verify(ctxFor(baseRows(base())), relink, 30), false);

  const b5 = base();
  const createdStory = row("story", 60, 1, {
    title: "新需求", status: "draft", type: "story", category: "feature", stage: "draft",
    assignedTo: "bob", openedBy: "alice", planIds: [], executionIds: [], relatedIds: [],
    spec: "描述", verify: "验收", allowed: [],
  });
  const ctxStory = ctxFor(baseRows(b5, [createdStory]));
  const storyCreate = {
    kind: "story.create", productId: 1, title: "新需求", spec: "描述", verify: "验收",
    assignedTo: "bob", category: "feature",
  };
  assert.equal(verify(ctxStory, storyCreate, 60), true);
  const activated=structuredClone(ctxStory);
  activated.snapshot.rows.find(r=>r.id===60).status="active";
  assert.equal(verify(activated,storyCreate,60),false);
  assert.equal(verify(ctxStory, { ...storyCreate, spec: "别描述" }, 60), false);
  assert.equal(verify(ctxStory, { ...storyCreate, category: "design" }, 60), false);
  assert.equal(verify(ctxStory, storyCreate, 1), false);

  const b6 = base();
  b6.story1.title = "新标题";
  b6.story1.spec = "新描述";
  b6.story1.verify = "新验收";
  const ctxEdit = ctxFor(baseRows(b6));
  const storyEdit = { kind: "story.edit", storyId: 1, title: "新标题", spec: "新描述", verify: "新验收" };
  assert.equal(verify(ctxEdit, storyEdit, 1), true);
  assert.equal(verify(ctxEdit, { ...storyEdit, verify: "旧验收" }, 1), false);
  assert.equal(verify(ctxEdit, storyEdit, 2), false);

  const b7 = base();
  b7.story1.assignedTo = "alice";
  const storyAssign = { kind: "story.assign", storyId: 1, assignedTo: "alice" };
  assert.equal(verify(ctxFor(baseRows(b7)), storyAssign, 1), true);
  assert.equal(verify(ctxEdit, storyAssign, 1), false);

  const h = handoffFixture();
  const handoff = { kind: "story.handoff", storyId: 1, featureId: 2, assignedTo: "bob" };
  h.design.assignedTo = "bob";
  assert.equal(verify(ctxFor(handoffRows(h)), handoff, 1), true);
  assert.equal(verify(ctxFor(handoffRows(h)), handoff, 2), false);

  const h2 = handoffFixture();
  h2.design.assignedTo = "bob";
  h2.reviewDone.status = "doing";
  assert.equal(verify(ctxFor(handoffRows(h2)), handoff, 1), false);

  const h3 = handoffFixture();
  h3.design.assignedTo = "bob";
  h3.feature.assignedTo = "alice";
  assert.equal(verify(ctxFor(handoffRows(h3)), handoff, 1), false);

  const h4 = handoffFixture();
  h4.design.assignedTo = "bob";
  h4.feature.status = "closed";
  assert.equal(verify(ctxFor(handoffRows(h4)), handoff, 1), false);

  const h5 = handoffFixture();
  h5.design.assignedTo = "bob";
  h5.design.status = "draft";
  assert.equal(verify(ctxFor(handoffRows(h5)), handoff, 1), false);

  const h6 = handoffFixture();
  h6.design.assignedTo = "bob";
  h6.design.type = "requirement";
  assert.equal(verify(ctxFor(handoffRows(h6)), handoff, 1), false);
});
