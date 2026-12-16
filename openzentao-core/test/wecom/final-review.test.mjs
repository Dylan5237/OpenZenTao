import { activatedWorld } from "./_helper.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, demoSettings, seed, ScriptedTransport } from "./_helper.mjs";
import { BztError } from "../../dist/core/errors.js";
import { Wecom } from "../../dist/wecom/index.js";

const now = Date.UTC(2026, 11, 16, 2, 0, 0); // 10:00 +08:00
const onlyEvents = (events, mutate = (settings) => settings) => {
  const settings = demoSettings();
  for (const recipient of settings.recipients) recipient.events = [...events];
  return mutate(settings);
};

function dueRows(count) {
  const rows = seed();
  const base = rows.find((r) => r.kind === "task" && r.id === 201);
  base.deadline = "2026-12-18";
  base.assignedTo = "alice";
  for (let i = 0; i < count - 1; i++) {
    rows.push({
      ...structuredClone(base),
      id: 1301 + i,
      title: "同时到期任务 " + i,
    });
  }
  return rows;
}

test("并发多实例不同消息共享同一额度：发送前原子预占并计入在途", async (t) => {
  const rows = dueRows(2);
  const settings = onlyEvents(["task_due"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[1].events = [];
    s.limits.quota = { max: 1, windowMs: 86400000 };
    return s;
  });
  const transport = new ScriptedTransport(async (_message, call) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { status: "accepted", receiptId: "receipt-" + call };
  });
  const world = await activatedWorld({ rows, settings, transport, now });
  t.after(() => world.close());
  await world.wecom.tick();
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages WHERE status='pending'").get().n), 2);

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0)); // 11:01 +08:00, quiet ends
  const peer = new Wecom(world.store, world.auth, world.getSettings, transport);
  const [first, second] = await Promise.all([world.wecom.tick(), peer.tick()]);
  assert.equal(transport.calls.length, 1);
  assert.equal(first.accepted + second.accepted, 1);
  assert.ok(first.gaps.includes("QUOTA_STOPPED") || second.gaps.includes("QUOTA_STOPPED"));
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_quota").get().n), 1);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts").get().n), 1);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages WHERE status='pending'").get().n), 1);
});

test("回执不重复计额：一额度上限 2 时第二条仍可发送，第三条被额度拦截", async (t) => {
  const rows = dueRows(3);
  const settings = onlyEvents(["task_due"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[1].events = [];
    s.limits.quota = { max: 2, windowMs: 86400000 };
    return s;
  });
  const transport = new ScriptedTransport((_message, call) => ({
    status: "accepted",
    receiptId: "receipt-" + call,
  }));
  const world = await activatedWorld({ rows, settings, transport, now });
  t.after(() => world.close());
  await world.wecom.tick();
  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const tick = await world.wecom.tick();
  assert.equal(transport.calls.length, 2, JSON.stringify(tick));
  assert.equal(tick.accepted, 2);
  assert.ok(tick.gaps.includes("QUOTA_STOPPED"), JSON.stringify(tick));
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages WHERE status='pending'").get().n), 1);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_quota").get().n), 2);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts").get().n), 2);
});

test("明确失败同样占用已出站额度", async (t) => {
  const rows = dueRows(2);
  const settings = onlyEvents(["task_due"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[1].events = [];
    s.limits.quota = { max: 1, windowMs: 86400000 };
    return s;
  });
  const transport = new ScriptedTransport(() => ({ status: "failed", code: "api_error_42" }));
  const world = await activatedWorld({ rows, settings, transport, now });
  t.after(() => world.close());
  await world.wecom.tick();
  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const first = await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
  assert.equal(first.failed, 1);
  assert.ok(first.gaps.includes("QUOTA_STOPPED"));
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages WHERE status='pending'").get().n), 1);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages WHERE status='retry'").get().n), 1);
  world.advance(settings.limits.retryBaseMs + 1000);
  await world.wecom.tick();
  assert.equal(transport.calls.length, 1);
});

test("最终同步发送前两个过期时间在异步等待后失效则不投递", async (t) => {
  const settings = onlyEvents(["task_rescheduled"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[0].events = ["task_rescheduled"];
    s.recipients[1].events = [];
    s.limits.messageTtlMs = 24 * 3600000;
    s.limits.linkTtlMs = 2 * 3600000;
    return s;
  });
  const transport = new ScriptedTransport(() => ({ status: "accepted", receiptId: "receipt-1" }));
  const world = createWorld({ settings, transport, now });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  assert.equal(transport.calls.length, 0);
  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));

  const originalRead = world.gateway.read.bind(world.gateway);
  let aliceRecipientReads = 0;
  world.gateway.read = async (principal) => {
    const snapshot = await originalRead(principal);
    if (principal.purpose === "recipient" && principal.account === "alice") {
      aliceRecipientReads++;
      if (aliceRecipientReads === 2) world.advance(settings.limits.linkTtlMs + 1000);
    }
    return snapshot;
  };
  const tick = await world.wecom.tick();
  assert.equal(transport.calls.length, 0, JSON.stringify(tick));
  assert.ok(tick.expired >= 1, JSON.stringify(tick));
  const row = world.store.db.prepare("SELECT status, attempts FROM wecom_messages").get();
  assert.equal(String(row.status), "expired");
  assert.equal(Number(row.attempts), 0);
});

test("异步等待后接收身份撤权：最终同步复核拒绝发送", async (t) => {
  const settings = onlyEvents(["task_rescheduled"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[0].events = ["task_rescheduled"];
    s.recipients[1].events = [];
    return s;
  });
  const transport = new ScriptedTransport(() => ({ status: "accepted", receiptId: "receipt-1" }));
  const world = createWorld({ settings, transport, now });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));

  const originalRead = world.gateway.read.bind(world.gateway);
  let aliceRecipientReads = 0;
  world.gateway.read = async (principal) => {
    const snapshot = await originalRead(principal);
    if (principal.purpose === "recipient" && principal.account === "alice") {
      aliceRecipientReads++;
      if (aliceRecipientReads === 2) {
        world.config.users = world.config.users.filter(
          (u) => !(u.account === "alice" && u.purpose === "recipient"),
        );
      }
    }
    return snapshot;
  };
  const tick = await world.wecom.tick();
  assert.equal(transport.calls.length, 0, JSON.stringify(tick));
  assert.ok(tick.gaps.includes("RECIPIENT_UNAVAILABLE"), JSON.stringify(tick));
  const row = world.store.db.prepare("SELECT status, attempts FROM wecom_messages").get();
  assert.equal(String(row.status), "canceled");
  assert.equal(Number(row.attempts), 0);
});

test("受限 opener：个人范围看不到发布/构建证据时列表隐藏且旧 ref 拒绝", async (t) => {
  const settings = onlyEvents(["bug_release_check"], (s) => {
    s.recipients[1].events = [];
    return s;
  });
  const world = await activatedWorld({ settings, rows: seed(), now });
  t.after(() => world.close());
  await world.wecom.tick();
  assert.equal(world.transport.sent.length >= 2, true);
  const before = await world.call("list_notifications", {}, "alice");
  const item = before.data.items.find((i) => i.objectId === 401);
  assert.ok(item, JSON.stringify(before.data.items));
  assert.match(item.body, /已核实正式发布/);

  const personal = world.config.users.find((u) => u.account === "alice" && u.purpose === "personal");
  personal.grants = personal.grants.map((grant) => ({
    ...grant,
    reads: grant.reads.filter((kind) => kind !== "release" && kind !== "build"),
  }));
  const after = await world.call("list_notifications", {}, "alice");
  assert.equal(after.data.items.some((i) => i.objectId === 401), false, JSON.stringify(after.data.items));
  const opened = await world.invoke("open_link", { ref: item.ref }, "alice");
  assert.equal(opened.body.ok, false);
  assert.equal(opened.body.error.code, "NOT_VISIBLE");
});

test("设计移交必须双向关联、双方 active、类别类型正确且 feature 接收人一致", async (t) => {
  const settings = onlyEvents([], (s) => {
    s.recipients[0].events = [];
    s.recipients[1].events = ["design_handoff"];
    return s;
  });
  const world = createWorld({ settings, now });
  t.after(() => world.close());
  await world.handoff(104, 101, "bob");
  await world.wecom.tick();
  const bob = await world.call("list_notifications", {}, "bob");
  const item = bob.data.items.find((i) => i.event === "design_handoff");
  assert.ok(item, JSON.stringify(bob.data.items));

  const story = world.gateway.data.find((r) => r.kind === "story" && r.id === 104);
  const feature = world.gateway.data.find((r) => r.kind === "story" && r.id === 101);
  const expectHidden = async (label) => {
    const listed = await world.call("list_notifications", {}, "bob");
    assert.equal(listed.data.items.some((i) => i.ref === item.ref), false, label + " list");
    const opened = await world.invoke("open_link", { ref: item.ref }, "bob");
    assert.equal(opened.body.ok, false, label + " open");
    assert.equal(opened.body.error.code, "NOT_VISIBLE", label + " code");
  };

  feature.relatedIds = [];
  await expectHidden("单相关联");
  feature.relatedIds = [104];
  feature.assignedTo = "alice";
  await expectHidden("feature 接收人不一致");
  feature.assignedTo = "bob";
  story.status = "closed";
  await expectHidden("来源非 active");
  story.status = "active";
  feature.status = "closed";
  await expectHidden("feature 非 active");
  feature.status = "active";
  story.category = "feature";
  await expectHidden("来源类别错误");
  story.category = "design";
  feature.type = "requirement";
  await expectHidden("feature 类型错误");
  feature.type = "story";
  feature.productId = 2;
  await expectHidden("跨产品");
  feature.productId = 1;
  const visible = await world.call("list_notifications", {}, "bob");
  assert.equal(visible.data.items.some((i) => i.ref === item.ref), true);
});

test("单向移交不会生成消息", async (t) => {
  const settings = onlyEvents([], (s) => {
    s.recipients[0].events = [];
    s.recipients[1].events = ["design_handoff"];
    return s;
  });
  const world = createWorld({ settings, now });
  t.after(() => world.close());
  await world.handoff(104, 101, "bob");
  const feature = world.gateway.data.find((r) => r.kind === "story" && r.id === 101);
  feature.relatedIds = [];
  const tick = await world.wecom.tick();
  assert.equal(tick.generated, 0, JSON.stringify(tick));
  assert.equal(world.transport.sent.length, 0);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages").get().n), 0);
});

test("重启恢复：未开始未占额释放，已占额度或旧版无法归因转 unknown 且不重发", async (t) => {
  const rows = dueRows(3);
  const settings = onlyEvents(["task_due"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[1].events = [];
    return s;
  });
  const world = await activatedWorld({ rows, settings, now });
  t.after(() => world.close());
  await world.wecom.tick();
  const pending = world.store.db.prepare("SELECT id, object_id FROM wecom_messages ORDER BY rowid").all();
  assert.equal(pending.length, 3);
  const [prepared, sending, legacy] = pending.map((row) => ({
    id: String(row.id),
    objectId: Number(row.object_id),
  }));
  const claimedAt = world.now();
  const db = world.store.db;
  db.prepare("UPDATE wecom_messages SET claim_id=?, claimed_at=?, claim_stage='prepared' WHERE id=?")
    .run("dead:prepared", claimedAt, prepared.id);
  db.prepare("UPDATE wecom_messages SET claim_id=?, claimed_at=?, claim_stage='sending' WHERE id=?")
    .run("dead:sending", claimedAt, sending.id);
  db.prepare("INSERT INTO wecom_quota (message_id, attempt, at) VALUES (?, 1, ?)")
    .run(sending.id, claimedAt);
  db.prepare("UPDATE wecom_messages SET claim_id=?, claimed_at=?, claim_stage=NULL WHERE id=?")
    .run("dead:legacy", claimedAt, legacy.id);

  const recovered = world.wecom.recoverInterrupted();
  assert.equal(recovered.released, 1);
  assert.equal(recovered.unknown, 2);
  const read = (id) => db.prepare("SELECT * FROM wecom_messages WHERE id=?").get(id);
  assert.equal(String(read(prepared.id).status), "pending");
  assert.equal(read(prepared.id).claim_id, null);
  assert.equal(read(prepared.id).claim_stage, null);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM wecom_receipts WHERE message_id=?").get(prepared.id).n), 0);
  for (const id of [sending.id, legacy.id]) {
    const row = read(id);
    assert.equal(String(row.status), "unknown");
    assert.equal(Number(row.attempts), 1);
    assert.equal(String(row.receipt_status), "unknown");
    assert.match(String(row.receipt_code), /^[A-Za-z0-9_.-]{1,64}$/);
    assert.equal(row.receipt_id, null);
    assert.equal(row.claim_id, null);
    const receipt = db.prepare("SELECT * FROM wecom_receipts WHERE message_id=?").get(id);
    assert.equal(String(receipt.status), "unknown");
    assert.match(String(receipt.code), /^[A-Za-z0-9_.-]{1,64}$/);
    assert.equal(receipt.receipt_id, null);
  }
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM wecom_quota").get().n), 2);
  assert.deepEqual(world.wecom.recoverInterrupted(), { unknown: 0, released: 0 });

  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const tick = await world.wecom.tick();
  assert.equal(world.transport.sent.length, 1, JSON.stringify(tick));
  assert.equal(world.transport.sent[0].target.id, prepared.objectId);
  assert.equal(world.transport.sent.some((m) => m.target.id === sending.objectId || m.target.id === legacy.objectId), false);
});

test("上游临时失败仅留待复核：不取消、不消耗重试且恢复后继续", async (t) => {
  for (const code of ["RESULT_CHANGED", "UPSTREAM_UNAVAILABLE", "TRUNCATED", "SOURCE_UNAVAILABLE"]) {
    const settings = onlyEvents(["task_rescheduled"], (s) => {
      s.recipients[0].quiet = { from: "09:00", to: "11:00" };
      s.recipients[0].events = ["task_rescheduled"];
      s.recipients[1].events = [];
      return s;
    });
    const world = createWorld({ settings, now });
    try {
      await world.reschedule(201, "2030-05-12");
      await world.wecom.tick();
      const before = world.store.db.prepare("SELECT expires_at, link_expires_at FROM wecom_messages").get();
      world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
      const originalCheck = world.gateway.check.bind(world.gateway);
      world.gateway.check = async (principal) => {
        if (principal.purpose === "recipient" && principal.account === "alice") {
          throw new BztError(code, "上游暂不可用", 503);
        }
        return originalCheck(principal);
      };
      const failed = await world.wecom.tick();
      assert.equal(world.transport.sent.length, 0, code);
      assert.ok(failed.gaps.length > 0, code + " gaps");
      const row = world.store.db.prepare("SELECT status, attempts, expires_at, link_expires_at, claim_id FROM wecom_messages").get();
      assert.equal(String(row.status), "pending", code);
      assert.equal(Number(row.attempts), 0, code);
      assert.equal(row.claim_id, null, code);
      assert.equal(Number(row.expires_at), Number(before.expires_at), code);
      assert.equal(Number(row.link_expires_at), Number(before.link_expires_at), code);
      world.gateway.check = originalCheck;
      const recovered = await world.wecom.tick();
      assert.equal(world.transport.sent.length, 1, code + JSON.stringify(recovered));
    } finally {
      world.close();
    }
  }
});

test("上游临时失败不吞掉 outbox：恢复后继续生成并投递", async (t) => {
  const settings = onlyEvents([], (s) => {
    s.recipients[0].events = [];
    s.recipients[1].events = ["design_handoff"];
    return s;
  });
  const world = createWorld({ settings, now });
  t.after(() => world.close());
  await world.handoff(104, 101, "bob");
  const originalCheck = world.gateway.check.bind(world.gateway);
  world.gateway.check = async (principal) => {
    if (principal.purpose === "recipient" && principal.account === "bob") {
      throw new BztError("RESULT_CHANGED", "可见性暂时变化", 409);
    }
    return originalCheck(principal);
  };
  const first = await world.wecom.tick();
  assert.equal(first.generated, 0, JSON.stringify(first));
  assert.ok(first.gaps.includes("RESULT_CHANGED"), JSON.stringify(first.gaps));
  assert.equal(Number(world.store.db.prepare("SELECT processed FROM outbox").get().processed), 0);
  assert.equal(Number(world.store.db.prepare("SELECT COUNT(*) AS n FROM wecom_messages").get().n), 0);

  world.gateway.check = originalCheck;
  const second = await world.wecom.tick();
  assert.equal(second.generated, 1, JSON.stringify(second));
  assert.equal(Number(world.store.db.prepare("SELECT processed FROM outbox").get().processed), 1);
  assert.equal(world.transport.sent.length, 1);
});

test("扫描来源确认当前设置 collector 且对象不可见时取消", async (t) => {
  const rows = dueRows(1);
  const settings = onlyEvents(["task_due"], (s) => {
    s.recipients[0].quiet = { from: "09:00", to: "11:00" };
    s.recipients[1].events = [];
    return s;
  });
  const world = await activatedWorld({ rows, settings, now });
  t.after(() => world.close());
  await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0);
  const collector = world.config.users.find((u) => u.account === "alice" && u.purpose === "collector");
  collector.grants = [];
  world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  const tick = await world.wecom.tick();
  assert.equal(world.transport.sent.length, 0, JSON.stringify(tick));
  assert.ok(tick.canceled >= 1, JSON.stringify(tick));
  const row = world.store.db.prepare("SELECT status FROM wecom_messages").get();
  assert.equal(String(row.status), "canceled");
});

test("内部 Output 附加同步 assertDelivery 且序列化不泄漏闭包", async (t) => {
  let settings = onlyEvents(["task_rescheduled"], (s) => {
    s.recipients[0].events = ["task_rescheduled"];
    s.recipients[1].events = [];
    return s;
  });
  const world = createWorld({ settings: () => settings, now });
  t.after(() => world.close());
  await world.reschedule(201, "2030-05-12");
  await world.wecom.tick();
  const ctx = await world.auth.load(world.auth.bind(world.tokens.alice).principal);
  const list = await world.wecom.list(ctx, {});
  const items = list.data.items;
  assert.equal(items.length, 1);
  assert.equal(typeof list.assertDelivery, "function");
  assert.equal(Object.keys(list).includes("assertDelivery"), false);
  assert.equal(JSON.stringify(list).includes("assertDelivery"), false);
  assert.doesNotThrow(() => list.assertDelivery());

  const ref = items[0].ref;
  const opened = await world.wecom.open(ctx, ref);
  assert.equal(typeof opened.assertDelivery, "function");
  assert.equal(Object.keys(opened).includes("assertDelivery"), false);
  assert.equal(JSON.stringify(opened).includes("assertDelivery"), false);
  assert.doesNotThrow(() => opened.assertDelivery());

  const changedSettings = structuredClone(settings);
  changedSettings.recipients[0].quiet = { from: "01:00", to: "02:00" };
  settings = changedSettings;
  assert.throws(() => list.assertDelivery(), (error) => error.code === "AUTH_CHANGED");
  assert.throws(() => opened.assertDelivery(), (error) => error.code === "AUTH_CHANGED");
  settings = onlyEvents(["task_rescheduled"], (s) => {
    s.recipients[0].events = ["task_rescheduled"];
    s.recipients[1].events = [];
    return s;
  });
  assert.doesNotThrow(() => list.assertDelivery());

  world.store.db.prepare("UPDATE wecom_messages SET status='canceled' WHERE ref=?").run(ref);
  assert.throws(() => list.assertDelivery(), (error) => error.code === "NOT_VISIBLE");
  assert.throws(() => opened.assertDelivery(), (error) => error.code === "NOT_VISIBLE");

  world.store.db.prepare("UPDATE wecom_messages SET status='accepted', expires_at=? WHERE ref=?")
    .run(world.now() - 1, ref);
  assert.throws(() => list.assertDelivery(), (error) => error.code === "LINK_EXPIRED");
  assert.throws(() => opened.assertDelivery(), (error) => error.code === "LINK_EXPIRED");

  world.store.db.prepare("UPDATE wecom_messages SET expires_at=?, link_expires_at=? WHERE ref=?")
    .run(world.now() + 3600000, world.now() + 3600000, ref);
  world.config.users = world.config.users.filter(
    (u) => !(u.account === "alice" && u.purpose === "recipient"),
  );
  assert.throws(() => list.assertDelivery(), (error) => error.code === "RECIPIENT_UNAUTHORIZED");
  assert.throws(() => opened.assertDelivery(), (error) => error.code === "RECIPIENT_UNAUTHORIZED");
});

test("渠道回执错误码和回执标识过滤外部任意文本，安全脚本回执保持兼容", async (t) => {
  const makeQueued = (transport) => {
    const settings = onlyEvents(["task_rescheduled"], (s) => {
      s.recipients[0].quiet = { from: "09:00", to: "11:00" };
      s.recipients[0].events = ["task_rescheduled"];
      s.recipients[1].events = [];
      return s;
    });
    const world = createWorld({ settings, transport, now });
    return { world, settings };
  };

  const unsafe = new ScriptedTransport(() => ({
    status: "accepted",
    code: "Bearer secret token\nAuthorization",
    receiptId: "secret-token\nwith spaces",
  }));
  const first = makeQueued(unsafe);
  t.after(() => first.world.close());
  await first.world.reschedule(201, "2030-05-12");
  await first.world.wecom.tick();
  first.world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  await first.world.wecom.tick();
  const row1 = first.world.store.db.prepare("SELECT receipt_code, receipt_id FROM wecom_messages").get();
  assert.equal(row1.receipt_code, null);
  assert.equal(row1.receipt_id, null);
  const receipt1 = first.world.store.db.prepare("SELECT code, receipt_id, transport FROM wecom_receipts").get();
  assert.equal(receipt1.code, null);
  assert.equal(receipt1.receipt_id, null);
  assert.match(String(receipt1.transport), /^[A-Za-z0-9_.-]{1,32}$/);

  const throwing = new ScriptedTransport(() => {
    const error = new Error("raw upstream message");
    error.code = "RAW secret=abc/def";
    throw error;
  });
  const second = makeQueued(throwing);
  t.after(() => second.world.close());
  await second.world.reschedule(201, "2030-05-13");
  await second.world.wecom.tick();
  second.world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  await second.world.wecom.tick();
  const row2 = second.world.store.db.prepare("SELECT receipt_code, receipt_id FROM wecom_messages").get();
  assert.match(String(row2.receipt_code), /^[A-Za-z0-9_.-]{1,64}$/);
  assert.equal(row2.receipt_code, "TRANSPORT_UNKNOWN");
  assert.equal(row2.receipt_id, null);

  const safe = new ScriptedTransport(() => ({ status: "accepted", code: "ok_code-1", receiptId: "receipt-1" }));
  const third = makeQueued(safe);
  t.after(() => third.world.close());
  await third.world.reschedule(201, "2030-05-14");
  await third.world.wecom.tick();
  third.world.setNow(Date.UTC(2026, 11, 16, 3, 1, 0));
  await third.world.wecom.tick();
  const row3 = third.world.store.db.prepare("SELECT receipt_code, receipt_id FROM wecom_messages").get();
  assert.equal(row3.receipt_code, "ok_code-1");
  assert.equal(row3.receipt_id, "receipt-1");
});

test("旧版设计移交在建队列与打开前都核验签署版本和可见评审",async t=>{
  for(const afterDelivery of [false,true]){
    const world=createWorld({settings:onlyEvents(["design_handoff"]),now});
    t.after(()=>world.close());
    await world.handoff(104,101,"bob");
    const story=world.gateway.data.find(r=>r.id===104);
    const review=world.gateway.data.find(r=>r.id===203);
    if(afterDelivery){
      await world.wecom.tick();
      const listed=await world.call("list_notifications",{},"bob");
      const ref=listed.data.items[0].ref;
      review.status="closed";
      assert.equal((await world.invoke("open_link",{ref},"bob")).body.ok,false);
      review.status="done";
      story.storyVersion=review.storyVersion=2;
      assert.equal((await world.invoke("open_link",{ref},"bob")).body.ok,false);
    }else{
      story.storyVersion=review.storyVersion=2;
      await world.wecom.tick();
      assert.equal(world.transport.sent.length,0);
    }
    assert.equal((await world.call("list_notifications",{},"bob")).data.items.length,0);
  }
});
