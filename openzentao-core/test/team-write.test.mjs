import test from "node:test";
import assert from "node:assert/strict";
import { keys, signPreview } from "../dist/core/trust.js";
import { Store } from "../dist/core/store.js";
import { Authority } from "../dist/core/trust.js";
import { Sessions } from "../dist/services/sessions.js";
import { Application } from "../dist/services/application.js";
import { ZenTao, teamWriteActions } from "../dist/api/native.js";
import { productionWrite } from "../dist/api/write.js";
import { allowsTeamWrite } from "../dist/api/team-write.js";

const ORIGIN = "https://native.example.invalid";
const NATIVE_TOKEN = "native-token-alice-0123456789";
const NOW = Date.parse("2026-12-16T10:00:00+08:00");
const TODAY = "2026-12-16";
const ALL_ACTIONS = [...teamWriteActions, "story.handoff"];
const ALL_KINDS = ["product", "member", "execution", "story", "task", "plan", "bug", "build", "release"];

const createChange = {
  kind: "task.create", storyId: 101, executionId: 11, title: "实现登录",
  assignedTo: "alice", deadline: "2030-05-12", estimate: 3,
};

function snapshotRows() {
  const common = { gaps: [], allowed: ALL_ACTIONS, revision: "1" };
  const product = (id) => ({ ...common, kind: "product", id, productId: id, title: "产品 " + id, status: "active" });
  const member = (id, productId, account) => ({ ...common, kind: "member", id, productId, title: account, status: "active", account });
  const execution = (id, productId, projectId, storyIds, memberAccounts) => ({
    ...common, kind: "execution", id, productId, title: "迭代", status: "doing", projectId,
    projectVisible: true, storyIds, memberAccounts, begin: "2025-01-01", end: "2031-12-31",
  });
  const story = (id, productId, title, extra = {}) => ({
    ...common, kind: "story", id, productId, title, status: "active", type: "story", category: "feature",
    stage: "developing", assignedTo: "bob", openedBy: "alice", storyVersion: 1, planIds: [],
    executionIds: [11], relatedIds: [], spec: "旧描述", verify: "旧验收", ...extra,
  });
  const task = (id, productId, extra = {}) => ({
    ...common, kind: "task", id, productId, title: "实现任务", status: "wait", type: "devel",
    assignedTo: "alice", openedBy: "alice", storyId: 102, executionId: 11, parentId: null,
    storyVersion: 1, deadline: "2030-03-01", estimate: 4, mode: "single", isParent: false,
    deadlineEvents: [], assignmentId: null, ...extra,
  });
  return [
    product(1), product(2),
    member(1, 1, "alice"), member(2, 1, "bob"),
    execution(11, 1, 10, [101, 102], ["alice", "bob"]),
    story(101, 1, "功能需求一", { assignedTo: "bob", openedBy: "alice", relatedIds: [102] }),
    story(102, 1, "功能需求二", { assignedTo: "alice", openedBy: "alice" }),
    task(201, 1),
    { ...common, kind: "story", id: 108, productId: 2, title: "产品二需求", status: "active", type: "story",
      category: "feature", stage: "developing", assignedTo: "dave", openedBy: "dave", storyVersion: 1,
      planIds: [], executionIds: [], relatedIds: [], spec: "产品二描述", verify: "产品二验收" },
  ];
}

function snapshot(extra = {}) {
  return { account: "alice", revision: "rev-1", visibility: "vis-1", rows: snapshotRows(),
    nativeProducts: [1, 2], gaps: [], unavailable: [], ...extra };
}

function principal(extra = {}) {
  return {
    account: "alice", sessionId: "sess-1", nativeToken: NATIVE_TOKEN, expiresAt: NOW + 86400000,
    grants: [{ productId: 1, reads: ALL_KINDS, actions: [...teamWriteActions] }],
    purpose: "personal", ...extra,
  };
}

test("生产写入默认关闭，启用回调可动态开关且始终排除设计移交", async () => {
  const off = new ZenTao(ORIGIN, () => NOW, "production");
  assert.deepEqual(off.verified, []);
  assert.deepEqual(await off.write(principal(), createChange, snapshot(), "op.0", TODAY),
    { status: "failed", code: "UNSUPPORTED" });
  assert.deepEqual(await off.comment(principal(), 201, "客户调整上线", 9001, () => {}),
    { status: "failed", code: "UNSUPPORTED" });
  assert.equal(off.calls, 0);

  let enabled = false;
  const gateway = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
    { productionWrites: () => enabled });
  assert.deepEqual(gateway.verified, []);
  enabled = true;
  assert.deepEqual([...gateway.verified], [...teamWriteActions]);
  assert.equal(gateway.verified.length, 7);
  assert.equal(gateway.verified.includes("story.handoff"), false);
  enabled = false;
  assert.deepEqual(gateway.verified, []);

  const broken = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
    { productionWrites: () => { throw new Error("bad policy"); } });
  assert.deepEqual(broken.verified, []);
});

test("正式写入只接受独立可信 HTTPS 源，非法源在发出前拒绝", async () => {
  for (const bad of [
    "http://native.example.invalid", "https://localhost", "https://127.0.0.1",
    "https://native.example.invalid/", "https://native.example.invalid/zentao",
    "https://user@native.example.invalid", "https://native.example.invalid?x=1",
  ]) {
    assert.throws(() => new ZenTao(bad, () => NOW, "production"), /正式禅道需要独立可信 HTTPS 源/);
  }
  let calls = 0;
  const fetcher = async () => { calls++; throw new Error("must not send"); };
  await assert.rejects(
    () => productionWrite("http://127.0.0.1:1234", principal(), createChange, snapshot(), "op.0", TODAY, { fetch: fetcher }),
    /正式禅道需要独立可信 HTTPS 源/,
  );
  assert.equal(calls, 0);
});

test("人员×产品×动作显式授权，未授权产品、动作、账号或用途均不派发", async () => {
  const before = snapshot();
  const onlyCreate = principal({ grants: [{ productId: 1, reads: ALL_KINDS, actions: ["task.create"] }] });
  assert.equal(allowsTeamWrite(onlyCreate, createChange, before), true);
  assert.equal(allowsTeamWrite(onlyCreate, {
    kind: "story.edit", storyId: 101, title: "新标题", spec: "新描述", verify: "新验收",
  }, before), false);
  const wrongProduct = principal({ grants: [{ productId: 2, reads: ALL_KINDS, actions: ["task.create"] }] });
  assert.equal(allowsTeamWrite(wrongProduct, createChange, before), false);
  const wrongAccount = principal({ account: "bob", grants: [{ productId: 1, reads: ALL_KINDS, actions: ["task.create"] }] });
  assert.equal(allowsTeamWrite(wrongAccount, createChange, before), false);
  const handoff = { kind: "story.handoff", storyId: 104, featureId: 101, assignedTo: "bob" };
  const handoffGrant = principal({ grants: [{ productId: 1, reads: ALL_KINDS, actions: ["story.handoff"] }] });
  assert.equal(allowsTeamWrite(handoffGrant, handoff, before), false);
  const nonPersonal = principal({ purpose: "recipient", grants: [{ productId: 1, reads: ALL_KINDS, actions: ["task.create"] }] });
  assert.equal(allowsTeamWrite(nonPersonal, createChange, before), false);

  let calls = 0;
  const fetcher = async () => { calls++; throw new Error("must not send"); };
  const gateway = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
    { productionWrites: () => true, fetch: fetcher });
  assert.deepEqual(await gateway.write(onlyCreate, {
    kind: "story.edit", storyId: 101, title: "新标题", spec: "新描述", verify: "新验收",
  }, before, "op.1", TODAY), { status: "failed", code: "FORBIDDEN" });
  assert.deepEqual(await gateway.write(handoffGrant, handoff, before, "op.2", TODAY),
    { status: "failed", code: "UNSUPPORTED" });
  assert.deepEqual(await gateway.write(wrongProduct, createChange, before, "op.3", TODAY),
    { status: "failed", code: "FORBIDDEN" });
  assert.equal(gateway.calls, 0);
  assert.equal(calls, 0);

  const direct = await productionWrite(ORIGIN, handoffGrant, handoff, before, "op.4", TODAY, { fetch: fetcher });
  assert.deepEqual(direct, { status: "failed", code: "UNSUPPORTED" });
  assert.equal(calls, 0);
});

const protocolCases = [
  {
    name: "task.create",
    change: createChange,
    method: "POST",
    url: "/api.php/v2/task/create?executionID=11&storyID=101",
    headers: (calls) => calls,
    body: {
      execution: 11, story: 101, module: 0, name: "实现登录", type: "devel", assignedTo: "alice",
      pri: 3, estStarted: TODAY, deadline: "2030-05-12", desc: "", estimate: 3,
    },
    response: { status: 201, body: {
      id: 901, execution: 11, story: 101, name: "实现登录", type: "devel",
      assignedTo: { account: "alice" }, deadline: "2030-05-12", estimate: 3,
    } },
    id: 901,
  },
  {
    name: "task.reschedule",
    change: { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01", reason: "客户调整上线" },
    method: "PUT",
    url: "/api.php/v1/tasks/201",
    body: { deadline: "2030-06-01" },
    response: { body: { id: 201, deadline: "2030-06-01" } },
    id: 201,
  },
  {
    name: "task.relink",
    change: { kind: "task.relink", taskId: 201, storyId: 101 },
    method: "PUT",
    url: "/api.php/v1/tasks/201",
    body: { story: 101 },
    response: { body: { id: 201, story: 101 } },
    id: 201,
  },
  {
    name: "task.assign",
    change: { kind: "task.assign", taskId: 201, assignedTo: "bob" },
    method: "PUT",
    url: "/api.php/v1/tasks/201",
    body: { assignedTo: "bob" },
    response: { body: { id: 201, assignedTo: { account: "bob" } } },
    id: 201,
  },
  {
    name: "story.create",
    change: { kind: "story.create", productId: 1, title: "新需求", spec: "新描述", verify: "新验收",
      assignedTo: "bob", category: "feature" },
    method: "POST",
    url: "/api.php/v2/story/create?productID=1",
    body: {
      product: 1, type: "story", module: 0, modules: [0], plans: [0], branches: [0], title: "新需求",
      category: "feature", pri: 3, estimate: 0, spec: "新描述", verify: "新验收",
      assignedTo: "bob", reviewer: [], status: "draft",
    },
    response: { body: { id: 301, status: "success", product: 1, title: "新需求", spec: "新描述",
      verify: "新验收", category: "feature", type: "story", assignedTo: "bob" } },
    id: 301,
  },
  {
    name: "story.edit",
    change: { kind: "story.edit", storyId: 101, title: "新标题", spec: "新描述", verify: "新验收" },
    method: "POST",
    url: "/api.php/v1/stories/101/change",
    body: { title: "新标题", spec: "新描述", verify: "新验收" },
    response: { body: { id: 101, title: "新标题", spec: "新描述", verify: "新验收" } },
    id: 101,
  },
  {
    name: "story.assign",
    change: { kind: "story.assign", storyId: 101, assignedTo: "alice" },
    method: "POST",
    url: "/api.php/v1/stories/101/assign",
    body: { assignedTo: "alice" },
    response: { body: { id: 101, assignedTo: { account: "alice" } } },
    id: 101,
  },
];

test("七类正式写入经隔离协议替身核对端点、白名单字段与单 Token 头", async () => {
  for (const item of protocolCases) {
    const calls = [];
    const fetcher = async (target, init) => {
      calls.push({ url: String(target), method: init.method, headers: init.headers, body: JSON.parse(String(init.body)) });
      return Response.json(item.response.body, { status: item.response.status ?? 200 });
    };
    const gateway = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
      { productionWrites: () => true, fetch: fetcher });
    const result = await gateway.write(principal(), item.change, snapshot(), "op.protocol", TODAY);
    assert.deepEqual(result, { status: "accepted", id: item.id }, item.name);
    assert.equal(calls.length, 1, item.name);
    assert.equal(calls[0].url, ORIGIN + item.url, item.name);
    assert.equal(calls[0].method, item.method, item.name);
    assert.equal(calls[0].headers.Token, NATIVE_TOKEN, item.name);
    assert.equal(calls[0].headers.Authorization, undefined, item.name);
    assert.equal(calls[0].headers.Cookie, undefined, item.name);
    assert.deepEqual(calls[0].body, item.body, item.name);
    assert.equal(gateway.calls, 1, item.name);
  }
});

test("正式适配协议替身区分拒绝、不匹配与未知，且不重复派发", async () => {
  let mode = "mismatch";
  const calls = [];
  const fetcher = async (target, init) => {
    calls.push({ url: String(target), method: init.method, body: JSON.parse(String(init.body)) });
    if (mode === "mismatch") return Response.json({ id: 201, deadline: "2030-06-02" });
    if (mode === "reject") return Response.json({ error: "nope" }, { status: 400 });
    if (mode === "fail") return Response.json({ result: "fail" });
    if (mode === "500") return Response.json({ error: "boom" }, { status: 500 });
    return Response.json({ id: 201, deadline: "2030-06-01" });
  };
  const gateway = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
    { productionWrites: () => true, fetch: fetcher });
  const change = protocolCases[1].change;

  assert.deepEqual(await gateway.write(principal(), change, snapshot(), "op.a", TODAY),
    { status: "unknown", id: 201 });
  mode = "reject";
  assert.deepEqual(await gateway.write(principal(), change, snapshot(), "op.b", TODAY),
    { status: "failed", code: "NATIVE_REJECTED" });
  mode = "fail";
  assert.deepEqual(await gateway.write(principal(), change, snapshot(), "op.c", TODAY),
    { status: "failed", code: "NATIVE_REJECTED" });
  mode = "500";
  assert.deepEqual(await gateway.write(principal(), change, snapshot(), "op.d", TODAY),
    { status: "unknown", id: 201 });
  assert.equal(calls.length, 4);
  assert.equal(gateway.calls, 4);
});

test("生产改期原因备注走正式 HTTPS 协议，默认关闭时拒绝", async () => {
  let captured;
  const fetcher = async (target, init) => {
    captured = { url: String(target), method: init.method, headers: init.headers, body: JSON.parse(String(init.body)) };
    return Response.json({ status: "success", data: 501 });
  };
  const gateway = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
    { productionWrites: () => true, fetch: fetcher });
  let checked = 0;
  const result = await gateway.comment(principal(), 201, "客户调整上线", 9001, () => { checked++; });
  assert.deepEqual(result, { status: "accepted", id: 501 });
  assert.equal(checked, 1);
  assert.equal(captured.url, ORIGIN + "/api.php/v2/action/comment?objectType=task&objectID=201");
  assert.equal(captured.method, "POST");
  assert.equal(captured.headers.Token, NATIVE_TOKEN);
  assert.deepEqual(captured.body, { comment: "改期原因（动作 #9001）：客户调整上线" });
});

function productionStub(options = {}) {
  const state = {
    rows: structuredClone(options.rows ?? snapshotRows()),
    revision: "rev-1",
    visibility: "vis-1",
  };
  const requests = [];
  const writes = [];
  let nextId = 901;
  let pendingCreate = null;
  const json = (body, status = 200) => Response.json(body, { status });
  const createRow = (body, id) => ({
    gaps: [], allowed: ALL_ACTIONS, revision: "1", kind: "task", id, productId: 1,
    title: body.name, status: "wait", assignedTo: body.assignedTo, openedBy: "alice",
    storyId: body.story, executionId: body.execution, parentId: body.parent ?? null,
    storyVersion: 1, type: "devel", deadline: body.deadline, estimate: body.estimate,
    mode: "single", isParent: false, deadlineEvents: [], assignmentId: null,
  });
  const fetcher = async (target, init = {}) => {
    const url = new URL(String(target));
    const method = init.method ?? "GET";
    const headers = init.headers ?? {};
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url: url.href, method, headers, body });
    if (url.origin !== ORIGIN) throw new Error("unexpected origin");
    if (method === "POST" && url.pathname === "/api.php/v1/tokens") {
      if (body?.account !== "alice" || body?.password !== "synthetic-password") return json({ error: "bad" }, 401);
      return json({ token: NATIVE_TOKEN });
    }
    if (method === "GET" && url.pathname === "/api.php/v2/my/oztcore") {
      const part = url.searchParams.get("part");
      if (part === "check") return json({ account: "alice", revision: state.revision, visibility: state.visibility });
      if (part === "snapshot") return json({
        account: "alice", revision: state.revision, visibility: state.visibility,
        nativeProducts: options.nativeProducts ?? [1], rows: structuredClone(state.rows), gaps: [], unavailable: [],
      });
    }
    if (method === "POST" && url.pathname === "/api.php/v2/task/create") {
      writes.push({ url: url.href, body });
      const id = nextId++;
      const row = createRow(body, id);
      if (options.holdReadback) pendingCreate = { row };
      else { state.rows.push(row); state.visibility = "vis-after-create"; }
      return json({ status: "success", id, execution: body.execution, story: body.story, name: body.name,
        type: "devel", assignedTo: { account: body.assignedTo }, deadline: body.deadline, estimate: body.estimate }, 201);
    }
    if (method === "PUT" && url.pathname === "/api.php/v1/tasks/201") {
      writes.push({ url: url.href, body });
      const task = state.rows.find((row) => row.kind === "task" && row.id === 201);
      if (body.deadline !== undefined) {
        const from = task.deadline;
        task.deadline = body.deadline;
        (task.deadlineEvents ??= []).push({ actionId: 9001, actor: "alice", at: NOW, from, to: body.deadline, reason: null });
        state.visibility = "vis-after-reschedule";
        return json({ id: 201, deadline: body.deadline });
      }
      throw new Error("unexpected task update");
    }
    if (method === "POST" && url.pathname === "/api.php/v2/action/comment") {
      writes.push({ url: url.href, body });
      return json({ status: "success", data: 501 });
    }
    throw new Error("unexpected request " + method + " " + url.href);
  };
  return {
    state, requests, writes, fetcher,
    releaseReadback() {
      if (!pendingCreate) return;
      state.rows.push(pendingCreate.row);
      pendingCreate = null;
      state.visibility = "vis-after-release";
    },
  };
}

function productionService(t, options = {}) {
  const { privateKey, publicKey } = keys();
  const policy = {
    origin: ORIGIN, accounts: [], revoked: [], reads: ALL_KINDS, productIds: [1],
    ttlSeconds: 3600, readOnly: false,
    members: [{
      account: "alice", publicKey, epoch: 1,
      grants: [
        { productId: 1, reads: ALL_KINDS, actions: [...(options.actions ?? teamWriteActions)] },
        ...(options.extraGrants ?? []),
      ],
    }],
    ...options.policy,
  };
  const stub = options.stub ?? productionStub(options.stubOptions);
  const gateway = new ZenTao(ORIGIN, () => NOW, "production", undefined, undefined,
    { productionWrites: () => policy.readOnly === false, fetch: stub.fetcher });
  const sessions = new Sessions(() => policy, gateway, () => NOW);
  const auth = new Authority(() => ({ users: sessions.access().users }), gateway, () => NOW);
  const store = new Store(":memory:");
  const app = new Application(store, auth, undefined, sessions);
  t.after(() => app.close());
  const login = async (account = "alice", password = "synthetic-password") =>
    (await sessions.invoke("login", { account, password }, "")).body;
  return { policy, stub, gateway, sessions, auth, store, app, login, privateKey, publicKey };
}

test("正式团队写入完整流程：登录授权、预览、个人签名确认、回读、审计与事件", async (t) => {
  const { app, login, privateKey, store, stub, gateway } = productionService(t, {
    actions: ["task.create"],
    extraGrants: [{ productId: 2, reads: ALL_KINDS, actions: [] }],
    stubOptions: { nativeProducts: [1, 2] },
  });
  const started = await login();
  assert.equal(started.ok, true, JSON.stringify(started));
  const token = started.data.token;
  const call = async (name, input) => (await app.invoke(name, input, token)).body;

  const preview = await call("preview_operation", {
    idempotencyKey: "team-write-flow-001", changes: [createChange],
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(stub.writes.length, 0);

  const proof = signPreview(preview.data, privateKey);
  const confirmed = await call("confirm_operation", { opId: preview.opId, previewAck: true, proof });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  assert.equal(confirmed.data.status, "confirmed");
  assert.equal(confirmed.data.steps[0].kind, "task.create");
  assert.equal(confirmed.data.steps[0].status, "confirmed");
  assert.equal(confirmed.data.steps[0].id, 901);
  assert.deepEqual(confirmed.gaps, []);
  const reread = await call("get_operation", { opId: preview.opId });
  assert.equal(reread.ok, true, JSON.stringify(reread));
  assert.equal(reread.data.status, "confirmed");

  assert.equal(stub.writes.length, 1);
  assert.equal(stub.writes[0].url, ORIGIN + "/api.php/v2/task/create?executionID=11&storyID=101");
  assert.deepEqual(stub.writes[0].body, protocolCases[0].body);
  const writeRequest = stub.requests.find((request) => request.url.includes("/api.php/v2/task/create"));
  assert.equal(writeRequest.headers.Token, NATIVE_TOKEN);
  assert.equal(writeRequest.headers.Authorization, undefined);
  assert.equal(writeRequest.headers.cookie, undefined);
  assert.equal(gateway.verified.length, 7);

  const audits = store.db.prepare("SELECT actor,method,op_id,outcome,object_id FROM audit ORDER BY id").all();
  assert.ok(audits.some((row) => row.method === "preview_operation" && row.outcome === "ok"));
  assert.ok(audits.some((row) => row.method === "confirm_operation" && row.outcome === "ok"));
  assert.ok(audits.some((row) => row.method === "get_operation" && row.outcome === "ok"));
  assert.ok(audits.some((row) => row.method === "task.create" && row.outcome === "confirmed" && row.object_id === 901));
  assert.ok(audits.every((row) => !String(row.actor).includes("alice")));
  const outbox = store.db.prepare("SELECT actor,kind,object_id,product_id FROM outbox ORDER BY id").all();
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].kind, "task.create");
  assert.equal(outbox[0].object_id, 901);
  assert.equal(outbox[0].product_id, 1);
  assert.equal(outbox[0].actor, "alice");

  const denied = await call("preview_operation", {
    idempotencyKey: "team-write-deny-action", changes: [
      { kind: "story.edit", storyId: 101, title: "新标题", spec: "新描述", verify: "新验收" },
    ],
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "FORBIDDEN");
  const deniedProduct = await call("preview_operation", {
    idempotencyKey: "team-write-deny-product", changes: [
      { kind: "story.edit", storyId: 108, title: "新标题", spec: "新描述", verify: "新验收" },
    ],
  });
  assert.equal(deniedProduct.ok, false);
  assert.equal(deniedProduct.error.code, "FORBIDDEN");
  assert.equal(stub.writes.length, 1);
});

test("正式团队只读配置默认阻止写入并清空会话动作", async (t) => {
  const { app, login, policy, gateway } = productionService(t, { policy: { readOnly: true } });
  const started = await login();
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(gateway.verified, []);
  const users = app.auth.config().users;
  assert.equal(users[0].grants.every((grant) => grant.actions.length === 0), true);
  const preview = (await app.invoke("preview_operation", {
    idempotencyKey: "team-write-readonly-001", changes: [createChange],
  }, started.data.token)).body;
  assert.equal(preview.ok, false);
  assert.equal(preview.error.code, "READ_ONLY");
  assert.equal(policy.readOnly, true);
});

test("正式改期确认后写入原因备注，备注回执独立审计", async (t) => {
  const { app, login, privateKey, store, stub } = productionService(t);
  const started = await login();
  assert.equal(started.ok, true, JSON.stringify(started));
  const token = started.data.token;
  const call = async (name, input) => (await app.invoke(name, input, token)).body;
  const move = { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01", reason: "客户调整上线" };
  const preview = await call("preview_operation", { idempotencyKey: "team-write-move-001", changes: [move] });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const confirmed = await call("confirm_operation", {
    opId: preview.opId, previewAck: true, proof: signPreview(preview.data, privateKey),
  });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  assert.equal(confirmed.data.status, "confirmed");
  assert.equal(confirmed.data.steps[0].status, "confirmed");
  assert.equal(confirmed.data.steps[0].actionId, 9001);
  assert.equal(confirmed.data.steps[0].commentStatus, "accepted");
  assert.equal(confirmed.gaps.some((gap) => gap.startsWith("COMMENT_")), false);
  assert.equal(stub.writes.length, 2);
  assert.equal(stub.writes[0].url, ORIGIN + "/api.php/v1/tasks/201");
  assert.deepEqual(stub.writes[0].body, { deadline: "2030-06-01" });
  assert.equal(stub.writes[1].url, ORIGIN + "/api.php/v2/action/comment?objectType=task&objectID=201");
  assert.deepEqual(stub.writes[1].body, { comment: "改期原因（动作 #9001）：客户调整上线" });
  const audits = store.db.prepare("SELECT method,outcome,object_id FROM audit ORDER BY id").all();
  assert.ok(audits.some((row) => row.method === "task.reschedule" && row.outcome === "confirmed"));
  assert.ok(audits.some((row) => row.method === "task.comment" && row.outcome === "accepted" && row.object_id === 201));
  const outbox = store.db.prepare("SELECT kind,object_id FROM outbox ORDER BY id").all()
    .map((row) => ({ ...row }));
  assert.deepEqual(outbox, [{ kind: "task.reschedule", object_id: 201 }]);
});

test("正式回读暂缺时保持未知并脱敏，恢复只读回读后确认且不重复写入", async (t) => {
  const { app, login, privateKey, store, stub, gateway, policy } = productionService(t, { stubOptions: { holdReadback: true } });
  const started = await login();
  assert.equal(started.ok, true, JSON.stringify(started));
  const token = started.data.token;
  const call = async (name, input) => (await app.invoke(name, input, token)).body;
  const preview = await call("preview_operation", { idempotencyKey: "team-write-unknown-001", changes: [createChange] });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const unknown = await call("confirm_operation", {
    opId: preview.opId, previewAck: true, proof: signPreview(preview.data, privateKey),
  });
  assert.equal(unknown.ok, true, JSON.stringify(unknown));
  assert.equal(unknown.data.status, "unknown");
  assert.equal(unknown.data.steps[0].status, "unknown");
  assert.equal(unknown.data.steps[0].id, undefined);
  assert.ok(unknown.gaps.includes("RESULT_UNKNOWN"));
  assert.equal(stub.writes.length, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n, 0);
  assert.ok(store.db.prepare("SELECT outcome FROM audit WHERE method='task.create'").all()
    .some((row) => row.outcome === "unknown"));
  policy.readOnly=true;
  const next=await login();
  assert.equal((await call("whoami",{})).ok,false);
  assert.equal((await app.invoke("confirm_operation",{},next.data.token)).body.error.code,"READ_ONLY");
  const callsBefore = gateway.calls;
  stub.releaseReadback();
  const recovered = (await app.invoke("get_operation", { opId: preview.opId },next.data.token)).body;
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.data.status, "confirmed");
  assert.equal(recovered.data.steps[0].status, "confirmed");
  assert.equal(recovered.data.steps[0].id, 901);
  assert.equal(stub.writes.length, 1);
  assert.equal(gateway.calls, callsBefore + 2); // two snapshot reads: confirmation reload + recovery lookup
  const outbox = store.db.prepare("SELECT kind,object_id,product_id FROM outbox").all()
    .map((row) => ({ ...row }));
  assert.deepEqual(outbox, [{ kind: "task.create", object_id: 901, product_id: 1 }]);
});

test("正式确认必须由成员本人密钥签名，错误签名不派发", async (t) => {
  const { app, login, stub } = productionService(t);
  const started = await login();
  assert.equal(started.ok, true, JSON.stringify(started));
  const token = started.data.token;
  const call = async (name, input) => (await app.invoke(name, input, token)).body;
  const preview = await call("preview_operation", { idempotencyKey: "team-write-proof-001", changes: [createChange] });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const other = keys();
  const wrong = await call("confirm_operation", {
    opId: preview.opId, previewAck: true, proof: signPreview({ ...preview.data, expiresAt: preview.data.expiresAt - 1 }, other.privateKey),
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error.code, "CONFIRMATION_REQUIRED");
  assert.equal(stub.writes.length, 0);
});

for(const mode of ["logout","readOnly","regrant"])test("派发后首次回读前会话失效："+mode,async t=>{
  const {app,login,sessions,stub,gateway,policy,privateKey}=productionService(t);
  const first=await login();
  const token=first.data.token;
  const invoke=async(name,input)=> (await app.invoke(name,input,token)).body;
  const preview=await invoke("preview_operation",{idempotencyKey:"race-after-dispatch",changes:[createChange]});
  const write=gateway.write.bind(gateway);
  gateway.write=async(...args)=>{
    const result=await write(...args);
    assert.equal(result.status,"accepted");
    if(mode==="logout")await sessions.invoke("logout",{},token);
    if(mode==="readOnly")policy.readOnly=true;
    if(mode==="regrant")policy.members[0].epoch++;
    return result;
  };
  const attempt=await invoke("confirm_operation",{opId:preview.opId,previewAck:true,proof:signPreview(preview.data,privateKey)});
  assert.equal(attempt.error.code,"AUTH_CHANGED");
  const next=await login();
  const receipt=(await app.invoke("get_operation",{opId:preview.opId},next.data.token)).body;
  assert.equal(receipt.data.status,mode==="regrant"?"unknown":"confirmed",JSON.stringify(receipt));
  assert.equal(receipt.data.steps[0].id,mode==="regrant"?undefined:901);
  assert.equal(stub.writes.length,1);
});
