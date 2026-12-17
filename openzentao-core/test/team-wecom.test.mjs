import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { settingsSchema, isTeamNoticeConfig, teamNotice } from "../dist/wecom/index.js";
import { makeTeamWorld, accounts, minute } from "./team-wecom-fixture.mjs";

test("团队模式使用独立凭据，拒绝重复/过期会话并隔离原单人试点", async t => {
  const w = makeTeamWorld(t, { count: 3 });
  assert.equal(isTeamNoticeConfig(w.config), true);
  assert.equal(isTeamNoticeConfig({ ...w.config, selfNotice: "send" }), false);
  assert.equal(isTeamNoticeConfig({ ...w.config, access: { ...w.config.access, members: undefined } }), false);
  assert.equal(isTeamNoticeConfig({ ...w.config, channel: "disabled" }), false);
  assert.equal(isTeamNoticeConfig({ ...w.config, teamNotice: "observe" }), true);

  const read = () => settingsSchema.parse(structuredClone(w.settings));
  w.team().validate(w.config, read());
  const users = w.team().users(w.config);
  assert.deepEqual(users.map(user => [user.account, user.purpose]), [
    ["collector", "collector"], ["u01", "recipient"], ["u02", "recipient"], ["u03", "recipient"],
  ]);
  assert.ok(users.every(user => user.grants.every(grant => grant.actions.length === 0)));
  assert.deepEqual(users[0].grants.map(grant => grant.productId), [1, 2]);

  // Expired global approval, duplicate sessions and mismatched collector are rejected.
  const original = structuredClone(w.ticket);
  w.ticket.expiresAt = w.now() - 1;
  w.writeTicket();
  assert.throws(() => w.team().validate(w.config, read()));
  w.ticket = structuredClone(original);
  w.ticket.recipients[1].session = w.ticket.recipients[0].session;
  writeFileSync(join(w.vault, "team-notice.json"), JSON.stringify(w.ticket), { mode: 0o600 });
  assert.throws(() => w.team().validate(w.config, read()));
  w.ticket = structuredClone(original);
  w.writeTicket();
  const badCollector = read();
  badCollector.collector = "u01";
  assert.throws(() => w.team().validate(w.config, badCollector));
  const unlimited = read();
  unlimited.limits.quota.max = "unlimited";
  assert.throws(() => w.team().validate(w.config, unlimited));
  assert.throws(() => w.team().users({ ...w.config, selfNotice: "send" }));

  // One member's revocation or missing credential removes only that recipient identity.
  w.config.access.revoked = ["u02"];
  assert.deepEqual(w.team().users(w.config).map(user => user.account), ["collector", "u01", "u03"]);
  w.config.access.revoked = [];
  w.ticket.recipients[2].expiresAt = w.now() - 1;
  w.writeTicket();
  assert.deepEqual(w.team().users(w.config).map(user => user.account), ["collector", "u01", "u02"]);
  w.ticket = original;
  w.writeTicket();

  // Observe mode reserves no quota by forcing the exported settings quota to zero.
  const observeConfig = { ...w.config, teamNotice: "observe" };
  const observed = teamNotice(observeConfig, w.now).validate(observeConfig, read());
  assert.equal(observed.limits.quota.max, 0);

  // The team credential is a separate file and never consumes the single-pilot notice.json.
  writeFileSync(join(w.vault, "team-notice.json"), JSON.stringify(w.ticket), { mode: 0o600 });
  assert.throws(() => {
    const saved = process.env.CREDENTIALS_DIRECTORY;
    delete process.env.CREDENTIALS_DIRECTORY;
    try { teamNotice(w.config, w.now).validate(w.config, read()); }
    finally { process.env.CREDENTIALS_DIRECTORY = saved; }
  });
});

test("20名员工多产品正式协议替身：十类事件、管理范围、多人反馈、去重与重启", async t => {
  const w = makeTeamWorld(t, { count: 20 });
  assert.equal(w.rows.filter(row => row.kind === "product").length, 3);
  w.settings.recipients.push({
    account: "external-alice", externalId: "wx-external-alice", events: ["bug_accepted"],
    productIds: [1], feedback: { verifiedAliases: ["alias-external"], minimalOnly: true, validUntil: w.ticket.expiresAt },
  });

  // Initial activation scan establishes all per-member, per-product baselines without sending.
  const baseline = await w.tick();
  assert.equal(baseline.generated, 0, JSON.stringify(baseline));
  assert.equal(w.posts.length, 0);

  // 08:32 UTC+8 before the digest cutoff: alerts, assignments, manager changes, a Core receipt, a handoff and multi-person bugs.
  w.setNow(Date.UTC(2026, 11, 16, 0, 32));
  w.settings.schedule.defaults.alertSoon = true;
  for (const [index, account] of accounts.entries()) {
    w.addTask({
      id: 2000 + index + 1, account, productId: w.config.access.members.find(m => m.account === account)
        .grants[0].productId, deadline: "2026-12-16",
      assignmentId: 2000 + index + 1, assignmentAt: w.now(), title: account + " 今日任务",
    });
  }
  // u03 has two product grants; both products must reach its digest. u04 only has product 1.
  w.addTask({ id: 2101, account: "u03", productId: 2, deadline: "2026-12-17", assignmentId: 2101, assignmentAt: w.now(), title: "u03 跨产品任务" });
  w.addTask({ id: 2102, account: "u04", productId: 2, deadline: "2026-12-16", assignmentId: 2102, assignmentAt: w.now(), title: "u04 产品2不可见任务" });
  w.addTask({ id: 2103, account: "u05", productId: 1, deadline: "2026-12-18", assignmentId: 2103, assignmentAt: w.now(), title: "u05 临期任务" });
  w.addTask({ id: 2104, account: "u07", productId: 1, deadline: "2026-12-15", assignmentId: 2104, assignmentAt: w.now(), title: "u07 逾期任务" });

  const u02Task = w.task(1002);
  w.nativeDeadlineChange(u02Task, { actionId: 5001, to: "2026-12-20", actor: "u02", reason: "上游依赖" });
  const u12Task = w.task(1012);
  w.nativeDeadlineChange(u12Task, { actionId: 5002, to: "2026-12-21", actor: "u12", reason: "" });
  const u19Task = w.task(1019);
  w.nativeDeadlineChange(u19Task, { actionId: 5003, to: "2026-12-22", actor: "u19", reason: "评审延期" });
  const u04Task = w.task(1004);
  w.confirmedReschedule(u04Task, { actionId: 5004, to: "2026-12-21", actor: "u04", reason: "本人调整" });

  w.confirmedHandoff({ designId: 700, featureId: 701, productId: 3, from: "u18", to: "u20", storyVersion: 1, reviewActionId: 9 });

  w.addBug({ id: 801, productId: 1, feedbackBy: "alias-u03, alias-u05", openedAt: w.now() });
  w.addBug({ id: 802, productId: 2, feedbackBy: "alias-u12, alias-u13, alias-u01", openedAt: w.now() });
  w.addBug({ id: 803, productId: 1, feedbackBy: "alias-external, alias-u06", openedAt: w.now() });

  const result = await w.tick();
  assert.ok(result.accepted > 0, JSON.stringify(result));
  assert.equal(result.accepted, w.posts.length);

  const contentFor = account => w.posts.filter(post => post.touser === "wx-" + account)
    .map(post => post.markdown.content).join("\n");
  assert.match(contentFor("u03"), /【新任务】/);
  assert.match(contentFor("u03"), /【今日到期】/);
  assert.match(contentFor("u05"), /【即将到期】/);
  assert.match(contentFor("u07"), /【已逾期】/);
  assert.match(contentFor("u01"), /【任务改期】/);
  assert.match(contentFor("u11"), /【任务改期】/);
  assert.match(contentFor("u18"), /【任务改期】/);
  assert.match(contentFor("u04"), /【任务改期】/);
  assert.match(contentFor("u20"), /【设计移交】/);
  assert.match(contentFor("u03"), /【Bug 已受理】/);
  assert.match(contentFor("u05"), /【Bug 已受理】/);
  assert.match(contentFor("u12"), /【Bug 已受理】/);
  assert.match(contentFor("u13"), /【Bug 已受理】/);
  assert.match(contentFor("u06"), /【Bug 已受理】/);
  assert.match(contentFor("external-alice"), /【Bug 已受理】/);

  // 09:00 UTC+8 digest includes each employee's visible tasks and per-task native links.
  w.setNow(Date.UTC(2026, 11, 16, 1, 0));
  const digestResult = await w.tick();
  assert.ok(digestResult.accepted >= 20, JSON.stringify(digestResult));
  assert.equal(digestResult.accepted + result.accepted, w.posts.length);

  // Every one of the 20 employees receives their own message; only mapped recipients appear.
  const allRecipients = new Set(w.posts.map(post => post.touser));
  for (const account of accounts) assert.ok(allRecipients.has("wx-" + account), account + " never received");
  assert.ok(allRecipients.has("wx-external-alice"));
  assert.ok([...allRecipients].every(id => id.startsWith("wx-")));
  assert.match(contentFor("u03"), /【任务日报】/);
  assert.match(contentFor("u03"), /任务 #2101/);
  assert.match(contentFor("u03"), /taskID=2101/);

  // Product isolation: u04 only sees product 1; u01 is not a product-2 manager and gets no product-2 bug.
  assert.ok(w.messageStatus("u04").every(row => row.product_id === 1 || row.product_id === 0));
  assert.ok(!w.messageStatus("u04").some(row => row.product_id === 2));
  assert.ok(!w.posts.some(post => post.touser === "wx-u04" && /2102|2101/.test(post.markdown.content)));
  assert.doesNotMatch(contentFor("u04"), /【Bug 已受理】/);
  assert.doesNotMatch(contentFor("u01"), /Bug 已受理/);
  assert.doesNotMatch(contentFor("u20"), /Bug 已受理/);
  assert.match(contentFor("external-alice"), /反馈进度更新|已受理/);
  assert.doesNotMatch(contentFor("external-alice"), /https:\/\/zentao|原始缺陷标题|外部/);
  assert.doesNotMatch(w.posts.map(post => post.markdown.content).join("\n"), /原始缺陷标题|alias-u|#ref=|\/notify\//);
  // Native links only, one per digest task.
  const native = "https://zentao.example.invalid/index.php";
  assert.ok(w.posts.filter(post => post.touser !== "wx-external-alice").every(post => post.markdown.content.includes(native)));
  const u03Digest = w.posts.filter(post => post.touser === "wx-u03" && post.markdown.content.includes("任务日报"));
  assert.equal(u03Digest.length, 1);
  assert.match(u03Digest[0].markdown.content, /m=task&f=view&taskID=2003/);
  assert.match(u03Digest[0].markdown.content, /m=task&f=view&taskID=2101/);

  const statuses = w.store.db.prepare("SELECT DISTINCT status, receipt_status FROM wecom_messages").all();
  assert.deepEqual(statuses.map(row => [row.status, row.receipt_status]), [["accepted", "accepted"]]);
  const receipts = w.store.db.prepare("SELECT receipt_id FROM wecom_messages WHERE status='accepted'").all();
  assert.ok(receipts.every(row => /^wxapp-[a-f0-9]{64}$/.test(row.receipt_id)));
  assert.equal(w.store.db.prepare("SELECT COUNT(*) n FROM wecom_receipts").get().n, w.posts.length);
  assert.ok(w.store.db.prepare("SELECT COUNT(*) n FROM wecom_quota").get().n >= w.posts.length);

  // Replaying the same tick, concurrent ticks or restarting the service never duplicates events.
  const accepted = w.posts.length;
  const replay = await w.tick();
  assert.equal(replay.generated, 0);
  assert.equal(w.posts.length, accepted);
  await Promise.all([w.tick(), w.tick()]);
  assert.equal(w.posts.length, accepted);
  w.restart();
  const afterRestart = await w.tick();
  assert.equal(afterRestart.generated, 0);
  assert.equal(w.posts.length, accepted);

  // A fresh event after restart is delivered exactly once and keeps the old ledger.
  w.advance(2 * minute);
  w.addBug({ id: 810, productId: 3, feedbackBy: "alias-u20", openedAt: w.now() });
  const fresh = await w.tick();
  assert.equal(fresh.accepted, 1, JSON.stringify(fresh));
  assert.equal(w.posts.length, accepted + 1);
  assert.equal(w.posts.at(-1).touser, "wx-u20");
  assert.equal((await w.tick()).accepted, 0);
});
