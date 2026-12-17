import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import {
  adapterPath,
  adapterUrl,
  createFakeBackend,
  createFakeTools,
  startRedirectServer,
  startServer,
} from "./_helper.mjs";

const { createHttpServer } = await import(adapterUrl("adapters/http.js"));
const { createMcpServer } = await import(adapterUrl("adapters/mcp.js"));
const { openapi } = await import(adapterUrl("adapters/spec.js"));
const { isEnvelope } = await import(adapterUrl("adapters/client.js"));

function spawnMcpClient(env) {
  const child = spawn(process.execPath, [adapterPath("adapters/mcp.js")], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stderrChunks = [];
  child.stderr.on("data", (d) => stderrChunks.push(d));

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = [];
  const lines = [];

  rl.on("line", (line) => {
    if (pending.length > 0) {
      pending.shift()(line);
    } else {
      lines.push(line);
    }
  });

  function nextLine(timeoutMs = 5000) {
    if (lines.length > 0) {
      return Promise.resolve(lines.shift());
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`Timed out waiting for MCP stdout line after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  }

  async function request(id, method, params = undefined) {
    const payload = { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };
    child.stdin.write(`${JSON.stringify(payload)}\n`);
    const line = await nextLine();
    return JSON.parse(line);
  }

  function notify(method, params = undefined) {
    const payload = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function sendRaw(raw) {
    child.stdin.write(`${raw}\n`);
    return nextLine().then((line) => JSON.parse(line));
  }

  async function close() {
    rl.close();
    child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 2000);
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  return {
    request,
    notify,
    sendRaw,
    close,
    getStderr: () => Buffer.concat(stderrChunks).toString("utf8"),
    hasBufferedLines: () => lines.length > 0,
  };
}

test("stdio MCP 2025-11-25 完整走通 initialize/tools/list/tools/call 与 Envelope", async (t) => {
  const backend = createFakeBackend();
  const tools = createFakeTools();
  const server = await startServer(createHttpServer(backend.invoke, { tools }));
  t.after(() => server.close());

  const mcp = spawnMcpClient({ OZT_URL: server.url, OZT_TOKEN: backend.tokens.alice });
  t.after(() => mcp.close());

  const initRes = await mcp.request(1, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test-client", version: "0.1.0" },
  });
  assert.equal(initRes.jsonrpc, "2.0");
  assert.equal(initRes.id, 1);
  assert.equal(initRes.result.protocolVersion, "2025-11-25");
  assert.ok(initRes.result.capabilities?.tools);
  assert.equal(initRes.result.serverInfo?.name, "openzentao-core");

  mcp.notify("notifications/initialized", {});
  const pingRes = await mcp.request(2, "ping");
  assert.deepEqual(pingRes.result, {});
  assert.equal(mcp.hasBufferedLines(), false);

  const listRes = await mcp.request(3, "tools/list", {});
  assert.equal(listRes.result.tools.length, tools.length);
  for (const tool of listRes.result.tools) {
    assert.equal(tool.inputSchema.type, "object");
    const keys = Object.keys(tool.inputSchema.properties ?? {});
    for (const forbidden of ["authorization", "bearer", "oztToken", "bearerToken", "apiKey", "cookie", "headers"]) {
      assert.equal(keys.includes(forbidden), false);
    }
  }

  const callRes = await mcp.request(4, "tools/call", {
    name: "query_stories",
    arguments: { productId: 1, openedByMe: true, openOnly: true, page: 1, limit: 2 },
  });
  assert.equal(callRes.result.isError, false);
  const textEnv = JSON.parse(callRes.result.content[0].text);
  assert.deepEqual(callRes.result.structuredContent, textEnv);
  assert.equal(textEnv.ok, true);
  assert.equal(textEnv.untrusted, true);
  assert.equal(textEnv.data.items.length, 2);

  const errCall = await mcp.request(5, "tools/call", {
    name: "query_stories",
    arguments: { productId: 1, openedByMe: true, openOnly: true, account: "bob" },
  });
  assert.equal(errCall.result.isError, true);
  const errEnv = JSON.parse(errCall.result.content[0].text);
  assert.deepEqual(errCall.result.structuredContent, errEnv);
  assert.equal(errEnv.ok, false);
  assert.equal(errEnv.error?.code, "FORBIDDEN_OVERRIDE_FIELD");

  const parseErr = await mcp.sendRaw("{not json");
  assert.equal(parseErr.error.code, -32700);
  const methodErr = await mcp.request(6, "resources/list", {});
  assert.equal(methodErr.error.code, -32601);

  assert.equal(mcp.getStderr(), "");
});

test("stdio MCP 对接真实主控 catalog.ts 的 18 个动态工具", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke));
  t.after(() => server.close());

  const mcp = spawnMcpClient({ OZT_URL: server.url, OZT_TOKEN: backend.tokens.alice });
  t.after(() => mcp.close());

  await mcp.request(1, "initialize", { protocolVersion: "2025-11-25" });
  const listRes = await mcp.request(2, "tools/list", {});
  assert.ok(listRes.result.tools.length >= 18);
  const names = new Set(listRes.result.tools.map((tool) => tool.name));
  assert.ok(names.has("query_stories"));
  assert.ok(names.has("list_notifications"));
  assert.ok(names.has("open_link"));
  assert.ok(names.has("confirm_operation"));

  const callRes = await mcp.request(3, "tools/call", {
    name: "query_stories",
    arguments: { productId: 1, openedByMe: true, openOnly: true, page: 1, limit: 2 },
  });
  assert.equal(callRes.result.isError, false);
  assert.equal(callRes.result.structuredContent.ok, true);
  assert.equal(callRes.result.structuredContent.data.items.length, 2);
});

test("stdio MCP 拒绝 HTTP 重定向与非法 OZT_URL", async (t) => {
  const backend = createFakeBackend();
  const realServer = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools() }));
  t.after(() => realServer.close());
  const redirectServer = await startRedirectServer(`${realServer.url}/v1/query_stories`);
  t.after(() => redirectServer.close());

  const mcpRedir = spawnMcpClient({ OZT_URL: redirectServer.url, OZT_TOKEN: backend.tokens.alice });
  t.after(() => mcpRedir.close());

  await mcpRedir.request(1, "initialize", { protocolVersion: "2025-11-25" });
  const redirList = await mcpRedir.request(2, "tools/list", {});
  assert.ok(redirList.error, "tools/list should reject HTTP redirect");

  const redirCall = await mcpRedir.request(3, "tools/call", {
    name: "query_stories",
    arguments: { productId: 1 },
  });
  assert.equal(redirCall.result.isError, true);
  assert.equal(redirCall.result.structuredContent.error?.code, "REDIRECT_FORBIDDEN");
  assert.equal(backend.calls.length, 0);

  const mcpBadUrl = spawnMcpClient({ OZT_URL: "http://evil.example", OZT_TOKEN: backend.tokens.alice });
  t.after(() => mcpBadUrl.close());

  await mcpBadUrl.request(1, "initialize", { protocolVersion: "2025-11-25" });
  const badList = await mcpBadUrl.request(2, "tools/list", {});
  assert.ok(badList.error);
  const badCall = await mcpBadUrl.request(3, "tools/call", {
    name: "query_stories",
    arguments: { productId: 1 },
  });
  assert.equal(badCall.result.isError, true);
  assert.equal(badCall.result.structuredContent.error?.code, "INVALID_URL");
});

const TEST_ENV = {
  OZT_URL: "http://127.0.0.1:18080",
  OZT_TOKEN: "tok_synth_mcp_unit_001",
};

function socketError(code) {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(`Simulated socket error: ${code}`), { code }),
  });
}

function makeAbortError(signal) {
  return signal?.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

test("createMcpServer: GET 瞬时连接中断后恢复且仅列远端 4 工具，并保留显式注入离线 tools", async () => {
  const remoteTools = createFakeTools();
  const remoteNames = remoteTools.map((tool) => tool.name);
  const remoteDoc = openapi(remoteTools);

  for (const code of ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]) {
    let calls = 0;
    const signals = [];
    const fetchImpl = async (url, init) => {
      assert.equal(String(url), `${TEST_ENV.OZT_URL}/v1/openapi.json`);
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "manual");
      signals.push(init.signal);
      calls += 1;
      if (calls === 1) {
        throw socketError(code);
      }
      return new Response(JSON.stringify(remoteDoc), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    };

    const server = createMcpServer({ env: TEST_ENV, fetchImpl });
    const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

    assert.equal(calls, 2, `${code} should retry GET once`);
    assert.equal(signals[0], signals[1], `${code} retry should share total timeout signal`);
    assert.equal(res.error, undefined);
    assert.equal(res.result.tools.length, 4);
    assert.deepEqual(
      res.result.tools.map((tool) => tool.name),
      remoteNames,
    );
  }

  let streamCalls = 0;
  const streamServer = createMcpServer({
    env: TEST_ENV,
    fetchImpl: async () => {
      streamCalls += 1;
      if (streamCalls === 1) {
        let pushed = false;
        const body = new ReadableStream({
          pull(controller) {
            if (!pushed) {
              pushed = true;
              controller.enqueue(new TextEncoder().encode('{"openapi":"3.1.0"'));
              return;
            }
            controller.error(Object.assign(new Error("stream reset"), { code: "ECONNRESET" }));
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      return new Response(JSON.stringify(remoteDoc), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    },
  });
  const streamRes = await streamServer.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  assert.equal(streamCalls, 2);
  assert.equal(streamRes.error, undefined);
  assert.deepEqual(
    streamRes.result.tools.map((tool) => tool.name),
    remoteNames,
  );

  let offlineFetchCalls = 0;
  const offlineTools = remoteTools.slice(0, 2);
  const offlineServer = createMcpServer({
    env: TEST_ENV,
    tools: offlineTools,
    fetchImpl: async () => {
      offlineFetchCalls += 1;
      throw new Error("should not fetch when tools are explicitly injected");
    },
  });
  const offlineRes = await offlineServer.handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
  assert.equal(offlineFetchCalls, 0);
  assert.equal(offlineRes.error, undefined);
  assert.deepEqual(
    offlineRes.result.tools.map((tool) => tool.name),
    offlineTools.map((tool) => tool.name),
  );
});

test("createMcpServer: GET 持续失败或非瞬时连接错误不回退本地工具，返回 -32000 与 UPSTREAM_UNREACHABLE", async () => {
  let retryExhaustedCalls = 0;
  const persistentServer = createMcpServer({
    env: TEST_ENV,
    fetchImpl: async () => {
      retryExhaustedCalls += 1;
      throw socketError("UND_ERR_SOCKET");
    },
  });
  const persistentRes = await persistentServer.handleMessage({ jsonrpc: "2.0", id: 10, method: "tools/list", params: {} });
  assert.equal(retryExhaustedCalls, 2);
  assert.equal(persistentRes.result, undefined);
  assert.equal(persistentRes.error?.code, -32000);
  assert.equal(isEnvelope(persistentRes.error?.data), true);
  assert.equal(persistentRes.error.data.ok, false);
  assert.equal(persistentRes.error.data.error?.code, "UPSTREAM_UNREACHABLE");
  assert.equal(persistentRes.error.data.gaps.includes("UPSTREAM_UNREACHABLE"), true);

  let nonRetryableCalls = 0;
  const refusedServer = createMcpServer({
    env: TEST_ENV,
    fetchImpl: async () => {
      nonRetryableCalls += 1;
      throw socketError("ECONNREFUSED");
    },
  });
  const refusedRes = await refusedServer.handleMessage({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} });
  assert.equal(nonRetryableCalls, 1);
  assert.equal(refusedRes.result, undefined);
  assert.equal(refusedRes.error?.code, -32000);
  assert.equal(isEnvelope(refusedRes.error?.data), true);
  assert.equal(refusedRes.error.data.ok, false);
  assert.equal(refusedRes.error.data.error?.code, "UPSTREAM_UNREACHABLE");
});

test("createMcpServer: GET 超时不重试并返回 UPSTREAM_TIMEOUT，且重试共享同一总时限", async () => {
  let firstTimeoutCalls = 0;
  const timeoutServer = createMcpServer({
    env: TEST_ENV,
    timeoutMs: 80,
    fetchImpl: async (_url, init) => {
      firstTimeoutCalls += 1;
      return new Promise((_, reject) => {
        if (init.signal.aborted) {
          reject(makeAbortError(init.signal));
          return;
        }
        init.signal.addEventListener("abort", () => reject(makeAbortError(init.signal)), { once: true });
      });
    },
  });
  const timeoutRes = await timeoutServer.handleMessage({ jsonrpc: "2.0", id: 20, method: "tools/list", params: {} });
  assert.equal(firstTimeoutCalls, 1);
  assert.equal(timeoutRes.result, undefined);
  assert.equal(timeoutRes.error?.code, -32000);
  assert.equal(isEnvelope(timeoutRes.error?.data), true);
  assert.equal(timeoutRes.error.data.error?.code, "UPSTREAM_TIMEOUT");
  assert.equal(timeoutRes.error.data.gaps.includes("UPSTREAM_TIMEOUT"), true);

  let sharedDeadlineCalls = 0;
  const signals = [];
  const sharedTimeoutServer = createMcpServer({
    env: TEST_ENV,
    timeoutMs: 160,
    fetchImpl: async (_url, init) => {
      sharedDeadlineCalls += 1;
      signals.push(init.signal);
      if (sharedDeadlineCalls === 1) {
        throw socketError("ECONNRESET");
      }
      return new Promise((_, reject) => {
        if (init.signal.aborted) {
          reject(makeAbortError(init.signal));
          return;
        }
        init.signal.addEventListener("abort", () => reject(makeAbortError(init.signal)), { once: true });
      });
    },
  });
  const sharedRes = await sharedTimeoutServer.handleMessage({ jsonrpc: "2.0", id: 21, method: "tools/list", params: {} });
  assert.equal(sharedDeadlineCalls, 2);
  assert.equal(signals[0], signals[1]);
  assert.equal(sharedRes.error?.code, -32000);
  assert.equal(isEnvelope(sharedRes.error?.data), true);
  assert.equal(sharedRes.error.data.error?.code, "UPSTREAM_TIMEOUT");
  assert.equal(signals[0].aborted, true);
});

test("createMcpServer: 重定向、HTTP 非成功、坏 JSON 与容量限制均不重试且保留策略", async () => {
  let redirCalls = 0;
  const redirServer = createMcpServer({
    env: TEST_ENV,
    fetchImpl: async (_url, init) => {
      redirCalls += 1;
      assert.equal(init.redirect, "manual");
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:18080/other" } });
    },
  });
  const redirRes = await redirServer.handleMessage({ jsonrpc: "2.0", id: 30, method: "tools/list", params: {} });
  assert.equal(redirCalls, 1);
  assert.equal(redirRes.error?.code, -32000);
  assert.equal(isEnvelope(redirRes.error?.data), true);
  assert.equal(redirRes.error.data.error?.code, "REDIRECT_FORBIDDEN");

  let httpErrCalls = 0;
  const httpErrServer = createMcpServer({
    env: TEST_ENV,
    fetchImpl: async () => {
      httpErrCalls += 1;
      return new Response("service unavailable", { status: 503 });
    },
  });
  const httpErrRes = await httpErrServer.handleMessage({ jsonrpc: "2.0", id: 31, method: "tools/list", params: {} });
  assert.equal(httpErrCalls, 1);
  assert.equal(httpErrRes.error?.code, -32000);
  assert.equal(isEnvelope(httpErrRes.error?.data), true);
  assert.equal(httpErrRes.error.data.error?.code, "OPENAPI_FETCH_FAILED");

  let badJsonCalls = 0;
  const badJsonServer = createMcpServer({
    env: TEST_ENV,
    fetchImpl: async () => {
      badJsonCalls += 1;
      return new Response("{broken", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const badJsonRes = await badJsonServer.handleMessage({ jsonrpc: "2.0", id: 32, method: "tools/list", params: {} });
  assert.equal(badJsonCalls, 1);
  assert.equal(badJsonRes.error?.code, -32000);
  assert.equal(isEnvelope(badJsonRes.error?.data), true);
  assert.equal(badJsonRes.error.data.error?.code, "INVALID_OPENAPI");

  let oversizedDirectCalls = 0;
  const oversizedPayload = "x".repeat(128);
  const oversizedDirectServer = createMcpServer({
    env: TEST_ENV,
    maxResponseBytes: 64,
    fetchImpl: async () => {
      oversizedDirectCalls += 1;
      return new Response(oversizedPayload, { status: 200 });
    },
  });
  const oversizedDirectRes = await oversizedDirectServer.handleMessage({ jsonrpc: "2.0", id: 33, method: "tools/list", params: {} });
  assert.equal(oversizedDirectCalls, 1);
  assert.equal(oversizedDirectRes.error?.code, -32000);
  assert.equal(isEnvelope(oversizedDirectRes.error?.data), true);
  assert.equal(oversizedDirectRes.error.data.error?.code, "RESPONSE_TOO_LARGE");

  let oversizedAfterRetryCalls = 0;
  const oversizedAfterRetryServer = createMcpServer({
    env: TEST_ENV,
    maxResponseBytes: 64,
    fetchImpl: async () => {
      oversizedAfterRetryCalls += 1;
      if (oversizedAfterRetryCalls === 1) {
        throw socketError("ECONNRESET");
      }
      return new Response(oversizedPayload, { status: 200 });
    },
  });
  const oversizedAfterRetryRes = await oversizedAfterRetryServer.handleMessage({ jsonrpc: "2.0", id: 34, method: "tools/list", params: {} });
  assert.equal(oversizedAfterRetryCalls, 2);
  assert.equal(oversizedAfterRetryRes.error?.code, -32000);
  assert.equal(isEnvelope(oversizedAfterRetryRes.error?.data), true);
  assert.equal(oversizedAfterRetryRes.error.data.error?.code, "RESPONSE_TOO_LARGE");
});

test("createMcpServer: 丢弃响应时连接已断，仍保留重定向、HTTP 拒绝及超容结果", async () => {
  for (const [status, expected] of [[302, "REDIRECT_FORBIDDEN"], [503, "OPENAPI_FETCH_FAILED"], [200, "RESPONSE_TOO_LARGE"]]) {
    let calls = 0;
    const server = createMcpServer({
      env: TEST_ENV,
      maxResponseBytes: 1024,
      fetchImpl: async () => {
        calls++;
        const stream = new ReadableStream({ cancel() { throw socketError("ECONNRESET"); } });
        return new Response(stream, { status, headers: { "content-length": "2048" } });
      },
    });
    const result = await server.handleMessage({ jsonrpc: "2.0", id: 36, method: "tools/list" });
    assert.equal(result.error.code, -32000);
    assert.equal(result.error.data.error.code, expected);
    assert.equal(calls, 1);
  }
});

test("createMcpServer: POST tools/call 读写均零重试", async () => {
  const toolCases = [
    { name: "query_stories", arguments: { productId: 1 } },
    { name: "confirm_operation", arguments: { opId: "11111111-1111-4111-8111-111111111111", previewAck: true, proof: "proof_12345678901234567890" } },
  ];

  for (const toolCase of toolCases) {
    for (const code of ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]) {
      let calls = 0;
      const server = createMcpServer({
        env: TEST_ENV,
        fetchImpl: async (url, init) => {
          calls += 1;
          assert.equal(String(url), `${TEST_ENV.OZT_URL}/v1/${toolCase.name}`);
          assert.equal(init.method, "POST");
          assert.equal(init.redirect, "manual");
          throw socketError(code);
        },
      });
      const res = await server.handleMessage({
        jsonrpc: "2.0",
        id: 40,
        method: "tools/call",
        params: toolCase,
      });
      assert.equal(calls, 1, `POST ${toolCase.name} must not retry on ${code}`);
      assert.equal(res.error, undefined);
      assert.equal(res.result.isError, true);
      assert.equal(isEnvelope(res.result.structuredContent), true);
      assert.equal(res.result.structuredContent.error?.code, "UPSTREAM_UNREACHABLE");
    }

    let timeoutCalls = 0;
    const timeoutServer = createMcpServer({
      env: TEST_ENV,
      timeoutMs: 60,
      fetchImpl: async (_url, init) => {
        timeoutCalls += 1;
        assert.equal(init.method, "POST");
        return new Promise((_, reject) => {
          if (init.signal.aborted) {
            reject(makeAbortError(init.signal));
            return;
          }
          init.signal.addEventListener("abort", () => reject(makeAbortError(init.signal)), { once: true });
        });
      },
    });
    const timeoutRes = await timeoutServer.handleMessage({
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: toolCase,
    });
    assert.equal(timeoutCalls, 1, `POST ${toolCase.name} must not retry on timeout`);
    assert.equal(timeoutRes.result.isError, true);
    assert.equal(isEnvelope(timeoutRes.result.structuredContent), true);
    assert.equal(timeoutRes.result.structuredContent.error?.code, "UPSTREAM_TIMEOUT");
  }
});
