import { test } from "node:test";
import assert from "node:assert/strict";
import { settingsSchema, demoSettings } from "../../dist/wecom/index.js";
import { createWorld } from "./_helper.mjs";

test("demoSettings 严格校验并只声明 alice/bob 与 alice collector，不写死产品编号", () => {
  const settings = demoSettings();
  assert.equal(settingsSchema.safeParse(settings).success, true);
  assert.equal(settings.channel, "simulated");
  assert.equal(settings.collector, "alice");
  assert.deepEqual(settings.recipients.map((r) => r.account), ["alice", "bob"]);
  assert.ok(settings.recipients.every((r) => r.productIds === undefined));
  assert.equal(settingsSchema.safeParse({ ...settings, extra: true }).success, false);
  assert.equal(settingsSchema.safeParse({ ...settings, channel: "wecom" }).success, false);
  assert.equal(settingsSchema.safeParse({
    ...settings, recipients: [settings.recipients[0], settings.recipients[0]],
  }).success, false);
  assert.equal(settingsSchema.safeParse({
    ...settings,
    recipients: [{ ...settings.recipients[0], quiet: { from: "09:00", to: "09:00" } }, settings.recipients[1]],
  }).success, false);
  assert.equal(settingsSchema.safeParse({
    ...settings,
    recipients: [{ ...settings.recipients[0], quiet: { from: "9:00", to: "10:00" } }, settings.recipients[1]],
  }).success, false);
  assert.equal(settingsSchema.safeParse({
    ...settings, limits: { ...settings.limits, quota: { max: 1, windowMs: 0 } },
  }).success, false);
  assert.equal(settingsSchema.safeParse({
    ...settings, recipients: [{ ...settings.recipients[0], events: ["unknown"] }, settings.recipients[1]],
  }).success, false);
});

test("改期本人任务后一次 tick 可查消息，渠道受理不冒充送达，链接只读可重复打开", async (t) => {
  const world = createWorld();
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");

  const capabilities = await world.call("capabilities", {});
  assert.equal(capabilities.data.channel, "simulated");

  const tick = await world.wecom.tick();
  assert.equal(tick.ok, true, JSON.stringify(tick));
  assert.equal(tick.status, "simulated");
  assert.ok(tick.accepted >= 1);
  const outbound = world.transport.sent.find((m) => m.target.kind === "task" && m.target.id === 201);
  assert.ok(outbound, JSON.stringify(world.transport.sent));
  assert.equal(outbound.recipient, "alice.simulated");
  assert.equal(typeof outbound.recipient, "string");
  assert.match(outbound.ref, /^[A-Za-z0-9_-]{24,128}$/);
  assert.match(outbound.body, /#201/);
  assert.match(outbound.body, /2030-05-12/);

  const listed = await world.call("list_notifications", {});
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(
    { page: listed.data.page, limit: listed.data.limit },
    { page: 1, limit: 50 },
  );
  assert.equal(typeof listed.data.total, "number");
  assert.equal(typeof listed.data.hasMore, "boolean");
  const item = listed.data.items.find((i) => i.event === "task_rescheduled" && i.objectId === 201);
  assert.ok(item, JSON.stringify(listed.data.items));
  assert.equal(item.kind, "task");
  assert.equal(item.deadline, "2030-05-12");
  assert.equal(item.status, "accepted");
  assert.equal(item.receipt.status, "accepted");
  assert.ok(item.receipt.receiptId);
  assert.match(item.ref, /^[A-Za-z0-9_-]{24,128}$/);
  assert.equal(JSON.stringify(listed).includes("delivered"), false);

  const receiptsBefore = Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts").get().n);
  const sentBefore = world.transport.sent.length;
  const opened = await world.call("open_link", { ref: item.ref });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const direct = await world.call("get_detail", { kind: item.kind, id: item.objectId });
  assert.deepEqual(opened.data, direct.data);
  assert.equal(opened.data.kind, "task");
  assert.equal(opened.data.id, 201);
  assert.equal(opened.data.deadline, "2030-05-12");
  const reopened = await world.call("open_link", { ref: item.ref });
  assert.equal(reopened.ok, true);
  assert.deepEqual(reopened.data, opened.data);
  assert.equal(world.transport.sent.length, sentBefore);
  assert.equal(
    Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts").get().n),
    receiptsBefore,
  );

  const bobList = await world.call("list_notifications", {}, "bob");
  assert.equal(bobList.data.items.some((i) => i.ref === item.ref || i.objectId === 201), false);
  const bobOpen = await world.invoke("open_link", { ref: item.ref }, "bob");
  assert.equal(bobOpen.status, 403);
  assert.equal(bobOpen.body.ok, false);
  assert.equal(bobOpen.body.error.code, "NOT_VISIBLE");
});

test("列表分页与按最新消息排序", async (t) => {
  const world = createWorld();
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  const all = await world.call("list_notifications", { page: 1, limit: 50 });
  assert.ok(all.data.total >= 2);
  const p1 = await world.call("list_notifications", { page: 1, limit: 1 });
  assert.equal(p1.data.items.length, 1);
  assert.equal(p1.data.limit, 1);
  assert.equal(p1.data.hasMore, true);
  const p2 = await world.call("list_notifications", { page: 2, limit: 1 });
  assert.equal(p2.data.items.length, 1);
  assert.notEqual(p1.data.items[0].ref, p2.data.items[0].ref);
  assert.equal(p1.data.total, all.data.total);
  assert.equal((await world.call("list_notifications", { page: 1, limit: 10, account: "bob" })).error.code, "INVALID_INPUT");
});

test("可复现重放：重复 tick、并发 tick 与重放已消费 outbox 不重复建消息或重复投递", async (t) => {
  const world = createWorld();
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await Promise.all([world.wecom.tick(), world.wecom.tick()]);
  const first = await world.call("list_notifications", {});
  const reschedule = first.data.items.find((i) => i.event === "task_rescheduled");
  assert.ok(reschedule);
  const sent = world.transport.sent.length;
  const receipts = Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts").get().n);
  assert.equal(sent, first.data.total);

  world.store.db.prepare("UPDATE outbox SET processed=0").run();
  const replay = await world.wecom.tick();
  assert.equal(replay.generated, 0);
  await world.wecom.tick();
  const second = await world.call("list_notifications", {});
  assert.equal(second.data.total, first.data.total);
  assert.equal(second.data.items.find((i) => i.event === "task_rescheduled").ref, reschedule.ref);
  assert.equal(world.transport.sent.length, sent);
  assert.equal(
    Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts").get().n),
    receipts,
  );
});

test("设计移交 outbox 只为接收人产生消息并可打开当前详情", async (t) => {
  const world = createWorld();
  t.after(() => world.close());
  await world.handoff(104, 101, "bob");
  await world.wecom.tick();

  const bob = await world.call("list_notifications", {}, "bob");
  const item = bob.data.items.find((i) => i.event === "design_handoff");
  assert.ok(item, JSON.stringify(bob.data.items));
  assert.equal(item.kind, "story");
  assert.equal(item.deadline, null);
  assert.equal(item.objectId, 104);
  assert.equal(item.status, "accepted");
  const outbound = world.transport.sent.find((m) => m.event === "design_handoff");
  assert.equal(outbound.recipient, "bob.simulated");
  assert.match(outbound.body, /#104/);
  assert.match(outbound.body, /#101/);
  const opened = await world.call("open_link", { ref: item.ref }, "bob");
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.equal(opened.data.kind, "story");
  assert.equal(opened.data.id, 104);
  assert.equal(opened.data.assignedTo, "bob");
  const alice = await world.call("list_notifications", {});
  assert.equal(alice.data.items.some((i) => i.ref === item.ref), false);
});

test("Bug 修复发布核对复用当前查询证据，区分已解决/已核实发布/验收未核实", async (t) => {
  const world = createWorld();
  t.after(() => world.close());
  await world.wecom.tick();

  const listed = await world.call("list_notifications", { page: 1, limit: 50 });
  const bugs = listed.data.items.filter((i) => i.event === "bug_release_check");
  const released = bugs.find((i) => i.objectId === 401);
  const missing = bugs.find((i) => i.objectId === 402);
  assert.ok(released, JSON.stringify(listed.data.items));
  assert.ok(missing, JSON.stringify(listed.data.items));
  assert.equal(released.kind, "bug");
  assert.equal(released.deadline, null);
  assert.equal(released.status, "accepted");
  assert.match(released.body, /已解决/);
  assert.match(released.body, /已核实正式发布 #601/);
  assert.match(released.body, /验收未核实/);
  assert.equal(released.body.includes("反馈人"), false);
  assert.match(missing.body, /已解决/);
  assert.match(missing.body, /正式发布证据待核实/);
  assert.match(missing.body, /验收未核实/);
  assert.equal(missing.body.includes("反馈人"), false);
  assert.equal(missing.body.includes("已核实正式发布"), false);
  assert.equal(released.body.includes("合成缺陷 401"), false);

  const openReleased = await world.call("open_link", { ref: released.ref });
  assert.equal(openReleased.ok, true);
  assert.equal(openReleased.data.officiallyReleased, true);
  assert.deepEqual(openReleased.data.releaseIds, [601]);
  assert.equal(openReleased.data.accepted, null);
  assert.equal(openReleased.data.acceptance, "unverified");
  const directReleased = await world.call("get_detail", { kind: "bug", id: 401 });
  assert.deepEqual(openReleased.data, directReleased.data);

  const openMissing = await world.call("open_link", { ref: missing.ref });
  assert.equal(openMissing.data.officiallyReleased, false);
  assert.deepEqual(openMissing.data.releaseIds, []);
  assert.ok(openMissing.data.gaps.includes("RELEASE_UNVERIFIED"));
  assert.ok(openMissing.data.gaps.includes("ACCEPTANCE_UNVERIFIED"));
  assert.equal(openMissing.data.acceptance, "unverified");
});
