import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../../dist/core/store.js";
import { changed } from "../../dist/core/trust.js";
import { openSelfServiceWecom } from "../../dist/wecom/index.js";
import { blockingNoticeGaps } from "../../dist/wecom/notice-gaps.js";

const minute = 60_000;
const day = 24 * 60 * minute;
const nativeOrigin = "https://zentao.example.invalid";
const callbackUrl = "https://core.example.invalid/wecom/callback";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "ozt-wecom-gaps-"));
  const path = join(dir, "core.sqlite");
  let store = new Store(path);
  let now = Date.UTC(2026, 11, 16, 2);
  const users = new Map();
  const rows = new Map();
  const nativeProducts = new Map();
  const codes = new Map();
  const posts = [];
  const config = {
    mode: "production", nativeUrl: "https://projection.example.invalid", channel: "wecom", users: [], port: 7819,
    access: { origin: "https://core.example.invalid", accounts: "native-employees", revoked: [],
      reads: ["product", "task", "bug", "member"], readOnly: true, ttlSeconds: 3600 },
  };
  const settings = {
    version: 1, channel: "wecom", recipients: [],
    app: { corpId: "ww-fixture", agentId: 100001, workbenchUrl: "https://core.example.invalid/" },
    schedule: { defaults: { quiet: null, alertSoon: true } },
    limits: { messageTtlMs: day, linkTtlMs: day, maxAttempts: 2, retryBaseMs: minute, quota: { max: 10, windowMs: day } },
  };
  const fixture = {
    config, settings, posts, codes,
    gaps: () => [],
    readCount: 0,
    now: () => now,
    advance(ms) { now += ms; },
    resetReads() { fixture.readCount = 0; },
    get store() { return store; },
    user(account, products) {
      const user = {
        account, purpose: "personal", tokenHash: "personal-session-" + account,
        nativeToken: "interactive-native-token-" + account, expiresAt: now + day, epoch: 1, publicKey: "",
        grants: products.map(productId => ({ productId, reads: config.access.reads, actions: [] })),
      };
      if (!settings.recipients.some(r => r.account === account)) {
        settings.recipients.push({
          account, externalId: "wx-" + account, productIds: products,
          events: ["task_assigned", "task_due", "task_overdue", "task_today", "task_digest", "task_rescheduled"],
        });
      }
      users.set(account, user);
      nativeProducts.set(account, products);
      rows.set(account, []);
      return user;
    },
    snapshot(account, gaps = []) {
      const products = nativeProducts.get(account);
      return { account, revision: "fixture-policy", visibility: "fixture-policy",
        rows: structuredClone(rows.get(account)), nativeProducts: [...products], gaps, unavailable: [] };
    },
    task(viewer, id, productId, deadline = "2026-12-21") {
      const task = { kind: "task", id, productId, title: "任务 " + id, status: "wait", assignedTo: viewer,
        openedBy: viewer, revision: "task-v1", allowed: [], gaps: [], executionId: productId + 100,
        storyId: null, parentId: null, type: "devel", estimate: 1, deadline, assignmentId: id,
        assignmentAt: now, deadlineEvents: [] };
      rows.get(viewer).push(task);
      return task;
    },
    async bind(user, id = "wx-" + user.account) {
      const { authorizationUrl } = fixture.service.beginBinding(user, fixture.snapshot(user.account), {});
      const state = new URL(authorizationUrl).searchParams.get("state");
      const code = "proof-" + state;
      codes.set(code, { errcode: 0, userid: id });
      return fixture.service.completeBinding(user, fixture.snapshot(user.account), { state, code });
    },
    subscribe(user, productIds, events) {
      return fixture.service.subscribe(user, fixture.snapshot(user.account), { productIds, events });
    },
  };
  function open() {
    const opened = openSelfServiceWecom({
      store, config: () => config, settings: () => settings, now: () => now, nativeOrigin, callbackUrl,
      assertCurrent: user => { if (users.get(user.account) !== user) changed(); },
      projection: {
        read: async (account, purpose) => {
          assert.equal(purpose, "recipient");
          fixture.readCount++;
          return fixture.snapshot(account, fixture.gaps(account, fixture.readCount));
        },
        check: async (account, purpose) => {
          assert.equal(purpose, "recipient");
          return { account, revision: "fixture-policy", visibility: "fixture-policy" };
        },
      },
      secret: () => "only-fixture-app-secret",
      request: async (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, "https://qyapi.weixin.qq.com");
        assert.equal(init.redirect, "error");
        if (url.pathname === "/cgi-bin/gettoken") {
          return Response.json({ errcode: 0, access_token: "fixture-app-token", expires_in: 7200 });
        }
        if (url.pathname === "/cgi-bin/auth/getuserinfo") {
          const code = url.searchParams.get("code");
          const reply = codes.get(code);
          codes.delete(code);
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

test("通知缺口按事件所需数据判断，未知与全局缺口默认阻断", () => {
  for (const event of ["task_assigned", "task_due", "task_today", "task_overdue",
    "task_rescheduled", "task_digest", "manager_rescheduled"]) {
    assert.deepEqual(blockingNoticeGaps([event], ["STORY_TYPE_RESTRICTED"]), []);
  }
  assert.deepEqual(blockingNoticeGaps(["bug_accepted", "bug_release_check"], ["STORY_TYPE_RESTRICTED"]), []);
  assert.deepEqual(blockingNoticeGaps(["design_handoff"], ["STORY_TYPE_RESTRICTED"]), ["STORY_TYPE_RESTRICTED"]);
  assert.deepEqual(blockingNoticeGaps(["task_assigned", "design_handoff"], ["STORY_TYPE_RESTRICTED"]), ["STORY_TYPE_RESTRICTED"]);
  assert.deepEqual(
    blockingNoticeGaps(["task_assigned"], ["STORY_TYPE_RESTRICTED", "FUTURE_UNKNOWN_GAP", "TASK_PROGRESS_PARTIAL"]),
    ["FUTURE_UNKNOWN_GAP"],
  );
  assert.deepEqual(blockingNoticeGaps(["unknown_event"], ["STORY_TYPE_RESTRICTED"]), ["STORY_TYPE_RESTRICTED"]);
});

test("仅 STORY_TYPE_RESTRICTED 时任务通知仍能发现并投递", async t => {
  const w = fixture(t);
  const alice = w.user("alice", [1]);
  await w.bind(alice);
  const gaps = ["STORY_TYPE_RESTRICTED", "TASK_PRODUCT_UNVERIFIED", "TASK_PROGRESS_PARTIAL"];
  const events = ["task_assigned", "task_today", "task_due", "task_overdue", "task_digest", "task_rescheduled"];
  assert.deepEqual(blockingNoticeGaps(events, gaps), []);
  assert.equal(blockingNoticeGaps(["manager_rescheduled"], gaps).length, 2);
  const snapshot = w.snapshot("alice", gaps);
  assert.throws(() => w.service.subscribe(alice, snapshot, { productIds: [2], events: ["task_assigned"] }));
  w.service.subscribe(alice, snapshot, { productIds: [1], events: ["task_assigned"] });
  w.task("alice", 11, 1);
  w.gaps = () => gaps;
  const baseline = await w.channel.tick();
  assert.equal(baseline.generated, 0);
  assert.equal(baseline.ok, true, JSON.stringify(baseline));
  assert.ok(!baseline.gaps.includes("SNAPSHOT_PARTIAL"));

  w.advance(minute);
  w.task("alice", 12, 1);
  const result = await w.channel.tick();
  assert.equal(result.generated, 1, JSON.stringify(result));
  assert.equal(result.accepted, 1, JSON.stringify(result));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(w.posts.length, 1);
  assert.equal(w.posts[0].touser, "wx-alice");
  assert.match(w.posts[0].markdown.content, /taskID=12/);
});

test("未知、全局和任务缺口仍阻止任务通知发现与投递", async t => {
  for (const gaps of [
    ["STORY_TYPE_RESTRICTED", "FUTURE_UNKNOWN_GAP"],
    ["EXECUTION_SCOPE_INCOMPLETE"],
    ["STORY_TYPE_RESTRICTED", "TASK_DEADLINE_HISTORY_INCOMPLETE"],
  ]) {
    const w = fixture(t);
    const alice = w.user("alice", [1]);
    await w.bind(alice);
    w.subscribe(alice, [1], ["task_assigned"]);
    w.task("alice", 21, 1);
    w.gaps = () => gaps;
    await w.channel.tick();
    w.advance(minute);
    w.task("alice", 22, 1);
    const result = await w.channel.tick();
    assert.equal(result.generated, 0, JSON.stringify({ gaps, result }));
    assert.equal(result.sent, 0, JSON.stringify({ gaps, result }));
    assert.equal(result.ok, false, JSON.stringify({ gaps, result }));
    assert.ok(result.gaps.includes("SNAPSHOT_PARTIAL"), JSON.stringify({ gaps, result }));
    assert.equal(w.posts.length, 0);
  }
});

test("入队后在投递阶段出现的任务不相关缺口不拦截已排队任务", async t => {
  const w = fixture(t);
  const alice = w.user("alice", [1]);
  await w.bind(alice);
  w.subscribe(alice, [1], ["task_assigned"]);
  w.task("alice", 31, 1);
  await w.channel.tick();
  w.advance(minute);
  w.task("alice", 32, 1);
  w.resetReads();
  w.gaps = (_account, read) => read === 1 ? [] : ["STORY_TYPE_RESTRICTED"];
  const result = await w.channel.tick();
  assert.equal(result.generated, 1, JSON.stringify(result));
  assert.equal(result.accepted, 1, JSON.stringify(result));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(w.posts.length, 1);
});

test("投递阶段遇到未知缺口严格停发并保留待重试消息", async t => {
  const w = fixture(t);
  const alice = w.user("alice", [1]);
  await w.bind(alice);
  w.subscribe(alice, [1], ["task_assigned"]);
  w.task("alice", 41, 1);
  await w.channel.tick();
  w.advance(minute);
  w.task("alice", 42, 1);
  w.resetReads();
  w.gaps = (_account, read) => read === 1 ? [] : ["FUTURE_UNKNOWN_GAP"];
  const blocked = await w.channel.tick();
  assert.equal(blocked.generated, 1, JSON.stringify(blocked));
  assert.equal(blocked.sent, 0, JSON.stringify(blocked));
  assert.equal(blocked.accepted, 0, JSON.stringify(blocked));
  assert.ok(blocked.gaps.includes("SNAPSHOT_PARTIAL"), JSON.stringify(blocked));
  assert.equal(w.posts.length, 0);

  w.advance(minute);
  w.gaps = () => [];
  w.resetReads();
  const recovered = await w.channel.tick();
  assert.equal(recovered.accepted, 1, JSON.stringify(recovered));
  assert.equal(w.posts.length, 1);
});
