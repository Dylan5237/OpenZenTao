import { test } from 'node:test';
import { listenLoopback } from "../../dist/adapters/http.js";
import assert from 'node:assert/strict';
import http from 'node:http';
import { ZenTao } from '../../dist/api/native.js';
import { commentTask } from '../../dist/api/comment.js';

const TOKEN = 'personal-token-0123456789abcdef';
const REASON = '客户调整上线';
const ACTION_ID = 88;
const TASK_ID = 201;
const EXPECTED_URL = '/api.php/v2/action/comment?objectType=task&objectID=201';
const EXPECTED_COMMENT = '改期原因（动作 #88）：客户调整上线';

function principal(extra = {}) {
  return {
    account: 'alice',
    sessionId: 'sess-1',
    nativeToken: TOKEN,
    expiresAt: 1893456000000,
    grants: [{ productId: 1, reads: ['task'], actions: ['task.reschedule'] }],
    purpose: 'personal',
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

test('评论成功仅接受 success 与正整数/十进制数字串 data，仅发固定评论请求', async (t) => {
  const seen = [];
  let marked = false;
  const { base, calls } = await mock(t, () => {
    seen.push(marked);
    return { body: { status: 'success', data: 501 } };
  });
  const gateway = new ZenTao(base);
  const result = await gateway.comment(principal(), TASK_ID, REASON, ACTION_ID, () => { marked = true; });
  assert.deepEqual(result, { status: 'accepted', id: 501 });
  assert.deepEqual(seen, [true]);
  assert.equal(gateway.calls, 1);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.method, 'POST');
  assert.equal(call.url, EXPECTED_URL);
  assert.equal(call.headers.token, TOKEN);
  assert.equal(call.headers.authorization, undefined);
  assert.equal(call.headers.cookie, undefined);
  assert.deepEqual(call.body, { comment: EXPECTED_COMMENT });

  const second = await mock(t, () => ({ body: { status: 'success', data: '502' } }));
  assert.deepEqual(
    await commentTask(second.base, principal(), TASK_ID, REASON, ACTION_ID, () => {}),
    { status: 'accepted', id: 502 });
  assert.equal(second.calls.length, 1);
  assert.equal(second.calls[0].url, EXPECTED_URL);
});

test('发送前最后一个同步位置调用 assertCurrent，抛异常时不发请求', async (t) => {
  const { base, calls } = await mock(t, () => ({ body: { status: 'success', data: 501 } }));
  const gateway = new ZenTao(base);
  await assert.rejects(
    () => gateway.comment(principal(), TASK_ID, REASON, ACTION_ID, () => { throw new Error('stale-consent'); }),
    /stale-consent/);
  assert.equal(calls.length, 0);

  let count = 0;
  const events = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args) => {
    events.push('fetch');
    return realFetch(...args);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const pending = gateway.comment(principal(), TASK_ID, REASON, ACTION_ID, () => {
    count++;
    events.push('assert');
  });
  assert.deepEqual(events, ['assert', 'fetch']);
  assert.deepEqual(await pending, { status: 'accepted', id: 501 });
  assert.equal(count, 1);
  assert.equal(calls.length, 1);
});

test('明确拒绝/业务未成功返回 failed，不重试', async (t) => {
  let reply = { status: 400, body: { status: 'fail' } };
  const { base, calls } = await mock(t, () => reply);
  const cases = [
    [{ status: 400, body: { status: 'fail' } }, 'failed', 'NATIVE_REJECTED'],
    [{ status: 401, body: { error: 'expired' } }, 'failed', 'UNAUTHORIZED'],
    [{ status: 403, body: { error: 'denied' } }, 'failed', 'FORBIDDEN'],
    [{ status: 409, body: { error: 'conflict' } }, 'failed', 'CONFLICT'],
    [{ status: 200, body: { status: 'fail' } }, 'failed', 'NATIVE_REJECTED'],
    [{ status: 200, body: { result: 'fail' } }, 'failed', 'NATIVE_REJECTED'],
    [{ status: 200, body: { error: 'business error' } }, 'failed', 'NATIVE_REJECTED'],
  ];
  let expectedCalls = 0;
  for (const [out, status, code] of cases) {
    reply = out;
    const result = await commentTask(base, principal(), TASK_ID, REASON, ACTION_ID, () => {});
    assert.equal(result.status, status);
    assert.equal(result.code, code);
    expectedCalls++;
    assert.equal(calls.length, expectedCalls);
  }
});

test('已发但无法确认保持 unknown，不重试、不跟随跳转', async (t) => {
  let reply = { status: 500, body: { error: 'boom' } };
  const { base, calls } = await mock(t, (call) => {
    if (reply === 'hang') return new Promise(() => {});
    return reply;
  });
  const cases = [
    { status: 500, body: { error: 'boom' } },
    { body: '{not json' },
    { body: {} },
    { body: { status: 'success' } },
    { body: { status: 'success', data: 0 } },
    { body: { status: 'success', data: '0' } },
    { body: { status: 'success', data: 'abc' } },
    { body: { status: 'success', data: -1 } },
    { body: { status: 'success', data: 2147483648 } },
    { body: { status: 'success', data: 501, result: 'fail' } },
    { body: { status: 'fail', data: 501 } },
    { body: { status: 'success', data: 501, error: 'contradiction' } },
    { status: 302, location: '/elsewhere' },
    'hang',
  ];
  let expectedCalls = 0;
  for (const out of cases) {
    reply = out;
    const result = await commentTask(base, principal(), TASK_ID, REASON, ACTION_ID, () => {});
    assert.equal(result.status, 'unknown');
    expectedCalls++;
    assert.equal(calls.length, expectedCalls);
  }
  assert.ok(calls.every((call) => call.method === 'POST' && call.url === EXPECTED_URL));
});

test('非法入参、非个人授权和非回环地址在发出前拒绝，不调用 assertCurrent', async (t) => {
  const { base, calls } = await mock(t, () => ({ body: { status: 'success', data: 501 } }));
  let asserts = 0;
  const assertCurrent = () => { asserts++; };
  const badPrincipals = [
    principal({ purpose: 'recipient' }),
    principal({ account: '' }),
    principal({ nativeToken: '' }),
    principal({ nativeToken: 'bad\ntoken' }),
  ];
  for (const p of badPrincipals) {
    const result = await commentTask(base, p, TASK_ID, REASON, ACTION_ID, assertCurrent);
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'AUTH_CHANGED');
  }
  const badIds = [
    [0, ACTION_ID], [-1, ACTION_ID], [1.5, ACTION_ID], ['201', ACTION_ID],
    [2147483648, ACTION_ID], [TASK_ID, 0], [TASK_ID, -1], [TASK_ID, '88'],
    [TASK_ID, 1.5], [TASK_ID, 2147483648],
  ];
  for (const [taskId, actionId] of badIds) {
    const result = await commentTask(base, principal(), taskId, REASON, actionId, assertCurrent);
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'INVALID_INPUT');
  }
  const badReasons = ['', '   ', 'x'.repeat(301), '含<尖括号>', '换行\u0001控制', null, 123, undefined];
  for (const reason of badReasons) {
    const result = await commentTask(base, principal(), TASK_ID, reason, ACTION_ID, assertCurrent);
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'INVALID_INPUT');
  }
  const badAssert = await commentTask(base, principal(), TASK_ID, REASON, ACTION_ID, null);
  assert.equal(badAssert.status, 'failed');
  assert.equal(badAssert.code, 'INVALID_INPUT');
  assert.equal(asserts, 0);
  assert.equal(calls.length, 0);

  const port = new URL(base).port;
  for (const bad of [`http://localhost:${port}`, `https://127.0.0.1:${port}`,
    `${base}/api.php`, `${base}/?x=1`, `http://user@127.0.0.1:${port}`]) {
    await assert.rejects(() => commentTask(bad, principal(), TASK_ID, REASON, ACTION_ID, assertCurrent),
      /候选只连接本机隔离实例/);
    assert.throws(() => new ZenTao(bad), /候选只连接本机隔离实例/);
  }
  assert.equal(asserts, 0);
  assert.equal(calls.length, 0);
});

test('失败或未知回执不泄露 Token、上游原文或评论内容', async (t) => {
  let out = { status: 500, body: { error: `echo ${TOKEN}`, message: 'upstream-raw' } };
  const { base, calls } = await mock(t, () => out);
  const first = await commentTask(base, principal(), TASK_ID, REASON, ACTION_ID, () => {});
  assert.deepEqual(first, { status: 'unknown' });
  out = { status: 400, body: { error: `echo ${TOKEN}`, message: 'upstream-raw' } };
  const second = await commentTask(base, principal(), TASK_ID, REASON, ACTION_ID, () => {});
  assert.deepEqual(second, { status: 'failed', code: 'NATIVE_REJECTED' });
  for (const result of [first, second]) {
    const text = JSON.stringify(result);
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes('echo'));
    assert.ok(!text.includes('upstream-raw'));
    assert.ok(!text.includes(REASON));
  }
  assert.equal(calls.length, 2);
});
