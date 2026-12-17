import assert from "node:assert/strict";
import test from "node:test";
import { WecomAppTransport } from "../../dist/wecom/app-transport.js";

const NOW = 1_000_000;
const REF = "AbCdEfGhIjKlMnOpQrStUvWx12345678";

function makeOptions(overrides = {}) {
  return {
    agentId: 1000002,
    workbenchUrl: "https://oa.example.test/zentao/",
    allowlist: [
      { account: "alice", recipient: "zhangsan" },
      { account: "bob", recipient: "lisi" },
    ],
    ...overrides,
  };
}

function makeMessage(overrides = {}) {
  return {
    messageId: "notify-1",
    recipient: "zhangsan",
    account: "alice",
    event: "task_due",
    target: { kind: "task", id: 42 },
    title: 'SECRET-TITLE-<a href="https://evil.test">click</a>',
    body: "SECRET-BODY-真实任务正文",
    ref: REF,
    expiresAt: NOW + 60_000,
    ...overrides,
  };
}

function makeTransport({ options, post, now } = {}) {
  const calls = [];
  const transport = new WecomAppTransport(
    options ?? makeOptions(),
    post ??
      (async (body, signal) => {
        calls.push({ body, signal });
        return { errcode: 0, errmsg: "ok", msgid: "MSGID-SECRET-1" };
      }),
    now ?? (() => NOW),
  );
  return { transport, calls };
}

test("构造函数拒绝无效参数且无默认 post", () => {
  const post = async () => ({ errcode: 0, msgid: "x" });
  assert.throws(() => new WecomAppTransport(makeOptions(), undefined), TypeError);
  assert.throws(() => new WecomAppTransport(makeOptions(), null), TypeError);
  assert.throws(() => new WecomAppTransport(makeOptions(), "post"), TypeError);
  assert.throws(() => new WecomAppTransport(makeOptions(), post, null), TypeError);

  for (const agentId of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => new WecomAppTransport(makeOptions({ agentId }), post, () => NOW),
      TypeError,
    );
  }
});

test("构造函数只接受无 userinfo/查询/hash 的 HTTPS 固定工作台地址", () => {
  const post = async () => ({ errcode: 0, msgid: "x" });
  const badUrls = [
    "http://oa.example.test/zentao/",
    "https://user:pass@oa.example.test/zentao/",
    "https://oa.example.test/zentao/?a=1",
    "https://oa.example.test/zentao/?",
    "https://oa.example.test/zentao/#frag",
    "https://@oa.example.test/zentao/",
    " https://oa.example.test/zentao/",
    "https://oa.example.test/\nzentao/",
    "not-a-url",
    "",
  ];
  for (const workbenchUrl of badUrls) {
    assert.throws(
      () => new WecomAppTransport(makeOptions({ workbenchUrl }), post, () => NOW),
      TypeError,
      workbenchUrl,
    );
  }
  assert.doesNotThrow(
    () =>
      new WecomAppTransport(
        makeOptions({ workbenchUrl: "https://oa.example.test:8443/zentao" }),
        post,
        () => NOW,
      ),
  );
});

test("构造函数严格校验 1:1 白名单并冻结映射", async () => {
  const post = async () => ({ errcode: 0, msgid: "x" });
  const badAllowlists = [
    [{ account: "alice", recipient: "zhangsan" }, { account: "alice", recipient: "lisi" }],
    [{ account: "alice", recipient: "zhangsan" }, { account: "bob", recipient: "zhangsan" }],
    [{ account: "alice", recipient: "@all" }],
    [{ account: "alice", recipient: "x@all" }],
    [{ account: "alice", recipient: "x@ALL" }],
    [{ account: "alice", recipient: "a,b" }],
    [{ account: "alice", recipient: "a|b" }],
    [{ account: "alice", recipient: "a;b" }],
    [{ account: "alice", recipient: "a b" }],
    [{ account: "", recipient: "zhangsan" }],
    [{ account: "bad account", recipient: "zhangsan" }],
    [{ account: "alice", recipient: "" }],
    [null],
  ];
  for (const allowlist of badAllowlists) {
    assert.throws(
      () => new WecomAppTransport(makeOptions({ allowlist }), post, () => NOW),
      undefined,
      JSON.stringify(allowlist),
    );
  }

  const allowlist = [{ account: "alice", recipient: "zhangsan" }];
  const sent = [];
  const transport = new WecomAppTransport(makeOptions({ allowlist }), async (body) => {
    sent.push(body);
    return { errcode: 0, msgid: "m" };
  }, () => NOW);
  allowlist[0].recipient = "mallory";
  allowlist.push({ account: "bob", recipient: "lisi" });

  const ok = await transport.send(makeMessage());
  assert.equal(ok.status, "accepted");
  assert.equal(sent[0].touser, "zhangsan");
  assert.equal(
    (await transport.send(makeMessage({ recipient: "mallory" }))).status,
    "failed",
  );
  assert.equal(
    (await transport.send(makeMessage({ account: "bob", recipient: "lisi" }))).status,
    "failed",
  );
});

test("成功发送构造官方 textcard 结构并只回传哈希回执号", async () => {
  let seen = null;
  const transport = new WecomAppTransport(
    makeOptions(),
    async (body, signal) => {
      seen = { body, signal };
      return { errcode: 0, errmsg: "ok-SECRET-ERRMSG", msgid: "MSGID-SECRET-1" };
    },
    () => NOW,
  );
  const message = makeMessage({
    url: "https://evil.test/phish",
    touser: "attacker",
    workbenchUrl: "https://evil.test/",
  });
  const receipt = await transport.send(message);

  assert.deepEqual(receipt.status, "accepted");
  assert.deepEqual(Object.keys(receipt).sort(), ["receiptId", "status"]);
  assert.match(receipt.receiptId, /^wxapp-[0-9a-f]{64}$/);
  assert.ok(!receipt.receiptId.includes("MSGID-SECRET-1"));
  assert.ok(!JSON.stringify(receipt).includes("SECRET"));
  assert.ok(!JSON.stringify(receipt).includes("ERRMSG"));

  assert.ok(seen.signal instanceof AbortSignal);
  assert.equal(seen.signal.aborted, false);
  assert.deepEqual(seen.body, {
    touser: "zhangsan",
    msgtype: "textcard",
    agentid: 1000002,
    textcard: {
      title: "任务到期提醒",
      description: "您有任务即将到期，请重新登录工作台查看。",
      url: "https://oa.example.test/zentao/#ref=" + REF,
      btntxt: "重新登录",
    },
    enable_duplicate_check: 1,
    duplicate_check_interval: 1800,
  });
  assert.ok(Object.isFrozen(seen.body));
  assert.ok(Object.isFrozen(seen.body.textcard));
  const serialized = JSON.stringify(seen.body);
  assert.ok(!serialized.includes("SECRET"));
  assert.ok(!serialized.includes("evil.test"));
  assert.ok(!serialized.includes("attacker"));
});

test("事件类型使用固定纯文本文案并引导重新登录", async () => {
  const events = ["task_due", "task_rescheduled", "design_handoff", "bug_release_check"];
  const cards = [];
  for (const event of events) {
    let card = null;
    const transport = new WecomAppTransport(
      makeOptions(),
      async (body) => {
        card = body.textcard;
        return { errcode: 0, msgid: "m-" + event };
      },
      () => NOW,
    );
    const receipt = await transport.send(makeMessage({ event }));
    assert.equal(receipt.status, "accepted");
    cards.push(card);
    assert.match(card.title, /^[一-鿿]+$/);
    assert.match(card.description, /^[一-鿿，。]+$/);
    assert.ok(card.description.includes("重新登录"));
    assert.equal(card.btntxt, "重新登录");
    assert.ok(!/[<>]|https?:|href|src/i.test(card.title + card.description));
    assert.equal(card.url, "https://oa.example.test/zentao/#ref=" + REF);
  }
  assert.equal(new Set(cards.map((card) => card.title)).size, events.length);
});

test("共享卡片文案覆盖完整事件枚举且为纯中文固定文案", async () => {
  const events = [
    "task_due",
    "task_rescheduled",
    "design_handoff",
    "bug_release_check",
    "bug_accepted",
    "task_digest",
    "task_today",
    "task_overdue",
    "task_assigned",
    "manager_rescheduled",
  ];
  const cards = [];
  for (const event of events) {
    let card = null;
    const transport = new WecomAppTransport(
      makeOptions(),
      async (body) => {
        card = body.textcard;
        return { errcode: 0, msgid: "m-" + event };
      },
      () => NOW,
    );
    const receipt = await transport.send(makeMessage({ event }));
    assert.equal(receipt.status, "accepted", event);
    cards.push(card);
    assert.match(card.title, /^[一-鿿]+$/);
    assert.match(card.description, /^[一-鿿，。]+$/);
    assert.ok(card.description.includes("重新登录"));
    assert.equal(card.btntxt, "重新登录");
    assert.ok(!/[<>]|https?:|href|src/i.test(card.title + card.description));
  }
  assert.equal(new Set(cards.map((card) => card.title)).size, events.length);
});

test("白名单账号映射、@all、分隔符与群发目标一律拒收且不调用 post", async () => {
  const cases = [
    { account: "unknown", recipient: "zhangsan" },
    { account: "alice", recipient: "lisi" },
    { account: "alice", recipient: "@all" },
    { account: "alice", recipient: "zhangsan,lisi" },
    { account: "alice", recipient: "zhangsan|lisi" },
    { account: "alice", recipient: "zhangsan;lisi" },
    { account: "alice", recipient: "zhangsan lisi" },
  ];
  for (const overrides of cases) {
    const { transport, calls } = makeTransport();
    const receipt = await transport.send(makeMessage(overrides));
    assert.equal(receipt.status, "failed");
    assert.equal(calls.length, 0, JSON.stringify(overrides));
  }
});

test("过期消息拒收且不调用 post，边界 now >= expiresAt 视为过期", async () => {
  const { transport, calls } = makeTransport({ now: () => NOW });
  const expired = await transport.send(makeMessage({ expiresAt: NOW }));
  assert.equal(expired.status, "failed");
  assert.equal(expired.code, "expired");
  assert.equal(calls.length, 0);

  const future = await transport.send(makeMessage({ expiresAt: NOW + 1 }));
  assert.equal(future.status, "accepted");
  assert.equal(calls.length, 1);

  for (const expiresAt of [Number.NaN, Number.POSITIVE_INFINITY, "1000000"]) {
    const { transport: t, calls: c } = makeTransport();
    const receipt = await t.send(makeMessage({ expiresAt }));
    assert.equal(receipt.status, "failed");
    assert.equal(c.length, 0);
  }
});

test("引用必须为 24-128 位 URL 安全不透明值，非法引用拒收", async () => {
  const good = ["a".repeat(24), "A".repeat(128), "abc-DEF_0123456789abcDEF_012345"];
  for (const ref of good) {
    let seenUrl = null;
    const transport = new WecomAppTransport(
      makeOptions(),
      async (body) => {
        seenUrl = body.textcard.url;
        return { errcode: 0, msgid: "m" };
      },
      () => NOW,
    );
    assert.equal((await transport.send(makeMessage({ ref }))).status, "accepted");
    assert.equal(seenUrl, "https://oa.example.test/zentao/#ref=" + ref);
  }

  const bad = [
    "a".repeat(23),
    "a".repeat(129),
    REF + "<script>",
    REF + "&x=1",
    REF + "#frag",
    REF + "?q=1",
    REF.replace("A", "/"),
    REF.replace("A", " "),
    "",
  ];
  for (const ref of bad) {
    const { transport, calls } = makeTransport();
    const receipt = await transport.send(makeMessage({ ref }));
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.code, "invalid_ref", ref);
    assert.equal(calls.length, 0);
  }
});

test("未知事件类型拒收且不调用 post", async () => {
  for (const event of ["unknown", "__proto__", "constructor", "toString"]) {
    const { transport, calls } = makeTransport();
    const receipt = await transport.send(makeMessage({ event }));
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.code, "invalid_event");
    assert.equal(calls.length, 0);
  }
});

test("errcode 非 0 明确 failed 且屏蔽原始 errmsg", async () => {
  let postCalls = 0;
  const { transport } = makeTransport({
    post: async () => {
      postCalls += 1;
      return {
        errcode: 90236,
        errmsg: "SECRET-RAW-ERRMSG invalid url",
        msgid: "MSGID-1",
      };
    },
  });
  const receipt = await transport.send(makeMessage());
  assert.deepEqual(receipt, { status: "failed", code: "api_error_90236" });
  assert.equal(postCalls, 1);
  assert.ok(!JSON.stringify(receipt).includes("SECRET"));
  assert.ok(!JSON.stringify(receipt).includes("MSGID-1"));
});

test("errcode 为 0 但带任一 invalid 用户字段时明确 failed", async () => {
  for (const key of ["invaliduser", "invalidparty", "invalidtag", "unlicenseduser"]) {
    const { transport } = makeTransport({
      post: async () => ({
        errcode: 0,
        errmsg: "ok",
        msgid: "MSGID-1",
        [key]: "bad-target",
      }),
    });
    const receipt = await transport.send(makeMessage());
    assert.deepEqual(receipt, { status: "failed", code: "invalid_recipient" }, key);
  }
});

test("errcode 为 0 且无 invalid 字段但 msgid 缺失或为空判 unknown", async () => {
  const badReplies = [
    { errcode: 0, errmsg: "ok" },
    { errcode: 0, errmsg: "ok", msgid: "" },
    { errcode: 0, errmsg: "ok", msgid: "   " },
    { errcode: 0, errmsg: "ok", msgid: 123 },
    { errcode: 0, errmsg: "ok", msgid: null },
  ];
  for (const reply of badReplies) {
    let count = 0;
    const { transport } = makeTransport({
      post: async () => {
        count += 1;
        return reply;
      },
    });
    const receipt = await transport.send(makeMessage());
    assert.deepEqual(receipt, { status: "unknown", code: "bad_receipt" }, JSON.stringify(reply));
    assert.equal(count, 1);
  }
});

test("成功回执要求 errcode 严格为数字 0 且坏回执为 unknown", async () => {
  const replies = [
    null,
    undefined,
    "ok",
    0,
    [],
    {},
    { msgid: "MSGID-1" },
    { errcode: "0", msgid: "MSGID-1" },
    { errcode: null, msgid: "MSGID-1" },
    { errcode: Number.NaN, msgid: "MSGID-1" },
    { errcode: 0.5, msgid: "MSGID-1" },
  ];
  for (const reply of replies) {
    const { transport } = makeTransport({
      post: async () => reply,
    });
    const receipt = await transport.send(makeMessage());
    assert.deepEqual(
      receipt,
      { status: "unknown", code: "bad_receipt" },
      JSON.stringify(reply),
    );
  }

  const { transport } = makeTransport({
    post: async () => ({
      errcode: 0,
      errmsg: "ok",
      msgid: "MSGID-1",
      invaliduser: "",
      invalidparty: "",
      invalidtag: "",
      unlicenseduser: "",
    }),
  });
  const receipt = await transport.send(makeMessage());
  assert.equal(receipt.status, "accepted");
});

test("post 同步抛错或 Promise 拒绝均为 unknown 且不暴露异常信息、不重发", async () => {
  let syncCalls = 0;
  const syncTransport = new WecomAppTransport(
    makeOptions(),
    () => {
      syncCalls += 1;
      throw new Error("SECRET-SYNC-EXCEPTION");
    },
    () => NOW,
  );
  const syncReceipt = await syncTransport.send(makeMessage());
  assert.deepEqual(syncReceipt, { status: "unknown", code: "post_error" });
  assert.equal(syncCalls, 1);
  assert.ok(!JSON.stringify(syncReceipt).includes("SECRET"));

  let asyncCalls = 0;
  const asyncTransport = new WecomAppTransport(
    makeOptions(),
    async () => {
      asyncCalls += 1;
      throw new Error("SECRET-ASYNC-EXCEPTION");
    },
    () => NOW,
  );
  const asyncReceipt = await asyncTransport.send(makeMessage());
  assert.deepEqual(asyncReceipt, { status: "unknown", code: "post_error" });
  assert.equal(asyncCalls, 1);
  assert.ok(!JSON.stringify(asyncReceipt).includes("SECRET"));
});

test("超时中止 AbortSignal、返回 unknown、忽略迟到回执且只调用一次 post", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let signalSeen = null;
  let resolveLate = null;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const transport = new WecomAppTransport(
    makeOptions(),
    (_body, signal) => {
      calls += 1;
      signalSeen = signal;
      startedResolve();
      return new Promise((resolve) => {
        resolveLate = resolve;
      });
    },
    () => NOW,
  );

  const pending = transport.send(makeMessage());
  await started;
  assert.equal(signalSeen.aborted, false);
  t.mock.timers.tick(9_999);
  await Promise.resolve();
  assert.equal(signalSeen.aborted, false);
  t.mock.timers.tick(1);
  const receipt = await pending;
  assert.deepEqual(receipt, { status: "unknown", code: "timeout" });
  assert.equal(signalSeen.aborted, true);
  assert.equal(calls, 1);

  resolveLate({ errcode: 0, errmsg: "late", msgid: "LATE-MSGID" });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.deepEqual(receipt, { status: "unknown", code: "timeout" });
});

test("一次 send 只投递一次，不同事件/收件人不会影响后续调用", async () => {
  const payloads = [];
  const transport = new WecomAppTransport(
    makeOptions(),
    async (body) => {
      payloads.push(body);
      assert.throws(() => {
        body.touser = "attacker";
      }, TypeError);
      assert.throws(() => {
        body.textcard.url = "https://evil.test/";
      }, TypeError);
      return { errcode: 0, msgid: "MSG-" + payloads.length };
    },
    () => NOW,
  );
  const first = await transport.send(makeMessage());
  const second = await transport.send(
    makeMessage({ account: "bob", recipient: "lisi", event: "bug_release_check" }),
  );
  assert.equal(first.status, "accepted");
  assert.equal(second.status, "accepted");
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].touser, "zhangsan");
  assert.equal(payloads[1].touser, "lisi");
  assert.equal(payloads[0].textcard.url, "https://oa.example.test/zentao/#ref=" + REF);
  assert.equal(payloads[1].textcard.url, "https://oa.example.test/zentao/#ref=" + REF);
  assert.notEqual(first.receiptId, second.receiptId);

  let failedCalls = 0;
  const failing = new WecomAppTransport(
    makeOptions(),
    async () => {
      failedCalls += 1;
      return { errcode: 45009, errmsg: "quota" };
    },
    () => NOW,
  );
  assert.equal((await failing.send(makeMessage())).status, "failed");
  assert.equal(failedCalls, 1);
});

test("bug_accepted 卡片与最小反馈仅表述已受理，不宣称验收", async () => {
  for (const minimalOnly of [false, true]) {
    let card = null;
    let text = null;
    const transport = new WecomAppTransport(
      makeOptions(),
      async (body) => {
        card = body.textcard ?? null;
        text = body.markdown ?? null;
        return { errcode: 0, msgid: "m-bug-accepted" };
      },
      () => NOW,
    );
    const receipt = await transport.send(
      makeMessage({
        event: "bug_accepted",
        minimalOnly,
        target: { kind: "bug", id: 402 },
      }),
    );
    assert.equal(receipt.status, "accepted");
    if (minimalOnly) {
      assert.ok(text !== null);
      assert.match(text.content, /受理/);
      assert.ok(!text.content.includes("验收"), text.content);
    } else {
      assert.ok(card !== null);
      assert.equal(card.title, "缺陷已受理");
      assert.match(card.description, /受理/);
      assert.ok(!card.description.includes("验收"), card.description);
    }
  }
});
