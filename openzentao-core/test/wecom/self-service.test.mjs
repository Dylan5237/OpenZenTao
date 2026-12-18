import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../../dist/core/store.js";
import { BztError, expired, unavailable } from "../../dist/core/errors.js";
import { changed } from "../../dist/core/trust.js";
import { openSelfServiceWecom } from "../../dist/wecom/index.js";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const nativeOrigin = "https://zentao.example.invalid";
const callbackUrl = "https://core.example.invalid/wecom/callback";
const assigned = ["task_assigned"];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "ozt-wecom-self-service-"));
  const path = join(dir, "core.sqlite");
  let store = new Store(path);
  let now = Date.UTC(2026, 11, 16, 2);
  const users = new Map();
  const rows = new Map();
  const nativeProducts = new Map();
  const notificationAccess = new Set();
  const calls = [];
  const posts = [];
  const codes = new Map();
  const config = {
    mode: "production", nativeUrl: "https://projection.example.invalid", channel: "wecom", users: [], port: 7819,
    access: { origin: "https://core.example.invalid", accounts: "native-employees", revoked: [],
      reads: ["product", "task", "bug", "member"], readOnly: true, ttlSeconds: 3600 },
  };
  const settings = {
    version: 1, channel: "wecom", recipients: [],
    app: { corpId: "ww-fixture", agentId: 100001, workbenchUrl: "https://core.example.invalid/" },
    schedule: { defaults: { quiet: { from: "20:00", to: "08:30" } } },
    limits: { messageTtlMs: day, linkTtlMs: day, maxAttempts: 2, retryBaseMs: minute, quota: { max: 10, windowMs: day } },
  };
  const fixture = {
    calls, codes, config, posts, settings, get store() { return store; },
    now: () => now, advance(ms) { now += ms; }, time(ms) { now = ms; },
    user(account, products) {
      const user = {
        account, purpose: "personal", tokenHash: "personal-session-" + account,
        nativeToken: "interactive-native-token-" + account, expiresAt: now + day, epoch: 1, publicKey: "",
        grants: products.map(productId => ({ productId, reads: config.access.reads, actions: [] })),
      };
      if (!settings.recipients.some(r=>r.account===account))
        settings.recipients.push({account,externalId:"wx-"+account,productIds:products,events:["task_assigned","task_due","task_overdue","task_today","task_digest","task_rescheduled"]});
      users.set(account, user);
      nativeProducts.set(account, products);
      rows.set(account, []);
      return user;
    },
    snapshot(account) {
      const products = nativeProducts.get(account);
      return { account, revision: "fixture-policy", visibility: JSON.stringify([products, rows.get(account)]),
        rows: structuredClone(rows.get(account)), nativeProducts: [...products], gaps: [], unavailable: [] };
    },
    task(viewer, id, productId, assignedTo = viewer, deadline = "2026-12-21") {
      const task = { kind: "task", id, productId, title: "任务 " + id, status: "wait", assignedTo, openedBy: assignedTo,
        revision: "task-v1", allowed: [], gaps: [], executionId: productId + 100, storyId: null, parentId: null,
        type: "devel", estimate: 1, deadline, assignmentId: id, assignmentAt: now, deadlineEvents: [] };
      rows.get(viewer).push(task);
      return task;
    },
    feedback(viewer, id, productId) {
      rows.get(viewer).push({ kind: "bug", id, productId, title: "未核准原文", status: "active", assignedTo: null,
        openedBy: "reporter", revision: "bug-v1", allowed: [], gaps: [], storyId: null, taskId: null, severity: 2,
        resolution: null, resolvedBuildId: null, feedbackBy: "approved-alias", openedAt: now });
    },
    async bind(user, id) {
      const { authorizationUrl } = fixture.service.beginBinding(user, fixture.snapshot(user.account), {});
      const state = new URL(authorizationUrl).searchParams.get("state");
      const code = "proof-" + state;
      codes.set(code, { errcode: 0, userid: id });
      return fixture.service.completeBinding(user, fixture.snapshot(user.account), { state, code });
    },
    subscribe(user, productIds, events = assigned) {
      const result = fixture.service.subscribe(user, fixture.snapshot(user.account), { productIds, events });
      notificationAccess.add(user.account);
      return result;
    },
    signOut(account) { users.delete(account); },
    revokeProjection(account) { notificationAccess.delete(account); },
    restart() {
      store.close();
      store = new Store(path);
      open();
    },
  };
  function readProjection(account, purpose, part) {
    assert.equal(purpose, "recipient");
    calls.push([account, part]);
    if (!notificationAccess.has(account)) expired();
    fixture.projectionHook?.(account, part);
    return fixture.snapshot(account);
  }
  function open() {
    const opened = openSelfServiceWecom({
      store, config: () => config, settings: () => settings, now: () => now, nativeOrigin, callbackUrl,
      assertCurrent: user => { if (users.get(user.account) !== user) changed(); },
      projection: {
        read: async (account, purpose) => readProjection(account, purpose, "read"),
        check: async (account, purpose) => {
          const { revision, visibility } = readProjection(account, purpose, "check");
          return { account, revision, visibility };
        },
      },
      secret: () => "only-fixture-app-secret",
      request: async (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, "https://qyapi.weixin.qq.com");
        assert.equal(init.redirect, "error");
        if (url.pathname === "/cgi-bin/gettoken") {
          assert.equal(url.searchParams.get("corpid"), "ww-fixture");
          fixture.onToken?.();
          return Response.json({ errcode: 0, access_token: "fixture-app-token", expires_in: 7200 });
        }
        assert.equal(url.searchParams.get("access_token"), "fixture-app-token");
        if (url.pathname === "/cgi-bin/auth/getuserinfo") {
          const code = url.searchParams.get("code");
          const reply = codes.get(code);
          codes.delete(code);
          fixture.onCode?.();
          return Response.json(reply ?? { errcode: 40029 });
        }
        assert.equal(url.pathname, "/cgi-bin/message/send");
        posts.push(JSON.parse(init.body));
        return Response.json({ errcode: 0, msgid: "fixture-receipt-" + posts.length });
      },
    });
    Object.assign(fixture, opened);
    fixture.channel.recoverInterrupted();
  }
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  open();
  return fixture;
}

test("企微绑定要求本人会话、一次性扫码授权和唯一收件身份", async t => {
  const w = fixture(t);
  const alice = w.user("alice", [1]);
  const bob = w.user("bob", [2]);
  const aliceScope = w.snapshot("alice");
  const bobScope = w.snapshot("bob");
  w.settings.recipients = [...w.settings.recipients, { account: "carol", externalId: "wx-carol", productIds: [1], events: assigned }];

  assert.throws(() => w.subscribe(alice, [1]), { code: "WECOM_MEMBER_UNVERIFIED" });
  assert.throws(() => w.service.beginBinding(alice, bobScope, {}), { code: "AUTH_CHANGED" });
  assert.throws(() => w.service.beginBinding(alice, aliceScope, { externalId: "wx-carol" }), { code: "INVALID_INPUT" });
  await assert.rejects(w.bind(alice,"wx-unused"),{code:"WECOM_BINDING_CONFLICT"});
  const begin = w.service.beginBinding(alice, aliceScope, {});
  const url = new URL(begin.authorizationUrl);
  const state = url.searchParams.get("state");
  assert.equal(url.origin + url.pathname, "https://login.work.weixin.qq.com/wwlogin/sso/login");
  assert.equal(url.searchParams.get("login_type"), "CorpApp");
  assert.equal(url.searchParams.get("redirect_uri"), callbackUrl);
  const proof = { state, code: "alice-one-time-code" };
  w.codes.set(proof.code, { errcode: 0, userid: "wx-alice", user_ticket: "ignore-this-ticket" });
  await assert.rejects(w.service.completeBinding(bob, bobScope, proof), { code: "WECOM_STATE_INVALID" });
  assert.equal((await w.service.completeBinding(alice, aliceScope, proof)).bound, true);
  await assert.rejects(w.service.completeBinding(alice, aliceScope, proof), { code: "WECOM_STATE_INVALID" });
  await assert.rejects(w.bind(bob, "WX-ALICE"), { code: "WECOM_BINDING_CONFLICT" });
  await assert.rejects(w.bind(bob, "wx-carol"), { code: "WECOM_BINDING_CONFLICT" });
  const carol = w.user("carol", [1]);
  await assert.rejects(w.bind(carol, "wx-unmapped"), { code: "WECOM_BINDING_CONFLICT" });

  assert.throws(() => w.subscribe(alice, [2]), { code: "NOT_VISIBLE" });
  assert.throws(() => w.subscribe(alice, [1], ["bug_accepted"]), { code: "NOT_VISIBLE" });
  assert.throws(() => w.subscribe(alice, [1], ["manager_rescheduled"]), { code: "NOT_VISIBLE" });
  assert.equal((await w.channel.tick()).sent, 0);
  assert.deepEqual(w.calls, []);
  const persisted = JSON.stringify(w.store.db.prepare("SELECT * FROM wecom_employee_subscriptions").all());
  assert.match(persisted, /wx-alice/);
  assert.doesNotMatch(persisted, /interactive-native-token|personal-session|one-time-code|ignore-this-ticket|fixture-app-token/);
});

test("外部联系人、过期验证和验证期间退出均无法订阅", async t => {
  const w = fixture(t);
  const user = w.user("alice", [1]);
  const snapshot = w.snapshot("alice");
  const start = () => new URL(w.service.beginBinding(user, snapshot, {}).authorizationUrl).searchParams.get("state");
  const code = "external-contact-code";
  w.codes.set(code, { errcode: 0, openid: "external", external_userid: "customer" });
  await assert.rejects(w.service.completeBinding(user, snapshot, { state: start(), code }), { code: "WECOM_MEMBER_UNVERIFIED" });
  const stale = start();
  w.advance(5 * minute);
  await assert.rejects(w.service.completeBinding(user, snapshot, { state: stale, code }), { code: "WECOM_STATE_INVALID" });
  w.onCode = () => w.signOut("alice");
  await assert.rejects(w.bind(user, "wx-alice"), { code: "AUTH_CHANGED" });
  assert.equal(w.store.db.prepare("SELECT count(*) AS n FROM wecom_employee_subscriptions").get().n, 0);
  assert.equal(w.posts.length, 0);
});

test("后台从持久账本重开后按两名员工可见产品发现，发原生链接并去重", async t => {
  const w = fixture(t);
  const alice = w.user("alice", [1, 2]);
  const bob = w.user("bob", [2, 3]);
  await w.bind(alice, "wx-alice");
  await w.bind(bob, "wx-bob");
  w.subscribe(alice, [1], [...assigned, "task_rescheduled"]);
  w.subscribe(bob, [3]);
  const oldTask = w.task("alice", 11, 1);
  assert.equal((await w.channel.tick()).sent, 0, "首轮建立各人的发现基线");
  w.signOut("alice");
  w.signOut("bob");
  w.restart();
  w.advance(minute);
  w.task("alice", 12, 1);
  w.task("alice", 13, 2);
  w.task("alice", 14, 1, "bob");
  w.task("bob", 15, 3);
  oldTask.deadlineEvents.push({ actionId: 111, actor: "another", at: w.now(), from: oldTask.deadline, to: "2026-12-23", reason: "核对排期" });
  oldTask.deadline = "2026-12-23";
  const result = await w.channel.tick();
  assert.equal(result.accepted, 3, JSON.stringify(result));
  assert.deepEqual([...new Set(w.calls.map(([account]) => account))].sort(), ["alice", "bob"]);
  const forAlice = w.posts.filter(post => post.touser === "wx-alice").map(post => post.markdown.content).join("\n");
  const forBob = w.posts.filter(post => post.touser === "wx-bob").map(post => post.markdown.content).join("\n");
  assert.ok(forAlice.includes(nativeOrigin + "/index.php?m=task&f=view&taskID=12"));
  assert.ok(forAlice.includes(nativeOrigin + "/index.php?m=task&f=view&taskID=11"));
  assert.match(forAlice, /任务改期/);
  assert.doesNotMatch(forAlice, /taskID=1[345]\b|#ref=|token=/);
  assert.ok(forBob.includes(nativeOrigin + "/index.php?m=task&f=view&taskID=15"));
  assert.doesNotMatch(forBob, /taskID=1[1234]\b/);
  await Promise.all([w.channel.tick(), w.channel.tick()]);
  assert.equal(w.posts.length, 3);

  w.config.access.revoked.push("alice");
  w.advance(minute);
  w.task("alice", 16, 1);
  w.task("bob", 17, 3);
  const next = await w.channel.tick();
  assert.equal(next.accepted, 1);
  assert.equal(w.posts.at(-1).touser, "wx-bob");
});

test("每日多产品汇总逐条给出原生链接", async t => {
  const w = fixture(t);
  w.time(Date.UTC(2026, 11, 16, 0, 59));
  const user = w.user("alice", [1, 2]);
  await w.bind(user, "wx-alice");
  w.subscribe(user, [1, 2], ["task_digest"]);
  w.task("alice", 21, 1, "alice", "2026-12-16");
  w.task("alice", 22, 2, "alice", "2026-12-17");
  assert.equal((await w.channel.tick()).sent, 0);
  w.advance(minute);
  assert.equal((await w.channel.tick()).accepted, 1);
  const content = w.posts[0].markdown.content;
  assert.match(content, /任务日报/);
  for (const id of [21, 22]) assert.ok(content.includes(nativeOrigin + "/index.php?m=task&f=view&taskID=" + id));
});

test("有可信映射、产品和反馈授权的进件才发受理通知", async t => {
  const w = fixture(t);
  w.settings.feedbackProducts = [{ productId: 1, name: "示例产品" }];
  w.settings.recipients = [{
    account: "alice", externalId: "wx-alice", productIds: [1], events: ["bug_accepted"],
    feedback: { verifiedAliases: ["approved-alias"], validUntil: w.now() + day },
  }];
  const user = w.user("alice", [1, 2]);
  await w.bind(user, "wx-alice");
  w.subscribe(user, [1], ["bug_accepted"]);
  assert.equal((await w.channel.tick()).sent, 0);
  w.advance(minute);
  w.feedback("alice", 101, 1);
  w.feedback("alice", 102, 2);
  const result = await w.channel.tick();
  assert.equal(result.accepted, 1, JSON.stringify(result));
  const content = w.posts[0].markdown.content;
  assert.ok(content.includes(nativeOrigin + "/index.php?m=bug&f=view&bugID=101"));
  assert.doesNotMatch(content, /bugID=102|未核准原文|approved-alias/);
  w.settings.recipients = [];
  assert.equal(w.service.status(user, w.snapshot("alice"), {}).bound, false);
});

test("个人通道在静默期保留消息并继续使用应用限额", async t => {
  const w = fixture(t);
  w.time(Date.UTC(2026, 11, 16, 11, 59));
  w.settings.limits.quota.max = 1;
  const user = w.user("alice", [1]);
  await w.bind(user, "wx-alice");
  w.subscribe(user, [1]);
  await w.channel.tick();
  w.advance(2 * minute);
  w.task("alice", 25, 1);
  const quiet = await w.channel.tick();
  assert.equal(quiet.generated, 1);
  assert.equal(quiet.sent, 0);
  w.time(Date.UTC(2026, 11, 17, 0, 31));
  assert.equal((await w.channel.tick()).accepted, 1);
  w.advance(minute);
  w.task("alice", 26, 1);
  const limited = await w.channel.tick();
  assert.equal(limited.sent, 0);
  assert.equal(limited.status, "stopped");
});

test("停订无需原生读取，也会拦截取应用令牌期间尚未发出的消息", async t => {
  const w = fixture(t);
  const user = w.user("alice", [1]);
  await w.bind(user, "wx-alice");
  w.subscribe(user, [1]);
  await w.channel.tick();
  w.advance(3 * hour);
  w.task("alice", 31, 1);
  w.onToken = () => {
    assert.throws(() => w.service.stop(user, undefined, { account: "bob" }), { code: "INVALID_INPUT" });
    assert.deepEqual(w.service.stop(user, undefined, {}), { stopped: true });
    w.projectionHook = () => unavailable();
  };
  assert.equal((await w.channel.tick()).sent, 0);
  assert.equal(w.posts.length, 0);
  assert.equal(w.service.status(user, w.snapshot("alice"), {}).subscribed, false);
  assert.equal(w.store.db.prepare("SELECT count(*) AS n FROM wecom_quota").get().n, 0);
  w.signOut("alice");
  assert.throws(() => w.service.stop(user, undefined, {}), BztError);
});

test("原生独立授权撤销或紧急停发后不调用发件接口", async t => {
  const w = fixture(t);
  const user = w.user("alice", [1]);
  await w.bind(user, "wx-alice");
  w.subscribe(user, [1]);
  await w.channel.tick();
  w.advance(minute);
  w.task("alice", 41, 1);
  w.revokeProjection("alice");
  const result = await w.channel.tick();
  assert.equal(result.sent, 0);
  assert.ok(result.gaps.includes("RECIPIENT_UNAVAILABLE"));
  w.settings.channel = "disabled";
  assert.equal((await w.channel.tick()).status, "disabled");
  assert.equal(w.posts.length, 0);
});

test("personal task scope follows live access and explicit selection, independent of the legacy roster", async t => {
  const w = fixture(t);
  const alice = w.user("alice", [1, 2]);
  w.settings.recipients[0].productIds = [1];
  await w.bind(alice, "wx-alice");
  const status = () => w.service.status(alice, w.snapshot("alice"), {});
  assert.deepEqual(status().availableProductIds, [1, 2]);
  assert.deepEqual(status().productIds, []);
  assert.throws(() => w.subscribe(alice, [3]));
  w.subscribe(alice, [2]);
  assert.deepEqual(status().productIds, [2]);
  await w.channel.tick();
  w.advance(minute);
  w.task("alice", 11, 1);
  w.task("alice", 12, 2);
  assert.equal((await w.channel.tick()).accepted, 1);
  assert.match(w.posts[0].markdown.content, /taskID=12/);
  w.config.access.productIds = [1];
  assert.deepEqual(status().availableProductIds, [1]);
  assert.deepEqual(status().productIds, []);
  assert.throws(() => w.subscribe(alice, [2]));
});

test("personal due switch gates consent and resumes saved selection without replay", async t => {
  const w = fixture(t);
  const user = w.user("alice",[1]);
  await w.bind(user,"wx-alice");
  const status = () => w.service.status(user,w.snapshot("alice"),{});
  const policy = w.settings.schedule.defaults;
  assert.ok(!status().availableEvents.includes("task_due"));
  assert.throws(()=>w.subscribe(user,[1],["task_due"]));
  policy.alertSoon = true;
  assert.ok(status().availableEvents.includes("task_due"));
  w.subscribe(user,[1],["task_due"]);
  w.task("alice",51,1);
  assert.equal((await w.channel.tick()).sent,0);
  policy.alertSoon = false;
  assert.ok(!status().availableEvents.includes("task_due"));
  policy.alertSoon = true;
  assert.deepEqual(status().events,["task_due"]);
  w.advance(minute);
  w.task("alice",52,1);
  assert.equal((await w.channel.tick()).accepted,1);
  assert.match(w.posts[0].markdown.content,/taskID=52/);
  w.restart();
  assert.equal((await w.channel.tick()).sent,0);
});

test("product alert override controls visibility, consent and dispatch",async t=>{
 const w=fixture(t), user=w.user("alice",[1,2]);
 await w.bind(user,"wx-alice");
 w.settings.schedule.overrides=[{scope:{kind:"product",productId:2},policy:{alertSoon:true}}];
 const status=w.service.status(user,w.snapshot("alice"),{});
 assert.ok(status.availableEvents.includes("task_due"));
 assert.throws(()=>w.subscribe(user,[1],["task_due"]));
 w.subscribe(user,[2],["task_due"]);
 await w.channel.tick();
 w.advance(minute);
 w.task("alice",53,2);
 assert.equal((await w.channel.tick()).accepted,1);
});
