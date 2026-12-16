import { activatedWorld } from "./_helper.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, demoSettings, seed, ScriptedTransport } from "./_helper.mjs";
import { Wecom } from "../../dist/wecom/index.js";

const onlyEvents = (events, mutate = (settings) => settings) => {
  const settings = demoSettings();
  for (const recipient of settings.recipients) recipient.events = [...events];
  return mutate(settings);
};

test("发送前逐条重载配置与身份：首条发送期间撤权后第二条不再发送", async (t) => {
  const settings = demoSettings();
  let world;
  const transport = new ScriptedTransport((_message, call) => {
    if (call === 1) {
      world.config.users = world.config.users.filter(
        (u) => !(u.account === "alice" && u.purpose === "recipient"),
      );
    }
    return { status: "accepted", receiptId: "receipt-" + call };
  });
  world = await activatedWorld({ settings, transport, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  const tick = await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  assert.equal(tick.accepted, 1);
  assert.ok(tick.canceled >= 1 || tick.gaps.includes("RECIPIENT_UNAVAILABLE"), JSON.stringify(tick));
});

test("发送前重载外部收件标识：旧消息不转投新映射", async (t) => {
  let settings = demoSettings();
  let world;
  const transport = new ScriptedTransport((_message, call) => {
    if (call === 1) {
      const next = structuredClone(settings);
      next.recipients[0].externalId = "alice.rotated";
      settings = next;
    }
    return { status: "accepted", receiptId: "receipt-" + call };
  });
  world = await activatedWorld({
    settings: () => settings,
    transport,
    now: Date.UTC(2026, 11, 16, 2, 0, 0),
  });
  t.after(() => world.close());

  const tick = await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].recipient, "alice.simulated");
  assert.equal(transport.calls.some((call) => call.recipient === "alice.rotated"), false);
  assert.ok(tick.canceled >= 1, JSON.stringify(tick));
});

test("发送前重载配置：首条发送后新静默立即生效", async (t) => {
  let settings = demoSettings();
  let world;
  const transport = new ScriptedTransport((_message, call) => {
    if (call === 1) {
      const next = structuredClone(settings);
      next.recipients[0].quiet = { from: "09:00", to: "11:00" };
      settings = next;
    }
    return { status: "accepted", receiptId: "receipt-" + call };
  });
  world = await activatedWorld({
    settings: () => settings,
    transport,
    now: Date.UTC(2026, 11, 16, 2, 0, 0), // 10:00 +08:00
  });
  t.after(() => world.close());

  const quietTick = await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  assert.equal(quietTick.accepted, 1);
  const pending = world.store.db.prepare(
    "SELECT COUNT(*) AS n FROM wecom_messages WHERE status = 'pending'",
  ).get();
  assert.ok(Number(pending.n) >= 1, JSON.stringify(quietTick));
});

test("发送前重载配置：首条发送后新额度立即生效", async (t) => {
  let settings = demoSettings();
  let world;
  const transport = new ScriptedTransport((_message, call) => {
    if (call === 1) {
      const next = structuredClone(settings);
      next.limits.quota = { max: 1, windowMs: 60000 };
      settings = next;
    }
    return { status: "accepted", receiptId: "receipt-" + call };
  });
  world = await activatedWorld({
    settings: () => settings,
    transport,
    now: Date.UTC(2026, 11, 16, 2, 0, 0),
  });
  t.after(() => world.close());

  const quotaTick = await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  assert.ok(quotaTick.gaps.includes("QUOTA_STOPPED"), JSON.stringify(quotaTick));
  const pending = world.store.db.prepare(
    "SELECT COUNT(*) AS n FROM wecom_messages WHERE status = 'pending'",
  ).get();
  assert.ok(Number(pending.n) >= 1, JSON.stringify(quotaTick));
});

test("安静排队期间任务再次改期：旧事件取消，只投递当前改期事件", async (t) => {
  const settings = onlyEvents(["task_rescheduled"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    return s;
  });
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);

  await world.reschedule(201, "2030-06-12");
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 1);
  assert.match(world.transport.sent[0].body, /2030-06-12/);
  const old = world.store.db.prepare(
    "SELECT status FROM wecom_messages WHERE body LIKE ?",
  ).get("%2030-05-12%");
  assert.equal(String(old.status), "canceled");
});

test("安静排队期间 Bug 重开或发布撤销：原事件取消不投递", async (t) => {
  const settings = demoSettings();
  settings.recipients[0].quiet = { from: "09:00", to: "11:00" };
  settings.recipients[1].events = [];
  const world = await activatedWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);

  const release = world.gateway.data.find((r) => r.kind === "release" && r.id === 601);
  release.status = "closed";
  const bug = world.gateway.data.find((r) => r.kind === "bug" && r.id === 402);
  bug.status = "active";
  bug.resolution = null;

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const tick = await world.wecom.tick();
  assert.equal(world.transport.sent.some((m) => m.body.includes("已核实正式发布")), false);
  assert.equal(world.transport.sent.some((m) => m.target.id === 402), false);
  assert.ok(tick.canceled >= 2, JSON.stringify(tick));
  const old = world.store.db.prepare(
    "SELECT status FROM wecom_messages WHERE event_kind='bug_release_check' AND object_id=401",
  ).get();
  assert.equal(String(old.status), "canceled");
});

test("安静排队期间移交关联失效：原事件取消不投递", async (t) => {
  const settings = onlyEvents([], (s) => {
    s.recipients[0].events = [];
    s.recipients[1].events = ["design_handoff"];
    s.recipients[1].quiet = { from: "09:00", to: "11:00" };
    return s;
  });
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  await world.handoff(104, 101, "bob");
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);
  const story = world.gateway.data.find((r) => r.kind === "story" && r.id === 104);
  story.relatedIds = [];

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const tick = await world.wecom.tick();
  assert.equal(world.transport.sent.some((m) => m.event === "design_handoff"), false);
  assert.ok(tick.canceled >= 1, JSON.stringify(tick));
});

test("已过期 outbox 不续期补发", async (t) => {
  const settings = onlyEvents(["task_rescheduled"]);
  settings.channel = "disabled";
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  assert.equal(Number(world.store.db.prepare("SELECT processed FROM outbox").get().processed), 0);

  world.advance(settings.limits.messageTtlMs + 1);
  settings.channel = "simulated";
  const tick = await world.wecom.tick();
  assert.equal(tick.generated, 0, JSON.stringify(tick));
  assert.equal(world.transport.sent.length, 0);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages").get().n), 0);
  assert.equal(Number(world.store.db.prepare("SELECT processed FROM outbox").get().processed), 1);
});

test("design_handoff 校验接收人对 featureId 的可见性，不泄漏跨范围编号", async (t) => {
  const settings = onlyEvents([], (s) => {
    s.recipients[0].events = [];
    s.recipients[1].events = ["design_handoff"];
    return s;
  });
  const world = createWorld({ settings });
  t.after(() => world.close());
  await world.handoff(104, 101, "bob");
  // 入队后接收人对 featureId 的可见范围收窄：104 仍可见，101 不可见。
  const bobRecipient = world.config.users.find(
    (u) => u.account === "bob" && u.purpose === "recipient",
  );
  bobRecipient.grants = bobRecipient.grants.map((grant) => ({ ...grant, mineOnly: true }));
  Object.assign(world.gateway.data.find((r) => r.kind === "story" && r.id === 101), {
    openedBy: "alice",
    assignedTo: "alice",
  });

  await world.wecom.tick();

  const bob = await world.call("list_notifications", {}, "bob");
  assert.equal(bob.data.items.some((i) => i.event === "design_handoff"), false);
  assert.equal(world.transport.sent.some((m) => m.event === "design_handoff"), false);
  assert.equal(world.transport.sent.some((m) => m.body.includes("#101")), false);
  assert.equal(
    Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages").get().n),
    0,
  );
});

test("Bug 非 fixed 不生成修复通知，文案不把 openedBy 称为反馈人或推断验收", async (t) => {
  const rows = seed();
  const bug401 = rows.find((r) => r.kind === "bug" && r.id === 401);
  bug401.resolution = "wontfix";
  const world = await activatedWorld({ rows, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  await world.wecom.tick();
  const bugs = (await world.call("list_notifications", { page: 1, limit: 50 }))
    .data.items.filter((i) => i.event === "bug_release_check");
  assert.equal(bugs.some((i) => i.objectId === 401), false);
  const fixed = bugs.find((i) => i.objectId === 402);
  assert.ok(fixed, JSON.stringify(bugs));
  for (const item of bugs) {
    assert.equal(/反馈人/.test(item.body), false, item.body);
    assert.equal(/已验收/.test(item.body), false, item.body);
    assert.match(item.body, /验收未核实/);
  }
});

test("collector 失效后已入队的扫描型事件取消且不补发", async (t) => {
  const rows = seed();
  rows.find((r) => r.kind === "task" && r.id === 201).deadline = "2026-12-18";
  const settings = demoSettings();
  settings.recipients[0].quiet = { from: "09:00", to: "11:00" };
  settings.recipients[0].events = ["task_due", "bug_release_check"];
  settings.recipients[1].events = [];
  const world = await activatedWorld({ rows, settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  const first = await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);
  assert.ok(first.generated >= 3, JSON.stringify(first));
  const collector = world.config.users.find(
    (u) => u.account === "alice" && u.purpose === "collector",
  );
  world.config.users = world.config.users.filter((u) => u !== collector);

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const tick = await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);
  assert.ok(tick.gaps.includes("COLLECTOR_UNAVAILABLE"));
  assert.ok(tick.canceled >= 3, JSON.stringify(tick));
});

test("同一 store 多个消费实例竞争：同一消息只投递一次", async (t) => {
  const settings = onlyEvents(["task_rescheduled"]);
  const transport = new ScriptedTransport(async (_message, call) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { status: "accepted", receiptId: "receipt-" + call };
  });
  const world = createWorld({ settings, transport, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  const peer = new Wecom(world.store, world.auth, world.getSettings, transport);

  await world.reschedule(201, "2030-05-12");
  const [first, second] = await Promise.all([world.wecom.tick(), peer.tick()]);
  assert.equal(transport.calls.length, 1);
  assert.equal(first.accepted + second.accepted, 1);
});

test("未知渠道回执与明确失败分开：超时不明不自动重发", async (t) => {
  const settings = onlyEvents(["task_rescheduled"]);
  settings.limits.maxAttempts = 3;
  settings.limits.retryBaseMs = 10;
  const transport = new ScriptedTransport(() => {
    throw new Error("synthetic timeout");
  });
  const world = createWorld({ settings, transport, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");

  const first = await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  assert.equal(first.sent, 1);
  world.advance(10000);
  await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  const item = (await world.call("list_notifications", {})).data.items[0];
  assert.equal(item.status, "unknown");
  assert.equal(item.receipt.status, "unknown");
});

test("外部收件标识或订阅撤销后旧 ref 失效", async (t) => {
  let settings = onlyEvents(["task_rescheduled"]);
  const world = createWorld({
    settings: () => settings,
    now: Date.UTC(2026, 11, 16, 2, 0, 0),
  });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  const item = (await world.call("list_notifications", {})).data.items[0];

  const next = structuredClone(settings);
  next.recipients[0].externalId = "alice.rotated";
  settings = next;
  assert.equal((await world.call("list_notifications", {})).data.total, 0);
  const opened = await world.invoke("open_link", { ref: item.ref }, "alice");
  assert.equal(opened.body.ok, false);
  assert.equal(opened.body.error.code, "AUTH_CHANGED");

  settings = onlyEvents(["task_rescheduled"]);
  const unsubscribed = structuredClone(settings);
  unsubscribed.recipients[0].events = [];
  settings = unsubscribed;
  const listed = await world.call("list_notifications", {});
  assert.equal(listed.data.total, 0);
  assert.equal((await world.invoke("open_link", { ref: item.ref }, "alice")).body.error.code, "NOT_VISIBLE");
});

test("已交付的设计移交在关联失效后旧 ref 与列表复验拒绝", async (t) => {
  const settings = onlyEvents([], (s) => {
    s.recipients[0].events = [];
    s.recipients[1].events = ["design_handoff"];
    return s;
  });
  const world = createWorld({ settings });
  t.after(() => world.close());
  await world.handoff(104, 101, "bob");
  await world.wecom.tick();
  const bob = await world.call("list_notifications", {}, "bob");
  const item = bob.data.items.find((i) => i.event === "design_handoff");
  assert.ok(item, JSON.stringify(bob.data.items));
  const story = world.gateway.data.find((r) => r.kind === "story" && r.id === 104);
  story.relatedIds = [];

  assert.equal(
    (await world.call("list_notifications", {}, "bob")).data.items.some((i) => i.ref === item.ref),
    false,
  );
  const opened = await world.invoke("open_link", { ref: item.ref }, "bob");
  assert.equal(opened.body.ok, false);
  assert.equal(opened.body.error.code, "NOT_VISIBLE");
});

test("outbox 记录损坏时报告数据缺口而非静默吞掉", async (t) => {
  const settings = onlyEvents(["task_rescheduled"]);
  const world = createWorld({ settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  const outbox = world.store.db.prepare(
    "SELECT id, actor FROM outbox WHERE processed = 0",
  ).get();
  const opId = String(outbox.id).slice(0, String(outbox.id).lastIndexOf("."));
  world.store.db.prepare("UPDATE operations SET record = ? WHERE id = ? AND actor = ?")
    .run("{broken", opId, outbox.actor);

  const tick = await world.wecom.tick();
  assert.equal(tick.ok, false);
  assert.ok(tick.gaps.includes("OUTBOX_PARTIAL"), JSON.stringify(tick.gaps));
});

test("大规模到期扫描批量处理并完整生成事件", async (t) => {
  const rows = seed();
  const template = rows.find((r) => r.kind === "task" && r.id === 201);
  for (let i = 0; i < 2000; i++) {
    rows.push({
      ...structuredClone(template),
      id: 5000 + i,
      title: "批量到期任务 " + i,
      deadline: "2026-12-18",
    });
  }
  const settings = onlyEvents(["task_due"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    return s;
  });
  settings.recipients[1].events = [];
  const world = await activatedWorld({ rows, settings, now: Date.UTC(2026, 11, 16, 2, 0, 0) });
  t.after(() => world.close());

  const tick = await world.wecom.tick();
  assert.equal(tick.generated, 2000, JSON.stringify(tick));
  assert.equal(tick.ok, true, JSON.stringify(tick.gaps));
  assert.equal(
    Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages").get().n),
    2000,
  );
});
