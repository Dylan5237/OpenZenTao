import { activatedWorld } from "./_helper.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, demoSettings, seed, ScriptedTransport } from "./_helper.mjs";

const noBugEvents = (settings = demoSettings()) => {
  for (const recipient of settings.recipients) recipient.events = ["task_rescheduled"];
  return settings;
};

test("静默时段延后投递，不出站且消息保持待发，时段结束后恢复", async (t) => {
  const settings = noBugEvents();
  settings.recipients[0].quiet = { from: "09:00", to: "11:00" };
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) }); // 10:00 +08:00
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");

  const held = await world.wecom.tick();
  assert.equal(held.sent, 0);
  assert.equal(world.transport.sent.length, 0);
  const before = await world.call("list_notifications", {});
  const item = before.data.items.find((i) => i.event === "task_rescheduled");
  assert.equal(item.status, "pending");
  assert.equal(item.receipt, null);
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0)); // 11:01 +08:00
  const sent = await world.wecom.tick();
  assert.equal(sent.accepted, 1);
  assert.equal(world.transport.sent[0].recipient, "alice.simulated");
  const after = await world.call("list_notifications", {});
  const delivered = after.data.items.find((i) => i.event === "task_rescheduled");
  assert.equal(delivered.status, "accepted");
  assert.equal(delivered.receipt.status, "accepted");
});

test("额度用尽明确停发，窗口重置后恢复", async (t) => {
  const settings = demoSettings();
  for (const recipient of settings.recipients) recipient.events = ["bug_release_check"];
  settings.limits.quota = { max: 1, windowMs: 60000 };
  const world = await activatedWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  const first = await world.wecom.tick();
  assert.equal(first.accepted, 1);
  assert.equal(first.status, "stopped");
  assert.equal(world.wecom.status(), "stopped");
  assert.equal((await world.call("capabilities", {})).data.channel, "stopped");
  const listed = await world.call("list_notifications", {});
  assert.deepEqual(listed.data.items.map((i) => i.status), ["accepted", "pending"]);

  const blocked = await world.wecom.tick();
  assert.equal(blocked.sent, 0);
  assert.equal(world.transport.sent.length, 1);
  const pending = await world.call("list_notifications", {});
  assert.deepEqual(pending.data.items.map((i) => i.status), ["accepted", "pending"]);

  world.advance(60000);
  const second = await world.wecom.tick();
  assert.equal(second.accepted, 1);
  assert.equal(world.transport.sent.length, 2);
  assert.equal(second.status, "stopped");
  const after = await world.call("list_notifications", {});
  assert.deepEqual(after.data.items.map((i) => i.status), ["accepted", "accepted"]);
  world.advance(60000);
  const idle = await world.wecom.tick();
  assert.equal(idle.sent, 0);
  assert.equal(world.wecom.status(), "simulated");
});

test("限额多消息：超出额度的保持待发，后续窗口继续不重复", async (t) => {
  const settings = demoSettings();
  settings.limits.quota = { max: 2, windowMs: 60000 };
  const world = await activatedWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  const first = await world.wecom.tick();
  assert.equal(first.accepted, 2, JSON.stringify(first)); // reschedule + one bug message
  assert.equal(first.status, "stopped");
  const listed = await world.call("list_notifications", { page: 1, limit: 50 });
  const statuses = listed.data.items.map((i) => i.status).sort();
  assert.deepEqual(statuses, ["accepted", "accepted", "pending"]);
  world.advance(60000);
  const second = await world.wecom.tick();
  assert.equal(second.accepted, 1);
  assert.equal(world.transport.sent.length, 3);
  const after = await world.call("list_notifications", { page: 1, limit: 50 });
  assert.ok(after.data.items.every((i) => i.status === "accepted"));
  assert.equal(new Set(world.transport.sent.map((m) => m.ref)).size, 3);
});

test("可恢复重试：稳定消息编号、退避重试并记录失败与受理回执", async (t) => {
  const settings = noBugEvents();
  settings.limits.maxAttempts = 4;
  settings.limits.retryBaseMs = 1000;
  const transport = new ScriptedTransport((_message, call) => {
    if (call === 1) return { status: "failed", code: "TRANSPORT_ERROR" };
    if (call === 2) return { status: "failed", code: "TEMP" };
    return { status: "accepted", receiptId: "receipt-3" };
  });
  const world = createWorld({ settings, transport, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");

  const t1 = await world.wecom.tick();
  assert.equal(t1.sent, 1);
  assert.equal(t1.failed, 1);
  let item = (await world.call("list_notifications", {})).data.items[0];
  assert.equal(item.status, "retry");
  assert.equal(item.receipt.status, "failed");
  assert.equal(item.receipt.code, "TRANSPORT_ERROR");
  assert.equal(transport.calls.length, 1);

  world.advance(500);
  await world.wecom.tick();
  assert.equal(transport.calls.length, 1);

  world.advance(500);
  const t2 = await world.wecom.tick();
  assert.equal(t2.failed, 1);
  assert.equal(transport.calls.length, 2);
  item = (await world.call("list_notifications", {})).data.items[0];
  assert.equal(item.status, "retry");
  assert.equal(item.receipt.code, "TEMP");

  world.advance(2000);
  await world.wecom.tick();
  assert.equal(transport.calls.length, 3);
  const t3 = await world.wecom.tick();
  assert.equal(t3.sent, 0);
  assert.equal(transport.calls.length, 3);
  const after = await world.call("list_notifications", {});
  item = after.data.items[0];
  assert.equal(item.status, "accepted");
  assert.equal(item.receipt.status, "accepted");
  assert.equal(item.receipt.receiptId, "receipt-3");
  assert.equal(new Set(transport.calls.map((m) => m.messageId)).size, 1);
  assert.equal(new Set(transport.calls.map((m) => m.ref)).size, 1);
  assert.ok(transport.calls.every((m) => m.recipient === "alice.simulated"));
  const receipts = world.store.db.prepare("SELECT attempt,status,code,receipt_id FROM wecom_receipts ORDER BY attempt").all();
  assert.deepEqual(receipts.map((r) => [Number(r.attempt), String(r.status), r.code, r.receipt_id]), [
    [1, "failed", "TRANSPORT_ERROR", null],
    [2, "failed", "TEMP", null],
    [3, "accepted", null, "receipt-3"],
  ]);
});

test("重试次数耗尽后保持失败且不再出站", async (t) => {
  const settings = noBugEvents();
  settings.limits.maxAttempts = 2;
  settings.limits.retryBaseMs = 10;
  const transport = new ScriptedTransport(() => ({ status: "failed", code: "PERM" }));
  const world = createWorld({ settings, transport, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  world.advance(10);
  await world.wecom.tick();
  assert.equal(transport.calls.length, 2);
  world.advance(10000);
  const final = await world.wecom.tick();
  assert.equal(final.sent, 0);
  assert.equal(transport.calls.length, 2);
  const item = (await world.call("list_notifications", {})).data.items[0];
  assert.equal(item.status, "failed");
  assert.equal(item.receipt.code, "PERM");
});

test("撤权：接收身份失效取消待发并停止投递，恢复后旧消息与链接仍不可用", async (t) => {
  const settings = noBugEvents();
  settings.recipients[0].quiet = { from: "09:00", to: "11:00" };
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  const items = (await world.call("list_notifications", {})).data.items;
  assert.ok(items.length === 1);
  const ref = items[0].ref;

  const recipientUser = world.config.users.find((u) => u.account === "alice" && u.purpose === "recipient");
  world.config.users = world.config.users.filter((u) => u !== recipientUser);
  world.setNow(Date.UTC(2026, 11, 16, 3, 5, 0));
  const tick = await world.wecom.tick();
  assert.equal(tick.sent, 0);
  assert.ok(tick.canceled >= 1);
  assert.ok(tick.gaps.includes("RECIPIENT_UNAVAILABLE"));
  assert.equal(world.transport.sent.length, 0);

  const listed = await world.call("list_notifications", {});
  assert.equal(listed.ok, true);
  assert.equal(listed.data.total, 0);
  const opened = await world.invoke("open_link", { ref }, "alice");
  assert.equal(opened.body.ok, false);
  assert.equal(opened.body.error.code, "RECIPIENT_UNAUTHORIZED");
  assert.equal((await world.call("query_stories", { productId: 1 })).ok, true);

  world.config.users.push(recipientUser);
  assert.equal((await world.call("list_notifications", {})).data.total, 0);
  assert.equal((await world.invoke("open_link", { ref }, "alice")).body.error.code, "NOT_VISIBLE");
});

test("撤权：个人产品授权撤回后列表隐藏且 open_link 按当前权限拒绝", async (t) => {
  const settings = noBugEvents();
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  const item = (await world.call("list_notifications", {})).data.items[0];
  assert.equal((await world.call("open_link", { ref: item.ref })).ok, true);

  const personal = world.config.users.find((u) => u.account === "alice" && u.purpose === "personal");
  personal.grants = [];
  const listed = await world.call("list_notifications", {});
  assert.equal(listed.data.total, 0);
  const opened = await world.invoke("open_link", { ref: item.ref }, "alice");
  assert.equal(opened.body.ok, false);
  assert.equal(opened.body.error.code, "NOT_VISIBLE");
  assert.equal((await world.invoke("query_stories", { productId: 1 }, "alice")).body.error.code, "NOT_VISIBLE");
});

test("collector 撤权后停止快照扫描，不产生到期/Bug 消息，其他业务仍正常", async (t) => {
  const world = createWorld({ now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  const collector = world.config.users.find((u) => u.account === "alice" && u.purpose === "collector");
  world.config.users = world.config.users.filter((u) => u !== collector);
  const tick = await world.wecom.tick();
  assert.ok(tick.gaps.includes("COLLECTOR_UNAVAILABLE"));
  assert.equal(tick.generated, 0);
  const listed = await world.call("list_notifications", {});
  assert.equal(listed.data.items.some((i) => i.event === "bug_release_check" || i.event === "task_due"), false);
  assert.equal((await world.call("query_stories", { productId: 1 })).ok, true);
});

test("消息与深链过期：过期后不可列出，open_link 返回 LINK_EXPIRED", async (t) => {
  const settings = noBugEvents();
  settings.limits.linkTtlMs = 1000;
  settings.limits.messageTtlMs = 5000;
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  const item = (await world.call("list_notifications", {})).data.items[0];
  world.advance(1001);
  const listed = await world.call("list_notifications", {});
  assert.equal(listed.data.total, 0);
  const opened = await world.invoke("open_link", { ref: item.ref }, "alice");
  assert.equal(opened.status, 410);
  assert.equal(opened.body.error.code, "LINK_EXPIRED");
});

test("未过期的待发消息到期后标记过期且不出站", async (t) => {
  const settings = noBugEvents();
  settings.limits.linkTtlMs = 1000;
  settings.limits.messageTtlMs = 5000;
  settings.recipients[0].quiet = { from: "09:00", to: "11:00" };
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);
  world.advance(1001);
  const tick = await world.wecom.tick();
  assert.equal(tick.expired, 1);
  assert.equal(world.transport.sent.length, 0);
  assert.equal((await world.call("list_notifications", {})).data.total, 0);
  const row = world.store.db.prepare("SELECT status FROM wecom_messages").get();
  assert.equal(String(row.status), "expired");
});

test("未配置或配置异常时其余业务正常，恢复配置后可消费旧 outbox", async (t) => {
  const settings = demoSettings();
  settings.channel = "disabled";
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  assert.equal(world.wecom.status(), "disabled");
  await world.reschedule(201, "2030-05-12");
  const tick = await world.wecom.tick();
  assert.equal(tick.status, "disabled");
  assert.equal(tick.generated, 0);
  assert.equal(world.transport.sent.length, 0);
  const listed = await world.call("list_notifications", {});
  assert.equal(listed.ok, true);
  assert.equal(listed.data.total, 0);
  assert.ok(listed.gaps.includes("CHANNEL_DISABLED"));
  const opened = await world.invoke("open_link", { ref: "a".repeat(32) }, "alice");
  assert.equal(opened.status, 409);
  assert.equal(opened.body.error.code, "CHANNEL_DISABLED");
  assert.equal((await world.call("query_stories", { productId: 1 })).ok, true);

  settings.channel = "simulated";
  assert.equal(world.wecom.status(), "simulated");
  const resumed = await world.wecom.tick();
  assert.ok(resumed.accepted >= 1);
  assert.ok((await world.call("list_notifications", {})).data.items.some((i) => i.event === "task_rescheduled"));

  const broken = createWorld({ settings: () => { throw new Error("missing synthetic settings"); } });
  t.after(() => broken.close());
  assert.equal(broken.wecom.status(), "disabled");
  assert.equal((await broken.wecom.tick()).generated, 0);
  assert.equal((await broken.call("list_notifications", {})).data.total, 0);
  assert.equal((await broken.call("query_stories", { productId: 1 })).ok, true);
});

test("其他已确认写 outbox 被消费但不产生超范围消息", async (t) => {
  const settings = noBugEvents();
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.confirm([{ kind: "task.create", title: "未来任务", storyId: 101, executionId: 11, assignedTo: "alice", deadline: "2030-05-12" }]);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE processed=0").get().n), 1);
  const tick = await world.wecom.tick();
  assert.equal(tick.generated, 0);
  assert.equal(world.transport.sent.length, 0);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE processed=0").get().n), 0);
  assert.equal((await world.call("list_notifications", {})).data.total, 0);
});

test("到期扫描按当前授权可见性、订阅范围与静默无关去重", async (t) => {
  const rows = seed();
  const dueAlice = rows.find((r) => r.kind === "task" && r.id === 201);
  Object.assign(dueAlice, { deadline: "2026-12-18" });
  const dueBob = rows.find((r) => r.kind === "task" && r.id === 202);
  Object.assign(dueBob, { deadline: "2026-12-10" });
  const doneTask = rows.find((r) => r.kind === "task" && r.id === 203);
  Object.assign(doneTask, { deadline: "2026-12-17" });
  const hiddenTask = {
    ...structuredClone(dueAlice), id: 210, productId: 2, title: "私有产品任务",
    assignedTo: "bob", openedBy: "alice", deadline: "2026-12-17",
  };
  rows.push(hiddenTask);
  const farTask = {
    ...structuredClone(dueAlice), id: 211, title: "远期任务", deadline: "2030-01-01",
  };
  rows.push(farTask);
  const settings = demoSettings();
  settings.recipients[0].productIds = [1];
  const world = await activatedWorld({ rows, settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  const tick = await world.wecom.tick();
  assert.ok(tick.accepted >= 2, JSON.stringify(tick));
  const alice = await world.call("list_notifications", {});
  const aliceDue = alice.data.items.filter((i) => i.event === "task_due");
  assert.deepEqual(aliceDue.map((i) => i.objectId), [201]);
  assert.match(aliceDue[0].body, /2026-12-18/);
  assert.match(aliceDue[0].title, /即将到期/);
  const bob = await world.call("list_notifications", {}, "bob");
  const bobDue = bob.data.items.filter((i) => i.event === "task_overdue");
  assert.deepEqual(bobDue.map((i) => i.objectId), [202]);
  assert.match(bobDue[0].title, /首次逾期/);
  assert.equal(bobDue.some((i) => i.objectId === 210), false);
  assert.ok(world.transport.sent.every((m) => typeof m.recipient === "string"));
  assert.equal(world.transport.sent.some((m) => m.target.id === 210), false);

  const totalBefore = (await world.call("list_notifications", {})).data.total;
  await world.wecom.tick();
  assert.equal((await world.call("list_notifications", {})).data.total, totalBefore);
});

test("订阅范围按事件类型和产品限制生效", async (t) => {
  const rows = seed();
  const dueAlice = rows.find((r) => r.kind === "task" && r.id === 201);
  Object.assign(dueAlice, { deadline: "2026-12-18" });
  const privateTask = {
    ...structuredClone(dueAlice), id: 212, productId: 2, title: "私有到期任务",
    assignedTo: "alice", openedBy: "alice", deadline: "2026-12-18",
  };
  rows.push(privateTask);
  const settings = demoSettings();
  settings.recipients[0].productIds = [1];
  settings.recipients[0].events = ["task_due"];
  const world = await activatedWorld({ rows, settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.wecom.tick();
  const alice = await world.call("list_notifications", {});
  assert.deepEqual(alice.data.items.map((i) => i.objectId), [201]);

  const off = demoSettings();
  for (const recipient of off.recipients) recipient.events = [];
  const silent = createWorld({ settings: off, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => silent.close());
  await silent.reschedule(201, "2030-05-12");
  await silent.wecom.tick();
  assert.equal(silent.transport.sent.length, 0);
  assert.equal((await silent.call("list_notifications", {})).data.total, 0);
  assert.equal(Number(silent.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages").get().n), 0);
});
