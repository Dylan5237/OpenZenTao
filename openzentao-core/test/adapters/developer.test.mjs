import { test } from "node:test";
import { listenLoopback } from "../../dist/adapters/http.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer as createRawHttpServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CORE_ROOT,
  VALID_ALICE_REF,
  adapterUrl,
  createFakeBackend,
  createFakeTools,
  startRedirectServer,
  startServer,
} from "./_helper.mjs";

const { createHttpServer } = await import(adapterUrl("adapters/http.js"));

const SKILL_SCRIPT_PATH = path.join(CORE_ROOT, "developer", "skills", "my-open-stories", "query-my-open-stories.mjs");
const WORKBENCH_SERVER_PATH = path.join(CORE_ROOT, "developer", "workbench", "server.mjs");
const WORKBENCH_CONTROLLER_PATH = path.join(CORE_ROOT, "developer", "workbench", "controller.mjs");

const { fetchAllMyOpenStories } = await import(pathToFileURL(SKILL_SCRIPT_PATH).href);
const { createWorkbenchServer, READ_ONLY_TOOLS } = await import(pathToFileURL(WORKBENCH_SERVER_PATH).href);
const {
  createWorkbenchController,
  extractRefFromHash,
  isValidOpaqueRef,
} = await import(pathToFileURL(WORKBENCH_CONTROLLER_PATH).href);

function runScriptProcess(scriptPath, args, env, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill();
        reject(new Error(`Script process timed out after ${timeoutMs}ms`));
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
  });
}

test("自定义查询 Skill 脚本按产品完整遍历分页并返回环节、责任人与证据缺口", async (t) => {
  const backend = createFakeBackend();
  const server = await startServer(createHttpServer(backend.invoke, { tools: createFakeTools() }));
  t.after(() => server.close());

  const summary = await fetchAllMyOpenStories({
    url: server.url,
    token: backend.tokens.alice,
    productId: 1,
    limit: 2,
  });

  assert.equal(summary.ok, true);
  assert.equal(summary.untrusted, true);
  assert.equal(summary.productId, 1);
  assert.equal(summary.pagesFetched, 3);
  assert.equal(summary.total, 5);
  assert.equal(summary.items.length, 5);
  assert.equal(summary.opIds.length, 3);
  assert.equal(summary.completeness, "partial");
  assert.ok(summary.gaps.includes("ASSIGNEE_UNVERIFIED"));
  assert.ok(summary.gaps.includes("STAGE_UNVERIFIED"));
  assert.ok(summary.items.every((row) => row.productId === 1 && row.openedBy === "alice" && row.status !== "closed"));

  const item105 = summary.items.find((row) => row.id === 105);
  assert.ok(item105);
  assert.equal(item105.stage, null);
  assert.equal(item105.assignedTo, null);

  assert.equal(backend.calls.length, 3);
  for (const call of backend.calls) {
    const {pageStamp,...rest}=call.input;
    assert.deepEqual(Object.keys(rest).sort(), ["limit", "openOnly", "openedByMe", "page", "productId"]);
    assert.equal(pageStamp,rest.page===1?undefined:"f".repeat(64));
    assert.equal(call.input.openedByMe, true);
    assert.equal(call.input.openOnly, true);
  }

  const cliResult = await runScriptProcess(
    SKILL_SCRIPT_PATH,
    ["1", "2"],
    { OZT_URL: server.url, OZT_TOKEN: backend.tokens.alice },
  );
  assert.equal(cliResult.code, 0);
  const parsed = JSON.parse(cliResult.stdout);
  assert.equal(parsed.total, 5);
  assert.equal(parsed.pagesFetched, 3);
});

test("自定义查询 Skill 脚本防止分页空转死循环并拒绝非回环 HTTP 与重定向", async (t) => {
  const stalledServer = await startServer(
    createHttpServer(
      async () => ({
        status: 200,
        body: {
          ok: true,
          opId: "op_stalled",
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: { items: [], page: 1, limit: 2, total: 99, hasMore: true, pageStamp: "d".repeat(64) },
        },
      }),
      { tools: createFakeTools() },
    ),
  );
  t.after(() => stalledServer.close());

  const stalled = await fetchAllMyOpenStories({
    url: stalledServer.url,
    token: "tok_any",
    productId: 1,
    limit: 2,
  });
  assert.equal(stalled.ok, true);
  assert.equal(stalled.completeness, "partial");
  assert.ok(stalled.gaps.includes("PAGINATION_STALLED"));
  assert.equal(stalled.pagesFetched, 1);

  await assert.rejects(() =>
    fetchAllMyOpenStories({ url: "http://evil.example", token: "tok_any", productId: 1 }),
  );

  const redirectServer = await startRedirectServer(`${stalledServer.url}/v1/query_stories`);
  t.after(() => redirectServer.close());
  const redirRes = await fetchAllMyOpenStories({
    url: redirectServer.url,
    token: "tok_any",
    productId: 1,
  });
  assert.equal(redirRes.ok, false);
  assert.equal(redirRes.error?.code, "REDIRECT_FORBIDDEN");
});

test("最小验收工作台支持凭据仅内存、CSRF 保护、query_stories 与企微 open_link 跳转（无群发）", async (t) => {
  const backend = createFakeBackend();
  const apiServer = await startServer(createHttpServer(backend.invoke));
  t.after(() => apiServer.close());

  const redirectServer = await startRedirectServer(`${apiServer.url}/v1/query_stories`);
  t.after(() => redirectServer.close());

  const wb = await startServer(createWorkbenchServer());
  t.after(() => wb.close());

  const htmlRes = await fetch(`${wb.url}/`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get("cache-control"), "no-store");
  const csp = htmlRes.headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("script-src 'self'"));
  const htmlText = await htmlRes.text();
  const csrfMatch = htmlText.match(/<meta name="ozt-csrf" content="([^"]+)"/);
  assert.ok(csrfMatch, "missing CSRF meta tag");
  const csrfToken = csrfMatch[1];

  const appJsRes = await fetch(`${wb.url}/app.js`);
  assert.equal(appJsRes.status, 200);
  const appJsText = await appJsRes.text();
  assert.equal(/localStorage|sessionStorage|document\.cookie|innerHTML/.test(appJsText), false);
  assert.equal(/broadcast|mass_send|send_all|群发/i.test(appJsText), false);

  const noCsrfRes = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Ozt-Token": backend.tokens.alice,
    },
    body: JSON.stringify({ baseUrl: apiServer.url, name: "query_stories", input: { productId: 1 } }),
  });
  assert.equal(noCsrfRes.status, 403);

  const crossOriginRes = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://evil.example",
      "X-Workbench-Csrf": csrfToken,
      "X-Ozt-Token": backend.tokens.alice,
    },
    body: JSON.stringify({ baseUrl: apiServer.url, name: "query_stories", input: { productId: 1 } }),
  });
  assert.equal(crossOriginRes.status, 403);

  // 通过 /workbench/openapi 获取真实主控 catalog 工具列表
  const openapiRes = await fetch(`${wb.url}/workbench/openapi`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
    },
    body: JSON.stringify({ baseUrl: apiServer.url }),
  });
  assert.equal(openapiRes.status, 200);
  const openapiBody = await openapiRes.json();
  assert.ok(openapiBody.paths["/v1/query_stories"]?.post);

  const notifRes = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
      "X-Ozt-Token": backend.tokens.alice,
    },
    body: JSON.stringify({ baseUrl: apiServer.url, name: "list_notifications", input: { page: 1, limit: 10 } }),
  });
  assert.equal(notifRes.status, 200);
  const notifBody = await notifRes.json();
  assert.equal(notifBody.ok, true);
  const firstRef = notifBody.data.items[0].ref;
  assert.equal(firstRef, VALID_ALICE_REF);

  const openAlice = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
      "X-Ozt-Token": backend.tokens.alice,
    },
    body: JSON.stringify({ baseUrl: apiServer.url, name: "open_link", input: { ref: firstRef } }),
  });
  assert.equal(openAlice.status, 200);
  assert.equal((await openAlice.json()).data.id, 101);

  const openBob = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
      "X-Ozt-Token": backend.tokens.bob,
    },
    body: JSON.stringify({ baseUrl: apiServer.url, name: "open_link", input: { ref: firstRef } }),
  });
  assert.equal(openBob.status, 403);
  assert.equal((await openBob.json()).error?.code, "NOT_VISIBLE");

  const badUrlWb = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
      "X-Ozt-Token": backend.tokens.alice,
    },
    body: JSON.stringify({ baseUrl: "http://example.com", name: "query_stories", input: { productId: 1 } }),
  });
  assert.equal(badUrlWb.status, 400);

  const redirWb = await fetch(`${wb.url}/workbench/invoke`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
      "X-Ozt-Token": backend.tokens.alice,
    },
    body: JSON.stringify({ baseUrl: redirectServer.url, name: "query_stories", input: { productId: 1 } }),
  });
  assert.equal(redirWb.status, 502);
  assert.equal((await redirWb.json()).error?.code, "REDIRECT_FORBIDDEN");
});

test("developer 交付文档完整且符合安全约束与最新契约", () => {
  const docs = [
    path.join(CORE_ROOT, "developer", "AI_QUICKSTART.md"),
    path.join(CORE_ROOT, "developer", "skills", "openzentao-developer", "SKILL.md"),
    path.join(CORE_ROOT, "developer", "skills", "my-open-stories", "SKILL.md"),
    path.join(CORE_ROOT, "developer", "workbench", "README.md"),
  ];
  const combined = [];
  for (const file of docs) {
    assert.equal(existsSync(file), true, `missing ${file}`);
    const content = readFileSync(file, "utf8");
    assert.ok(content.length > 80);
    combined.push(content);
  }
  const allDocs = combined.join("\n");
  assert.doesNotMatch(allDocs,/404.{0,8}NOT_VISIBLE|NOT_VISIBLE.{0,8}404/u);
  for(const i of [1,3])assert.match(combined[i],/403 NOT_VISIBLE/u);
  for (const term of [
    "pageStamp",
    "RESULT_CHANGED",
    "独立确认",
    "#ref=",
    "open_link",
    "list_notifications",
    "STAGE_UNKNOWN",
    "ASSIGNED_TO_UNKNOWN",
  ]) {
    assert.ok(allDocs.includes(term), `missing contract term ${term} in developer docs`);
  }
});

async function startMockOztServer(handler) {
  const server = createRawHttpServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody = {};
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = {};
        }
      }
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      try {
        const result = await handler({
          method: (req.method ?? "GET").toUpperCase(),
          pathname,
          headers: req.headers,
          body: parsedBody,
        });
        if (!res.writableEnded && !res.destroyed) {
          res.writeHead(result.status ?? 200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(JSON.stringify(result.body));
        }
      } catch (err) {
        if (!res.writableEnded && !res.destroyed) {
          res.writeHead(500, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(
            JSON.stringify({
              ok: false,
              opId: "op_mock_error",
              completeness: "partial",
              gaps: ["MOCK_ERROR"],
              untrusted: true,
              error: { code: "MOCK_ERROR", message: err instanceof Error ? err.message : String(err) },
            }),
          );
        }
      }
    });
  });
  await listenLoopback(server);
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStoryRow(id, overrides = {}) {
  return {
    id,
    productId: 1,
    title: `需求 #${id}`,
    status: "active",
    gaps: [],
    openedBy: "alice",
    assignedTo: "bob",
    kind: "story",
    type: "story",
    category: "feature",
    stage: "developing",
    planIds: [],
    executionIds: [],
    relatedIds: [],
    ...overrides,
  };
}

function createWorkbenchTransport(wbUrl, csrfToken) {
  return async function postWorkbench(endpoint, body, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      "X-Workbench-Csrf": csrfToken,
    };
    if (options.includeToken) {
      headers["X-Ozt-Token"] = options.token ?? "";
    }
    const res = await fetch(`${wbUrl}${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });
    const json = await res.json();
    return { status: res.status, json };
  };
}

const STAMP_V1 = "a".repeat(64);
const STAMP_V2 = "b".repeat(64);
const STAMP_V3 = "c".repeat(64);
const MOCK_REF_ALICE = "ref_alice_story_201_opaque_token_0001";
const MOCK_REF_OTHER = "ref_other_story_202_opaque_token_0002";

test("Skill：query_stories 翻页原样回传首个 pageStamp 并处理 RESULT_CHANGED / pageStamp 漂移重查与耗尽失败", async (t) => {
  const calls = [];
  let triggeredResultChanged = false;

  const mock = await startMockOztServer(async ({ pathname, body }) => {
    if (pathname !== "/v1/query_stories") {
      return { status: 404, body: { ok: false, opId: "op_404", error: { code: "NOT_FOUND", message: "not found" } } };
    }
    calls.push(body);
    if (!triggeredResultChanged) {
      if (body.page === 1) {
        assert.equal(body.pageStamp, undefined);
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_v1_p1",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: {
              items: [
                makeStoryRow(1, { title: "旧快照需求1", assignedTo: null, stage: null }),
                makeStoryRow(2, { title: "旧快照需求2", gaps: ["STAGE_UNKNOWN"], stage: null }),
              ],
              page: 1,
              limit: 2,
              total: 3,
              hasMore: true,
              pageStamp: STAMP_V1,
            },
          },
        };
      }
      assert.equal(body.pageStamp, STAMP_V1, "page >= 2 must carry exact first pageStamp");
      triggeredResultChanged = true;
      return {
        status: 409,
        body: {
          ok: false,
          opId: "op_v1_p2_changed",
          completeness: "partial",
          gaps: ["RESULT_CHANGED"],
          untrusted: true,
          error: { code: "RESULT_CHANGED", message: "snapshot changed" },
        },
      };
    }

    if (body.page === 1) {
      assert.equal(body.pageStamp, undefined, "requery from page 1 must drop stale pageStamp");
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_v2_p1",
          completeness: "partial",
          gaps: ["STAGE_UNKNOWN"],
          untrusted: true,
          data: {
            items: [
              makeStoryRow(10, { title: "新快照需求10", gaps: ["STAGE_UNKNOWN"], assignedTo: null, stage: null }),
              makeStoryRow(11, { title: "新快照需求11", assignedTo: "carol", category: "design", stage: "developing" }),
            ],
            page: 1,
            limit: 2,
            total: 4,
            hasMore: true,
            pageStamp: STAMP_V2,
          },
        },
      };
    }
    if (body.page === 2) {
      assert.equal(body.pageStamp, STAMP_V2);
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_v2_p2",
          completeness: "partial",
          gaps: ["ASSIGNED_TO_UNKNOWN"],
          untrusted: true,
          data: {
            items: [
              makeStoryRow(12, { title: "新快照需求12", gaps: ["ASSIGNED_TO_UNKNOWN"], assignedTo: null, stage: "wait" }),
              makeStoryRow(13, { title: "新快照需求13", gaps: ["TRUNCATED"], assignedTo: "erin", stage: "planned" }),
            ],
            page: 2,
            limit: 2,
            total: 4,
            hasMore: true,
            pageStamp: STAMP_V2,
          },
        },
      };
    }
    assert.equal(body.page, 3);
    assert.equal(body.pageStamp, STAMP_V2);
    return {
      status: 200,
      body: {
        ok: true,
        opId: "op_v2_p3",
        completeness: "complete",
        gaps: [],
        untrusted: true,
        data: {
          items: [],
          page: 3,
          limit: 2,
          total: 4,
          hasMore: false,
          pageStamp: STAMP_V2,
        },
      },
    };
  });
  t.after(() => mock.close());

  const res = await fetchAllMyOpenStories({
    url: mock.url,
    token: "tok_mock_alice",
    productId: 1,
    limit: 2,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.items.map((r) => r.id), [10, 11, 12, 13]);
  assert.equal(res.pageStamp, STAMP_V2);
  assert.equal(res.restarted, true);
  assert.equal(res.restarts, 1);
  assert.ok(res.gaps.includes("STAGE_UNKNOWN"));
  assert.ok(res.gaps.includes("ASSIGNED_TO_UNKNOWN"));
  assert.ok(res.gaps.includes("TRUNCATED"));

  // CLI 进程针对独立回环 mock 实测 pageStamp 翻页
  const cliResult = await runScriptProcess(
    SKILL_SCRIPT_PATH,
    ["1", "2"],
    { OZT_URL: mock.url, OZT_TOKEN: "tok_mock_alice" },
  );
  assert.equal(cliResult.code, 0);
  const cliParsed = JSON.parse(cliResult.stdout);
  assert.equal(cliParsed.ok, true);
  assert.equal(cliParsed.pageStamp, STAMP_V2);
  assert.deepEqual(cliParsed.items.map((r) => r.id), [10, 11, 12, 13]);

  // 静默回传变化的 pageStamp（HTTP 200）：第一次重查后恢复一致，验证不会拼接旧数据
  let driftAttempt = 0;
  const silentRecoverMock = await startMockOztServer(async ({ body }) => {
    if (body.page === 1) {
      driftAttempt += 1;
      return {
        status: 200,
        body: {
          ok: true,
          opId: `op_sr_a${driftAttempt}_p1`,
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: {
            items: [makeStoryRow(driftAttempt === 1 ? 100 : 200)],
            page: 1,
            limit: 1,
            total: 2,
            hasMore: true,
            pageStamp: driftAttempt === 1 ? STAMP_V1 : STAMP_V2,
          },
        },
      };
    }
    if (driftAttempt === 1) {
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_sr_a1_p2_drift",
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: {
            items: [makeStoryRow(101)],
            page: 2,
            limit: 1,
            total: 2,
            hasMore: false,
            pageStamp: STAMP_V3,
          },
        },
      };
    }
    assert.equal(body.pageStamp, STAMP_V2);
    return {
      status: 200,
      body: {
        ok: true,
        opId: "op_sr_a2_p2",
        completeness: "complete",
        gaps: [],
        untrusted: true,
        data: {
          items: [makeStoryRow(201)],
          page: 2,
          limit: 1,
          total: 2,
          hasMore: false,
          pageStamp: STAMP_V2,
        },
      },
    };
  });
  t.after(() => silentRecoverMock.close());

  const recovered = await fetchAllMyOpenStories({
    url: silentRecoverMock.url,
    token: "tok_mock_alice",
    productId: 1,
    limit: 1,
  });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.items.map((r) => r.id), [200, 201]);
  assert.equal(recovered.pageStamp, STAMP_V2);
  assert.equal(recovered.restarts, 1);

  // 持续变化耗尽 maxRestarts：明确失败且 requeryRequired=true，绝不冒充无数据
  const driftExhaustMock = await startMockOztServer(async ({ body }) => ({
    status: 200,
    body: {
      ok: true,
      opId: `op_exhaust_p${body.page}`,
      completeness: "complete",
      gaps: [],
      untrusted: true,
      data: {
        items: [makeStoryRow(body.page)],
        page: body.page,
        limit: 1,
        total: 2,
        hasMore: body.page === 1,
        pageStamp: body.page === 1 ? STAMP_V1 : STAMP_V3,
      },
    },
  }));
  t.after(() => driftExhaustMock.close());

  const driftRes = await fetchAllMyOpenStories({
    url: driftExhaustMock.url,
    token: "tok_mock_alice",
    productId: 1,
    limit: 1,
    maxRestarts: 1,
  });
  assert.equal(driftRes.ok, false);
  assert.equal(driftRes.error?.code, "RESULT_CHANGED");
  assert.equal(driftRes.requeryRequired, true);

  // 畸形 data.items 返回 INVALID_RESPONSE，绝不冒充无数据
  const malformedMock = await startMockOztServer(async () => ({
    status: 200,
    body: {
      ok: true,
      opId: "op_bad_items",
      completeness: "complete",
      gaps: [],
      untrusted: true,
      data: { page: 1, limit: 20, total: 0, hasMore: false },
    },
  }));
  t.after(() => malformedMock.close());

  const malformedRes = await fetchAllMyOpenStories({
    url: malformedMock.url,
    token: "tok_mock_alice",
    productId: 1,
  });
  assert.equal(malformedRes.ok, false);
  assert.equal(malformedRes.error?.code, "INVALID_RESPONSE");
});

test("工作台服务端静态安全扫描、严格 CSP 与只读工具白名单隔离", async (t) => {
  const mock = await startMockOztServer(async () => ({ status: 200, body: { ok: true, opId: "op_ok", data: {} } }));
  t.after(() => mock.close());

  const wb = await startServer(createWorkbenchServer());
  t.after(() => wb.close());

  const htmlRes = await fetch(`${wb.url}/`);
  assert.equal(htmlRes.status, 200);
  const csp = htmlRes.headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("img-src 'none'"));
  assert.ok(csp.includes("form-action 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  const htmlText = await htmlRes.text();
  const csrfToken = htmlText.match(/<meta name="ozt-csrf" content="([^"]+)"/)?.[1];
  assert.ok(csrfToken);

  for (const scriptPath of ["/app.js", "/controller.mjs"]) {
    const res = await fetch(`${wb.url}${scriptPath}`);
    assert.equal(res.status, 200, `expected 200 for ${scriptPath}`);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const src = await res.text();
    assert.equal(/localStorage|sessionStorage|document\.cookie|innerHTML/.test(src), false, `forbidden storage/DOM in ${scriptPath}`);
    assert.equal(/broadcast|mass_send|send_all|群发/i.test(src), false, `forbidden bulk-send keyword in ${scriptPath}`);
  }

  assert.equal(READ_ONLY_TOOLS.has("query_stories"), true);
  assert.equal(READ_ONLY_TOOLS.has("preview_operation"), false);
  assert.equal(READ_ONLY_TOOLS.has("confirm_operation"), false);

  for (const [toolName, expectedCode] of [
    ["preview_operation", "WRITE_NOT_ALLOWED"],
    ["confirm_operation", "WRITE_NOT_ALLOWED"],
    ["send_bulk_message", "TOOL_NOT_ALLOWED"],
  ]) {
    const res = await fetch(`${wb.url}/workbench/invoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-Csrf": csrfToken,
        "X-Ozt-Token": "tok_mock_alice",
      },
      body: JSON.stringify({ baseUrl: mock.url, name: toolName, input: {} }),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error?.code, expectedCode);
  }
});

test("工作台控制器端到端：分批 pageStamp、RESULT_CHANGED 丢弃重查、空与错误态区分、企微通知及 #ref= 鉴权跳转", async (t) => {
  const storyCalls = [];
  let snapshotMode = "normal";

  const mock = await startMockOztServer(async ({ method, pathname, headers, body }) => {
    if (method === "GET" && pathname === "/healthz") {
      return { status: 200, body: { ok: true, status: "ok", version: "1.0.0-mock" } };
    }
    if (method === "GET" && pathname === "/v1/openapi.json") {
      return {
        status: 200,
        body: {
          openapi: "3.1.0",
          paths: {
            "/v1/whoami": { post: { "x-ozt-access": "read", summary: "whoami" } },
            "/v1/query_products": { post: { "x-ozt-access": "read", summary: "products" } },
            "/v1/query_stories": { post: { "x-ozt-access": "read", summary: "stories" } },
            "/v1/list_notifications": { post: { "x-ozt-access": "read", summary: "notices" } },
            "/v1/open_link": { post: { "x-ozt-access": "read", summary: "open" } },
            "/v1/preview_operation": { post: { "x-ozt-access": "preview", summary: "preview" } },
            "/v1/confirm_operation": { post: { "x-ozt-access": "confirm", summary: "confirm" } },
          },
        },
      };
    }

    const auth = headers.authorization ?? "";
    const actor = auth === "Bearer tok_mock_alice" ? "alice" : auth === "Bearer tok_mock_bob" ? "bob" : null;
    if (!actor) {
      return {
        status: 401,
        body: {
          ok: false,
          opId: "op_unauth",
          completeness: "partial",
          gaps: ["UNAUTHORIZED"],
          untrusted: true,
          error: { code: "UNAUTHORIZED", message: "missing or invalid token" },
        },
      };
    }

    if (pathname === "/v1/whoami") {
      return {
        status: 200,
        body: {
          ok: true,
          opId: `op_whoami_${actor}`,
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: { account: actor, expiresAt: 1893456000, mode: "user_token" },
        },
      };
    }

    if (pathname === "/v1/query_products") {
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_products",
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: {
            items: [
              { id: 1, productId: 1, kind: "product", title: "核心产品一", status: "normal", gaps: [] },
              { id: 2, productId: 2, kind: "product", title: "空产品二", status: "normal", gaps: [] },
            ],
            page: 1,
            limit: 50,
            total: 2,
            hasMore: false,
            pageStamp: STAMP_V1,
          },
        },
      };
    }

    if (pathname === "/v1/query_stories") {
      storyCalls.push({ actor, ...body });
      if (body.productId === 99) {
        return {
          status: 403,
          body: {
            ok: false,
            opId: "op_forbidden_p99",
            completeness: "partial",
            gaps: ["FORBIDDEN"],
            untrusted: true,
            error: { code: "FORBIDDEN", message: "no product permission" },
          },
        };
      }
      if (body.productId === 2) {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_empty_p2",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { items: [], page: 1, limit: body.limit, total: 0, hasMore: false, pageStamp: STAMP_V1 },
          },
        };
      }

      if (snapshotMode === "changed_409" && body.page === 2) {
        assert.equal(body.pageStamp, STAMP_V1);
        return {
          status: 409,
          body: {
            ok: false,
            opId: "op_wb_changed",
            completeness: "partial",
            gaps: ["RESULT_CHANGED"],
            untrusted: true,
            error: { code: "RESULT_CHANGED", message: "snapshot changed on batch 2" },
          },
        };
      }

      if (snapshotMode === "stamp_drift" && body.page === 2) {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_wb_drift",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: {
              items: [makeStoryRow(302)],
              page: 2,
              limit: body.limit,
              total: 2,
              hasMore: false,
              pageStamp: STAMP_V3,
            },
          },
        };
      }

      if (body.page === 1) {
        assert.equal(body.pageStamp, undefined);
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_wb_p1",
            completeness: "partial",
            gaps: ["STAGE_UNKNOWN"],
            untrusted: true,
            data: {
              items: [makeStoryRow(301, { stage: null, assignedTo: null, gaps: ["STAGE_UNKNOWN", "ASSIGNED_TO_UNKNOWN"] })],
              page: 1,
              limit: body.limit,
              total: 2,
              hasMore: true,
              pageStamp: STAMP_V1,
            },
          },
        };
      }

      assert.equal(body.pageStamp, STAMP_V1);
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_wb_p2",
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: {
            items: [makeStoryRow(302, { stage: "planned", assignedTo: "carol" })],
            page: 2,
            limit: body.limit,
            total: 2,
            hasMore: false,
            pageStamp: STAMP_V1,
          },
        },
      };
    }

    if (pathname === "/v1/list_notifications") {
      return {
        status: 200,
        body: {
          ok: true,
          opId: `op_notices_${actor}`,
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: {
            items: [
              {
                ref: MOCK_REF_ALICE,
                kind: "story",
                objectId: 201,
                event: "story.assigned",
                status: "unread",
                productId: 1,
                title: "需确认的需求 #201",
                body: "请核查链接权限",
                expiresAt: 1893456000,
                linkExpiresAt: 1893456000,
                receipt: { status: "mock_accepted" },
              },
            ],
            page: 1,
            limit: body.limit,
            total: 1,
            hasMore: false,
          },
        },
      };
    }

    if (pathname === "/v1/open_link") {
      if (body.ref === MOCK_REF_ALICE && actor === "alice") {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_open_alice_201",
            completeness: "partial",
            gaps: ["STAGE_UNKNOWN"],
            untrusted: true,
            data: makeStoryRow(201, { title: "Alice 可见需求 201", stage: null, gaps: ["STAGE_UNKNOWN"] }),
          },
        };
      }
      return {
        status: 403,
        body: {
          ok: false,
          opId: `op_open_denied_${actor}`,
          completeness: "partial",
          gaps: ["NOT_VISIBLE"],
          untrusted: true,
          error: { code: "NOT_VISIBLE", message: "object does not exist or is not visible" },
        },
      };
    }

    return { status: 404, body: { ok: false, opId: "op_404", error: { code: "NOT_FOUND", message: "not found" } } };
  });
  t.after(() => mock.close());

  const wb = await startServer(createWorkbenchServer());
  t.after(() => wb.close());
  const htmlText = await (await fetch(`${wb.url}/`)).text();
  const csrfToken = htmlText.match(/<meta name="ozt-csrf" content="([^"]+)"/)?.[1];

  let currentHash = `#ref=${MOCK_REF_ALICE}`;
  let clearHashCalls = 0;
  const controller = createWorkbenchController({
    postWorkbench: createWorkbenchTransport(wb.url, csrfToken),
    locationApi: {
      getHash: () => currentHash,
      clearHash: () => {
        clearHashCalls += 1;
        currentHash = "";
      },
    },
    initialBaseUrl: mock.url,
  });

  // 1) 未授权进入 #ref=<opaque-ref>：立刻清除 hash，仅留内存，不提前调 open_link
  await controller.init();
  assert.equal(clearHashCalls, 1);
  assert.equal(currentHash, "");
  let st = controller.getState();
  assert.equal(st.pendingLink.status, "awaiting_auth");
  assert.equal(st.pendingLink.hasPendingRef, true);
  assert.equal(JSON.stringify(st).includes(MOCK_REF_ALICE), false, "raw ref must not leak into state snapshot");
  assert.equal(st.openLink.status, "idle");

  // 2) 非法 #ref=https://evil.example/...：立即清除 hash，标记 invalid，不发请求
  currentHash = "#ref=https://evil.example/steal?x=1";
  await controller.captureHashRef();
  assert.equal(clearHashCalls, 2);
  assert.equal(currentHash, "");
  assert.equal(controller.getState().pendingLink.status, "invalid");
  assert.equal(extractRefFromHash("#ref=https://evil.example/x").valid, false);
  assert.equal(isValidOpaqueRef(MOCK_REF_ALICE), true);

  // 3) 重新捕获有效 #ref，先用 Bob 凭据授权 -> 自动调用 open_link 返回 403 NOT_VISIBLE
  currentHash = `#ref=${MOCK_REF_ALICE}`;
  await controller.captureHashRef();
  assert.equal(controller.getState().pendingLink.status, "awaiting_auth");

  await controller.saveToken("tok_mock_bob");
  st = controller.getState();
  assert.equal(st.auth.account, "bob");
  assert.equal(st.openLink.status, "error");
  assert.equal(st.openLink.httpStatus, 403);
  assert.equal(st.openLink.error?.code, "NOT_VISIBLE");
  assert.equal(st.openLink.error?.opId, "op_open_denied_bob");
  assert.equal(st.pendingLink.hasPendingRef, false);

  // 4) 清空凭据、再次通过 hash 捕获，切换 Alice 凭据授权 -> 自动打开详情 (id: 201)
  controller.clearToken();
  currentHash = `#ref=${MOCK_REF_ALICE}`;
  await controller.captureHashRef();
  await controller.saveToken("tok_mock_alice");
  st = controller.getState();
  assert.equal(st.auth.account, "alice");
  assert.equal(st.openLink.status, "ready");
  assert.equal(st.openLink.detail?.id, 201);
  assert.equal(st.openLink.detail?.stage, null);
  assert.ok(st.openLink.gaps.includes("STAGE_UNKNOWN"));

  // 5) 正常分批查询 query_stories：第 1 批无 pageStamp，第 2 批原样带 pageStamp
  await controller.checkConnection();
  assert.equal(controller.getState().connection.readTools.some((x) => x.name === "query_stories"), true);
  assert.equal(controller.getState().connection.blockedWriteTools.some((x) => x.name === "preview_operation"), true);

  await controller.loadProducts();
  assert.equal(controller.getState().products.items.length, 2);

  await controller.queryStoriesFirstPage({ productId: 1, limit: 1 });
  st = controller.getState();
  assert.equal(st.stories.status, "ready");
  assert.equal(st.stories.items.length, 1);
  assert.equal(st.stories.hasMore, true);
  assert.equal(st.stories.pageStamp, STAMP_V1);
  assert.equal(st.stories.items[0].stage, null);
  assert.equal(st.stories.items[0].assignedTo, null);

  await controller.loadNextStoriesBatch();
  st = controller.getState();
  assert.equal(st.stories.status, "ready");
  assert.deepEqual(st.stories.items.map((r) => r.id), [301, 302]);
  assert.equal(st.stories.hasMore, false);

  // 6) RESULT_CHANGED (409) 与静默 pageStamp 变化：必须丢弃旧数据并标记 stale，绝不冒充 empty
  for (const mode of ["changed_409", "stamp_drift"]) {
    snapshotMode = mode;
    await controller.queryStoriesFirstPage({ productId: 1, limit: 1 });
    assert.equal(controller.getState().stories.items.length, 1);

    await controller.loadNextStoriesBatch();
    st = controller.getState();
    assert.equal(st.stories.status, "stale");
    assert.equal(st.stories.requeryRequired, true);
    assert.equal(st.stories.items.length, 0);
    assert.equal(st.stories.hasMore, false);
    assert.equal(st.stories.error?.code, "RESULT_CHANGED");
  }
  snapshotMode = "normal";

  // 重新查询第 1 批正常恢复
  await controller.queryStoriesFirstPage({ productId: 1, limit: 1 });
  assert.equal(controller.getState().stories.status, "ready");
  assert.equal(controller.getState().stories.requeryRequired, false);

  // 7) 真实错误态 vs 真实空态区分
  await controller.queryStoriesFirstPage({ productId: 99, limit: 20 });
  st = controller.getState();
  assert.equal(st.stories.status, "error");
  assert.equal(st.stories.error?.code, "FORBIDDEN");
  assert.equal(st.stories.error?.opId, "op_forbidden_p99");

  await controller.queryStoriesFirstPage({ productId: 2, limit: 20 });
  st = controller.getState();
  assert.equal(st.stories.status, "empty");
  assert.equal(st.stories.items.length, 0);

  // 8) 企微 list_notifications 正常返回（真实 notice 契约）
  await controller.loadNotificationsFirstPage({ limit: 20 });
  st = controller.getState();
  assert.equal(st.notifications.status, "ready");
  assert.equal(st.notifications.items[0].kind, "story");
  assert.equal(st.notifications.items[0].objectId, 201);
  assert.equal(st.notifications.items[0].receipt?.status, "mock_accepted");
});

test("工作台并发保护：快速点击切换产品/引用、重复点下一批、以及切换/清空凭据时严防旧返回覆盖", async (t) => {
  const gates = {
    p1: createDeferred(),
    p2: createDeferred(),
    batch2: createDeferred(),
    refA: createDeferred(),
    refB: createDeferred(),
    aliceInFlight: createDeferred(),
  };
  let batch2Calls = 0;

  t.after(() => {
    for (const g of Object.values(gates)) {
      g.resolve();
    }
  });

  const mock = await startMockOztServer(async ({ pathname, headers, body }) => {
    const auth = headers.authorization ?? "";
    const actor = auth === "Bearer tok_mock_alice" ? "alice" : "bob";

    if (pathname === "/v1/whoami") {
      return {
        status: 200,
        body: { ok: true, opId: `op_w_${actor}`, completeness: "complete", gaps: [], untrusted: true, data: { account: actor, expiresAt: 1893456000, mode: "user_token" } },
      };
    }

    if (pathname === "/v1/query_stories") {
      if (actor === "alice" && body.productId === 77) {
        await gates.aliceInFlight.promise;
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_alice_late",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { items: [makeStoryRow(777, { openedBy: "alice" })], page: 1, limit: 10, total: 1, hasMore: false, pageStamp: STAMP_V1 },
          },
        };
      }
      if (body.productId === 10) {
        await gates.p1.promise;
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_slow_p10",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { items: [makeStoryRow(1001, { productId: 10 })], page: 1, limit: 10, total: 1, hasMore: false, pageStamp: STAMP_V1 },
          },
        };
      }
      if (body.productId === 20) {
        await gates.p2.promise;
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_fast_p20",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { items: [makeStoryRow(2001, { productId: 20 })], page: 1, limit: 10, total: 2, hasMore: true, pageStamp: STAMP_V2 },
          },
        };
      }
      if (body.productId === 30) {
        if (body.page === 1) {
          return {
            status: 200,
            body: {
              ok: true,
              opId: "op_p30_1",
              completeness: "complete",
              gaps: [],
              untrusted: true,
              data: { items: [makeStoryRow(3001, { productId: 30 })], page: 1, limit: 1, total: 2, hasMore: true, pageStamp: STAMP_V1 },
            },
          };
        }
        batch2Calls += 1;
        await gates.batch2.promise;
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_p30_2",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { items: [makeStoryRow(3002, { productId: 30 })], page: 2, limit: 1, total: 2, hasMore: false, pageStamp: STAMP_V1 },
          },
        };
      }
    }

    if (pathname === "/v1/open_link") {
      if (body.ref === MOCK_REF_ALICE) {
        await gates.refA.promise;
        return { status: 200, body: { ok: true, opId: "op_ref_a", completeness: "complete", gaps: [], untrusted: true, data: makeStoryRow(111) } };
      }
      if (body.ref === MOCK_REF_OTHER) {
        await gates.refB.promise;
        return { status: 200, body: { ok: true, opId: "op_ref_b", completeness: "complete", gaps: [], untrusted: true, data: makeStoryRow(222) } };
      }
    }

    return { status: 404, body: { ok: false, opId: "op_404", error: { code: "NOT_FOUND", message: "not found" } } };
  });
  t.after(() => mock.close());

  const wb = await startServer(createWorkbenchServer());
  t.after(() => wb.close());
  const htmlText = await (await fetch(`${wb.url}/`)).text();
  const csrfToken = htmlText.match(/<meta name="ozt-csrf" content="([^"]+)"/)?.[1];

  const controller = createWorkbenchController({
    postWorkbench: createWorkbenchTransport(wb.url, csrfToken),
    initialBaseUrl: mock.url,
  });
  await controller.saveToken("tok_mock_alice");

  // 1) 快速点击切换产品：先查 product 10（慢），再立刻查 product 20（快）
  const req1 = controller.queryStoriesFirstPage({ productId: 10, limit: 10 });
  const req2 = controller.queryStoriesFirstPage({ productId: 20, limit: 10 });
  gates.p2.resolve();
  await req2;
  assert.equal(controller.getState().stories.productId, 20);
  assert.deepEqual(controller.getState().stories.items.map((x) => x.id), [2001]);

  gates.p1.resolve();
  await req1;
  assert.equal(controller.getState().stories.productId, 20);
  assert.deepEqual(controller.getState().stories.items.map((x) => x.id), [2001]);

  // 2) 快速双击“加载下一批”：并发中第二次直接忽略，服务端只收到 1 次第 2 页请求
  await controller.queryStoriesFirstPage({ productId: 30, limit: 1 });
  const b1 = controller.loadNextStoriesBatch();
  const b2 = await controller.loadNextStoriesBatch();
  assert.equal(b2.ignored, true);
  assert.equal(b2.reason, "IN_FLIGHT");
  gates.batch2.resolve();
  await b1;
  assert.equal(batch2Calls, 1);
  assert.deepEqual(controller.getState().stories.items.map((x) => x.id), [3001, 3002]);

  // 3) 快速连续点击两个通知 open_link：先点 refA（慢），再点 refB（快）
  const o1 = controller.openLinkByRef(MOCK_REF_ALICE, { source: "notification" });
  const o2 = controller.openLinkByRef(MOCK_REF_OTHER, { source: "notification" });
  gates.refB.resolve();
  await o2;
  assert.equal(controller.getState().openLink.detail?.id, 222);

  gates.refA.resolve();
  await o1;
  assert.equal(controller.getState().openLink.detail?.id, 222);

  // 4) 请求飞行中切换凭据：旧 Alice 请求返回后绝不污染 Bob 视图
  const aliceFlight = controller.queryStoriesFirstPage({ productId: 77, limit: 10 });
  await controller.saveToken("tok_mock_bob");
  assert.equal(controller.getState().auth.account, "bob");
  assert.equal(controller.getState().stories.items.length, 0);

  gates.aliceInFlight.resolve();
  await aliceFlight;
  assert.equal(controller.getState().auth.account, "bob");
  assert.equal(controller.getState().stories.items.length, 0);

  // 5) 清空凭据后状态立即归零
  controller.clearToken();
  assert.equal(controller.getState().auth.hasToken, false);
  assert.equal(controller.getState().stories.items.length, 0);
  assert.equal(controller.getState().openLink.detail, null);
});

test("员工工作台只转发到本人登录的服务，浏览器不能替换或获取令牌，也不触发台账对账", async (t) => {
  const session = { url: "https://read.example.test", token: "fixed-synthetic-session" };
  const requests = [];
  const wb = await startServer(createWorkbenchServer({
    session,
    fetchImpl: async (url, init) => {
      if (url.endsWith("/v1/openapi.json")) {
        const read = { post: { "x-ozt-access": "read" } };
        return Response.json({ paths: {
          "/v1/whoami": read, "/v1/get_operation": read, "/v1/unknown": read,
          "/v1/preview_operation": { post: { "x-ozt-access": "write" } },
        } });
      }
      requests.push([url, init.headers.Authorization]);
      return Response.json({ ok: true });
    },
  }));
  t.after(() => wb.close());
  const page = await (await fetch(wb.url)).text();
  assert.ok(page.includes('readonly data-bound="true" value="' + session.url + '"'));
  assert.ok(!page.includes(session.token));
  const csrf = page.match(/<meta name="ozt-csrf" content="([^"]+)"/)[1];
  async function invoke(name, baseUrl = session.url) {
    const response = await fetch(wb.url + "/workbench/invoke", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-Csrf": csrf,
        "X-Ozt-Token": "other-synthetic-session",
      },
      body: JSON.stringify({ name, baseUrl, input: {} }),
    });
    assert.ok(!(await response.text()).includes(session.token));
    return response.status;
  }
  const spec = await fetch(wb.url + "/workbench/openapi", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Workbench-Csrf": csrf },
    body: JSON.stringify({ baseUrl: session.url }),
  });
  assert.deepEqual(Object.keys((await spec.json()).paths), ["/v1/whoami"]);
  assert.equal(await invoke("whoami", "https://elsewhere.example.test"), 400);
  assert.equal(await invoke("get_operation"), 403);
  assert.equal(await invoke("confirm_operation"), 403);
  assert.equal(await invoke("whoami"), 200);
  assert.deepEqual(requests, [[session.url + "/v1/whoami", "Bearer " + session.token]]);
});
