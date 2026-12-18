import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HTML_PATH = join(ROOT, "ops", "production", "index.html");
const JS_PATH = join(ROOT, "ops", "production", "access.js");
const HTML = readFileSync(HTML_PATH, "utf8");
const SOURCE = readFileSync(JS_PATH, "utf8");
const STATE = "a".repeat(64);

class FakeOption {
  constructor(text = "", value = "") {
    this.text = text;
    this.value = value;
  }
}

class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.textContent = "";
    this.className = "";
    this.type = "";
    this._value = "";
    this.href = "";
    this.style = {};
    this.children = [];
    this.options = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.onclick = null;
    this.onsubmit = null;
    this.onchange = null;
  }
  get value() {
    return this._value;
  }
  set value(next) {
    this._value = String(next ?? "");
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      this.children.push(node);
      if (this.tagName === "SELECT" && (node instanceof FakeOption || node.tagName === "OPTION")) {
        this.options.push(node);
      }
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.options = [];
    this.append(...nodes);
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    const optionIndex = this.options.indexOf(node);
    if (optionIndex >= 0) this.options.splice(optionIndex, 1);
  }
  remove() {
    if (this.parent) this.parent.removeChild(this);
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "href") this.href = String(value);
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "href") this.href = "";
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  select() {}
  querySelectorAll(selector) {
    const wanted = selector.toLowerCase();
    const found = [];
    const visit = (node) => {
      if (node instanceof FakeElement) {
        if (node.tagName.toLowerCase() === wanted) found.push(node);
        for (const child of node.children) visit(child);
      }
    };
    visit(this);
    return found;
  }
  allText() {
    const own = [this.textContent, this._value, ...this.attributes.values()].filter(Boolean).join("\n");
    const nested = this.children
      .map((child) => child instanceof FakeElement ? child.allText() : String(child?.text ?? ""))
      .filter(Boolean)
      .join("\n");
    return [own, nested].filter(Boolean).join("\n");
  }
}

function createDocument() {
  const elements = new Map();
  const idPattern = /<[^>]*\bid="([^"]+)"[^>]*>/g;
  for (const match of HTML.matchAll(idPattern)) {
    const id = match[1];
    const tagMatch = /^<\s*([a-zA-Z0-9-]+)/.exec(match[0]);
    const element = new FakeElement(tagMatch ? tagMatch[1] : "div", id);
    element.hidden = /\bhidden\b/.test(match[0]);
    const typeMatch = /\btype="([^"]+)"/.exec(match[0]);
    if (typeMatch) element.type = typeMatch[1];
    elements.set(id, element);
  }
  const body = new FakeElement("body");
  const document = {
    body,
    getElementById(id) {
      if (!elements.has(id)) {
        // Dynamically collect nodes only when the page actually asks for a known id.
        throw new Error("missing element #" + id);
      }
      return elements.get(id);
    },
    createElement(tagName) {
      const element = new FakeElement(tagName);
      element.parent = null;
      return element;
    },
    execCommand() {
      return false;
    },
  };
  const originalAppend = body.append.bind(body);
  body.append = (...nodes) => {
    for (const node of nodes) if (node instanceof FakeElement) node.parent = body;
    originalAppend(...nodes);
  };
  return { document, elements, body };
}

function createLocation(url) {
  const parsed = new URL(url);
  return {
    href: parsed.href,
    origin: parsed.origin,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
  };
}

function createHarness({ url, fetchImpl, clipboard } = {}) {
  const { document, elements, body } = createDocument();
  const location = createLocation(url ?? "https://core.example.test/");
  const historyCalls = [];
  const history = {
    replaceState(state, title, nextUrl) {
      historyCalls.push({ state, title, nextUrl });
      const parsed = new URL(nextUrl, location.href);
      location.href = parsed.href;
      location.pathname = parsed.pathname;
      location.search = parsed.search;
      location.hash = parsed.hash;
    },
  };
  const windowListeners = new Map();
  const windowObject = {
    addEventListener(type, listener) {
      const list = windowListeners.get(type) ?? [];
      list.push(listener);
      windowListeners.set(type, list);
    },
  };
  const copied = [];
  const navigatorObject = {
    clipboard: clipboard === undefined ? {
      async writeText(text) {
        copied.push(text);
      },
    } : clipboard,
  };
  let fetchCalls = 0;
  const calls = [];
  const fetch = async (path, options = {}) => {
    fetchCalls += 1;
    const bodyText = typeof options.body === "string" ? options.body : "";
    const parsedBody = bodyText ? JSON.parse(bodyText) : undefined;
    const call = { path, options, body: parsedBody, passwordAtCall: elements.get("noticePassword")?.value };
    calls.push(call);
    const response = await fetchImpl(call);
    return {
      status: response.status ?? 200,
      ok: (response.status ?? 200) >= 200 && (response.status ?? 200) < 300,
      async json() {
        return response.body;
      },
    };
  };
  const previous = {};
  const globals = {
    document,
    location,
    history,
    window: windowObject,
    navigator: navigatorObject,
    fetch,
    Option: FakeOption,
  };
  for (const key of Object.keys(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value: globals[key], configurable: true, writable: true });
  }
  const restore = () => {
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  };
  return {
    document,
    elements,
    body,
    location,
    historyCalls,
    windowObject,
    windowListeners,
    calls,
    copied,
    fetchCalls: () => fetchCalls,
    restore,
  };
}

let importCounter = 0;
async function loadPage(harness) {
  importCounter += 1;
  await import(pathToFileURL(JS_PATH).href + "?test=" + importCounter);
}

function ok(data) {
  return {
    status: 200,
    body: { ok: true, opId: "op_test", untrusted: true, completeness: "complete", gaps: [], data },
  };
}

function apiError(code, status = 400) {
  return {
    status,
    body: { ok: false, opId: "op_test", untrusted: true, completeness: "complete", gaps: [], error: { code, message: code } },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("正式网页复用现有入口并移除全局只读和单人试点误导", () => {
  for (const forbidden of ["只读接入", "本页面仅提供查询", "此页面只读", "单人试点", "团队通知需要管理员另行配置"]) {
    assert.equal(HTML.includes(forbidden), false, forbidden);
    assert.equal(SOURCE.includes(forbidden), false, forbidden);
  }
  const meta = /<meta\s+name="referrer"\s+content="no-referrer">/i.test(HTML);
  assert.equal(meta, true);
  for (const marker of [
    'id="noticeSection"', 'id="noticeBegin"', 'id="noticeStop"', 'id="noticeCompleteForm"',
    'id="noticeSubscribeForm"', 'id="noticePassword"', 'id="callbackCopyPanel"', 'id="copyCallbackUrl"',
  ]) {
    assert.ok(HTML.includes(marker), marker);
  }
  for (const endpoint of ["/v1/notice_status", "/v1/notice_begin", "/v1/notice_complete", "/v1/notice_subscribe", "/v1/notice_stop"]) {
    assert.ok(SOURCE.includes(endpoint), endpoint);
  }
  assert.doesNotMatch(SOURCE, /localStorage|sessionStorage|document\.cookie|console\./);
  assert.doesNotMatch(HTML, /<script>/, "生产 CSP 禁止内联脚本");
});

test("企微回调无原会话时立即清除地址参数并仅提供完整回调地址复制", async () => {
  const callbackUrl = `https://core.example.test/?code=secret-code-123&state=${STATE}`;
  const harness = createHarness({
    url: callbackUrl,
    fetchImpl: async () => { throw new Error("不应发起业务请求"); },
  });
  try {
    await loadPage(harness);
    assert.equal(harness.historyCalls.length, 1);
    assert.equal(harness.historyCalls[0].nextUrl, "/");
    assert.equal(harness.location.search, "");
    assert.equal(harness.location.href, "https://core.example.test/");
    assert.equal(harness.elements.get("callbackCopyPanel").hidden, false);
    assert.equal(harness.elements.get("noticeSection").hidden, true);
    const domDump = [...harness.elements.values()].map((element) => element.allText()).join("\n");
    assert.equal(domDump.includes("secret-code-123"), false);
    assert.equal(domDump.includes(STATE), false);

    await harness.elements.get("copyCallbackUrl").onclick();
    assert.deepEqual(harness.copied, [callbackUrl]);
    const copyStatus = harness.elements.get("callbackCopyStatus").textContent;
    assert.match(copyStatus, /已复制完整回调地址/);
    assert.equal(copyStatus.includes("secret-code-123"), false);
    assert.equal(harness.fetchCalls(), 0);
  } finally {
    harness.restore();
  }
});

test("登录后按实际权限显示，并可完成企微验证、显式订阅与停发", async () => {
  const token = "T".repeat(40);
  const products = [
    { id: 1, title: "产品一" },
    { id: 2, title: "产品二" },
  ];
  let capabilities = {
    version: "1.0.0",
    mode: "production",
    channel: "wecom",
    tools: [
      { name: "my_work", access: "read" },
      { name: "confirm_operation", access: "restricted" },
    ],
    actions: [
      { kind: "task.reschedule", access: "confirmation_required" },
      { kind: "task.create", access: "restricted" },
    ],
    unsupported: {},
    confirmation: "独立个人签名",
  };
  let status = {
    bound: false,
    subscribed: false,
    channelEnabled: true,
    productIds: [],
    events: [],
    availableProductIds: [1, 2],
    availableEvents: ["task_digest", "task_due", "task_assigned", "task_rescheduled"],
  };
  const subscribeGate = {};
  let subscribeResponse;
  const subscriptionAtFetch = {};
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      if (call.path === "/session/login") return ok({ account: call.body.account, token, expiresAt: Date.now() + 3600_000 });
      if (call.path === "/v1/whoami") return ok({ account: "alice", expiresAt: Date.now() + 3600_000, mode: "production" });
      if (call.path === "/v1/capabilities") return ok(capabilities);
      if (call.path === "/v1/query_products") return ok({ items: products, page: 1, limit: 100, total: 2, hasMore: false });
      if (call.path === "/v1/my_work") return ok({
        items: [], page: 1, limit: 20, total: 0, hasMore: false, pageStamp: "0".repeat(64),
      });
      if (call.path === "/v1/notice_status") return ok(status);
      if (call.path === "/v1/notice_begin") {
        return ok({
          authorizationUrl: "https://login.work.weixin.qq.com/wwlogin/sso/login?appid=ww-test&state=" + STATE,
          expiresAt: Date.now() + 300_000,
        });
      }
      if (call.path === "/v1/notice_complete") {
        assert.equal(call.body.code, "oauth-code-456");
        assert.equal(call.body.state, STATE);
        status = { ...status, bound: true };
        return ok(status);
      }
      if (call.path === "/v1/notice_subscribe") {
        subscriptionAtFetch.value = harness.elements.get("noticePassword").value;
        subscriptionAtFetch.body = call.body;
        await new Promise((resolve) => { subscribeGate.resolve = resolve; });
        status = {
          ...status,
          bound: true,
          subscribed: true,
          productIds: call.body.productIds,
          events: call.body.events,
        };
        subscribeResponse = ok(status);
        return subscribeResponse;
      }
      if (call.path === "/v1/notice_stop") {
        status = { ...status, subscribed: false, productIds: [], events: [] };
        return ok({ stopped: true });
      }
      throw new Error("unexpected path " + call.path);
    },
  });
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "login-password";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.equal(harness.elements.get("password").value, "");
    assert.equal(harness.elements.get("authBar").hidden, false);
    assert.equal(harness.elements.get("noticeSection").hidden, false);

    const summary = harness.elements.get("permissionSummary").textContent;
    assert.match(summary, /查询工具 1\/2 可用/);
    assert.match(summary, /task\.reschedule/);
    const badgeText = harness.elements.get("authBadges").children.map((item) => item.textContent).join(" | ");
    assert.match(badgeText, /变更授权 1 项/);
    assert.equal(badgeText.includes("只读"), false);
    assert.equal(harness.elements.get("noticeSubscribe").disabled, true);
    assert.equal(harness.elements.get("noticeProducts").children.length, 2);
    assert.match(harness.elements.get("noticeProducts").allText(), /#1 产品一/);
    assert.match(harness.elements.get("noticeEvents").allText(), /即将到期/);

    await harness.elements.get("noticeBegin").onclick();
    const beginCall = harness.calls.find((call) => call.path === "/v1/notice_begin");
    assert.ok(beginCall);
    assert.deepEqual(beginCall.body, {});
    assert.equal(beginCall.options.headers.Authorization, "Bearer " + token);
    assert.equal(harness.elements.get("noticeAuthPanel").hidden, false);
    assert.match(harness.elements.get("noticeAuthLink").href, /^https:\/\/login\.work\.weixin\.qq\.com\//);
    assert.match(harness.elements.get("noticeAuthExpiry").textContent, /有效期至/);

    harness.elements.get("noticeCallbackInput").value = `https://core.example.test/?code=oauth-code-456&state=${STATE}`;
    const completePromise = harness.elements.get("noticeCompleteForm").onsubmit({ preventDefault() {} });
    assert.equal(harness.elements.get("noticeCallbackInput").value, "");
    await completePromise;
    const completeCall = harness.calls.find((call) => call.path === "/v1/notice_complete");
    assert.ok(completeCall);
    assert.deepEqual(completeCall.body, { code: "oauth-code-456", state: STATE });
    assert.equal(harness.elements.get("noticeSubscribe").disabled, false);
    assert.match(harness.elements.get("noticeState").textContent, /企微身份已验证/);

    const badCount = harness.calls.length;
    harness.elements.get("noticeCallbackInput").value = `https://evil.example/?code=x&state=${STATE}`;
    await harness.elements.get("noticeCompleteForm").onsubmit({ preventDefault() {} });
    assert.equal(harness.calls.length, badCount);
    assert.equal(harness.elements.get("noticeCallbackInput").value, "");
    assert.match(harness.elements.get("noticeMessage").textContent, /同源/);

    const productInputs = harness.elements.get("noticeProducts").querySelectorAll("input");
    const eventInputs = harness.elements.get("noticeEvents").querySelectorAll("input");
    productInputs[0].checked = true;
    productInputs[1].checked = true;
    eventInputs[0].checked = true;
    eventInputs[1].checked = true;
    harness.elements.get("noticePassword").value = "notice-password";
    const subscribePromise = harness.elements.get("noticeSubscribeForm").onsubmit({ preventDefault() {} });
    assert.equal(harness.elements.get("noticePassword").value, "");
    const subscribeCall = harness.calls.find((call) => call.path === "/v1/notice_subscribe");
    assert.ok(subscribeCall);
    assert.equal(subscribeCall.path.startsWith("/"), true);
    assert.deepEqual(subscribeCall.body, {
      productIds: [1, 2],
      events: ["task_digest", "task_due"],
      password: "notice-password",
    });
    assert.equal(subscriptionAtFetch.value, "");
    assert.equal(subscribeCall.options.headers.Authorization, "Bearer " + token);
    subscribeGate.resolve();
    await subscribePromise;
    const panel = id => harness.elements.get(id);
    assert.equal(panel("wizard").hidden, true);
    assert.equal(panel("finish").hidden, false);
    assert.equal(panel("step4").className, "current");
    const choices = panel("sceneList").children.filter(item => item.onclick);
    assert.equal(choices.length, 10);
    const titles = new Set([panel("drawTitle").textContent]);
    for (let i = 1; i < choices.length; i++) {
      await panel("drawNext").onclick();
      titles.add(panel("drawTitle").textContent);
    }
    assert.equal(titles.size, 10);
    await panel("drawCopy").onclick();
    assert.match(panel("drawStatus").textContent, /已复制/);
    panel("moreScenes").onclick();
    assert.equal(panel("directory").hidden, false);
    assert.equal(panel("drawPrompt").textContent, panel("prompt").textContent);
    choices[3].onclick();
    panel("returnDeck").onclick();
    assert.equal(panel("directory").hidden, true);
    assert.equal(panel("drawTitle").textContent, "准备团队晨会");
    assert.equal(panel("sceneTitle").textContent, "准备团队晨会");
    assert.match(panel("prompt").textContent, /晨会提纲/);
    await panel("copy").onclick();
    assert.match(panel("copyStatus").textContent, /已复制/);
    panel("manage").onclick();
    assert.equal(panel("noticeSubscribeForm").hidden, false);
    assert.equal(panel("finish").hidden, true);
    panel("cancelEdit").onclick();
    assert.equal(panel("finish").hidden, false);
    panel("manage").onclick();
    assert.equal(harness.elements.get("noticePassword").value, "");
    assert.match(harness.elements.get("noticeState").textContent, /独立后台通知已授权/);
    assert.match(harness.elements.get("noticeState").textContent, /#1 产品一/);
    assert.equal(harness.elements.get("noticeMessage").textContent.includes("notice-password"), false);

    await harness.elements.get("noticeStop").onclick();
    const stopCall = harness.calls.find((call) => call.path === "/v1/notice_stop");
    assert.ok(stopCall);
    assert.deepEqual(stopCall.body, {});
    assert.equal(stopCall.options.headers.Authorization, "Bearer " + token);
    assert.match(harness.elements.get("noticeState").textContent, /尚未授权通知/);
    assert.match(harness.elements.get("noticeMessage").textContent, /已停止发送通知/);

    capabilities = {
      ...capabilities,
      actions: capabilities.actions.map((item) => ({ ...item, access: "restricted" })),
    };
    await harness.elements.get("recheck").onclick();
    const afterRecheck = harness.elements.get("authBadges").children.map((item) => item.textContent).join(" | ");
    assert.match(afterRecheck, /当前账号无写入授权/);
    assert.match(harness.elements.get("permissionSummary").textContent, /无写入授权/);
    assert.equal(afterRecheck.includes("只读"), false);
  } finally {
    harness.restore();
  }
});

test("未开放个人通知时按实际能力显示且不影响查询", async () => {
  const token = "U".repeat(40);
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      if (call.path === "/session/login") return ok({ account: "bob", token, expiresAt: Date.now() + 3600_000 });
      if (call.path === "/v1/whoami") return ok({ account: "bob", expiresAt: Date.now() + 3600_000, mode: "production" });
      if (call.path === "/v1/capabilities") {
        return ok({
          version: "1.0.0", mode: "production", channel: "disabled",
          tools: [{ name: "my_work", access: "read" }],
          actions: [{ kind: "task.create", access: "unsupported" }],
          unsupported: {}, confirmation: "独立个人签名",
        });
      }
      if (call.path === "/v1/query_products") return ok({ items: [{ id: 1, title: "产品一" }], page: 1, limit: 100, total: 1, hasMore: false });
      if (call.path === "/v1/my_work") return ok({
        items: [], page: 1, limit: 20, total: 0, hasMore: false, pageStamp: "1".repeat(64),
      });
      if (call.path === "/v1/notice_status") return apiError("UNSUPPORTED", 422);
      throw new Error("unexpected path " + call.path);
    },
  });
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.equal(harness.elements.get("controls").hidden, false);
    assert.equal(harness.elements.get("status").textContent.includes("当前筛选下暂无"), true);
    assert.equal(harness.elements.get("noticeState").textContent, "当前服务未开放本人通知接口。");
    const badgeText = harness.elements.get("authBadges").children.map((item) => item.textContent).join(" | ");
    assert.match(badgeText, /当前账号无写入授权/);
    assert.match(badgeText, /个人通知未开放/);
    assert.equal(harness.elements.get("noticeCompleteForm").hidden, true);
    assert.equal(harness.elements.get("noticeSubscribeForm").hidden, true);
  } finally {
    harness.restore();
  }
});

test("旧会话提交的企微验证响应不得把订阅产品渲染给新登录账号", async () => {
  const aliceToken = "A".repeat(40);
  const bobToken = "B".repeat(40);
  const aliceStatus = {
    bound: true,
    subscribed: true,
    channelEnabled: true,
    productIds: [1],
    events: ["task_digest"],
    availableProductIds: [1, 2],
    availableEvents: ["task_digest", "task_due"],
  };
  const bobStatus = {
    bound: false,
    subscribed: false,
    channelEnabled: true,
    productIds: [],
    events: [],
    availableProductIds: [2],
    availableEvents: ["task_due"],
  };
  const products = [{ id: 1, title: "甲产品" }, { id: 2, title: "乙产品" }];
  const capabilities = {
    version: "1.0.0",
    mode: "production",
    channel: "wecom",
    tools: [{ name: "my_work", access: "read" }],
    actions: [],
    unsupported: {},
    confirmation: "独立个人签名",
  };
  const completeGate = deferred();
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      const auth = call.options.headers?.Authorization ?? "";
      if (call.path === "/session/login") {
        return ok({
          account: call.body.account,
          token: call.body.account === "alice" ? aliceToken : bobToken,
          expiresAt: Date.now() + 3600_000,
        });
      }
      if (call.path === "/session/logout") return ok({ ok: true });
      const isAlice = auth === "Bearer " + aliceToken;
      if (call.path === "/v1/whoami") {
        return ok({ account: isAlice ? "alice" : "bob", expiresAt: Date.now() + 3600_000, mode: "production" });
      }
      if (call.path === "/v1/capabilities") return ok(capabilities);
      if (call.path === "/v1/query_products") {
        return ok({ items: products, page: 1, limit: 100, total: 2, hasMore: false });
      }
      if (call.path === "/v1/my_work") {
        return ok({ items: [], page: 1, limit: 20, total: 0, hasMore: false, pageStamp: "0".repeat(64) });
      }
      if (call.path === "/v1/notice_status") return ok(isAlice ? aliceStatus : bobStatus);
      if (call.path === "/v1/notice_complete") {
        await completeGate.promise;
        return ok({ ...aliceStatus, subscribed: true, productIds: [1] });
      }
      throw new Error("unexpected path " + call.path);
    },
  });
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "alice-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /独立后台通知已授权/);
    assert.match(harness.elements.get("noticeState").textContent, /#1 甲产品/);

    harness.elements.get("noticeCallbackInput").value = `https://core.example.test/?code=alice-code&state=${STATE}`;
    const pendingComplete = harness.elements.get("noticeCompleteForm").onsubmit({ preventDefault() {} });
    assert.ok(harness.calls.some((call) => call.path === "/v1/notice_complete"));

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "bob-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("authIdentity").textContent, /bob/);
    assert.match(harness.elements.get("noticeState").textContent, /尚未完成本人企微身份验证/);
    assert.match(harness.elements.get("noticeProducts").allText(), /#2 乙产品/);
    assert.equal(harness.elements.get("noticeProducts").allText().includes("甲产品"), false);

    completeGate.resolve();
    await pendingComplete;

    assert.match(harness.elements.get("authIdentity").textContent, /bob/);
    assert.match(harness.elements.get("noticeState").textContent, /尚未完成本人企微身份验证/);
    assert.match(harness.elements.get("noticeProducts").allText(), /#2 乙产品/);
    assert.equal(harness.elements.get("noticeProducts").allText().includes("甲产品"), false);
    assert.equal(harness.elements.get("noticeMessage").textContent, "");
    assert.equal(harness.elements.get("noticeMessage").hidden, true);
    const badgeText = harness.elements.get("authBadges").children.map((item) => item.textContent).join(" | ");
    assert.match(badgeText, /个人通知未验证/);
    assert.equal(badgeText.includes("个人通知已订阅"), false);
  } finally {
    harness.restore();
  }
});

test("旧会话在途的验证链接与订阅响应在会话切换后被丢弃", async () => {
  const aliceToken = "A".repeat(40);
  const bobToken = "B".repeat(40);
  const aliceStatus = {
    bound: true,
    subscribed: false,
    channelEnabled: true,
    productIds: [],
    events: [],
    availableProductIds: [1, 2],
    availableEvents: ["task_digest", "task_due"],
  };
  const bobStatus = {
    bound: false,
    subscribed: false,
    channelEnabled: true,
    productIds: [],
    events: [],
    availableProductIds: [2],
    availableEvents: ["task_due"],
  };
  const products = [{ id: 1, title: "甲产品" }, { id: 2, title: "乙产品" }];
  const capabilities = {
    version: "1.0.0",
    mode: "production",
    channel: "wecom",
    tools: [{ name: "my_work", access: "read" }],
    actions: [],
    unsupported: {},
    confirmation: "独立个人签名",
  };
  const aliceBeginGate = deferred();
  const bobBeginGate = deferred();
  const subscribeGate = deferred();
  let beginCalls = 0;
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      const auth = call.options.headers?.Authorization ?? "";
      if (call.path === "/session/login") {
        return ok({
          account: call.body.account,
          token: call.body.account === "alice" ? aliceToken : bobToken,
          expiresAt: Date.now() + 3600_000,
        });
      }
      if (call.path === "/session/logout") return ok({ ok: true });
      const isAlice = auth === "Bearer " + aliceToken;
      if (call.path === "/v1/whoami") {
        return ok({ account: isAlice ? "alice" : "bob", expiresAt: Date.now() + 3600_000, mode: "production" });
      }
      if (call.path === "/v1/capabilities") return ok(capabilities);
      if (call.path === "/v1/query_products") {
        return ok({ items: products, page: 1, limit: 100, total: 2, hasMore: false });
      }
      if (call.path === "/v1/my_work") {
        return ok({ items: [], page: 1, limit: 20, total: 0, hasMore: false, pageStamp: "3".repeat(64) });
      }
      if (call.path === "/v1/notice_status") return ok(isAlice ? aliceStatus : bobStatus);
      if (call.path === "/v1/notice_begin") {
        beginCalls += 1;
        await (isAlice ? aliceBeginGate.promise : bobBeginGate.promise);
        return ok({
          authorizationUrl: "https://login.work.weixin.qq.com/wwlogin/sso/login?appid=ww-test&state=" + STATE,
          expiresAt: Date.now() + 300_000,
        });
      }
      if (call.path === "/v1/notice_subscribe") {
        await subscribeGate.promise;
        return ok({
          ...aliceStatus,
          bound: true,
          subscribed: true,
          productIds: call.body.productIds,
          events: call.body.events,
        });
      }
      throw new Error("unexpected path " + call.path);
    },
  });
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "alice-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    const pendingBegin = harness.elements.get("noticeBegin").onclick();
    assert.equal(beginCalls, 1);

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "bob-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /尚未完成本人企微身份验证/);

    aliceBeginGate.resolve();
    await pendingBegin;
    assert.equal(harness.elements.get("noticeAuthPanel").hidden, true);
    assert.equal(harness.elements.get("noticeAuthLink").href, "");
    assert.equal(harness.elements.get("noticeMessage").textContent, "");

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "alice-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    const productInputs = harness.elements.get("noticeProducts").querySelectorAll("input");
    productInputs[0].checked = true;
    const eventInputs = harness.elements.get("noticeEvents").querySelectorAll("input");
    eventInputs[0].checked = true;
    harness.elements.get("noticePassword").value = "alice-notice-pw";
    const pendingSubscribe = harness.elements.get("noticeSubscribeForm").onsubmit({ preventDefault() {} });
    assert.ok(harness.calls.some((call) => call.path === "/v1/notice_subscribe"));

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "bob-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    harness.elements.get("noticePassword").value = "bob-typed";
    const pendingBobBegin = harness.elements.get("noticeBegin").onclick();
    assert.equal(beginCalls, 2);
    assert.equal(harness.elements.get("noticeBegin").disabled, true);

    subscribeGate.resolve();
    await pendingSubscribe;
    assert.equal(harness.elements.get("noticePassword").value, "bob-typed");
    assert.equal(harness.elements.get("noticeBegin").disabled, true);
    assert.match(harness.elements.get("noticeMessage").textContent, /正在生成企微身份验证链接/);
    assert.match(harness.elements.get("noticeState").textContent, /尚未完成本人企微身份验证/);
    assert.match(harness.elements.get("noticeProducts").allText(), /#2 乙产品/);
    assert.equal(harness.elements.get("noticeProducts").allText().includes("甲产品"), false);

    bobBeginGate.resolve();
    await pendingBobBegin;
    assert.equal(harness.elements.get("noticeAuthPanel").hidden, false);
  } finally {
    harness.restore();
  }
});

test("旧会话通知请求返回鉴权错误不得撤销新登录会话", async () => {
  const aliceToken = "A".repeat(40);
  const bobToken = "B".repeat(40);
  const readyStatus = {
    bound: true,
    subscribed: false,
    channelEnabled: true,
    productIds: [],
    events: [],
    availableProductIds: [1],
    availableEvents: ["task_digest"],
  };
  const capabilities = {
    version: "1.0.0",
    mode: "production",
    channel: "wecom",
    tools: [{ name: "my_work", access: "read" }],
    actions: [],
    unsupported: {},
    confirmation: "独立个人签名",
  };
  const completeGate = deferred();
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      const auth = call.options.headers?.Authorization ?? "";
      if (call.path === "/session/login") {
        return ok({
          account: call.body.account,
          token: call.body.account === "alice" ? aliceToken : bobToken,
          expiresAt: Date.now() + 3600_000,
        });
      }
      if (call.path === "/session/logout") return ok({ ok: true });
      const isAlice = auth === "Bearer " + aliceToken;
      if (call.path === "/v1/whoami") {
        return ok({ account: isAlice ? "alice" : "bob", expiresAt: Date.now() + 3600_000, mode: "production" });
      }
      if (call.path === "/v1/capabilities") return ok(capabilities);
      if (call.path === "/v1/query_products") {
        return ok({ items: [{ id: 1, title: "产品一" }], page: 1, limit: 100, total: 1, hasMore: false });
      }
      if (call.path === "/v1/my_work") {
        return ok({ items: [], page: 1, limit: 20, total: 0, hasMore: false, pageStamp: "4".repeat(64) });
      }
      if (call.path === "/v1/notice_status") return ok(readyStatus);
      if (call.path === "/v1/notice_complete") {
        await completeGate.promise;
        return apiError("AUTH_CHANGED", 401);
      }
      throw new Error("unexpected path " + call.path);
    },
  });
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "alice-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    harness.elements.get("noticeCallbackInput").value = `https://core.example.test/?code=alice-code&state=${STATE}`;
    const pendingComplete = harness.elements.get("noticeCompleteForm").onsubmit({ preventDefault() {} });

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "bob-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    const bobStateBefore = harness.elements.get("noticeState").textContent;

    completeGate.resolve();
    await pendingComplete;

    assert.equal(harness.elements.get("login").hidden, true);
    assert.equal(harness.elements.get("authBar").hidden, false);
    assert.equal(harness.elements.get("noticeSection").hidden, false);
    assert.match(harness.elements.get("authIdentity").textContent, /bob/);
    assert.equal(harness.elements.get("noticeState").textContent, bobStateBefore);
    assert.equal(harness.elements.get("noticeMessage").textContent, "");
    assert.doesNotMatch(harness.elements.get("status").textContent, /已清除本页全部数据/);
  } finally {
    harness.restore();
  }
});

test("旧会话在途的停发请求在每次 await 后都被丢弃", async () => {
  const aliceToken = "A".repeat(40);
  const bobToken = "B".repeat(40);
  const aliceStatus = {
    bound: true,
    subscribed: true,
    channelEnabled: true,
    productIds: [1],
    events: ["task_digest"],
    availableProductIds: [1, 2],
    availableEvents: ["task_digest", "task_due"],
  };
  const bobStatus = {
    bound: true,
    subscribed: true,
    channelEnabled: true,
    productIds: [2],
    events: ["task_digest"],
    availableProductIds: [2],
    availableEvents: ["task_digest", "task_due"],
  };
  const products = [{ id: 1, title: "甲产品" }, { id: 2, title: "乙产品" }];
  const capabilities = {
    version: "1.0.0",
    mode: "production",
    channel: "wecom",
    tools: [{ name: "my_work", access: "read" }],
    actions: [],
    unsupported: {},
    confirmation: "独立个人签名",
  };
  const firstStopGate = deferred();
  const refreshGate = deferred();
  let gateFirstStop = true;
  let gateRefresh = false;
  let markRefreshStarted = null;
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      const auth = call.options.headers?.Authorization ?? "";
      if (call.path === "/session/login") {
        return ok({
          account: call.body.account,
          token: call.body.account === "alice" ? aliceToken : bobToken,
          expiresAt: Date.now() + 3600_000,
        });
      }
      if (call.path === "/session/logout") return ok({ ok: true });
      const isAlice = auth === "Bearer " + aliceToken;
      if (call.path === "/v1/whoami") {
        return ok({ account: isAlice ? "alice" : "bob", expiresAt: Date.now() + 3600_000, mode: "production" });
      }
      if (call.path === "/v1/capabilities") return ok(capabilities);
      if (call.path === "/v1/query_products") {
        return ok({ items: products, page: 1, limit: 100, total: 2, hasMore: false });
      }
      if (call.path === "/v1/my_work") {
        return ok({ items: [], page: 1, limit: 20, total: 0, hasMore: false, pageStamp: "5".repeat(64) });
      }
      if (call.path === "/v1/notice_status") {
        if (isAlice && gateRefresh) {
          gateRefresh = false;
          if (markRefreshStarted) markRefreshStarted();
          await refreshGate.promise;
          return ok({ ...aliceStatus, subscribed: false, productIds: [], events: [] });
        }
        return ok(isAlice ? aliceStatus : bobStatus);
      }
      if (call.path === "/v1/notice_stop") {
        if (gateFirstStop) {
          gateFirstStop = false;
          await firstStopGate.promise;
        }
        return ok({ stopped: true });
      }
      throw new Error("unexpected path " + call.path);
    },
  });
  const bobStatusCalls = () => harness.calls.filter((call) =>
    call.path === "/v1/notice_status" && call.options.headers?.Authorization === "Bearer " + bobToken
  ).length;
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "alice-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /#1 甲产品/);

    const pendingFirstStop = harness.elements.get("noticeStop").onclick();
    assert.ok(harness.calls.some((call) => call.path === "/v1/notice_stop"));
    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "bob-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /#2 乙产品/);
    const bobCallsAfterLogin = bobStatusCalls();

    firstStopGate.resolve();
    await pendingFirstStop;
    assert.equal(bobStatusCalls(), bobCallsAfterLogin);
    assert.match(harness.elements.get("noticeState").textContent, /#2 乙产品/);
    assert.equal(harness.elements.get("noticeMessage").textContent, "");

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "alice";
    harness.elements.get("password").value = "alice-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /#1 甲产品/);
    gateRefresh = true;
    const refreshStarted = new Promise((resolve) => { markRefreshStarted = resolve; });
    const pendingSecondStop = harness.elements.get("noticeStop").onclick();
    await refreshStarted;

    await harness.elements.get("logout").onclick();
    harness.elements.get("account").value = "bob";
    harness.elements.get("password").value = "bob-pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /#2 乙产品/);

    refreshGate.resolve();
    await pendingSecondStop;
    assert.match(harness.elements.get("authIdentity").textContent, /bob/);
    assert.match(harness.elements.get("noticeState").textContent, /独立后台通知已授权/);
    assert.match(harness.elements.get("noticeState").textContent, /#2 乙产品/);
    assert.equal(harness.elements.get("noticeState").textContent.includes("甲产品"), false);
    assert.equal(harness.elements.get("noticeProducts").allText().includes("甲产品"), false);
    assert.equal(harness.elements.get("noticeMessage").textContent, "");
  } finally {
    harness.restore();
  }
});

for (const [statusCode,coreValid] of [[401,true],[401,false],[503,true]]) test("通知状态故障清除旧数据并按 Core 会话保留停发 "+statusCode+" "+coreValid, async () => {
  const token = "C".repeat(40);
  let statusAvailable = false;
  let nativeDown = false;
  const stopCalls = [];
  const harness = createHarness({
    url: "https://core.example.test/",
    fetchImpl: async (call) => {
      if (call.path === "/session/login") return ok({ account: call.body.account, token, expiresAt: Date.now() + 3600_000 });
      if (call.path === "/v1/notice_session") return coreValid ? ok({canStop:true}) : apiError("UNAUTHORIZED",401);
      if (nativeDown && call.path === "/v1/whoami") return apiError("UNAUTHORIZED",401);
      if (call.path === "/v1/whoami") return ok({ account: "carol", expiresAt: Date.now() + 3600_000, mode: "production" });
      if (call.path === "/v1/capabilities") {
        return ok({
          version: "1.0.0", mode: "production", channel: "wecom",
          tools: [{ name: "my_work", access: "read" }],
          actions: [], unsupported: {}, confirmation: "独立个人签名",
        });
      }
      if (call.path === "/v1/query_products") {
        return ok({ items: [{ id: 1, title: "产品一" }], page: 1, limit: 100, total: 1, hasMore: false });
      }
      if (call.path === "/v1/my_work") {
        return ok({ items: [{id:731,kind:"task",title:"旧任务",productId:1}], page: 1, limit: 20, total: 1, hasMore: false, pageStamp: "6".repeat(64) });
      }
      if (call.path === "/v1/get_detail") return ok({id:731,kind:"task",title:"旧任务",productId:1});
      if (call.path === "/v1/notice_status") {
        if (!statusAvailable) return apiError(statusCode===401?"UNAUTHORIZED":"UPSTREAM_UNAVAILABLE", statusCode);
        return ok({
          bound: true, subscribed: false, channelEnabled: true,
          productIds: [], events: [],
          availableProductIds: [1], availableEvents: ["task_digest"],
        });
      }
      if (call.path === "/v1/notice_stop") {
        stopCalls.push({ body: call.body, auth: call.options.headers.Authorization });
        return ok({ stopped: true });
      }
      throw new Error("unexpected path " + call.path);
    },
  });
  try {
    await loadPage(harness);
    harness.elements.get("account").value = "carol";
    harness.elements.get("password").value = "pw";
    await harness.elements.get("login").onsubmit({ preventDefault() {} });
    assert.match(harness.elements.get("noticeState").textContent, /通知状态暂不可用/);
    assert.equal(harness.elements.get("noticeStop").disabled, false);

    if(statusCode===401){
      const get=id=>harness.elements.get(id);
      get("items").children[0].children[1].listeners.get("click")[0]();
      await new Promise(resolve=>setImmediate(resolve));
      assert.match(get("detailTitle").textContent, /#731/);
      assert.match(get("authIdentity").textContent, /carol/);
      nativeDown=true;
      await harness.elements.get("recheck").onclick();
      for(const id of ["detailTitle","authIdentity","detailStatus","noticeAuthExpiry","account"])
        assert.equal(id==="account"?get(id).value:get(id).textContent,"",id);
      for(const id of ["authBadges","detailGrid","items","noticeProducts","noticeEvents"])
        assert.equal(get(id).children.length,0,id);
      assert.equal(get("noticeSection").hidden,!coreValid);
      if(!coreValid){
        assert.equal(get("login").hidden,false);
        assert.equal(stopCalls.length,0);
        return;
      }
      assert.equal(harness.elements.get("controls").hidden,true);
      assert.equal(harness.elements.get("noticeStop").disabled,false);
    }
    await harness.elements.get("noticeStop").onclick();
    assert.equal(stopCalls.length, 1);
    assert.deepEqual(stopCalls[0].body, {});
    assert.equal(stopCalls[0].auth, "Bearer " + token);
    assert.equal(harness.elements.get("noticeMessage").textContent, "已停止发送通知。");
    assert.match(harness.elements.get("noticeState").textContent, /通知状态暂不可用/);
    assert.equal(harness.elements.get("noticeStop").disabled, false);

    statusAvailable = true;
    await harness.elements.get("noticeStop").onclick();
    assert.equal(stopCalls.length, 2);
    assert.match(harness.elements.get("noticeState").textContent, nativeDown ? /仅保留停发和退出功能/ : /企微身份已验证，尚未授权通知/);
    assert.equal(harness.elements.get("noticeMessage").textContent, "已停止发送通知。");
  } finally {
    harness.restore();
  }
});
