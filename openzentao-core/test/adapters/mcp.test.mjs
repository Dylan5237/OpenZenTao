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
