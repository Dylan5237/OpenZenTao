import assert from "node:assert/strict";
import test from "node:test";
import { createAppDriver } from "../../dist/wecom/driver.js";
import { WecomAppTransport } from "../../dist/wecom/app-transport.js";
import { SimulatedTransport } from "../../dist/wecom/transport.js";
import { BztError } from "../../dist/core/errors.js";

const NOW = 1_700_000_000_000;
const REF = "AbCdEfGhIjKlMnOpQrStUvWx12345678";
const CORP = "ww-test-corp";
const AGENT = 1000002;
const WORKBENCH = "https://oa.example.test/zentao/";
const CORP_SECRET = "CORP-SECRET-ALPHA";
const TOKEN = "ACCESS-TOKEN-ALPHA";
const MSGID = "MSGID-RAW-1";
const TOKEN_ENDPOINT = "https://qyapi.weixin.qq.com/cgi-bin/gettoken";
const SEND_ENDPOINT = "https://qyapi.weixin.qq.com/cgi-bin/message/send";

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

function makeOptions(overrides = {}) {
  return {
    corpId: CORP,
    agentId: AGENT,
    workbenchUrl: WORKBENCH,
    secret: () => CORP_SECRET,
    allowlist: () => [
      { account: "alice", recipient: "zhangsan" },
      { account: "bob", recipient: "lisi" },
    ],
    now: () => NOW,
    ...overrides,
  };
}

function makeFetch(handler) {
  const calls = [];
  const request = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  request.calls = calls;
  return request;
}

function jsonReply(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

function makeSuccessFetch({ expiresIn = 7200 } = {}) {
  let tokenCount = 0;
  let sendCount = 0;
  const fetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCount++;
      return jsonReply({
        errcode: 0,
        errmsg: "RAW-TOKEN-OK",
        access_token: `${TOKEN}-${tokenCount}`,
        expires_in: expiresIn,
      });
    }
    if (url.startsWith(SEND_ENDPOINT + "?")) {
      sendCount++;
      return jsonReply({
        errcode: 0,
        errmsg: "RAW-SEND-OK",
        msgid: `${MSGID}-${sendCount}`,
      });
    }
    throw new Error("unexpected request");
  });
  return fetch;
}

function assertSafe(receipt, extras = []) {
  const text = JSON.stringify(receipt);
  for (const needle of [
    CORP_SECRET,
    TOKEN,
    MSGID,
    "RAW-",
    "SECRET-TITLE",
    "SECRET-BODY",
    ...extras,
  ]) {
    assert.ok(!text.includes(needle), `receipt leaked ${needle}: ${text}`);
  }
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

test("createAppDriver 构造校验、名称 wecom-app 且构造时无 I/O 不读取 secret", () => {
  let secretCalls = 0;
  let requestCalls = 0;
  const driver = createAppDriver(
    makeOptions({
      secret: () => {
        secretCalls++;
        return CORP_SECRET;
      },
      request: makeFetch(() => {
        requestCalls++;
        return jsonReply({ errcode: 0 });
      }),
    }),
  );
  assert.equal(driver.name, "wecom-app");
  assert.equal(secretCalls, 0);
  assert.equal(requestCalls, 0);

  assert.throws(() => createAppDriver(null), TypeError);
  assert.throws(() => createAppDriver(undefined), TypeError);
  for (const corpId of ["", " bad", "bad ", "a b", "ww/../x", "ww?a=1", 123, null]) {
    assert.throws(
      () => createAppDriver(makeOptions({ corpId })),
      TypeError,
      String(corpId),
    );
  }
  for (const agentId of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createAppDriver(makeOptions({ agentId })), TypeError);
  }
  for (const workbenchUrl of [
    "http://oa.example.test/zentao/",
    "https://user:pass@oa.example.test/zentao/",
    "https://oa.example.test/zentao/?a=1",
    "https://oa.example.test/zentao/#frag",
    " https://oa.example.test/zentao/",
    "https://oa.example.test/\nzentao/",
    "not-a-url",
    "",
  ]) {
    assert.throws(
      () => createAppDriver(makeOptions({ workbenchUrl })),
      TypeError,
      workbenchUrl,
    );
  }
  assert.throws(() => createAppDriver(makeOptions({ secret: null })), TypeError);
  assert.throws(() => createAppDriver(makeOptions({ allowlist: null })), TypeError);
  assert.throws(() => createAppDriver(makeOptions({ now: null })), TypeError);
  assert.throws(() => createAppDriver(makeOptions({ request: null })), TypeError);
  assert.doesNotThrow(() =>
    createAppDriver(makeOptions({ workbenchUrl: "https://oa.example.test:8443/zentao" })),
  );
});

test("成功发送只请求固定令牌与消息端点并输出单人 textcard 回执", async () => {
  const fetch = makeSuccessFetch();
  const driver = createAppDriver(makeOptions({ request: fetch }));
  const receipt = await driver.send(
    makeMessage({
      url: "https://evil.test/phish",
      touser: "attacker",
      workbenchUrl: "https://evil.test/",
    }),
  );
  assert.equal(receipt.status, "accepted");
  assert.match(receipt.receiptId, /^wxapp-[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(receipt).sort(), ["receiptId", "status"]);
  assertSafe(receipt);

  assert.equal(fetch.calls.length, 2);
  const [tokenCall, sendCall] = fetch.calls;
  assert.equal(
    tokenCall.url,
    TOKEN_ENDPOINT +
      "?corpid=" +
      encodeURIComponent(CORP) +
      "&corpsecret=" +
      encodeURIComponent(CORP_SECRET),
  );
  assert.equal(tokenCall.init.method, "GET");
  assert.equal(tokenCall.init.redirect, "error");
  assert.equal(tokenCall.init.body, undefined);
  assert.ok(tokenCall.init.signal instanceof AbortSignal);

  assert.equal(
    sendCall.url,
    SEND_ENDPOINT + "?access_token=" + encodeURIComponent(`${TOKEN}-1`),
  );
  assert.equal(sendCall.init.method, "POST");
  assert.equal(sendCall.init.redirect, "error");
  assert.equal(new Headers(sendCall.init.headers).get("content-type"), "application/json");
  assert.ok(sendCall.init.signal instanceof AbortSignal);

  const payload = JSON.parse(sendCall.init.body);
  assert.deepEqual(payload, {
    touser: "zhangsan",
    msgtype: "textcard",
    agentid: AGENT,
    textcard: {
      title: "任务到期提醒",
      description: "您有任务即将到期，请重新登录工作台查看。",
      url: WORKBENCH + "#ref=" + REF,
      btntxt: "重新登录",
    },
    enable_duplicate_check: 1,
    duplicate_check_interval: 1800,
  });
  assert.ok(!sendCall.init.body.includes("SECRET"));
  assert.ok(!sendCall.init.body.includes("evil.test"));
  assert.ok(!sendCall.url.includes("evil"));
});

test("真实驱动支持约定事件纯中文文案并拒绝 bug_release_check", async () => {
  const realEvents = [
    "task_due",
    "task_rescheduled",
    "design_handoff",
    "bug_accepted",
    "task_digest",
    "task_today",
    "task_overdue",
    "task_assigned",
    "manager_rescheduled",
  ];
  const titles = new Set();
  for (const event of realEvents) {
    const fetch = makeSuccessFetch();
    const driver = createAppDriver(makeOptions({ request: fetch }));
    const receipt = await driver.send(makeMessage({ event }));
    assert.equal(receipt.status, "accepted", event);
    assert.equal(fetch.calls.length, 2);
    const card = JSON.parse(fetch.calls[1].init.body).textcard;
    assert.match(card.title, /^[一-鿿]+$/);
    assert.match(card.description, /^[一-鿿，。]+$/);
    assert.ok(card.description.includes("重新登录"));
    assert.equal(card.btntxt, "重新登录");
    assert.ok(!/[<>]|https?:|href|src/i.test(card.title + card.description));
    titles.add(card.title);
  }
  assert.equal(titles.size, realEvents.length);

  const blockedFetch = makeFetch(() => jsonReply({ errcode: 0, msgid: "unused" }));
  let secretCalls = 0;
  const blocked = createAppDriver(
    makeOptions({
      request: blockedFetch,
      secret: () => {
        secretCalls++;
        return CORP_SECRET;
      },
    }),
  );
  const blockedReceipt = await blocked.send(makeMessage({ event: "bug_release_check" }));
  assert.deepEqual(blockedReceipt, {
    status: "failed",
    code: "invalid_event",
    retryable: false,
  });
  assert.equal(blockedFetch.calls.length, 0);
  assert.equal(secretCalls, 0);

  for (const event of ["unknown", "__proto__", "constructor", "toString"]) {
    const fetch = makeFetch(() => jsonReply({ errcode: 0 }));
    const driver = createAppDriver(makeOptions({ request: fetch }));
    const receipt = await driver.send(makeMessage({ event }));
    assert.deepEqual(receipt, { status: "failed", code: "invalid_event", retryable: false });
    assert.equal(fetch.calls.length, 0);
  }
});

test("共享文本卡片仍可在模拟传输中接受完整事件枚举", async () => {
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
  for (const event of events) {
    let seen = null;
    const transport = new WecomAppTransport(
      {
        agentId: AGENT,
        workbenchUrl: WORKBENCH,
        allowlist: [{ account: "alice", recipient: "zhangsan" }],
      },
      async (body) => {
        seen = body.textcard;
        return { errcode: 0, msgid: "m-" + event };
      },
      () => NOW,
    );
    const receipt = await transport.send(makeMessage({ event }));
    assert.equal(receipt.status, "accepted", event);
    assert.ok(seen !== null);
  }
});

test("白名单逐次校验，仅单收件人，轮换与撤权后拒绝且不出站", async () => {
  let list = [{ account: "alice", recipient: "zhangsan" }];
  let secretCalls = 0;
  const fetch = makeSuccessFetch();
  const driver = createAppDriver(
    makeOptions({
      request: fetch,
      allowlist: () => list,
      secret: () => {
        secretCalls++;
        return CORP_SECRET;
      },
    }),
  );
  const first = await driver.send(makeMessage());
  assert.equal(first.status, "accepted");
  assert.equal(JSON.parse(fetch.calls[1].init.body).touser, "zhangsan");
  assert.equal(fetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT)).length, 1);

  list = [{ account: "alice", recipient: "zhangsan2" }];
  const callsBefore = fetch.calls.length;
  const secretsBefore = secretCalls;
  assert.deepEqual(await driver.send(makeMessage({ recipient: "zhangsan" })), {
    status: "failed",
    code: "recipient_not_allowed",
    retryable: false,
  });
  assert.equal(fetch.calls.length, callsBefore);
  assert.equal(secretCalls, secretsBefore);

  const rotated = await driver.send(makeMessage({ recipient: "zhangsan2" }));
  assert.equal(rotated.status, "accepted");
  assert.equal(JSON.parse(fetch.calls.at(-1).init.body).touser, "zhangsan2");

  list = [];
  const callsBeforeRevoke = fetch.calls.length;
  const secretsBeforeRevoke = secretCalls;
  assert.deepEqual(await driver.send(makeMessage({ recipient: "zhangsan2" })), {
    status: "failed",
    code: "recipient_not_allowed",
    retryable: false,
  });
  assert.equal(fetch.calls.length, callsBeforeRevoke);
  assert.equal(secretCalls, secretsBeforeRevoke);

  list = [{ account: "alice", recipient: "zhangsan" }];
  for (const overrides of [
    { recipient: "@all" },
    { recipient: "zhangsan,lisi" },
    { recipient: "zhangsan lisi" },
    { account: "unknown", recipient: "zhangsan" },
    { account: "alice", recipient: "lisi" },
  ]) {
    const calls = fetch.calls.length;
    const receipt = await driver.send(makeMessage(overrides));
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.code, "recipient_not_allowed");
    assert.equal(receipt.retryable, false);
    assert.equal(fetch.calls.length, calls);
  }
});

test("非法白名单配置拒绝且不读取 secret 不出站", async () => {
  const badLists = [
    [{ account: "alice", recipient: "@all" }],
    [{ account: "alice", recipient: "a,b" }],
    [{ account: "alice", recipient: "x" }, { account: "bob", recipient: "x" }],
    [{ account: "alice", recipient: "x" }, { account: "alice", recipient: "y" }],
    [{ account: "", recipient: "x" }],
    [null],
    null,
    "not-an-array",
  ];
  for (const bad of badLists) {
    let requests = 0;
    let secrets = 0;
    const driver = createAppDriver(
      makeOptions({
        allowlist: () => bad,
        secret: () => {
          secrets++;
          return CORP_SECRET;
        },
        request: makeFetch(() => {
          requests++;
          return jsonReply({ errcode: 0 });
        }),
      }),
    );
    const receipt = await driver.send(makeMessage());
    assert.deepEqual(receipt, {
      status: "failed",
      code: "invalid_allowlist",
      retryable: false,
    });
    assert.equal(requests, 0);
    assert.equal(secrets, 0);
  }

  let secrets = 0;
  let requests = 0;
  const thrower = createAppDriver(
    makeOptions({
      allowlist: () => {
        throw new Error("boom");
      },
      secret: () => {
        secrets++;
        return CORP_SECRET;
      },
      request: makeFetch(() => {
        requests++;
        return jsonReply({ errcode: 0 });
      }),
    }),
  );
  const receipt = await thrower.send(makeMessage());
  assert.deepEqual(receipt, {
    status: "failed",
    code: "invalid_allowlist",
    retryable: false,
  });
  assert.equal(requests, 0);
  assert.equal(secrets, 0);
});

test("非法消息与引用拒绝且不读取密钥不出站，过期边界为 now >= expiresAt", async () => {
  let requests = 0;
  let secrets = 0;
  const driver = createAppDriver(
    makeOptions({
      request: makeFetch(() => {
        requests++;
        return jsonReply({ errcode: 0 });
      }),
      secret: () => {
        secrets++;
        return CORP_SECRET;
      },
    }),
  );
  const badMessages = [
    null,
    {},
    makeMessage({ account: 123 }),
    makeMessage({ recipient: null }),
    makeMessage({ ref: 123 }),
    makeMessage({ expiresAt: Number.NaN }),
    makeMessage({ expiresAt: Number.POSITIVE_INFINITY }),
    makeMessage({ assertCurrent: "not-a-function" }),
    makeMessage({ beforePost: "not-a-function" }),
    makeMessage({ commitPost: "not-a-function" }),
  ];
  for (const message of badMessages) {
    const receipt = await driver.send(message);
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.code, "invalid_message");
    assert.equal(receipt.retryable, false);
  }

  for (const ref of [
    "a".repeat(23),
    "a".repeat(129),
    REF + "<script>",
    REF + "&x=1",
    REF + "#frag",
    REF.replace("A", "/"),
    REF.replace("A", " "),
    "",
  ]) {
    const receipt = await driver.send(makeMessage({ ref }));
    assert.deepEqual(receipt, { status: "failed", code: "invalid_ref", retryable: false });
  }

  const expired = await driver.send(makeMessage({ expiresAt: NOW }));
  assert.deepEqual(expired, { status: "failed", code: "expired", retryable: false });
  assert.equal(requests, 0);
  assert.equal(secrets, 0);

  const fetch = makeSuccessFetch();
  const live = createAppDriver(makeOptions({ request: fetch, now: () => NOW }));
  const accepted = await live.send(makeMessage({ expiresAt: NOW + 1 }));
  assert.equal(accepted.status, "accepted");
});

test("secret 每次读取并绑定轮换，缓存仅内存且按有效期刷新", async () => {
  let currentSecret = "SECRET-A";
  let now = NOW;
  let tokenCount = 0;
  let sendCount = 0;
  const fetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCount++;
      const secret = new URL(url).searchParams.get("corpsecret");
      return jsonReply({
        errcode: 0,
        access_token: `TOKEN-FOR-${secret}-${tokenCount}`,
        expires_in: 10,
      });
    }
    sendCount++;
    return jsonReply({ errcode: 0, msgid: `MSG-${sendCount}` });
  });
  const driver = createAppDriver(
    makeOptions({
      request: fetch,
      now: () => now,
      secret: () => currentSecret,
    }),
  );
  assert.equal((await driver.send(makeMessage())).status, "accepted");
  assert.equal(tokenCount, 1);
  assert.equal(fetch.calls.length, 2);
  assert.equal(
    new URL(fetch.calls[1].url).searchParams.get("access_token"),
    "TOKEN-FOR-SECRET-A-1",
  );

  assert.equal((await driver.send(makeMessage())).status, "accepted");
  assert.equal(tokenCount, 1);
  assert.equal(fetch.calls.length, 3);

  now = NOW + 8_999;
  assert.equal((await driver.send(makeMessage())).status, "accepted");
  assert.equal(tokenCount, 1);

  now = NOW + 9_000;
  assert.equal((await driver.send(makeMessage())).status, "accepted");
  assert.equal(tokenCount, 2);
  assert.equal(
    new URL(fetch.calls.at(-1).url).searchParams.get("access_token"),
    "TOKEN-FOR-SECRET-A-2",
  );

  currentSecret = "SECRET-B";
  assert.equal((await driver.send(makeMessage())).status, "accepted");
  assert.equal(tokenCount, 3);
  const tokenRequests = fetch.calls.filter((c) => c.url.startsWith(TOKEN_ENDPOINT + "?"));
  assert.equal(new URL(tokenRequests.at(-1).url).searchParams.get("corpsecret"), "SECRET-B");
  assert.equal(
    new URL(fetch.calls.at(-1).url).searchParams.get("access_token"),
    "TOKEN-FOR-SECRET-B-3",
  );
});

test("secret 抛错或返回无效材料时拒绝且不出站不泄露错误", async () => {
  for (const secretFn of [
    () => {
      throw new Error("SECRET-BOOM-MESSAGE");
    },
    () => "",
    () => " bad",
    () => "bad ",
    () => "a\nb",
    () => 123,
    () => null,
  ]) {
    let requests = 0;
    const driver = createAppDriver(
      makeOptions({
        secret: secretFn,
        request: makeFetch(() => {
          requests++;
          return jsonReply({ errcode: 0 });
        }),
      }),
    );
    const receipt = await driver.send(makeMessage());
    assert.deepEqual(receipt, {
      status: "failed",
      code: "invalid_secret",
      retryable: false,
    });
    assert.equal(requests, 0);
    assert.ok(!JSON.stringify(receipt).includes("SECRET-BOOM"));
  }
});

test("并发请求单飞刷新令牌，仅一次 gettoken", async () => {
  let resolveToken;
  const tokenGate = new Promise((resolve) => {
    resolveToken = resolve;
  });
  let tokenCalls = 0;
  let sendCalls = 0;
  const fetch = makeFetch(async (url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCalls++;
      await tokenGate;
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: `MSG-${sendCalls}` });
  });
  const driver = createAppDriver(makeOptions({ request: fetch }));
  const first = driver.send(makeMessage());
  const second = driver.send(makeMessage({ account: "bob", recipient: "lisi" }));
  await flush();
  assert.equal(tokenCalls, 1);
  resolveToken();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, "accepted");
  assert.equal(r2.status, "accepted");
  assert.equal(tokenCalls, 1);
  assert.equal(sendCalls, 2);
  const sendRequests = fetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?"));
  assert.ok(
    sendRequests.every((c) => new URL(c.url).searchParams.get("access_token") === TOKEN),
  );
});

test("assertCurrent 在取令牌后与每次 POST 前同步执行，抛错取消且不 POST", async () => {
  const events = [];
  const fetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      events.push("gettoken");
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    events.push("send");
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const driver = createAppDriver(makeOptions({ request: fetch }));
  const first = await driver.send(
    makeMessage({
      assertCurrent: () => {
        events.push("assert");
      },
    }),
  );
  assert.equal(first.status, "accepted");
  assert.deepEqual(events, ["gettoken", "assert", "send"]);

  events.length = 0;
  const second = await driver.send(
    makeMessage({
      assertCurrent: () => {
        events.push("assert");
      },
    }),
  );
  assert.equal(second.status, "accepted");
  assert.deepEqual(events, ["assert", "send"]);

  const throwingFetch = makeSuccessFetch();
  const throwing = createAppDriver(makeOptions({ request: throwingFetch }));
  const canceled = await throwing.send(
    makeMessage({
      assertCurrent: () => {
        throw new Error("SECRET-ASSERT-MESSAGE");
      },
    }),
  );
  assert.deepEqual(canceled, { status: "failed", code: "canceled", retryable: false });
  assert.equal(
    throwingFetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length,
    0,
  );
  assert.equal(
    throwingFetch.calls.filter((c) => c.url.startsWith(TOKEN_ENDPOINT + "?")).length,
    1,
  );
  assert.ok(!JSON.stringify(canceled).includes("SECRET"));

  let assertCalls = 0;
  const secondThrowFetch = makeSuccessFetch();
  const secondThrow = createAppDriver(makeOptions({ request: secondThrowFetch }));
  const canceledSecond = await secondThrow.send(
    makeMessage({
      assertCurrent: () => {
        assertCalls++;
        if (assertCalls === 1) throw new Error("stale");
      },
    }),
  );
  assert.deepEqual(canceledSecond, {
    status: "failed",
    code: "canceled",
    retryable: false,
  });
  assert.equal(
    secondThrowFetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length,
    0,
  );
});

test("无效令牌 40014/42001/40001/41001 一次恢复，二次无效不再重发", async () => {
  for (const invalidCode of [40014, 42001, 40001, 41001]) {
    let tokenCalls = 0;
    let sendCalls = 0;
    const fetch = makeFetch((url) => {
      if (url.startsWith(TOKEN_ENDPOINT + "?")) {
        tokenCalls++;
        return jsonReply({
          errcode: 0,
          access_token: `${TOKEN}-${tokenCalls}`,
          expires_in: 7200,
        });
      }
      sendCalls++;
      if (sendCalls === 1) {
        return jsonReply({ errcode: invalidCode, errmsg: "RAW-ERRMSG-INVALID" });
      }
      return jsonReply({ errcode: 0, errmsg: "RAW-OK", msgid: "RAW-MSGID-1" });
    });
    const events = [];
    const driver = createAppDriver(makeOptions({ request: fetch }));
    const receipt = await driver.send(
      makeMessage({
        assertCurrent: () => {
          events.push("assert");
        },
      }),
    );
    assert.equal(receipt.status, "accepted", String(invalidCode));
    assert.match(receipt.receiptId, /^wxapp-[0-9a-f]{64}$/);
    assertSafe(receipt, [
      "RAW-ERRMSG-INVALID",
      "RAW-OK",
      "RAW-MSGID-1",
      `${TOKEN}-1`,
      `${TOKEN}-2`,
    ]);
    assert.equal(tokenCalls, 2);
    assert.equal(sendCalls, 2);
    const sendRequests = fetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?"));
    assert.equal(
      new URL(sendRequests[0].url).searchParams.get("access_token"),
      `${TOKEN}-1`,
    );
    assert.equal(
      new URL(sendRequests[1].url).searchParams.get("access_token"),
      `${TOKEN}-2`,
    );
    assert.equal(events.length, 2);

    const next = await driver.send(makeMessage());
    assert.equal(next.status, "accepted");
    assert.equal(tokenCalls, 2);
    assert.equal(sendCalls, 3);
    assert.equal(
      new URL(fetch.calls.at(-1).url).searchParams.get("access_token"),
      `${TOKEN}-2`,
    );
  }

  let tokenCalls = 0;
  let sendCalls = 0;
  const alwaysInvalid = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCalls++;
      return jsonReply({
        errcode: 0,
        access_token: `${TOKEN}-${tokenCalls}`,
        expires_in: 7200,
      });
    }
    sendCalls++;
    return jsonReply({ errcode: 42001, errmsg: "RAW-AGAIN" });
  });
  const driver = createAppDriver(makeOptions({ request: alwaysInvalid }));
  const receipt = await driver.send(makeMessage());
  assert.deepEqual(receipt, {
    status: "failed",
    code: "api_error_42001",
    retryable: false,
  });
  assert.equal(tokenCalls, 2);
  assert.equal(sendCalls, 2);
  assertSafe(receipt, ["RAW-AGAIN"]);
});

test("恢复期间重新读取轮换后的 secret，刷新失败或 assertCurrent 失败则取消", async () => {
  let currentSecret = "SECRET-A";
  let tokenCalls = 0;
  let sendCalls = 0;
  const rotating = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCalls++;
      const secret = new URL(url).searchParams.get("corpsecret");
      return jsonReply({
        errcode: 0,
        access_token: `TOKEN-${secret}-${tokenCalls}`,
        expires_in: 7200,
      });
    }
    sendCalls++;
    if (sendCalls === 1) {
      currentSecret = "SECRET-B";
      return jsonReply({ errcode: 40014, errmsg: "RAW" });
    }
    return jsonReply({ errcode: 0, msgid: "MSG-ROTATED" });
  });
  const driver = createAppDriver(
    makeOptions({ request: rotating, secret: () => currentSecret }),
  );
  const accepted = await driver.send(makeMessage());
  assert.equal(accepted.status, "accepted");
  assert.equal(tokenCalls, 2);
  assert.equal(sendCalls, 2);
  const tokenRequests = rotating.calls.filter((c) => c.url.startsWith(TOKEN_ENDPOINT + "?"));
  assert.deepEqual(
    tokenRequests.map((c) => new URL(c.url).searchParams.get("corpsecret")),
    ["SECRET-A", "SECRET-B"],
  );
  assert.equal(
    new URL(rotating.calls.at(-1).url).searchParams.get("access_token"),
    "TOKEN-SECRET-B-2",
  );

  let refreshTokenCalls = 0;
  let refreshSendCalls = 0;
  const refreshFail = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      refreshTokenCalls++;
      if (refreshTokenCalls === 1) {
        return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
      }
      return jsonReply({ errcode: 40001, errmsg: "RAW-BAD-CONFIG" });
    }
    refreshSendCalls++;
    return jsonReply({ errcode: 40014, errmsg: "RAW-INVALID" });
  });
  const refreshFailed = await createAppDriver(makeOptions({ request: refreshFail })).send(
    makeMessage(),
  );
  assert.deepEqual(refreshFailed, {
    status: "failed",
    code: "api_error_40001",
    retryable: false,
  });
  assert.equal(refreshTokenCalls, 2);
  assert.equal(refreshSendCalls, 1);
  assertSafe(refreshFailed, ["RAW-BAD-CONFIG", "RAW-INVALID"]);

  let assertCalls = 0;
  let assertTokenCalls = 0;
  let assertSendCalls = 0;
  const assertAfterRefresh = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      assertTokenCalls++;
      return jsonReply({
        errcode: 0,
        access_token: `${TOKEN}-${assertTokenCalls}`,
        expires_in: 7200,
      });
    }
    assertSendCalls++;
    return jsonReply({ errcode: 40014, errmsg: "RAW" });
  });
  const canceled = await createAppDriver(
    makeOptions({ request: assertAfterRefresh }),
  ).send(
    makeMessage({
      assertCurrent: () => {
        assertCalls++;
        if (assertCalls === 2) throw new Error("revoked after refresh");
      },
    }),
  );
  assert.deepEqual(canceled, { status: "failed", code: "canceled", retryable: false });
  assert.equal(assertTokenCalls, 2);
  assert.equal(assertSendCalls, 1);
});

test("限流显式 retryable=true，配置错误与无效收件人 retryable=false，均不自动重发", async () => {
  for (const code of [45009, 45033, -1]) {
    let sendCalls = 0;
    const fetch = makeFetch((url) => {
      if (url.startsWith(TOKEN_ENDPOINT + "?")) {
        return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
      }
      sendCalls++;
      return jsonReply({ errcode: code, errmsg: "RAW-RATE-SECRET" });
    });
    const receipt = await createAppDriver(makeOptions({ request: fetch })).send(
      makeMessage(),
    );
    assert.deepEqual(receipt, {
      status: "failed",
      code: "api_error_" + String(code),
      retryable: true,
    });
    assert.equal(sendCalls, 1);
    assertSafe(receipt, ["RAW-RATE-SECRET"]);
  }

  let invalidSendCalls = 0;
  const invalidFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    invalidSendCalls++;
    return jsonReply({
      errcode: 0,
      errmsg: "RAW",
      msgid: "RAW-MSGID",
      invaliduser: "bad-target",
    });
  });
  const invalidReceipt = await createAppDriver(
    makeOptions({ request: invalidFetch }),
  ).send(makeMessage());
  assert.deepEqual(invalidReceipt, {
    status: "failed",
    code: "invalid_recipient",
    retryable: false,
  });
  assert.equal(invalidSendCalls, 1);

  const otherFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    return jsonReply({ errcode: 90236, errmsg: "RAW" });
  });
  const otherReceipt = await createAppDriver(makeOptions({ request: otherFetch })).send(
    makeMessage(),
  );
  assert.deepEqual(otherReceipt, {
    status: "failed",
    code: "api_error_90236",
    retryable: false,
  });

  for (const code of [40001, 40013]) {
    let sendCalls = 0;
    const fetch = makeFetch((url) => {
      if (url.startsWith(TOKEN_ENDPOINT + "?")) {
        return jsonReply({ errcode: code, errmsg: "RAW-CONFIG-SECRET" });
      }
      sendCalls++;
      return jsonReply({ errcode: 0, msgid: "unused" });
    });
    const receipt = await createAppDriver(makeOptions({ request: fetch })).send(
      makeMessage(),
    );
    assert.deepEqual(receipt, {
      status: "failed",
      code: "api_error_" + String(code),
      retryable: false,
    });
    assert.equal(sendCalls, 0);
    assertSafe(receipt, ["RAW-CONFIG-SECRET"]);
  }

  const tokenRateFetch = makeFetch(() =>
    jsonReply({ errcode: 45009, errmsg: "RAW-TOKEN-RATE" }),
  );
  const tokenRateReceipt = await createAppDriver(
    makeOptions({ request: tokenRateFetch }),
  ).send(makeMessage());
  assert.deepEqual(tokenRateReceipt, {
    status: "failed",
    code: "api_error_45009",
    retryable: true,
  });
});

test("令牌响应严格校验、不缓存坏响应且后续请求可恢复", async () => {
  const badReplies = [
    { make: () => new Response("NOT-JSON-TOKEN", { status: 200 }), code: "token_bad_response", retryable: true },
    { make: () => new Response("X".repeat(20000), { status: 200 }), code: "token_too_large", retryable: true },
    { make: () => jsonReply({}), code: "token_bad_response", retryable: true },
    { make: () => jsonReply({ errcode: "0", access_token: TOKEN, expires_in: 7200 }), code: "token_bad_response", retryable: true },
    { make: () => jsonReply({ errcode: 0 }), code: "token_bad_response", retryable: true },
    { make: () => jsonReply({ errcode: 0, access_token: "", expires_in: 7200 }), code: "token_bad_response", retryable: true },
    { make: () => jsonReply({ errcode: 0, access_token: "bad token", expires_in: 7200 }), code: "token_bad_response", retryable: true },
    { make: () => jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 0 }), code: "token_bad_response", retryable: true },
    { make: () => jsonReply({ errcode: 0, access_token: TOKEN, expires_in: "7200" }), code: "token_bad_response", retryable: true },
    { make: () => new Response("RAW-TOKEN-500", { status: 500 }), code: "http_500", retryable: true },
    { make: () => new Response("RAW-TOKEN-400", { status: 400 }), code: "http_400", retryable: false },
    { make: () => new Response("RAW-TOKEN-429", { status: 429 }), code: "http_429", retryable: true },
    { make: () => Promise.reject(new Error("SECRET-TOKEN-NET")), code: "token_request_error", retryable: true },
  ];
  for (const item of badReplies) {
    let sendCalls = 0;
    const fetch = makeFetch((url) => {
      if (url.startsWith(TOKEN_ENDPOINT + "?")) return item.make();
      sendCalls++;
      return jsonReply({ errcode: 0, msgid: "unused" });
    });
    const receipt = await createAppDriver(makeOptions({ request: fetch })).send(
      makeMessage(),
    );
    assert.deepEqual(receipt, {
      status: "failed",
      code: item.code,
      retryable: item.retryable,
    });
    assert.equal(sendCalls, 0);
    assertSafe(receipt, [
      "NOT-JSON-TOKEN",
      "RAW-TOKEN-500",
      "RAW-TOKEN-400",
      "RAW-TOKEN-429",
      "SECRET-TOKEN-NET",
    ]);
  }

  let tokenCalls = 0;
  let sendCalls = 0;
  const recoverable = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCalls++;
      if (tokenCalls === 1) return jsonReply({ errcode: 0, access_token: "" });
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const driver = createAppDriver(makeOptions({ request: recoverable }));
  const first = await driver.send(makeMessage());
  assert.deepEqual(first, {
    status: "failed",
    code: "token_bad_response",
    retryable: true,
  });
  const second = await driver.send(makeMessage());
  assert.equal(second.status, "accepted");
  assert.equal(tokenCalls, 2);
  assert.equal(sendCalls, 1);
});

test("发送超时返回 unknown 不重发并中止请求", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let sendCalls = 0;
  let signalSeen = null;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const fetch = makeFetch((url, init) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    sendCalls++;
    signalSeen = init.signal;
    startedResolve();
    return new Promise(() => {});
  });
  const driver = createAppDriver(makeOptions({ request: fetch }));
  const pending = driver.send(makeMessage());
  await started;
  assert.equal(sendCalls, 1);
  assert.equal(signalSeen.aborted, false);
  t.mock.timers.tick(9_999);
  await Promise.resolve();
  assert.equal(signalSeen.aborted, false);
  t.mock.timers.tick(1);
  const receipt = await pending;
  assert.deepEqual(receipt, { status: "unknown", code: "timeout", retryable: false });
  assert.equal(signalSeen.aborted, true);
  assert.equal(sendCalls, 1);
});

test("获取令牌超时返回可重试失败且不发送消息", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let tokenSignal = null;
  let sendCalls = 0;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const fetch = makeFetch((url, init) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenSignal = init.signal;
      startedResolve();
      return new Promise(() => {});
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const driver = createAppDriver(makeOptions({ request: fetch }));
  const pending = driver.send(makeMessage());
  await started;
  t.mock.timers.tick(10_000);
  const receipt = await pending;
  assert.deepEqual(receipt, {
    status: "failed",
    code: "token_timeout",
    retryable: true,
  });
  assert.equal(tokenSignal.aborted, true);
  assert.equal(sendCalls, 0);
});

test("未知 ACK、网络错误、坏响应、超限响应与 HTTP 状态不重发且回执脱敏", async () => {
  const tokenOk = () =>
    jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
  const cases = [
    {
      name: "network reject",
      send: () => Promise.reject(new Error("SECRET-NETWORK-ERROR")),
      expected: { status: "unknown", code: "post_error", retryable: false },
    },
    {
      name: "invalid json",
      send: () => new Response("NOT-JSON-SECRET", { status: 200 }),
      expected: { status: "unknown", code: "bad_receipt", retryable: false },
    },
    {
      name: "missing msgid",
      send: () => jsonReply({ errcode: 0, errmsg: "RAW-OK", msgid: "" }),
      expected: { status: "unknown", code: "bad_receipt", retryable: false },
    },
    {
      name: "http 500",
      send: () => new Response("RAW-500", { status: 500 }),
      expected: { status: "unknown", code: "http_500", retryable: false },
    },
    {
      name: "http 302",
      send: () => new Response("RAW-302", { status: 302 }),
      expected: { status: "unknown", code: "http_302", retryable: false },
    },
    {
      name: "http 307",
      send: () => new Response("RAW-307", { status: 307 }),
      expected: { status: "unknown", code: "http_307", retryable: false },
    },
    {
      name: "http 400",
      send: () => new Response("RAW-400", { status: 400 }),
      expected: { status: "failed", code: "http_400", retryable: false },
    },
    {
      name: "http 429",
      send: () => new Response("RAW-429", { status: 429 }),
      expected: { status: "failed", code: "http_429", retryable: true },
    },
    {
      name: "too large",
      send: () =>
        new Response(
          JSON.stringify({ errcode: 0, msgid: "MSG", pad: "X".repeat(20000) }),
          { status: 200 },
        ),
      expected: { status: "unknown", code: "response_too_large", retryable: false },
    },
  ];
  for (const item of cases) {
    const fetch = makeFetch((url) => {
      if (url.startsWith(TOKEN_ENDPOINT + "?")) return tokenOk();
      return item.send();
    });
    const receipt = await createAppDriver(makeOptions({ request: fetch })).send(
      makeMessage(),
    );
    assert.deepEqual(receipt, item.expected, item.name);
    assert.equal(
      fetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length,
      1,
      item.name,
    );
    assert.equal(
      fetch.calls.filter((c) => c.url.startsWith(TOKEN_ENDPOINT + "?")).length,
      1,
      item.name,
    );
    assertSafe(receipt, [
      "NOT-JSON-SECRET",
      "RAW-OK",
      "RAW-500",
      "RAW-302",
      "RAW-307",
      "RAW-400",
      "RAW-429",
      "SECRET-NETWORK-ERROR",
    ]);
  }
});

test("消息在取令牌期间过期时不再请求发送", async () => {
  let now = NOW;
  let sendCalls = 0;
  let resolveToken;
  const tokenGate = new Promise((resolve) => {
    resolveToken = resolve;
  });
  const fetch = makeFetch(async (url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      await tokenGate;
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const driver = createAppDriver(
    makeOptions({ request: fetch, now: () => now }),
  );
  const pending = driver.send(makeMessage({ expiresAt: NOW + 1_000 }));
  await flush();
  now = NOW + 1_000;
  resolveToken();
  const receipt = await pending;
  assert.deepEqual(receipt, { status: "failed", code: "expired", retryable: false });
  assert.equal(sendCalls, 0);
});

test("beforePost 抛可重试核验错误且未发 POST 时标记可重试，授权变化始终停发", async () => {
  const retryable = [
    ["RESULT_CHANGED", 409, "result_changed"],
    ["SOURCE_UNAVAILABLE", 403, "source_unavailable"],
    ["UPSTREAM_UNAVAILABLE", 503, "upstream_unavailable"],
    ["UPSTREAM_TIMEOUT", 504, "upstream_timeout"],
    ["UPSTREAM_ERROR", 500, "upstream_error"],
  ];
  for (const [code, status, expectedCode] of retryable) {
    const fetch = makeSuccessFetch();
    const driver = createAppDriver(makeOptions({ request: fetch }));
    const receipt = await driver.send(
      makeMessage({
        beforePost: async () => {
          throw new BztError(code, "SECRET-BEFORE-POST-" + code, status);
        },
      }),
    );
    assert.deepEqual(
      receipt,
      { status: "failed", code: expectedCode, retryable: true },
      code,
    );
    assert.equal(fetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length, 0);
    assert.equal(fetch.calls.filter((c) => c.url.startsWith(TOKEN_ENDPOINT + "?")).length, 1);
    assertSafe(receipt, ["SECRET-BEFORE-POST"]);
  }

  const http500 = makeSuccessFetch();
  const http500Receipt = await createAppDriver(makeOptions({ request: http500 })).send(
    makeMessage({
      beforePost: async () => {
        throw new BztError("WEIRD_INTERNAL", "SECRET-BEFORE-POST-500", 502);
      },
    }),
  );
  assert.deepEqual(http500Receipt, { status: "failed", code: "http_502", retryable: true });
  assert.equal(http500.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length, 0);

  const plainCoded = makeSuccessFetch();
  const plainReceipt = await createAppDriver(makeOptions({ request: plainCoded })).send(
    makeMessage({
      beforePost: async () => {
        throw Object.assign(new Error("SECRET-PLAIN"), { code: "UPSTREAM_TIMEOUT" });
      },
    }),
  );
  assert.deepEqual(plainReceipt, {
    status: "failed",
    code: "upstream_timeout",
    retryable: true,
  });
  assert.equal(plainCoded.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length, 0);

  for (const error of [
    new BztError("UNAUTHORIZED", "SECRET-AUTH", 401),
    new BztError("AUTH_CHANGED", "SECRET-AUTH", 403),
    new BztError("NOT_VISIBLE", "SECRET-AUTH", 403),
    new BztError("FORBIDDEN", "SECRET-AUTH", 403),
    new BztError("RECIPIENT_UNAUTHORIZED", "SECRET-AUTH", 403),
    new BztError("AUTH_CHANGED", "SECRET-AUTH", 503),
    new Error("SECRET-UNKNOWN"),
    Object.assign(new Error("SECRET-UNKNOWN"), { code: "SOMETHING_ELSE", status: 400 }),
  ]) {
    const fetch = makeSuccessFetch();
    const receipt = await createAppDriver(makeOptions({ request: fetch })).send(
      makeMessage({
        beforePost: async () => {
          throw error;
        },
      }),
    );
    assert.deepEqual(receipt, {
      status: "failed",
      code: "authorization_changed",
      retryable: false,
    });
    assert.equal(fetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length, 0);
    assertSafe(receipt, ["SECRET-AUTH", "SECRET-UNKNOWN"]);
  }
});

test("取令牌 await 后同步复核 secret、白名单与过期且不 POST", async () => {
  let currentSecret = "SECRET-A";
  let sendCalls = 0;
  const rotateFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      currentSecret = "SECRET-B";
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const rotateReceipt = await createAppDriver(
    makeOptions({ request: rotateFetch, secret: () => currentSecret }),
  ).send(makeMessage());
  assert.deepEqual(rotateReceipt, {
    status: "failed",
    code: "authorization_changed",
    retryable: false,
  });
  assert.equal(sendCalls, 0);

  let invalidSecret = "SECRET-A";
  const invalidSecretFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      invalidSecret = "";
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const invalidSecretReceipt = await createAppDriver(
    makeOptions({ request: invalidSecretFetch, secret: () => invalidSecret }),
  ).send(makeMessage());
  assert.deepEqual(invalidSecretReceipt, {
    status: "failed",
    code: "invalid_secret",
    retryable: false,
  });
  assert.equal(sendCalls, 0);

  for (const nextAllowlist of [[], [{ account: "alice", recipient: "zhangsan2" }]]) {
    let list = [{ account: "alice", recipient: "zhangsan" }];
    let revokedSendCalls = 0;
    const allowFetch = makeFetch((url) => {
      if (url.startsWith(TOKEN_ENDPOINT + "?")) {
        list = nextAllowlist;
        return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
      }
      revokedSendCalls++;
      return jsonReply({ errcode: 0, msgid: "unused" });
    });
    const allowReceipt = await createAppDriver(
      makeOptions({ request: allowFetch, allowlist: () => list }),
    ).send(makeMessage());
    assert.deepEqual(allowReceipt, {
      status: "failed",
      code: "recipient_not_allowed",
      retryable: false,
    });
    assert.equal(revokedSendCalls, 0);
  }

  let now = NOW;
  let expiredSendCalls = 0;
  const expiredFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      now = NOW + 60_000;
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    expiredSendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const expiredReceipt = await createAppDriver(
    makeOptions({ request: expiredFetch, now: () => now }),
  ).send(makeMessage({ expiresAt: NOW + 60_000 }));
  assert.deepEqual(expiredReceipt, { status: "failed", code: "expired", retryable: false });
  assert.equal(expiredSendCalls, 0);
});

test("beforePost await 后同步复核 secret 轮换、白名单变动、过期与 assertCurrent 均停发", async () => {
  let currentSecret = "SECRET-A";
  let rotateSendCalls = 0;
  const rotateFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    rotateSendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const rotateReceipt = await createAppDriver(
    makeOptions({ request: rotateFetch, secret: () => currentSecret }),
  ).send(
    makeMessage({
      beforePost: async () => {
        currentSecret = "SECRET-B";
      },
    }),
  );
  assert.deepEqual(rotateReceipt, {
    status: "failed",
    code: "authorization_changed",
    retryable: false,
  });
  assert.equal(rotateSendCalls, 0);

  let list = [{ account: "alice", recipient: "zhangsan" }];
  let allowSendCalls = 0;
  const allowFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    allowSendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const allowReceipt = await createAppDriver(
    makeOptions({ request: allowFetch, allowlist: () => list }),
  ).send(
    makeMessage({
      beforePost: async () => {
        list = [{ account: "alice", recipient: "zhangsan2" }];
      },
    }),
  );
  assert.deepEqual(allowReceipt, {
    status: "failed",
    code: "recipient_not_allowed",
    retryable: false,
  });
  assert.equal(allowSendCalls, 0);

  let now = NOW;
  let expiredSendCalls = 0;
  const expiredFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    expiredSendCalls++;
    return jsonReply({ errcode: 0, msgid: "unused" });
  });
  const expiredReceipt = await createAppDriver(
    makeOptions({ request: expiredFetch, now: () => now }),
  ).send(
    makeMessage({
      expiresAt: NOW + 1_000,
      beforePost: async () => {
        now = NOW + 1_000;
      },
    }),
  );
  assert.deepEqual(expiredReceipt, { status: "failed", code: "expired", retryable: false });
  assert.equal(expiredSendCalls, 0);

  const events = [];
  const currentFetch = makeSuccessFetch();
  const canceled = await createAppDriver(makeOptions({ request: currentFetch })).send(
    makeMessage({
      beforePost: async () => {
        events.push("before");
      },
      assertCurrent: () => {
        events.push("assert");
        throw new Error("SECRET-ASSERT");
      },
      commitPost: () => {
        events.push("commit");
        return true;
      },
    }),
  );
  assert.deepEqual(canceled, { status: "failed", code: "canceled", retryable: false });
  assert.deepEqual(events, ["before", "assert"]);
  assert.equal(currentFetch.calls.filter((c) => c.url.startsWith(SEND_ENDPOINT + "?")).length, 0);
});

test("beforePost 期间访问令牌到期时同步刷新并重跑检查后发送", async () => {
  let now = NOW;
  let tokenCalls = 0;
  let sendCalls = 0;
  let beforeCalls = 0;
  const fetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCalls++;
      return jsonReply({
        errcode: 0,
        access_token: `${TOKEN}-${tokenCalls}`,
        expires_in: 10,
      });
    }
    sendCalls++;
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const receipt = await createAppDriver(
    makeOptions({ request: fetch, now: () => now }),
  ).send(
    makeMessage({
      beforePost: async () => {
        beforeCalls++;
        if (beforeCalls === 1) now = NOW + 9_000;
      },
    }),
  );
  assert.equal(receipt.status, "accepted");
  assert.equal(tokenCalls, 2);
  assert.equal(sendCalls, 1);
  assert.equal(beforeCalls, 2);
  assert.equal(
    new URL(fetch.calls.at(-1).url).searchParams.get("access_token"),
    `${TOKEN}-2`,
  );
});

test("commitPost 在所有检查后、每次实际 POST 前最后同步调用，返回 false 可重试，抛错停发", async () => {
  const events = [];
  let sendCalls = 0;
  let tokenCalls = 0;
  const fetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      tokenCalls++;
      events.push("token");
      return jsonReply({ errcode: 0, access_token: `${TOKEN}-${tokenCalls}`, expires_in: 7200 });
    }
    sendCalls++;
    events.push("send-" + sendCalls);
    if (sendCalls === 1) return jsonReply({ errcode: 40014, errmsg: "RAW" });
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const driver = createAppDriver(makeOptions({ request: fetch }));
  let beforeCalls = 0;
  let assertCalls = 0;
  let commitCalls = 0;
  const receipt = await driver.send(
    makeMessage({
      beforePost: async () => {
        beforeCalls++;
        events.push("before-" + beforeCalls);
      },
      assertCurrent: () => {
        assertCalls++;
        events.push("assert-" + assertCalls);
      },
      commitPost: () => {
        commitCalls++;
        events.push("commit-" + commitCalls);
        return true;
      },
    }),
  );
  assert.equal(receipt.status, "accepted");
  assert.equal(beforeCalls, 2);
  assert.equal(assertCalls, 2);
  assert.equal(commitCalls, 2);
  assert.equal(sendCalls, 2);
  assert.deepEqual(events, [
    "token",
    "before-1",
    "assert-1",
    "commit-1",
    "send-1",
    "token",
    "before-2",
    "assert-2",
    "commit-2",
    "send-2",
  ]);

  let quotaSendCalls = 0;
  let quotaCommitCalls = 0;
  const quotaFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    quotaSendCalls++;
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const quota = await createAppDriver(makeOptions({ request: quotaFetch })).send(
    makeMessage({
      commitPost: () => {
        quotaCommitCalls++;
        return false;
      },
    }),
  );
  assert.deepEqual(quota, { status: "failed", code: "quota", retryable: true });
  assert.equal(quotaSendCalls, 0);
  assert.equal(quotaCommitCalls, 1);

  let retryCommitCalls = 0;
  let retrySendCalls = 0;
  let retryTokenCalls = 0;
  const retryFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      retryTokenCalls++;
      return jsonReply({
        errcode: 0,
        access_token: `${TOKEN}-${retryTokenCalls}`,
        expires_in: 7200,
      });
    }
    retrySendCalls++;
    if (retrySendCalls === 1) return jsonReply({ errcode: 40014, errmsg: "RAW" });
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const secondQuota = await createAppDriver(makeOptions({ request: retryFetch })).send(
    makeMessage({
      commitPost: () => {
        retryCommitCalls++;
        return retryCommitCalls === 1;
      },
    }),
  );
  assert.deepEqual(secondQuota, { status: "failed", code: "quota", retryable: true });
  assert.equal(retryCommitCalls, 2);
  assert.equal(retrySendCalls, 1);
  assert.equal(retryTokenCalls, 2);

  let throwSendCalls = 0;
  const throwFetch = makeFetch((url) => {
    if (url.startsWith(TOKEN_ENDPOINT + "?")) {
      return jsonReply({ errcode: 0, access_token: TOKEN, expires_in: 7200 });
    }
    throwSendCalls++;
    return jsonReply({ errcode: 0, msgid: MSGID });
  });
  const thrown = await createAppDriver(makeOptions({ request: throwFetch })).send(
    makeMessage({
      commitPost: () => {
        throw new Error("SECRET-COMMIT-ERROR");
      },
    }),
  );
  assert.deepEqual(thrown, { status: "failed", code: "canceled", retryable: false });
  assert.equal(throwSendCalls, 0);
  assertSafe(thrown, ["SECRET-COMMIT-ERROR"]);
});

test("SimulatedTransport 仅剥离 commitPost 不调用且不影响旧调用", async () => {
  const transport = new SimulatedTransport();
  let commitCalls = 0;
  const receipt = await transport.send(
    makeMessage({
      commitPost: () => {
        commitCalls++;
        return false;
      },
    }),
  );
  assert.equal(receipt.status, "accepted");
  assert.equal(commitCalls, 0);
  assert.equal(transport.sent.length, 1);
  assert.equal(Object.hasOwn(transport.sent[0], "commitPost"), false);
  assert.equal(Object.hasOwn(transport.sent[0], "assertCurrent"), false);
  assert.equal(Object.hasOwn(transport.sent[0], "beforePost"), false);

  const plain = await transport.send(makeMessage({ messageId: "notify-2" }));
  assert.equal(plain.status, "accepted");
  assert.equal(transport.sent.length, 2);
});
