import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { EventEmitter } from "node:events";
import { adapterUrl, createFakeBackend, createFakeTools, startServer } from "./_helper.mjs";

const { createHttpServer, listenLoopback } = await import(adapterUrl("adapters/http.js"));

test("动态端口跳过 Fetch 禁用值，固定端口拒绝时不改址，重选有上限", async () => {
  const server = new EventEmitter();
  const choices = [10080, 1719, 6667, 7801];
  let attempts = 0, closed = 0;
  server.listen = (port, host) => {
    assert.equal(host, "127.0.0.1");
    assert.equal(port, 0);
    attempts++;
    queueMicrotask(() => server.emit("listening"));
  };
  server.address = () => ({ port: choices.shift() ?? 10080 });
  server.close = () => { closed++; queueMicrotask(() => server.emit("close")); };
  await assert.rejects(listenLoopback(server, 10080), /FETCH_BLOCKED_PORT/);
  assert.equal(attempts, 0);
  assert.equal(await listenLoopback(server), 7801);
  assert.equal(attempts, 4);
  assert.equal(closed, 3);
  await assert.rejects(listenLoopback(server), /NO_USABLE_HTTP_PORT/);
  assert.equal(attempts, 20);
  assert.equal(closed, 19);
});

test("HTTP 适配器支持 /healthz、/v1/openapi.json 与 POST /v1/{name}（含原生 Node fetch）", async (t) => {
  const backend = createFakeBackend();
  const tools = createFakeTools();
  const server = await startServer(createHttpServer(backend.invoke, { tools }));
  t.after(() => server.close());

  const healthRes = await fetch(`${server.url}/healthz`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get("cache-control"), "no-store");
  assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
  assert.equal(healthRes.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(healthRes.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await healthRes.json(), { ok: true, status: "ok", version: "1.0.0" });

  const specRes = await fetch(`${server.url}/v1/openapi.json`);
  assert.equal(specRes.status, 200);
  const spec = await specRes.json();
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(spec.paths["/v1/query_stories"]?.post);

  const queryRes = await fetch(`${server.url}/v1/query_stories`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${backend.tokens.alice}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ productId: 1, openedByMe: true, openOnly: true, page: 1, limit: 2 }),
  });
  assert.equal(queryRes.status, 200);
  const body = await queryRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.untrusted, true);
  assert.equal(body.data.items.length, 2);
  assert.equal(body.data.hasMore, true);
  assert.equal(backend.calls.length, 1);
  assert.equal(backend.calls[0].token, backend.tokens.alice);
});

test("HTTP 适配器未传 options.tools 时自动从主控 catalog.ts 生成 OpenAPI", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke));
  t.after(() => server.close());

  const specRes = await fetch(`${server.url}/v1/openapi.json`);
  assert.equal(specRes.status, 200);
  const spec = await specRes.json();
  assert.ok(spec.paths["/v1/query_stories"]?.post);
  assert.ok(spec.paths["/v1/list_notifications"]?.post);
  assert.ok(spec.paths["/v1/open_link"]?.post);
  assert.ok(spec.paths["/v1/preview_operation"]?.post);
  assert.ok(spec.paths["/v1/confirm_operation"]?.post);
  assert.ok(spec.paths["/v1/get_operation"]?.post);
});

test("HTTP 适配器严格禁止 CORS 与跨站请求且不触发 invoke", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools() }));
  t.after(() => server.close());

  const cases = [
    {
      label: "OPTIONS preflight",
      path: "/v1/query_stories",
      method: "OPTIONS",
      headers: {
        Origin: "http://evil.example",
        "Access-Control-Request-Method": "POST",
      },
    },
    {
      label: "POST with Origin",
      path: "/v1/query_stories",
      method: "POST",
      headers: {
        Origin: "http://evil.example",
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ productId: 1 }),
    },
    {
      label: "POST with Sec-Fetch-Site: cross-site",
      path: "/v1/query_stories",
      method: "POST",
      headers: {
        "Sec-Fetch-Site": "cross-site",
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ productId: 1 }),
    },
    {
      label: "POST with Sec-Fetch-Site: same-origin",
      path: "/v1/query_stories",
      method: "POST",
      headers: {
        "Sec-Fetch-Site": "same-origin",
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ productId: 1 }),
    },
    {
      label: "POST with mode: no-cors",
      path: "/v1/query_stories",
      method: "POST",
      mode: "no-cors",
      headers: {
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ productId: 1 }),
    },
    {
      label: "POST with Referer",
      path: "/v1/query_stories",
      method: "POST",
      headers: {
        Referer: "http://evil.example/app",
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ productId: 1 }),
    },
    {
      label: "GET openapi with Origin",
      path: "/v1/openapi.json",
      method: "GET",
      headers: {
        Origin: "http://evil.example",
      },
    },
  ];

  for (const c of cases) {
    const res = await fetch(`${server.url}${c.path}`, {
      method: c.method,
      ...(c.mode ? { mode: c.mode } : {}),
      headers: c.headers,
      body: c.body,
    });
    assert.equal(res.status, 403, `${c.label} should return 403`);
    for (const [key] of res.headers.entries()) {
      assert.equal(key.toLowerCase().startsWith("access-control-"), false, `${c.label} leaked CORS header ${key}`);
    }
    const json = await res.json();
    assert.equal(json.ok, false);
    assert.equal(json.error?.code, "CROSS_SITE_FORBIDDEN");
  }
  assert.equal(backend.calls.length, 0);
});

test("HTTP 适配器拒绝过大请求（含 Content-Length 与 chunked 流式超限）", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools(), maxBodyBytes: 256 }));
  t.after(() => server.close());

  const bigJson = JSON.stringify({ productId: 1, pad: "x".repeat(512) });
  const res1 = await fetch(`${server.url}/v1/query_stories`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${backend.tokens.alice}`,
      "Content-Type": "application/json",
    },
    body: bigJson,
  });
  assert.equal(res1.status, 413);
  const body1 = await res1.json();
  assert.equal(body1.error?.code, "PAYLOAD_TOO_LARGE");

  const rawResponse = await new Promise((resolve, reject) => {
    const sock = net.connect(server.port, "127.0.0.1", () => {
      const payload = `{"pad":"${"a".repeat(291)}"}`;
      const reqHead =
        `POST /v1/query_stories HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${server.port}\r\n` +
        `Authorization: Bearer ${backend.tokens.alice}\r\n` +
        `Content-Type: application/json\r\n` +
        `Transfer-Encoding: chunked\r\n\r\n` +
        `${Buffer.byteLength(payload).toString(16)}\r\n` +
        `${payload}\r\n` +
        `0\r\n\r\n`;
      sock.write(reqHead);
    });
    sock.setTimeout(3000, () => sock.destroy(new Error("Socket timeout")));
    const chunks = [];
    sock.on("data", (d) => chunks.push(d));
    sock.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    sock.on("error", (err) => {
      if (chunks.length > 0) {
        resolve(Buffer.concat(chunks).toString("utf8"));
      } else {
        reject(err);
      }
    });
  });

  assert.match(rawResponse, /^HTTP\/1\.1 413 /);
  assert.match(rawResponse, /"PAYLOAD_TOO_LARGE"/);
  assert.equal(backend.calls.length, 0);
});

test("HTTP 适配器拒绝非 JSON、非对象 JSON、__proto__ 键与查询串凭据", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools() }));
  t.after(() => server.close());

  for (const ct of [undefined, "text/plain", "application/x-www-form-urlencoded"]) {
    const headers = { Authorization: `Bearer ${backend.tokens.alice}` };
    if (ct) headers["Content-Type"] = ct;
    const res = await fetch(`${server.url}/v1/query_stories`, {
      method: "POST",
      headers,
      body: JSON.stringify({ productId: 1 }),
    });
    assert.equal(res.status, 415);
    assert.equal((await res.json()).error?.code, "UNSUPPORTED_MEDIA_TYPE");
  }

  const badJsonRes = await fetch(`${server.url}/v1/query_stories`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${backend.tokens.alice}`,
      "Content-Type": "application/json",
    },
    body: "{bad json",
  });
  assert.equal(badJsonRes.status, 400);
  assert.equal((await badJsonRes.json()).error?.code, "INVALID_JSON");

  for (const raw of ["[]", '"text"', "123", "null", '{"__proto__":{"admin":true}}']) {
    const res = await fetch(`${server.url}/v1/query_stories`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: raw,
    });
    assert.equal(res.status, 400, `raw=${raw}`);
    assert.equal((await res.json()).error?.code, "INVALID_BODY");
  }

  const secretVal = "SECRET_LEAK_GUARD_987";
  for (const p of [
    `/v1/query_stories?token=${secretVal}`,
    `/healthz?access_token=${secretVal}`,
    `/v1/openapi.json?api_key=${secretVal}`,
  ]) {
    const res = await fetch(`${server.url}${p}`, {
      method: p.startsWith("/v1/query_stories") ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${backend.tokens.alice}`,
        "Content-Type": "application/json",
      },
      body: p.startsWith("/v1/query_stories") ? JSON.stringify({ productId: 1 }) : undefined,
    });
    assert.equal(res.status, 400);
    const text = await res.text();
    assert.equal(text.includes(secretVal), false);
    assert.equal(JSON.parse(text).error?.code, "QUERY_CREDENTIALS_FORBIDDEN");
  }

  const qRes = await fetch(`${server.url}/v1/query_stories?page=1`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${backend.tokens.alice}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ productId: 1 }),
  });
  assert.equal(qRes.status, 400);
  assert.equal((await qRes.json()).error?.code, "QUERY_NOT_ALLOWED");
  assert.equal(backend.calls.length, 0);
});

test("HTTP 适配器严格校验 Bearer 头、禁止重复头、脱敏异常且无日志泄漏", async (t) => {
  const secretToken = "tok_sensitive_never_log_xyz";
  let throwing = false;
  const seenTokens = [];
  const server = await startServer(
    createHttpServer(
      async (_name, _input, token) => {
        seenTokens.push(token);
        if (throwing) {
          throw new Error(`database failure with token=${token}`);
        }
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_1",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { echoed: true },
          },
        };
      },
      { tools: createFakeTools() },
    ),
  );
  t.after(() => server.close());

  const logged = [];
  const origLog = console.log;
  const origErr = console.error;
  const origWarn = console.warn;
  console.log = (...args) => logged.push(args.join(" "));
  console.error = (...args) => logged.push(args.join(" "));
  console.warn = (...args) => logged.push(args.join(" "));
  t.after(() => {
    console.log = origLog;
    console.error = origErr;
    console.warn = origWarn;
  });

  for (const auth of [undefined, "Basic dXNlcjpwYXNz", "Bearer ", "Bearer a b"]) {
    const headers = { "Content-Type": "application/json" };
    if (auth !== undefined) headers.Authorization = auth;
    const res = await fetch(`${server.url}/v1/query_stories`, {
      method: "POST",
      headers,
      body: JSON.stringify({ productId: 1 }),
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error?.code, "UNAUTHORIZED");
  }

  const dupAuthRaw = await new Promise((resolve, reject) => {
    const sock = net.connect(server.port, "127.0.0.1", () => {
      const payload = '{"productId":1}';
      sock.write(
        `POST /v1/query_stories HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${server.port}\r\n` +
          `Authorization: Bearer ${secretToken}\r\n` +
          `Authorization: Bearer other_token\r\n` +
          `Content-Type: application/json\r\n` +
          `Content-Length: ${Buffer.byteLength(payload)}\r\n` +
          `Connection: close\r\n\r\n` +
          payload,
      );
    });
    sock.setTimeout(3000, () => sock.destroy(new Error("Socket timeout")));
    const chunks = [];
    sock.on("data", (d) => chunks.push(d));
    sock.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    sock.on("error", reject);
  });
  assert.match(dupAuthRaw, /^HTTP\/1\.1 401 /);
  assert.equal(seenTokens.length, 0);

  const okRes = await fetch(`${server.url}/v1/query_stories`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ productId: 1 }),
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(seenTokens, [secretToken]);

  throwing = true;
  const errRes = await fetch(`${server.url}/v1/query_stories`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ productId: 1 }),
  });
  assert.equal(errRes.status, 500);
  const errText = await errRes.text();
  assert.equal(errText.includes(secretToken), false);
  assert.equal(errText.includes("database failure"), false);
  assert.equal(JSON.parse(errText).error?.code, "INTERNAL_ERROR");

  assert.equal((await fetch(`${server.url}/nope`)).status, 404);
  assert.equal((await fetch(`${server.url}/v1/query_stories`)).status, 405);
  assert.equal((await fetch(`${server.url}/healthz`, { method: "POST" })).status, 405);
  assert.equal(
    (
      await fetch(`${server.url}/v1/a/b`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secretToken}`, "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await fetch(`${server.url}/v1/..%2fhealthz`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secretToken}`, "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    400,
  );

  assert.equal(logged.length, 0);
});
