import { test } from 'node:test';
import { listenLoopback } from "../../dist/adapters/http.js";
import assert from 'node:assert/strict';
import http from 'node:http';
import { nativeWrite } from '../../dist/api/write.js';
import { ZenTao } from '../../dist/api/native.js';

const TOKEN = 'personal-token-0123456789abcdef';
const TODAY = '2026-12-16';
const ALL_ACTIONS = [
  'task.create', 'task.reschedule', 'task.relink', 'task.assign',
  'story.create', 'story.edit', 'story.assign', 'story.handoff',
];
const ALL_KINDS = ['product', 'member', 'execution', 'story', 'task', 'plan', 'bug', 'build', 'release'];

function principal(extra = {}) {
  return {
    account: 'alice',
    sessionId: 'sess-1',
    nativeToken: TOKEN,
    expiresAt: 1893456000000,
    grants: [{ productId: 1, reads: ALL_KINDS, actions: ALL_ACTIONS }],
    purpose: 'personal',
    ...extra,
  };
}

function rows() {
  const common = { gaps: [], allowed: ALL_ACTIONS, revision: '1' };
  return [
    { ...common, kind: 'product', id: 1, productId: 1, title: '产品', status: 'active' },
    { ...common, kind: 'member', id: 1, productId: 1, title: 'alice', status: 'active', account: 'alice' },
    { ...common, kind: 'member', id: 2, productId: 1, title: 'bob', status: 'active', account: 'bob' },
    { ...common, kind: 'execution', id: 11, productId: 1, title: '迭代', status: 'doing',
      projectId: 10, projectVisible: true, storyIds: [101, 104], memberAccounts: ['alice', 'bob'],
      begin: '2025-01-01', end: '2031-12-31' },
    { ...common, kind: 'story', id: 101, productId: 1, title: '功能需求', status: 'active',
      type: 'story', category: 'feature', stage: 'developing', assignedTo: 'bob', openedBy: 'alice',
      planIds: [], executionIds: [11], relatedIds: [104], spec: '旧描述', verify: '旧验收' },
    { ...common, kind: 'story', id: 104, productId: 1, title: '设计需求', status: 'active',
      type: 'story', storyVersion: 1, category: 'design', stage: 'designed', assignedTo: 'alice', openedBy: 'bob',
      review: {version:1,actionId:7,result:'pass'},
      planIds: [], executionIds: [11], relatedIds: [101], spec: '设计描述', verify: '设计验收' },
    { ...common, kind: 'task', id: 201, productId: 1, title: '实现任务', status: 'wait',
      assignedTo: 'alice', openedBy: 'alice', storyId: 101, executionId: 11, parentId: null,
      type: 'devel', deadline: '2030-03-01', estimate: 4, mode: 'single', isParent: false },
    { ...common, kind: 'task', id: 202, productId: 1, title: '模板标题', status: 'wait',
      assignedTo: 'bob', openedBy: 'alice', storyId: 101, executionId: 11, parentId: null,
      type: 'devel', deadline: '2030-04-01', estimate: 6, mode: 'single', isParent: false },
    { ...common, kind: 'task', id: 203, productId: 1, title: '【评审】设计核对', status: 'done',
      assignedTo: 'alice', openedBy: 'bob', storyId: 104, executionId: 11, parentId: null,
      type: 'review', storyVersion: 1, reviewActionId: 7, deadline: '2030-03-01', estimate: 1, mode: 'single', isParent: false },
  ];
}

function snapshot(extra = {}) {
  return {
    account: 'alice',
    revision: 'rev-1',
    visibility: 'vis-1',
    rows: rows(),
    nativeProducts: [1],
    gaps: [],
    unavailable: [],
    ...extra,
  };
}

async function mock(t, handler) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    const call = { method: req.method, url: req.url, headers: req.headers, body, raw };
    calls.push(call);
    try {
      const out = await handler(call, calls);
      if (out === undefined) return;
      if (out.location) {
        res.writeHead(out.status ?? 302, { Location: out.location });
        res.end();
        return;
      }
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
    } catch { res.destroy(); }
  });
  await listenLoopback(server);
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const address = server.address();
  return { base: `http://127.0.0.1:${address.port}`, calls };
}

const createChange = {
  kind: 'task.create', storyId: 101, executionId: 11, title: '实现登录',
  assignedTo: 'alice', deadline: '2030-05-12', estimate: 3,
};

test('拒绝非 127.0.0.1 的地址且不发出请求', async (t) => {
  const { base, calls } = await mock(t, () => ({ body: { id: 1 } }));
  const port = new URL(base).port;
  for (const bad of [`http://localhost:${port}`, `https://127.0.0.1:${port}`,
    `${base}/api.php`, `${base}/?x=1`, `http://user@127.0.0.1:${port}`]) {
    await assert.rejects(() => nativeWrite(bad, principal(), createChange, snapshot(), 'op.0', TODAY),
      /候选只连接本机隔离实例/);
  }
  assert.equal(calls.length, 0);
});

test('任务创建固定白名单字段、仅个人 Token 头，201 回执核实后接受', async (t) => {
  const { base, calls } = await mock(t, () => ({
    status: 201,
    body: {
      id: '901', execution: '11', story: '101', name: '实现登录', type: 'devel',
      assignedTo: { account: 'alice' }, deadline: '2030-05-12', estimate: '3',
    },
  }));
  const result = await nativeWrite(base, principal(), createChange, snapshot(), 'op.7', TODAY);
  assert.deepEqual(result, { status: 'accepted', id: 901 });
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, '/api.php/v2/task/create?executionID=11&storyID=101');
  assert.equal(call.headers.token, TOKEN);
  assert.equal(call.headers.authorization, undefined);
  assert.equal(call.headers.cookie, undefined);
  assert.deepEqual(call.body, {
    execution: 11, story: 101, module: 0, name: '实现登录', type: 'devel',
    assignedTo: 'alice', pri: 3, estStarted: TODAY, deadline: '2030-05-12',
    desc: '', estimate: 3,
  });
  assert.ok(!Object.keys(call.body).some((key) => /parent|template|copy|sql|url/i.test(key)));
});

test('模板任务只继承受控 estimate，显式 estimate 优先且不继承事实或指派', async (t) => {
  const { base, calls } = await mock(t, () => ({ status: 201, body: { id: 902 } }));
  const change = {
    kind: 'task.create', storyId: 101, executionId: 11, title: '新任务',
    assignedTo: 'alice', deadline: '2030-05-13', templateTaskId: 202,
  };
  const result = await nativeWrite(base, principal(), change, snapshot(), 'op.8', TODAY);
  assert.deepEqual(result, { status: 'accepted', id: 902 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.name, '新任务');
  assert.equal(calls[0].body.deadline, '2030-05-13');
  assert.equal(calls[0].body.assignedTo, 'alice');
  assert.equal(calls[0].body.desc, '');
  assert.equal(calls[0].body.estimate, 6);
  assert.equal(calls[0].body.type, 'devel');

  const override = { ...change, estimate: 2 };
  const second = await nativeWrite(base, principal(), override, snapshot(), 'op.9', TODAY);
  assert.deepEqual(second, { status: 'accepted', id: 902 });
  assert.equal(calls[1].body.estimate, 2);
});

test('v2 子任务明确传递父任务和原生需求，父任务回执不匹配不确认', async (t) => {
  const {base,calls}=await mock(t, (_,i) => ({body: {id:903,status:"success",parent:201}}));
  const change={...createChange,parentId:201};
  assert.deepEqual(await nativeWrite(base,principal(),change,snapshot(),'op.10',TODAY),{status:"accepted",id:903});
  assert.equal(calls[0].body.parent,201);
  assert.equal(calls[0].body.story,101);
  const other=await mock(t,()=>({body:{id:904,parent:202}}));
  assert.deepEqual(await nativeWrite(other.base,principal(),change,snapshot(),'op.11',TODAY),{status:"unknown",id:904});
});

test('改期只发送 deadline，回执不匹配或缺失时保持 unknown 且只发一次', async (t) => {
  let response = () => ({ body: { id: '201', deadline: '2030-06-01' } });
  const { base, calls } = await mock(t, () => response());
  const change = { kind: 'task.reschedule', taskId: 201, deadline: '2030-06-01', reason: '客户调整上线' };

  const ok = await nativeWrite(base, principal(), change, snapshot(), 'op.11', TODAY);
  assert.deepEqual(ok, { status: 'accepted', id: 201 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].url, '/api.php/v1/tasks/201');
  assert.deepEqual(calls[0].body, { deadline: '2030-06-01' });

  response = () => ({ body: { id: '201', deadline: '2030-06-02' } });
  const mismatch = await nativeWrite(base, principal(), change, snapshot(), 'op.12', TODAY);
  assert.equal(mismatch.status, 'unknown');
  assert.equal(mismatch.id, 201);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'PUT');
  assert.deepEqual(calls[1].body, { deadline: '2030-06-01' });

  response = () => ({ body: { deadline: '2030-06-01' } });
  const missing = await nativeWrite(base, principal(), change, snapshot(), 'op.13', TODAY);
  assert.equal(missing.status, 'unknown');
  assert.equal(missing.id, 201);
  assert.equal(calls.length, 3);
});

test('改关联只发送 story，指派只发送 assignedTo', async (t) => {
  const { base, calls } = await mock(t, (call) => {
    if (call.body.assignedTo) {
      return { body: { id: 201, assignedTo: { account: 'bob' } } };
    }
    return { body: { id: '201', story: '101' } };
  });
  const before = snapshot();
  before.rows.push({ ...before.rows.find(r => r.id === 101), id: 102 });
  before.rows.find(r => r.id === 201).storyId = 102;
  before.rows.find(r => r.kind === "execution").storyIds.push(102);
  const relink = await nativeWrite(base, principal(),
    { kind: 'task.relink', taskId: 201, storyId: 101 }, before, 'op.14', TODAY);
  assert.deepEqual(relink, { status: 'accepted', id: 201 });
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].url, '/api.php/v1/tasks/201');
  assert.deepEqual(calls[0].body, { story: 101 });

  const assign = await nativeWrite(base, principal(),
    { kind: 'task.assign', taskId: 201, assignedTo: 'bob' }, snapshot(), 'op.15', TODAY);
  assert.deepEqual(assign, { status: 'accepted', id: 201 });
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].url, '/api.php/v1/tasks/201');
  assert.deepEqual(calls[1].body, { assignedTo: 'bob' });
});

test('v2 同一事务创建并指派草稿，拒绝遗漏指派或回执不一致', async (t) => {
  let result={id:301,status:"success"};
  const {base,calls}=await mock(t,()=>({body:result}));
  const c={kind:"story.create",productId:1,title:"新需求",spec:"新描述",verify:"新验收",assignedTo:"bob",category:"feature"};
  assert.deepEqual(await nativeWrite(base,principal(),c,snapshot(),'op.16',TODAY),{status:"accepted",id:301});
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,"/api.php/v2/story/create?productID=1");
  assert.deepEqual(calls[0].body,{product:1,type:"story",module:0,modules:[0],plans:[0],branches:[0],
    title:c.title,category:c.category,pri:3,estimate:0,spec:c.spec,verify:c.verify,assignedTo:"bob",reviewer:[],status:"draft"});
  result={id:302,status:"success",assignedTo:null};
  assert.deepEqual(await nativeWrite(base,principal(),c,snapshot(),'op.17',TODAY),{status:"unknown",id:302});
  result={status:"fail"};
  assert.deepEqual(await nativeWrite(base,principal(),c,snapshot(),'op.18',TODAY),{status:"failed",code:"NATIVE_REJECTED"});
  assert.equal(calls.length,3);
});

test('需求编辑只发送 title/spec/verify，需求指派发送 assignedTo', async (t) => {
  const { base, calls } = await mock(t, (call) => {
    if (call.url === '/api.php/v1/stories/101/change') {
      return { body: { id: '101', title: '新标题', spec: '新描述', verify: '新验收' } };
    }
    return { body: { id: '101', assignedTo: { account: 'alice' } } };
  });
  const edit = await nativeWrite(base, principal(),
    { kind: 'story.edit', storyId: 101, title: '新标题', spec: '新描述', verify: '新验收' },
    snapshot(), 'op.19', TODAY);
  assert.deepEqual(edit, { status: 'accepted', id: 101 });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, '/api.php/v1/stories/101/change');
  assert.deepEqual(calls[0].body, { title: '新标题', spec: '新描述', verify: '新验收' });

  const assign = await nativeWrite(base, principal(),
    { kind: 'story.assign', storyId: 101, assignedTo: 'alice' },
    snapshot(), 'op.20', TODAY);
  assert.deepEqual(assign, { status: 'accepted', id: 101 });
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/api.php/v1/stories/101/assign');
  assert.deepEqual(calls[1].body, { assignedTo: 'alice' });
});

test('设计交接写原 design 需求编号，不把 featureId 作为目标', async (t) => {
  const { base, calls } = await mock(t, () => ({
    body: { id: 104, assignedTo: { account: 'bob' } },
  }));
  const change = { kind: 'story.handoff', storyId: 104, featureId: 101, assignedTo: 'bob' };
  const result = await nativeWrite(base, principal(), change, snapshot(), 'op.21', TODAY);
  assert.deepEqual(result, { status: 'accepted', id: 104 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, '/api.php/v1/stories/104/assign');
  assert.deepEqual(calls[0].body, { assignedTo: 'bob' });
  assert.ok(!JSON.stringify(calls[0]).includes('featureId'));
});

test('明确 4xx 拒绝返回 failed，5xx/坏回执/缺编号/重定向/超时保持 unknown 且不重试', async (t) => {
  let mode = 'reject';
  const { base, calls } = await mock(t, (call) => {
    if (mode === 'hang') return new Promise(() => {});
    if (mode === 'redirect') return { status: 302, location: '/elsewhere' };
    if (mode === 'reject') return { status: 400, body: { error: 'invalid' } };
    if (mode === 'failbody') return { body: { result: 'fail', message: 'nope' } };
    if (mode === '500') return { status: 500, body: { error: 'boom' } };
    if (mode === 'badjson') return { body: '{not json' };
    if (mode === 'noid') return { status: 201, body: { name: '实现登录' } };
    return { body: { id: 999, story: 999 } };
  });
  const change = createChange;

  mode = 'reject';
  assert.deepEqual(await nativeWrite(base, principal(), change, snapshot(), 'op.22', TODAY),
    { status: 'failed', code: 'NATIVE_REJECTED' });
  assert.equal(calls.length, 1);

  mode = 'failbody';
  assert.deepEqual(await nativeWrite(base, principal(), change, snapshot(), 'op.23', TODAY),
    { status: 'failed', code: 'NATIVE_REJECTED' });
  assert.equal(calls.length, 2);

  mode = '500';
  assert.equal((await nativeWrite(base, principal(), change, snapshot(), 'op.24', TODAY)).status, 'unknown');
  assert.equal(calls.length, 3);

  mode = 'badjson';
  assert.equal((await nativeWrite(base, principal(), change, snapshot(), 'op.25', TODAY)).status, 'unknown');
  assert.equal(calls.length, 4);

  mode = 'noid';
  assert.equal((await nativeWrite(base, principal(), change, snapshot(), 'op.26', TODAY)).status, 'unknown');
  assert.equal(calls.length, 5);

  mode = 'mismatch';
  const mismatched = await nativeWrite(base, principal(), change, snapshot(), 'op.27', TODAY);
  assert.equal(mismatched.status, 'unknown');
  assert.equal(mismatched.id, 999);
  assert.equal(calls.length, 6);

  mode = 'redirect';
  assert.equal((await nativeWrite(base, principal(), change, snapshot(), 'op.28', TODAY)).status, 'unknown');
  assert.equal(calls.length, 7);

  mode = 'hang';
  assert.equal((await nativeWrite(base, principal(), change, snapshot(), 'op.29', TODAY)).status, 'unknown');
  assert.equal(calls.length, 8);
});

test('账号或快照不一致、非个人用途、非白名单形状均在发出前拒绝', async (t) => {
  const { base, calls } = await mock(t, () => ({ status: 201, body: { id: 1 } }));
  assert.equal((await nativeWrite(base, principal({ account: 'bob' }), createChange, snapshot(), 'op.30', TODAY)).status, 'failed');
  assert.equal((await nativeWrite(base, principal({ purpose: 'recipient' }), createChange, snapshot(), 'op.31', TODAY)).status, 'failed');
  assert.equal((await nativeWrite(base, principal(), createChange, snapshot({ account: 'bob' }), 'op.32', TODAY)).status, 'failed');
  assert.equal((await nativeWrite(base, principal(), { ...createChange, sql: 'select 1' }, snapshot(), 'op.33', TODAY)).status, 'failed');
  assert.equal((await nativeWrite(base, principal(), { ...createChange, storyId: '101' }, snapshot(), 'op.34', TODAY)).status, 'failed');
  assert.equal((await nativeWrite(base, principal(), { ...createChange, executionId: 0 }, snapshot(), 'op.35', TODAY)).status, 'failed');
  assert.equal((await nativeWrite(base, principal(), createChange, snapshot(), 'op.36', '2026-13-99')).status, 'failed');
  assert.equal(calls.length, 0);
});

test('story.edit 经 plan 的 story.edit 权限校验，未授权时不发出 change 请求', async (t) => {
  const { base, calls } = await mock(t, () => ({ body: { id: 101 } }));
  const before = snapshot();
  const story = before.rows.find((row) => row.kind === 'story' && row.id === 101);
  story.allowed = ALL_ACTIONS.filter((action) => action !== 'story.edit');
  const result = await nativeWrite(base, principal(),
    { kind: 'story.edit', storyId: 101, title: '新标题', spec: '新描述', verify: '新验收' },
    before, 'op.38', TODAY);
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'FORBIDDEN');
  assert.equal(calls.length, 0);
});

test('失败或未知回执不泄露 Token 或任意入参', async (t) => {
  const { base, calls } = await mock(t, () => ({ status: 500, body: { error: `echo ${TOKEN}` } }));
  const result = await nativeWrite(base, principal(), createChange, snapshot(), 'op.37', TODAY);
  assert.equal(result.status, 'unknown');
  assert.equal(calls.length, 1);
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  assert.ok(!JSON.stringify(result).includes('op.37'));
});

test("响应同时给出拒绝和对象编号时不把矛盾回执当成可重试失败",async t=>{
  let status=200;
  const {base,calls}=await mock(t,()=>({status,body:{id:201,status:"fail",error:"fixture"}}));
  for(status of [200,400]){
    const update=await nativeWrite(base,principal(),{kind:"task.reschedule",taskId:201,deadline:"2030-04-12",reason:"客户调整上线"},snapshot(),"contradiction",TODAY);
    assert.equal(update.status,"unknown");
    assert.equal((await nativeWrite(base,principal(),createChange,snapshot(),"ambiguous",TODAY)).status,"unknown");
  }
  assert.equal(calls.length,4);
});

test("明确拒绝和暂时故障分开处理，均不自动重发",async t=>{
  let status;
  const {base,calls}=await mock(t,()=>({status,body:{error:"fixture"}}));
  for(const [http,code] of [[401,"UNAUTHORIZED"],[403,"FORBIDDEN"],[409,"CONFLICT"],[408,null],[429,null]]){
    status=http;
    const receipt=await nativeWrite(base,principal(),createChange,snapshot(),"fixed",TODAY);
    assert.equal(receipt.status,code?"failed":"unknown");
    if(code)assert.equal(receipt.code,code);
  }
  assert.equal(calls.length,5);
});

test("改期缺少或非法 reason 在发出前拒绝，改期只发送 deadline", async (t) => {
  const { base, calls } = await mock(t, () => ({ body: { id: 201, deadline: "2030-06-01" } }));
  for (const bad of [
    { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01" },
    { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01", reason: "   " },
    { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01", reason: "x".repeat(301) },
    { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01", reason: "含<尖括号>" },
  ]) {
    const result = await nativeWrite(base, principal(), bad, snapshot(), "fixed", TODAY);
    assert.equal(result.status, "failed");
  }
  assert.equal(calls.length, 0);
  const ok = await nativeWrite(base, principal(),
    { kind: "task.reschedule", taskId: 201, deadline: "2030-06-01", reason: "客户调整上线" },
    snapshot(), "fixed", TODAY);
  assert.deepEqual(ok, { status: "accepted", id: 201 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, "/api.php/v1/tasks/201");
  assert.deepEqual(calls[0].body, { deadline: "2030-06-01" });
});

test("网关写入使用传入 dispatchDay 或时钟当天，不重算跨日偏差", async (t) => {
  let nextId = 910;
  const { base, calls } = await mock(t, () => ({
    status: 201,
    body: {
      id: ++nextId, execution: 11, story: 101, name: "实现登录", type: "devel",
      assignedTo: { account: "alice" }, deadline: "2030-05-12", estimate: 3,
    },
  }));
  // 时钟为 +08 的 2026-12-17 00:00:01，传入的 dispatchDay 仍是 2026-12-16。
  let now = Date.UTC(2026, 11, 16, 16, 0, 1);
  const gateway = new ZenTao(base, () => now);
  const first = await gateway.write(principal(), createChange, snapshot(), "op.d1", "2026-12-16");
  assert.deepEqual(first, { status: "accepted", id: 911 });
  assert.equal(calls[0].body.estStarted, "2026-12-16");

  // 时钟跨至次日，仍使用主控传入的同一 dispatchDay。
  now = Date.UTC(2026, 11, 17, 16, 0, 1);
  const second = await gateway.write(principal(), createChange, snapshot(), "op.d2", "2026-12-16");
  assert.deepEqual(second, { status: "accepted", id: 912 });
  assert.equal(calls[1].body.estStarted, "2026-12-16");

  const clocked = await gateway.write(principal(), createChange, snapshot(), "op.d3");
  assert.deepEqual(clocked, { status: "accepted", id: 913 });
  assert.equal(calls[2].body.estStarted, "2026-12-18");

  const bad = await gateway.write(principal(), createChange, snapshot(), "op.d4", "2026-13-99");
  assert.equal(bad.status, "failed");
  assert.equal(calls.length, 3);
});
