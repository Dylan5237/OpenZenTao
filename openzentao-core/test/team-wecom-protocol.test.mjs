import test from "node:test";
import assert from "node:assert/strict";
import { settingsSchema } from "../dist/wecom/index.js";
import { makeTeamWorld, day, minute } from "./team-wecom-fixture.mjs";

test("静默待发跨夜重新授权，撤权只取消受影响成员，新增员工无需重启即可接入", async t => {
  const w = makeTeamWorld(t, { count: 3 });
  for (const recipient of w.settings.recipients) recipient.events = ["task_assigned"];
  w.settings.schedule.defaults.quiet = { from: "20:00", to: "08:30" };
  for (const recipient of w.settings.recipients) recipient.quiet = { from: "20:00", to: "08:30" };
  await w.tick();
  assert.equal(w.posts.length, 0);

  // 20:30 UTC+8: messages are generated but held during the quiet window.
  w.setNow(Date.UTC(2026, 11, 16, 12, 30));
  w.addTask({ id: 3001, account: "u01", productId: 1, deadline: "2026-12-18", assignmentId: 3001, assignmentAt: w.now() });
  w.addTask({ id: 3002, account: "u02", productId: 1, deadline: "2026-12-18", assignmentId: 3002, assignmentAt: w.now() });
  const quiet = await w.tick();
  assert.equal(quiet.accepted, 0);
  assert.equal(w.posts.length, 0);
  assert.ok(w.messageStatus("u01").some(row => row.status === "pending"));

  // u02 departs during the quiet window; only u02's held message is canceled after the window.
  w.config.access.members = w.config.access.members.filter(member => member.account !== "u02");
  w.setNow(Date.UTC(2026, 11, 17, 0, 31));
  const resumed = await w.tick();
  assert.ok(resumed.accepted >= 1, JSON.stringify(resumed));
  assert.deepEqual(w.posts.map(post => post.touser), ["wx-u01"]);
  assert.equal(w.messageStatus("u02").find(row => row.object_id === 3002).status, "canceled");
  assert.equal((await w.tick()).accepted, 0);

  // Add u21 by configuration only: roster grants, mapping and service credential.
  w.config.access.members.push({
    account: "u21",
    grants: [{ productId: 1, reads: ["product", "execution", "member", "story", "task", "plan", "bug", "release", "build"], actions: [] }],
  });
  w.ticket.recipients.push({ account: "u21", session: "recipient-session-000021" });
  w.writeTicket();
  w.tokens.set("recipient-session-000021", "u21");
  w.personalByAccount.set("u21", {
    user: { ...w.personalByAccount.get("u01").user, account: "u21" },
  });
  w.settings.recipients.push({
    account: "u21", externalId: "wx-u21", events: ["task_assigned"], productIds: [1],
    feedback: { verifiedAliases: ["alias-u21"], validUntil: w.ticket.expiresAt },
    quiet: { from: "20:00", to: "08:30" },
  });
  w.advance(minute);
  await w.tick(); // establishes u21 baseline without backfilling history
  assert.ok(!w.posts.some(post => post.touser === "wx-u21"));
  w.addTask({ id: 3021, account: "u21", productId: 1, deadline: "2026-12-19", assignmentId: 3021, assignmentAt: w.now() });
  const added = await w.tick();
  assert.equal(added.accepted, 1, JSON.stringify(added));
  assert.equal(w.posts.at(-1).touser, "wx-u21");
  assert.match(w.posts.at(-1).markdown.content, /【新任务】/);
});

test("滚动限额与累计限额覆盖全部成员，未知回执不自动重发且重启保留占用", async t => {
  const w = makeTeamWorld(t, { count: 2 });
  for (const recipient of w.settings.recipients) recipient.events = ["task_assigned"];
  w.settings.limits.quota = { max: 1, lifetimeMax: 2, windowMs: 3600000 };
  await w.tick();
  assert.equal(w.posts.length, 0);

  w.advance(minute);
  w.addTask({ id: 4001, account: "u01", productId: 1, deadline: "2026-12-18", assignmentId: 4001, assignmentAt: w.now() });
  w.addTask({ id: 4002, account: "u02", productId: 1, deadline: "2026-12-18", assignmentId: 4002, assignmentAt: w.now() });
  w.setHook(() => { throw Error("fixture timeout"); });
  const first = await w.tick();
  assert.equal(first.sent, 1, JSON.stringify(first));
  assert.equal(w.posts.length, 1);
  assert.equal(w.wecom.status(), "stopped");
  assert.ok(first.gaps.includes("QUOTA_STOPPED"));
  const unknown = w.messages().find(row => row.status === "unknown");
  assert.ok(unknown, JSON.stringify(w.messages()));
  assert.equal(w.store.db.prepare("SELECT COUNT(*) n FROM wecom_quota").get().n, 1);
  assert.equal(w.store.db.prepare("SELECT COUNT(*) n FROM wecom_receipts WHERE status='unknown'").get().n, 1);

  // Same window/restart: no replay of the unknown receipt and no new send under the window cap.
  w.restart();
  w.setHook(() => Response.json({ errcode: 0, msgid: "fixture-msg-retry" }));
  const replay = await w.tick();
  assert.equal(replay.sent, 0);
  assert.equal(w.posts.length, 1);

  // Next rolling window: the remaining independent message can use the second lifetime slot.
  w.advance(61 * minute);
  const second = await w.tick();
  assert.equal(second.sent, 1, JSON.stringify(second));
  assert.equal(w.posts.length, 2);
  assert.equal(w.wecom.status(), "stopped");

  // A fresh event after restart cannot override the persisted lifetime quota.
  w.restart();
  w.advance(60 * minute);
  w.addTask({ id: 4003, account: "u01", productId: 1, deadline: "2026-12-19", assignmentId: 4003, assignmentAt: w.now() });
  const capped = await w.tick();
  assert.equal(capped.sent, 0);
  assert.ok(capped.gaps.includes("QUOTA_STOPPED"), JSON.stringify(capped));
});

test("团队正式模式经核准的产品/构建/发布证据发送第十类发布核对，无核准时停发", async t => {
  const w = makeTeamWorld(t, { count: 2 });
  for (const recipient of w.settings.recipients) recipient.events = ["bug_release_check"];
  // D1 remains blocked without an explicit approved release tuple.
  assert.equal(settingsSchema.safeParse(structuredClone(w.settings)).success, false);
  w.settings.approvedReleases = [{ productId: 1, buildId: 501, releaseId: 601 }];
  assert.equal(settingsSchema.safeParse(structuredClone(w.settings)).success, true);
  await w.tick();

  w.advance(minute);
  w.rows.push(
    { kind: "build", id: 501, productId: 1, projectId: 101, title: "候选构建", status: "normal",
      bugIds: [900], gaps: [], allowed: [], revision: "1", projectVisible: true },
    { kind: "release", id: 601, productId: 1, projectId: 101, title: "正式发布", status: "normal",
      buildIds: [501], bugIds: [900], date: "2026-12-10", gaps: [], allowed: [], revision: "1", projectVisible: true },
  );
  const bug = w.addBug({ id: 900, productId: 1, feedbackBy: "alias-u01", openedAt: w.now(), title: "内部缺陷原文" });
  Object.assign(bug, { status: "resolved", resolution: "fixed", resolvedBuildId: 501 });
  const sent = await w.tick();
  assert.equal(sent.accepted, 1, JSON.stringify(sent));
  assert.equal(w.posts.length, 1);
  const content = w.posts[0].markdown.content;
  assert.match(content, /【Bug 已发布】协作演示 · 请协助验收/);
  assert.match(content, /https:\/\/zentao\.example\.invalid\/index\.php\?m=bug&f=view&bugID=900/);
  assert.match(content, /正式发布/);
  assert.doesNotMatch(content, /内部缺陷原文|alias-u/);
  assert.equal(w.store.db.prepare("SELECT event_kind,status FROM wecom_messages").get().event_kind, "bug_release_check");

  // Retracting the approved tuple prevents any further release-check delivery.
  w.settings.approvedReleases = [];
  w.advance(minute);
  const rejected = settingsSchema.safeParse(structuredClone(w.settings));
  assert.equal(rejected.success, false);
});

test("多人反馈别名冲突时不猜测归属，恢复唯一核准后只补发一次", async t => {
  const w = makeTeamWorld(t, { count: 2 });
  for (const recipient of w.settings.recipients) recipient.events = ["bug_accepted"];
  await w.tick();
  w.advance(minute);
  w.settings.recipients[1].feedback.verifiedAliases.push("alias-u01");
  const conflictBug = w.addBug({ id: 910, productId: 1, feedbackBy: "alias-u01", openedAt: w.now() });
  const conflict = await w.tick();
  assert.equal(conflict.accepted, 0);
  assert.ok(conflict.gaps.includes("FEEDBACK_CONFLICT"), JSON.stringify(conflict));
  assert.equal(w.posts.length, 0);
  w.settings.recipients[1].feedback.verifiedAliases.pop();
  w.advance(minute);
  const resolved = await w.tick();
  assert.equal(resolved.accepted, 1, JSON.stringify(resolved));
  assert.equal(w.posts.length, 1);
  assert.equal(w.posts[0].touser, "wx-u01");
  assert.equal((await w.tick()).accepted, 0);
  assert.ok(conflictBug.openedAt <= w.now());
});

test("采集暂时缺口保留待发，恢复后按原事件和原接收人投递一次", async t => {
  const w = makeTeamWorld(t, { count: 2 });
  for (const recipient of w.settings.recipients) recipient.events = ["task_assigned"];
  await w.tick();
  w.setNow(Date.UTC(2026, 11, 16, 12, 30));
  w.addTask({ id: 5001, account: "u01", productId: 1, deadline: "2026-12-18", assignmentId: 5001, assignmentAt: w.now() });
  await w.tick();
  assert.equal(w.posts.length, 0);
  assert.equal(w.messageStatus("u01").find(row => row.object_id === 5001).status, "pending");

  w.setNow(Date.UTC(2026, 11, 17, 0, 31));
  const originalRead = w.gateway.read.bind(w.gateway);
  w.gateway.read = async principal => {
    if (principal.purpose === "collector") throw Error("fixture collector outage");
    return originalRead(principal);
  };
  const unavailable = await w.tick();
  assert.equal(unavailable.accepted, 0);
  assert.ok(unavailable.gaps.includes("SNAPSHOT_PARTIAL"), JSON.stringify(unavailable));
  assert.equal(w.messageStatus("u01").find(row => row.object_id === 5001).status, "pending");

  w.gateway.read = originalRead;
  const recovered = await w.tick();
  assert.equal(recovered.accepted, 1, JSON.stringify(recovered));
  assert.equal(w.posts.length, 1);
  assert.equal(w.posts[0].touser, "wx-u01");
  assert.equal((await w.tick()).accepted, 0);
});

test("投递中中断的团队消息按结果未知恢复，不自动重发，也不影响后续新事件", async t => {
  const w = makeTeamWorld(t, { count: 1 });
  for (const recipient of w.settings.recipients) recipient.events = ["task_assigned"];
  await w.tick();
  w.setNow(Date.UTC(2026, 11, 16, 12, 30));
  w.addTask({ id: 6001, account: "u01", productId: 1, deadline: "2026-12-18", assignmentId: 6001, assignmentAt: w.now() });
  await w.tick();
  assert.equal(w.posts.length, 0);
  const pending = w.store.db.prepare("SELECT id FROM wecom_messages WHERE status='pending'").get();
  w.store.db.prepare("UPDATE wecom_messages SET claim_id='crashed-holder', claimed_at=?, claim_stage='sending' WHERE id=?")
    .run(w.now(), pending.id);
  w.restart();
  const interrupted = w.store.db.prepare("SELECT status, receipt_code FROM wecom_messages WHERE id=?").get(pending.id);
  assert.deepEqual([interrupted.status, interrupted.receipt_code], ["unknown", "RECOVERED_UNKNOWN"]);
  assert.equal(w.store.db.prepare("SELECT COUNT(*) n FROM wecom_quota").get().n, 1);
  w.setNow(Date.UTC(2026, 11, 17, 0, 31));
  assert.equal((await w.tick()).accepted, 0);
  assert.equal(w.posts.length, 0);
  w.addTask({ id: 6002, account: "u01", productId: 1, deadline: "2026-12-19", assignmentId: 6002, assignmentAt: w.now() });
  const next = await w.tick();
  assert.equal(next.accepted, 1, JSON.stringify(next));
  assert.equal(w.posts.length, 1);
  assert.match(w.posts[0].markdown.content, /taskID=6002/);
});

test("团队正式配置可在本地协议替身下执行 notify-check 预览", async t => {
  const w = makeTeamWorld(t, { count: 5 });
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { manageNotifications } = await import("../dist/wecom/admin.js");
  const { digestOf } = await import("./team-wecom-fixture.mjs");
  writeFileSync(join(w.dir, "server.json"), JSON.stringify(w.config));
  writeFileSync(join(w.dir, "wecom.json"), JSON.stringify(w.settings));
  const identity = { account: "collector", revision: digestOf(["collector", 5]), visibility: digestOf(w.rows) };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = new URL(url);
    if (target.origin !== w.config.nativeUrl) throw new Error("unexpected native origin");
    if (target.pathname !== "/api.php/v2/my/oztcore") throw new Error("unexpected native path");
    assert.equal(init.headers.Token, w.ticket.collector.session);
    if (target.searchParams.get("part") === "check") return Response.json(identity);
    return Response.json({ ...identity, nativeProducts: [1, 2, 3], rows: structuredClone(w.rows), gaps: [], unavailable: [] });
  });
  const result = await manageNotifications(w.dir, "notify-check");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.recipientCount, 5);
  assert.equal(result.preview.recipients.length, 5);
  assert.deepEqual(result.issues, []);

  const candidate = structuredClone(w.settings);
  candidate.limits.quota.max = 150;
  const candidatePath = join(w.dir, "candidate.json");
  writeFileSync(candidatePath, JSON.stringify(candidate));
  const applied = await manageNotifications(w.dir, "notify-apply", candidatePath);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  const saved = JSON.parse((await import("node:fs")).readFileSync(join(w.dir, "wecom.json"), "utf8"));
  assert.equal(saved.limits.quota.max, 150);
});
