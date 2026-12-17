import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  adapterPath,
  adapterUrl,
  createFakeBackend,
  createFakeTools,
  startRedirectServer,
  startServer,
} from "./_helper.mjs";

const { createHttpServer } = await import(adapterUrl("adapters/http.js"));
const { validateBaseUrl } = await import(adapterUrl("adapters/client.js"));

function runCliProcess(args, env, stdinText = null, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [adapterPath("adapters/cli.js"), ...args], {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill();
        reject(new Error(`CLI child process timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(e);
      }
    });
    child.on("close", (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolve({
          code,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      }
    });
    if (stdinText !== null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

test("validateBaseUrl 允许回环 HTTP 与 HTTPS，拒绝非回环 HTTP 与查询串/凭据", () => {
  assert.equal(validateBaseUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080");
  assert.equal(validateBaseUrl("http://localhost:3000"), "http://localhost:3000");
  assert.equal(validateBaseUrl("http://[::1]:9000/"), "http://[::1]:9000");
  assert.equal(validateBaseUrl("https://ozt.example.com/api/"), "https://ozt.example.com/api");

  for (const bad of [
    "http://example.com",
    "http://192.0.2.2:3000",
    "http://0.0.0.0:3000",
    "http://localhost.evil.com:3000",
    "http://user:pass@127.0.0.1:8080",
    "http://127.0.0.1:8080?token=abc",
    "ftp://127.0.0.1:8080",
  ]) {
    assert.throws(() => validateBaseUrl(bad), `should reject ${bad}`);
  }
});

test("CLI 通过参数或 stdin 执行 query_stories 并输出同一 Envelope", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools() }));
  t.after(() => server.close());

  const env = { OZT_URL: server.url, OZT_TOKEN: backend.tokens.alice };

  const res1 = await runCliProcess(
    ["query_stories", JSON.stringify({ productId: 1, openedByMe: true, openOnly: true, page: 1, limit: 2 })],
    env,
  );
  assert.equal(res1.code, 0);
  assert.equal(res1.stderr, "");
  const env1 = JSON.parse(res1.stdout);
  assert.equal(env1.ok, true);
  assert.equal(env1.untrusted, true);
  assert.equal(env1.completeness, "partial");
  assert.equal(env1.data.items.length, 2);
  assert.equal(env1.data.total, 5);

  const res2 = await runCliProcess(
    ["query_stories"],
    env,
    JSON.stringify({ productId: 1, openedByMe: true, openOnly: true, page: 2, limit: 2 }),
  );
  assert.equal(res2.code, 0);
  const env2 = JSON.parse(res2.stdout);
  assert.equal(env2.ok, true);
  assert.equal(env2.data.page, 2);
  assert.equal(env2.data.items.length, 2);

  const res3 = await runCliProcess(
    ["query_stories", "-"],
    env,
    JSON.stringify({ productId: 1, openedByMe: true, openOnly: true, page: 3, limit: 2 }),
  );
  assert.equal(res3.code, 0);
  const env3 = JSON.parse(res3.stdout);
  assert.equal(env3.ok, true);
  assert.equal(env3.data.page, 3);
  assert.equal(env3.data.items.length, 1);
  assert.equal(env3.data.hasMore, false);

  const res403 = await runCliProcess(
    ["query_stories", JSON.stringify({ productId: 2 })],
    { OZT_URL: server.url, OZT_TOKEN: backend.tokens.bob },
  );
  assert.equal(res403.code, 1);
  const env403 = JSON.parse(res403.stdout);
  assert.equal(env403.ok, false);
  assert.equal(env403.error?.code, "FORBIDDEN");
});

test("CLI 拒绝非法 URL、缺省环境变量、重定向、命令行传凭据与非法 JSON", async (t) => {
  const backend = createFakeBackend();
  const realServer = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools() }));
  t.after(() => realServer.close());
  const redirectServer = await startRedirectServer(`${realServer.url}/v1/query_stories`);
  t.after(() => redirectServer.close());

  const missingRes = await runCliProcess(["query_stories", "{}"], {});
  assert.equal(missingRes.code, 1);
  assert.equal(JSON.parse(missingRes.stdout).error?.code, "MISSING_CONFIG");

  const badUrlRes = await runCliProcess(
    ["query_stories", '{"productId":1}'],
    { OZT_URL: "http://example.com:8080", OZT_TOKEN: backend.tokens.alice },
  );
  assert.equal(badUrlRes.code, 1);
  assert.equal(JSON.parse(badUrlRes.stdout).error?.code, "INVALID_URL");

  const redirRes = await runCliProcess(
    ["query_stories", '{"productId":1}'],
    { OZT_URL: redirectServer.url, OZT_TOKEN: backend.tokens.alice },
  );
  assert.equal(redirRes.code, 1);
  assert.equal(JSON.parse(redirRes.stdout).error?.code, "REDIRECT_FORBIDDEN");
  assert.equal(redirectServer.requests.length, 1);
  assert.equal(backend.calls.length, 0);

  const tokLeakGuard = "tok_cli_secret_must_not_leak";
  const argTokenRes = await runCliProcess(
    ["query_stories", "--token", tokLeakGuard, '{"productId":1}'],
    { OZT_URL: realServer.url, OZT_TOKEN: backend.tokens.alice },
  );
  assert.equal(argTokenRes.code, 1);
  assert.equal(argTokenRes.stdout.includes(tokLeakGuard), false);
  assert.equal(JSON.parse(argTokenRes.stdout).error?.code, "INVALID_ARGS");

  const badJsonRes = await runCliProcess(
    ["query_stories", "{broken"],
    { OZT_URL: realServer.url, OZT_TOKEN: backend.tokens.alice },
  );
  assert.equal(badJsonRes.code, 1);
  assert.equal(JSON.parse(badJsonRes.stdout).error?.code, "INVALID_JSON");
});
