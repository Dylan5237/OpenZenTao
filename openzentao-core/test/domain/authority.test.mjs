import { test } from "node:test";
import assert from "node:assert/strict";
import { allows, requireAction, requireRead, requireResultScope } from "../../dist/core/policy.js";
import { grant, makeCtx, row, standardGrant } from "./helpers.mjs";

function fixture() {
  const product = row("product", 1, 1, { title: "产品一", allowed: ["story.create"] });
  const execution11 = row("execution", 11, 1, {
    title: "执行11", status: "active", projectId: 1,
    begin: "2026-12-01", end: "2026-12-31", storyIds: [101], memberAccounts: ["alice", "bob"],
    allowed: ["task.create", "task.relink"],
  });
  const execution12 = row("execution", 12, 1, {
    title: "执行12", status: "active", projectId: 1,
    begin: "2026-12-01", end: "2026-12-31", storyIds: [101], memberAccounts: ["alice", "bob"],
    allowed: ["task.create", "task.relink"],
  });
  const story = row("story", 101, 1, {
    title: "跨执行需求", status: "active", type: "story", category: "feature", stage: "development",
    assignedTo: "alice", openedBy: "alice", planIds: [], executionIds: [11, 12], relatedIds: [],
    allowed: ["task.create", "task.relink"],
  });
  const members = [
    row("member", 1, 1, { account: "alice", executionIds: [11, 12] }),
    row("member", 2, 1, { account: "bob", executionIds: [12] }),
    row("member", 3, 1, { account: "bob", executionIds: [11] }),
  ];
  return { product, execution11, execution12, story, members };
}

function rowsOf(f, extra = []) {
  return [f.product, f.execution11, f.execution12, f.story, ...f.members, ...extra];
}

function fails(fn, code) {
  assert.throws(fn, (e) => {
    assert.equal(e.code, code, e.message);
    assert.equal(e.status, 403);
    return true;
  });
}

test("E11+E12 需求不能把 E11 动作与 E12 辅助授权拼接后创建任务", () => {
  const f = fixture();
  const actionE11 = grant(1, ["story", "execution"], ["task.create"], { executionIds: [11] });
  const auxiliaryE12 = grant(1, ["execution", "member"], ["task.create"], { executionIds: [12] });
  const ctx = makeCtx({ rows: rowsOf(f), grants: [actionE11, auxiliaryE12] });
  const principal = ctx.principal;

  // 旧的无目标执行检查曾可分别通过：需求命中 E11，执行 #12 与成员命中 E12。
  assert.equal(allows(principal, f.story, "task.create"), true);
  assert.equal(allows(principal, f.execution12, "task.create"), true);
  assert.equal(allows(principal, f.members[1], undefined), true);

  // 绑定实际目标执行 #12 后，E11 动作授权不能用于在 E12 创建。
  assert.equal(allows(principal, f.story, "task.create", 12), false);
  fails(() => requireAction(ctx, f.story, "task.create", 12), "FORBIDDEN");
  assert.equal(allows(principal, f.story, "task.create", 11), true);
  requireAction(ctx, f.story, "task.create", 11);

  // 执行本身由 E12 授权覆盖，但任何带目标执行的检查都必须属于同一执行边界。
  assert.equal(allows(principal, f.execution12, "task.create", 12), true);
  assert.equal(allows(principal, f.execution12, "task.create", 11), false);
  assert.equal(allows(principal, f.execution11, "task.create", 12), false);
  requireRead(ctx, f.members[1], 12);
  fails(() => requireRead(ctx, f.members[1], 11), "FORBIDDEN");

  // 无执行边界的产品级授权仍可覆盖任意目标执行。
  const wide = makeCtx({ rows: rowsOf(f), grants: [standardGrant(1)] });
  assert.equal(allows(wide.principal, f.story, "task.create", 12), true);
  requireAction(wide, f.story, "task.create", 12);
  requireAction(wide, f.execution12, "task.create", 12);
});

test("同一执行内分开授予动作和辅助读取可通", () => {
  const f = fixture();
  const actionE11 = grant(1, ["story", "execution"], ["task.create"], { executionIds: [11] });
  const memberReadE11 = grant(1, ["member"], [], { executionIds: [11] });
  const ctx = makeCtx({ rows: rowsOf(f), grants: [actionE11, memberReadE11] });

  requireAction(ctx, f.story, "task.create", 11);
  requireAction(ctx, f.execution11, "task.create", 11);
  requireRead(ctx, f.members[0], 11);
  requireRead(ctx, f.members[2], 11);

  fails(() => requireAction(ctx, f.execution12, "task.create", 12), "FORBIDDEN");
  fails(() => requireRead(ctx, f.members[1], 11), "FORBIDDEN");
  fails(() => requireRead(ctx, f.members[0], 12), "FORBIDDEN");
});

test("读取辅助校验拒绝非个人用途、原生产品外、不可用和 mineOnly 越权", () => {
  const f = fixture();
  const ctx = makeCtx({ rows: rowsOf(f), grants: [standardGrant(1)] });
  requireRead(ctx, f.members[1]);

  const collector = makeCtx({ rows: rowsOf(f), grants: [standardGrant(1)], purpose: "collector" });
  fails(() => requireRead(collector, f.members[1]), "FORBIDDEN");
  fails(() => requireAction(collector, f.story, "task.create", 11), "FORBIDDEN");

  const outsideNative = makeCtx({
    rows: [row("product", 2, 2)],
    grants: [standardGrant(1)],
  });
  fails(() => requireRead(outsideNative, f.members[1]), "FORBIDDEN");

  const unavailable = makeCtx({
    rows: rowsOf(f), grants: [standardGrant(1)], unavailable: ["member"],
  });
  fails(() => requireRead(unavailable, f.members[1]), "SOURCE_UNAVAILABLE");
  const otherUnavailable = makeCtx({
    rows: rowsOf(f), grants: [standardGrant(1)], unavailable: ["task"],
  });
  requireRead(otherUnavailable, f.members[1]);

  const mine = makeCtx({ rows: rowsOf(f), grants: [grant(1, ["member"], [], { mineOnly: true })] });
  requireRead(mine, f.members[0]);
  fails(() => requireRead(mine, f.members[1]), "FORBIDDEN");

  const scoped = makeCtx({
    rows: rowsOf(f), grants: [grant(1, ["member"], [], { executionIds: [11] })],
  });
  fails(() => requireRead(scoped, f.members[1]), "FORBIDDEN");
});

test("预期结果范围：任务必须有目标执行且草稿需求不属于任何执行", () => {
  const f = fixture();
  const ctx = makeCtx({ rows: rowsOf(f), grants: [standardGrant(1)] });
  requireResultScope(ctx, { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" });
  requireResultScope(ctx, { kind: "story", productId: 1, assignedTo: "bob" });
  fails(() => requireResultScope(ctx, { kind: "task", productId: 1, assignedTo: "bob" }), "FORBIDDEN");

  const readOnly = makeCtx({ rows: rowsOf(f), grants: [grant(1, ["task"], [])] });
  requireResultScope(readOnly, { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" });
  fails(() => requireResultScope(readOnly, { kind: "story", productId: 1, assignedTo: "bob" }), "FORBIDDEN");

  const taskE11 = makeCtx({
    rows: rowsOf(f), grants: [grant(1, ["task"], [], { executionIds: [11] })],
  });
  requireResultScope(taskE11, { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" });
  fails(() => requireResultScope(taskE11, { kind: "task", productId: 1, executionId: 12, assignedTo: "bob" }), "FORBIDDEN");

  const storyScoped = makeCtx({
    rows: rowsOf(f), grants: [grant(1, ["story"], [], { executionIds: [11] })],
  });
  fails(() => requireResultScope(storyScoped, { kind: "story", productId: 1, assignedTo: "bob" }), "FORBIDDEN");
  fails(() => requireResultScope(storyScoped, { kind: "story", productId: 1, executionId: 11, assignedTo: "bob" }), "FORBIDDEN");
});

test("预期结果范围：不能跨 grant 拼接权限与执行边界", () => {
  const f = fixture();
  const split = makeCtx({
    rows: rowsOf(f),
    grants: [
      grant(1, ["task"], [], { executionIds: [11] }),
      grant(1, ["execution"], [], { executionIds: [12] }),
    ],
  });
  fails(() => requireResultScope(split, { kind: "task", productId: 1, executionId: 12, assignedTo: "bob" }), "FORBIDDEN");

  const splitStory = makeCtx({
    rows: rowsOf(f),
    grants: [
      grant(1, ["story"], [], { executionIds: [11] }),
      grant(1, ["product"], []),
    ],
  });
  fails(() => requireResultScope(splitStory, { kind: "story", productId: 1, assignedTo: "bob" }), "FORBIDDEN");
});

test("预期结果范围：原生产品、用途、数据源不可用和 mineOnly 边界", () => {
  const f = fixture();
  const ctx = makeCtx({ rows: rowsOf(f), grants: [standardGrant(1)] });

  fails(() => requireResultScope({ ...ctx, principal: { ...ctx.principal, purpose: "collector" } },
    { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" }), "FORBIDDEN");
  fails(() => requireResultScope({ ...ctx, principal: { ...ctx.principal, purpose: "recipient" } },
    { kind: "story", productId: 1, assignedTo: "bob" }), "FORBIDDEN");
  fails(() => requireResultScope({ ...ctx, principal: { ...ctx.principal, purpose: "admin" } },
    { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" }), "FORBIDDEN");

  const wrongProduct = makeCtx({ rows: rowsOf(f), grants: [standardGrant(2)] });
  fails(() => requireResultScope(wrongProduct, { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" }), "FORBIDDEN");
  fails(() => requireResultScope(wrongProduct, { kind: "story", productId: 1, assignedTo: "bob" }), "FORBIDDEN");

  const outsideNative = makeCtx({
    rows: [row("product", 1, 1)],
    grants: [standardGrant(1), standardGrant(2)],
  });
  fails(() => requireResultScope(outsideNative, { kind: "task", productId: 2, executionId: 12, assignedTo: "bob" }), "FORBIDDEN");
  fails(() => requireResultScope(outsideNative, { kind: "story", productId: 2, assignedTo: "bob" }), "FORBIDDEN");

  const taskUnavailable = makeCtx({
    rows: rowsOf(f), grants: [standardGrant(1)], unavailable: ["task"],
  });
  fails(() => requireResultScope(taskUnavailable, { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" }), "SOURCE_UNAVAILABLE");
  requireResultScope(taskUnavailable, { kind: "story", productId: 1, assignedTo: "bob" });
  const storyUnavailable = makeCtx({
    rows: rowsOf(f), grants: [standardGrant(1)], unavailable: ["story"],
  });
  fails(() => requireResultScope(storyUnavailable, { kind: "story", productId: 1, assignedTo: "bob" }), "SOURCE_UNAVAILABLE");

  const mine = makeCtx({
    rows: rowsOf(f), grants: [grant(1, ["task", "story"], [], { mineOnly: true })],
  });
  // 本人创建的结果以 openedBy 判定归属，mineOnly grant 能回读；他人创建的行不能读。
  requireResultScope(mine, { kind: "task", productId: 1, executionId: 11, assignedTo: "bob" });
  requireResultScope(mine, { kind: "story", productId: 1, assignedTo: "bob" });
  const otherTask = row("task", 201, 1, {
    storyId: 101, executionId: 11, parentId: null, assignedTo: "bob", openedBy: "bob",
    type: "development", deadline: "2026-12-20", estimate: 1, allowed: ["task.create"],
  });
  const mineAsBob = makeCtx({
    rows: rowsOf(f, [otherTask]), grants: [grant(1, ["task"], ["task.create"], { mineOnly: true })],
    account: "bob",
  });
  assert.equal(allows(mineAsBob.principal, otherTask, "task.create"), true);
  const mineAsAlice = makeCtx({
    rows: rowsOf(f, [otherTask]), grants: [grant(1, ["task"], ["task.create"], { mineOnly: true })],
    account: "alice",
  });
  assert.equal(allows(mineAsAlice.principal, otherTask, "task.create"), false);
  fails(() => requireAction(mineAsAlice, otherTask, "task.create", 11), "FORBIDDEN");
});
