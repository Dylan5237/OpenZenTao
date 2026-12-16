import { test } from "node:test";
import { listenLoopback } from "../../dist/adapters/http.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer as createRawHttpServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CORE_ROOT, startServer } from "./_helper.mjs";

const SKILL_SCRIPT_PATH = path.join(CORE_ROOT, "developer", "skills", "my-open-stories", "query-my-open-stories.mjs");
const WORKBENCH_SERVER_PATH = path.join(CORE_ROOT, "developer", "workbench", "server.mjs");
const WORKBENCH_CONTROLLER_PATH = path.join(CORE_ROOT, "developer", "workbench", "controller.mjs");

const { fetchAllMyOpenStories, summarizeLeafProgress: skillSummarizeLeafProgress } = await import(
  pathToFileURL(SKILL_SCRIPT_PATH).href
);
const { createWorkbenchServer, READ_ONLY_TOOLS } = await import(pathToFileURL(WORKBENCH_SERVER_PATH).href);
const {
  createWorkbenchController,
  formatNotificationMeta,
  summarizeLeafProgress: wbSummarizeLeafProgress,
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENT_LABELS,
} = await import(pathToFileURL(WORKBENCH_CONTROLLER_PATH).href);

const STAMP_1 = "1".repeat(64);
const STAMP_2 = "2".repeat(64);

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
              opId: "op_mock_err",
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

function makeStoryBase(id, overrides = {}) {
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
    reviewResult: "unverified",
    ...overrides,
  };
}

test("Skill 与工作台同口径处理有效叶子进度（完成/进行中/无任务/部分可见/不可用/异常/旧缺字段）", () => {
  for (const summarize of [skillSummarizeLeafProgress, wbSummarizeLeafProgress]) {
    const done = summarize({ leafTaskCount: 4, doneLeafTaskCount: 4, openLeafTaskCount: 0, gaps: [] });
    assert.equal(done.state, "leaf_done");
    assert.equal(done.partial, false);
    assert.equal(done.canClaimLeafComplete, true);

    const active = summarize({ leafTaskCount: 3, doneLeafTaskCount: 1, openLeafTaskCount: 2, gaps: [] });
    assert.equal(active.state, "in_progress");
    assert.equal(active.canClaimLeafComplete, false);

    const zero = summarize({ leafTaskCount: 0, doneLeafTaskCount: 0, openLeafTaskCount: 0, gaps: [] });
    assert.equal(zero.state, "no_tasks");
    assert.equal(zero.canClaimLeafComplete, false);
    assert.match(zero.label, /不可判完成/);

    const partialZeroOpen = summarize({
      leafTaskCount: 2,
      doneLeafTaskCount: 2,
      openLeafTaskCount: 0,
      gaps: ["TASK_PROGRESS_PARTIAL"],
    });
    assert.equal(partialZeroOpen.state, "partial");
    assert.equal(partialZeroOpen.partial, true);
    assert.equal(partialZeroOpen.canClaimLeafComplete, false);

    const closeUnknown = summarize({
      leafTaskCount: 2,
      doneLeafTaskCount: 2,
      openLeafTaskCount: 0,
      gaps: ["TASK_CLOSE_REASON_UNKNOWN"],
    });
    assert.equal(closeUnknown.state, "partial");
    assert.equal(closeUnknown.canClaimLeafComplete, false);

    const statusUnknown = summarize({
      leafTaskCount: 1,
      doneLeafTaskCount: 1,
      openLeafTaskCount: 0,
      gaps: ["TASK_STATUS_UNKNOWN"],
    });
    assert.equal(statusUnknown.state, "partial");
    assert.equal(statusUnknown.canClaimLeafComplete, false);

    const unavailable = summarize({
      leafTaskCount: null,
      doneLeafTaskCount: null,
      openLeafTaskCount: null,
      gaps: ["TASK_PROGRESS_UNAVAILABLE"],
    });
    assert.equal(unavailable.state, "unavailable");
    assert.equal(unavailable.partial, true);
    assert.equal(unavailable.hasExplicitInvalidOrNull, true);
    assert.equal(unavailable.canClaimLeafComplete, false);

    const mismatch = summarize({
      leafTaskCount: 5,
      doneLeafTaskCount: 2,
      openLeafTaskCount: 1,
      gaps: [],
    });
    assert.equal(mismatch.state, "unavailable");
    assert.equal(mismatch.hasExplicitInvalidOrNull, true);
    assert.equal(mismatch.canClaimLeafComplete, false);

    const legacy = summarize({ id: 99, gaps: [] });
    assert.equal(legacy.leafTaskCount, null);
    assert.equal(legacy.doneLeafTaskCount, null);
    assert.equal(legacy.openLeafTaskCount, null);
    assert.equal(legacy.legacyMissing, true);
    assert.equal(legacy.partial, true);
    assert.equal(legacy.canClaimLeafComplete, false);
    assert.match(legacy.label, /旧接口未返回进度/);
  }
});

test("Skill：查询本人未关闭需求汇总叶子进度、兼容旧缺字段，并在 RESULT_CHANGED 与 AUTH_CHANGED 时丢弃旧数据", async (t) => {
  let attempt = 0;
  const mock = await startMockOztServer(async ({ pathname, headers, body }) => {
    assert.equal(pathname, "/v1/query_stories");
    assert.equal(headers.authorization, "Bearer tok_round2_alice");

    if (body.productId === 1) {
      if (body.page === 1 && attempt === 0) {
        attempt = 1;
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_old_p1",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: {
              items: [makeStoryBase(1, { leafTaskCount: 5, doneLeafTaskCount: 5, openLeafTaskCount: 0 })],
              page: 1,
              limit: 2,
              total: 3,
              hasMore: true,
              pageStamp: STAMP_1,
            },
          },
        };
      }
      if (body.page === 2 && attempt === 1) {
        assert.equal(body.pageStamp, STAMP_1);
        attempt = 2;
        return {
          status: 409,
          body: {
            ok: false,
            opId: "op_changed",
            completeness: "partial",
            gaps: ["RESULT_CHANGED"],
            untrusted: true,
            error: { code: "RESULT_CHANGED", message: "changed before page 2" },
          },
        };
      }
      if (body.page === 1) {
        assert.equal(body.pageStamp, undefined);
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_new_p1",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: {
              items: [
                makeStoryBase(11, { leafTaskCount: 4, doneLeafTaskCount: 4, openLeafTaskCount: 0 }),
                makeStoryBase(12, { leafTaskCount: 3, doneLeafTaskCount: 1, openLeafTaskCount: 2 }),
              ],
              page: 1,
              limit: 2,
              total: 6,
              hasMore: true,
              pageStamp: STAMP_2,
            },
          },
        };
      }
      if (body.page === 2) {
        assert.equal(body.pageStamp, STAMP_2);
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_new_p2",
            completeness: "partial",
            gaps: ["TASK_PROGRESS_PARTIAL"],
            untrusted: true,
            data: {
              items: [
                makeStoryBase(13, { leafTaskCount: 0, doneLeafTaskCount: 0, openLeafTaskCount: 0 }),
                makeStoryBase(14, {
                  leafTaskCount: 2,
                  doneLeafTaskCount: 2,
                  openLeafTaskCount: 0,
                  gaps: ["TASK_PROGRESS_PARTIAL"],
                }),
              ],
              page: 2,
              limit: 2,
              total: 6,
              hasMore: true,
              pageStamp: STAMP_2,
            },
          },
        };
      }
      assert.equal(body.page, 3);
      assert.equal(body.pageStamp, STAMP_2);
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_new_p3",
          completeness: "partial",
          gaps: ["TASK_PROGRESS_UNAVAILABLE"],
          untrusted: true,
          data: {
            items: [
              makeStoryBase(15, {
                leafTaskCount: null,
                doneLeafTaskCount: null,
                openLeafTaskCount: null,
                gaps: ["TASK_PROGRESS_UNAVAILABLE"],
              }),
              makeStoryBase(16), // 兼容旧服务端缺三字段，不被同页 id=15 的顶层聚合缺口误染
            ],
            page: 3,
            limit: 2,
            total: 6,
            hasMore: false,
            pageStamp: STAMP_2,
          },
        },
      };
    }

    if (body.productId === 2) {
      if (body.page === 1) {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_p2_1",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: {
              items: [makeStoryBase(21, { productId: 2, leafTaskCount: 1, doneLeafTaskCount: 1, openLeafTaskCount: 0 })],
              page: 1,
              limit: 1,
              total: 2,
              hasMore: true,
              pageStamp: STAMP_1,
            },
          },
        };
      }
      return {
        status: 401,
        body: {
          ok: false,
          opId: "op_p2_auth_changed",
          completeness: "partial",
          gaps: ["AUTH_CHANGED"],
          untrusted: true,
          error: { code: "AUTH_CHANGED", message: "token session rotated" },
        },
      };
    }

    return { status: 404, body: { ok: false, opId: "op_404", error: { code: "NOT_FOUND", message: "missing" } } };
  });
  t.after(() => mock.close());

  const res = await fetchAllMyOpenStories({
    url: mock.url,
    token: "tok_round2_alice",
    productId: 1,
    limit: 2,
  });
  assert.equal(res.ok, true);
  assert.equal(res.restarted, true);
  assert.deepEqual(res.items.map((x) => x.id), [11, 12, 13, 14, 15, 16]);
  assert.equal(res.completeness, "partial");
  assert.equal(res.items.find((x) => x.id === 11).leafProgress.canClaimLeafComplete, true);
  assert.equal(res.items.find((x) => x.id === 13).leafProgress.state, "no_tasks");
  assert.equal(res.items.find((x) => x.id === 13).leafProgress.canClaimLeafComplete, false);
  assert.equal(res.items.find((x) => x.id === 14).leafProgress.state, "partial");
  assert.equal(res.items.find((x) => x.id === 14).leafProgress.canClaimLeafComplete, false);
  assert.equal(res.items.find((x) => x.id === 15).leafTaskCount, null);
  assert.equal(res.items.find((x) => x.id === 15).leafProgress.legacyMissing, false);
  assert.equal(res.items.find((x) => x.id === 16).leafProgress.legacyMissing, true);
  assert.deepEqual(res.progressSummary, {
    leafDoneStories: 1,
    inProgressStories: 1,
    noTasksStories: 1,
    partialStories: 1,
    unavailableStories: 2,
    legacyMissingStories: 1,
  });

  // CLI 子进程直跑验证
  const cli = await runScriptProcess(SKILL_SCRIPT_PATH, ["1", "2"], {
    OZT_URL: mock.url,
    OZT_TOKEN: "tok_round2_alice",
  });
  assert.equal(cli.code, 0);
  const parsedCli = JSON.parse(cli.stdout);
  assert.equal(parsedCli.progressSummary.leafDoneStories, 1);
  assert.equal(parsedCli.items.length, 6);

  // AUTH_CHANGED 时必须丢弃已读第 1 页并标记 requeryRequired=true
  const authRes = await fetchAllMyOpenStories({
    url: mock.url,
    token: "tok_round2_alice",
    productId: 2,
    limit: 1,
  });
  assert.equal(authRes.ok, false);
  assert.equal(authRes.error?.code, "AUTH_CHANGED");
  assert.equal(authRes.requeryRequired, true);
  assert.equal(authRes.pagesFetched, 0);
  assert.equal(authRes.items, undefined);
});

test("工作台支持十种通知事件、task_digest 与 manager_rescheduled 结构化字段（零正文解析）、AUTH_CHANGED 防串号与叶子进度", async (t) => {
  const resultTs = readFileSync(path.join(CORE_ROOT, "src", "core", "result.ts"), "utf8");
  const match = resultTs.match(/export const eventKinds = \[([^\]]+)\]/s);
  assert.ok(match);
  const expectedEvents = [...match[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.equal(expectedEvents.length, 10);
  assert.deepEqual([...NOTIFICATION_EVENTS], expectedEvents);
  for (const ev of expectedEvents) {
    assert.ok(NOTIFICATION_EVENT_LABELS[ev], `missing label for ${ev}`);
  }

  const REF_DIGEST = "ref_digest_alice_0000000000000001";
  const REF_BAD_DIGEST = "ref_digest_bad_00000000000000002";
  const REF_MANAGER_TASK = "ref_task_mgr_301_0000000000000003";
  let storyQueryMode = "normal";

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
            "/v1/whoami": { post: { "x-ozt-access": "read" } },
            "/v1/query_stories": { post: { "x-ozt-access": "read" } },
            "/v1/list_notifications": { post: { "x-ozt-access": "read" } },
            "/v1/open_link": { post: { "x-ozt-access": "read" } },
          },
        },
      };
    }

    const actor =
      headers.authorization === "Bearer tok_alice"
        ? "alice"
        : headers.authorization === "Bearer tok_bob"
          ? "bob"
          : null;
    if (!actor) {
      return { status: 401, body: { ok: false, opId: "op_401", error: { code: "UNAUTHORIZED", message: "denied" } } };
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

    if (pathname === "/v1/query_stories") {
      if (storyQueryMode === "auth_changed_p2" && body.page === 2) {
        return {
          status: 401,
          body: {
            ok: false,
            opId: "op_auth_changed",
            completeness: "partial",
            gaps: ["AUTH_CHANGED"],
            untrusted: true,
            error: { code: "AUTH_CHANGED", message: "session invalidated mid-pagination" },
          },
        };
      }
      if (body.page === 1) {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_wb_p1",
            completeness: "partial",
            gaps: [],
            untrusted: true,
            data: {
              items: [
                makeStoryBase(101, { leafTaskCount: 3, doneLeafTaskCount: 3, openLeafTaskCount: 0 }),
                makeStoryBase(102, {
                  leafTaskCount: null,
                  doneLeafTaskCount: null,
                  openLeafTaskCount: null,
                  gaps: ["TASK_PROGRESS_UNAVAILABLE"],
                }),
              ],
              page: 1,
              limit: body.limit,
              total: 3,
              hasMore: true,
              pageStamp: STAMP_1,
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_wb_p2",
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: {
            items: [makeStoryBase(103)],
            page: 2,
            limit: body.limit,
            total: 3,
            hasMore: false,
            pageStamp: STAMP_1,
          },
        },
      };
    }

    if (pathname === "/v1/list_notifications") {
      const items = expectedEvents.map((event, idx) => {
        if (event === "task_digest") {
          return {
            ref: REF_DIGEST,
            kind: "digest",
            objectId: null,
            productId: null,
            event: "task_digest",
            deadline: null,
            status: "accepted",
            title: "每日任务摘要",
            body: "逾期99 今日99 即将到期99（正文伪造数字，绝不应解析）",
            createdAt: 1700000000 + idx,
            expiresAt: 1893456000,
            linkExpiresAt: 1893456000,
            receipt: { status: "accepted", code: null, receiptId: "sim-card-01", at: 1700000001 },
          };
        }
        if (event === "manager_rescheduled") {
          return {
            ref: REF_MANAGER_TASK,
            kind: "task",
            objectId: 301,
            productId: 1,
            event: "manager_rescheduled",
            deadline: "2026-12-18",
            previousDeadline: "2026-12-22",
            direction: "earlier",
            reason: "提前至版本封板前联调",
            actionId: 8801,
            status: "accepted",
            title: "管理排期调整 #301",
            body: "正文伪造：原截止 2099-01-01 延后至 2099-02-02 原因 伪造原因",
            createdAt: 1700000000 + idx,
            expiresAt: 1893456000,
            linkExpiresAt: 1893456000,
            receipt: { status: "accepted", code: null, receiptId: "sim-card-02", at: 1700000002 },
          };
        }
        return {
          ref: `ref_ev_${event}_00000000000000000${idx}`,
          kind: event.startsWith("bug_") ? "bug" : event === "design_handoff" ? "story" : "task",
          objectId: 400 + idx,
          productId: 1,
          event,
          deadline: event === "design_handoff" || event === "bug_release_check" || event === "bug_accepted" ? null : "2026-12-20",
          status: "accepted",
          title: `事件 ${event}`,
          body: "untrusted body",
          createdAt: 1700000000 + idx,
          expiresAt: 1893456000,
          linkExpiresAt: 1893456000,
          receipt: { status: "accepted", code: null, receiptId: `sim-card-${idx}`, at: 1700000010 },
        };
      });
      return {
        status: 200,
        body: {
          ok: true,
          opId: "op_notifs_all10",
          completeness: "complete",
          gaps: [],
          untrusted: true,
          data: { items, page: 1, limit: 20, total: items.length, hasMore: false },
        },
      };
    }

    if (pathname === "/v1/open_link") {
      if (body.ref === REF_DIGEST) {
        if (actor !== "alice") {
          return {
            status: 403,
            body: {
              ok: false,
              opId: "op_digest_denied_bob",
              completeness: "partial",
              gaps: ["NOT_VISIBLE"],
              untrusted: true,
              error: { code: "NOT_VISIBLE", message: "not visible" },
            },
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_open_digest_alice",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { kind: "digest", day: "2026-12-16", overdue: 2, today: 3, soon: 4 },
          },
        };
      }
      if (body.ref === REF_BAD_DIGEST) {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_bad_digest",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: { kind: "digest", day: "2026-12-16", overdue: "2", today: -1, soon: 0 },
          },
        };
      }
      if (body.ref === REF_MANAGER_TASK && actor === "alice") {
        return {
          status: 200,
          body: {
            ok: true,
            opId: "op_open_task_301",
            completeness: "complete",
            gaps: [],
            untrusted: true,
            data: {
              kind: "task",
              id: 301,
              productId: 1,
              title: "管理调期任务 #301",
              status: "doing",
              gaps: [],
              openedBy: "alice",
              assignedTo: "alice",
              storyId: 101,
              executionId: 10,
              parentId: null,
              type: "devel",
              deadline: "2026-12-18",
              estimate: 4,
              closedReason: null,
              responsibleAccounts: ["alice"],
            },
          },
        };
      }
      return {
        status: 403,
        body: {
          ok: false,
          opId: "op_denied",
          completeness: "partial",
          gaps: ["NOT_VISIBLE"],
          untrusted: true,
          error: { code: "NOT_VISIBLE", message: "not visible" },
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

  let currentHash = `#ref=${REF_DIGEST}`;
  const controller = createWorkbenchController({
    postWorkbench: createWorkbenchTransport(wb.url, csrfToken),
    locationApi: {
      getHash: () => currentHash,
      clearHash: () => {
        currentHash = "";
      },
    },
    initialBaseUrl: mock.url,
  });

  // 未授权捕获 digest #ref=，立即清除 hash
  await controller.init();
  assert.equal(currentHash, "");
  assert.equal(controller.getState().pendingLink.status, "awaiting_auth");

  // Bob 凭据授权打开 Alice 的 digest #ref= -> 403 NOT_VISIBLE
  await controller.saveToken("tok_bob");
  assert.equal(controller.getState().openLink.status, "error");
  assert.equal(controller.getState().openLink.httpStatus, 403);
  assert.equal(controller.getState().openLink.error?.code, "NOT_VISIBLE");

  // 清空凭据后再捕获 digest #ref=，切换 Alice 凭据授权 -> 返回 { kind:'digest', day, overdue, today, soon }
  controller.clearToken();
  currentHash = `#ref=${REF_DIGEST}`;
  await controller.captureHashRef();
  await controller.saveToken("tok_alice");
  let st = controller.getState();
  assert.equal(st.openLink.status, "ready");
  assert.deepEqual(st.openLink.detail, {
    kind: "digest",
    day: "2026-12-16",
    overdue: 2,
    today: 3,
    soon: 4,
  });

  // 畸形 digest open_link 返回必须报错 INVALID_RESPONSE
  const badDigest = await controller.openLinkByRef(REF_BAD_DIGEST, { source: "manual" });
  assert.equal(badDigest.ok, false);
  assert.equal(badDigest.error?.code, "INVALID_RESPONSE");

  // 拉取 10 类通知：验证 task_digest 与 manager_rescheduled 结构化字段及零正文解析
  await controller.loadNotificationsFirstPage({ limit: 20 });
  st = controller.getState();
  assert.equal(st.notifications.items.length, 10);
  const digestRow = st.notifications.items.find((x) => x.event === "task_digest");
  assert.equal(digestRow.kind, "digest");
  assert.equal(digestRow.objectId, null);
  assert.equal(digestRow.productId, null);
  assert.equal(digestRow.eventKnown, true);

  const mgrRow = st.notifications.items.find((x) => x.event === "manager_rescheduled");
  assert.equal(mgrRow.previousDeadline, "2026-12-22");
  assert.equal(mgrRow.deadline, "2026-12-18");
  assert.equal(mgrRow.direction, "earlier");
  assert.equal(mgrRow.reason, "提前至版本封板前联调");
  assert.equal(mgrRow.actionId, 8801);
  const mgrMeta = formatNotificationMeta(mgrRow);
  assert.ok(mgrMeta.includes("2026-12-22"));
  assert.ok(mgrMeta.includes("2026-12-18"));
  assert.ok(mgrMeta.includes("earlier"));
  assert.ok(mgrMeta.includes("提前至版本封板前联调"));
  assert.ok(mgrMeta.includes("#8801"));
  assert.equal(mgrMeta.includes("2099-01-01"), false);
  assert.equal(mgrMeta.includes("伪造原因"), false);

  // 缺结构化字段的 manager_rescheduled 绝不回退解析正文，且支持 direction=later 及非法 direction 归一化
  const laterMeta = formatNotificationMeta({
    event: "manager_rescheduled",
    previousDeadline: "2026-12-18",
    deadline: "2026-12-25",
    direction: "later",
    reason: "依赖外部接口顺延",
    actionId: 8802,
  });
  assert.ok(laterMeta.includes("延后(later)"));
  assert.ok(laterMeta.includes("依赖外部接口顺延"));
  assert.ok(laterMeta.includes("#8802"));

  const missingFieldsMeta = formatNotificationMeta({
    event: "manager_rescheduled",
    body: "原截止 2099-01-01 新截止 2099-02-02",
    previousDeadline: null,
    deadline: null,
    direction: "sideways",
    reason: null,
    actionId: null,
  });
  assert.equal(missingFieldsMeta.includes("2099-01-01"), false);
  assert.equal(missingFieldsMeta.includes("sideways"), false);
  assert.match(missingFieldsMeta, /待核实/);

  // 非 digest 通知仍返回对象 detail
  await controller.openLinkByRef(REF_MANAGER_TASK, { source: "notification" });
  assert.equal(controller.getState().openLink.detail?.kind, "task");
  assert.equal(controller.getState().openLink.detail?.id, 301);
  assert.equal(controller.getState().openLink.detail?.deadline, "2026-12-18");

  // 工作台需求查询叶子进度 + AUTH_CHANGED 翻页废弃旧数据 + 切号清空防串号
  await controller.queryStoriesFirstPage({ productId: 1, limit: 2 });
  st = controller.getState();
  assert.equal(st.stories.status, "ready");
  assert.equal(st.stories.completeness, "partial");
  assert.equal(st.stories.items[0].leafProgress.canClaimLeafComplete, true);
  assert.equal(st.stories.items[1].leafProgress.state, "unavailable");

  storyQueryMode = "auth_changed_p2";
  await controller.loadNextStoriesBatch();
  st = controller.getState();
  assert.equal(st.stories.status, "error");
  assert.equal(st.stories.error?.code, "AUTH_CHANGED");
  assert.equal(st.stories.requeryRequired, true);
  assert.equal(st.stories.items.length, 0);
  assert.equal(st.stories.pageStamp, null);

  // 切号清空通知、详情与需求
  await controller.saveToken("tok_bob");
  st = controller.getState();
  assert.equal(st.auth.account, "bob");
  assert.equal(st.stories.items.length, 0);
  assert.equal(st.notifications.items.length, 0);
  assert.equal(st.openLink.detail, null);
});

test("第二轮接入层静态安全、只读边界与文档契约回归校验", () => {
  assert.equal(READ_ONLY_TOOLS.has("preview_operation"), false);
  assert.equal(READ_ONLY_TOOLS.has("confirm_operation"), false);

  const workbenchJs = [
    readFileSync(path.join(CORE_ROOT, "developer", "workbench", "app.js"), "utf8"),
    readFileSync(path.join(CORE_ROOT, "developer", "workbench", "controller.mjs"), "utf8"),
  ];
  for (const src of workbenchJs) {
    assert.equal(/localStorage|sessionStorage|document\.cookie|innerHTML/.test(src), false);
    assert.equal(/broadcast|mass_send|send_all|群发/i.test(src), false);
  }

  const docPaths = [
    path.join(CORE_ROOT, "docs", "ACCESS.md"),
    path.join(CORE_ROOT, "developer", "AI_QUICKSTART.md"),
    path.join(CORE_ROOT, "developer", "skills", "openzentao-developer", "SKILL.md"),
    path.join(CORE_ROOT, "developer", "skills", "my-open-stories", "SKILL.md"),
    path.join(CORE_ROOT, "developer", "workbench", "README.md"),
  ];
  const allDocs = docPaths.map((p) => readFileSync(p, "utf8")).join("\n");

  for (const file of [
    ...docPaths,
    path.join(CORE_ROOT, "developer", "workbench", "index.html"),
    path.join(CORE_ROOT, "developer", "workbench", "app.js"),
    path.join(CORE_ROOT, "developer", "workbench", "controller.mjs"),
    path.join(CORE_ROOT, "developer", "workbench", "server.mjs"),
    path.join(CORE_ROOT, "developer", "skills", "my-open-stories", "query-my-open-stories.mjs"),
  ]) {
    const content = readFileSync(file, "utf8");
    assert.equal(/\b[A-Za-z]:[\\/]/.test(content), false, `unexpected Windows absolute path in ${file}`);
    assert.equal(/\/(?:Users|home)\/[A-Za-z0-9._-]+/.test(content), false, `unexpected home path in ${file}`);
    assert.equal(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content), false, `unexpected private key marker in ${file}`);
  }

  for (const term of [
    "HTTP",
    "CLI",
    "MCP",
    "leafTaskCount",
    "doneLeafTaskCount",
    "openLeafTaskCount",
    "TASK_PROGRESS_UNAVAILABLE",
    "TASK_PROGRESS_PARTIAL",
    "task.reschedule",
    "reason",
    "actionId",
    "commentStatus",
    "not_sent",
    "story.create",
    "warnings",
    "scripts/approve.mjs",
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
    "previousDeadline",
    "direction",
    "本地模拟",
    "停发",
  ]) {
    assert.ok(allDocs.includes(term), `missing round-2 contract term: ${term}`);
  }
});

test("受理、发布核对和验收不能混用，临期与今日到期区分",()=>{
  assert.match(NOTIFICATION_EVENT_LABELS.bug_accepted,/受理/);
  assert.doesNotMatch(NOTIFICATION_EVENT_LABELS.bug_accepted,/验收|发布/);
  assert.match(NOTIFICATION_EVENT_LABELS.task_due,/临期/);
  assert.match(NOTIFICATION_EVENT_LABELS.task_today,/今日/);
});

function revocationWorkbench() {
  const ref = "project-test-notification-0001";
  const routes = {
    whoami: { account: "alice" },
    query_products: { items: [{ id: 1, title: "Demo" }] },
    query_stories: { items: [{ id: 3, title: "Demo" }], hasMore: true, pageStamp: "d".repeat(64) },
    list_notifications: { items: [{ ref, kind: "task", event: "task_today", objectId: 4 }], hasMore: true },
    open_link: { kind: "task", id: 4, title: "Demo" },
  };
  const controller = createWorkbenchController({
    postWorkbench: async (_endpoint, { name }) => {
      const r = routes[name];
      return typeof r === "function" ? r() : { status: 200, json: { ok: true, data: r } };
    },
  });
  async function start() {
    await controller.saveToken("example");
    await controller.loadProducts();
    await controller.queryStoriesFirstPage({ productId: 1 });
    await controller.loadNotificationsFirstPage();
    await controller.openLinkByRef(ref);
    const state = controller.getState();
    assert.equal(state.openLink.detail.id, 4);
    assert.equal(state.notifications.items.length, 1);
    assert.equal(state.stories.items.length, 1);
  }
  return { controller, ref, routes, start };
}

test("接收用途撤销或停发时，分页丢弃旧通知和已打开详情，晚到详情不可回填，个人需求仍可见", async () => {
  for (const gap of ["RECIPIENT_UNAVAILABLE", "CHANNEL_DISABLED"]) {
    const { controller, ref, routes, start } = revocationWorkbench();
    await start();
    let unblock;
    const detail = routes.open_link;
    routes.open_link = () => new Promise(resolve => { unblock = resolve; });
    const pending = controller.openLinkByRef(ref);
    routes.list_notifications = () => ({ status: 200, json: { ok: true, gaps: [gap], data: { items: [] } } });
    await controller.loadNextNotificationsBatch();
    unblock({ status: 200, json: { ok: true, data: detail } });
    assert.equal((await pending).stale, true);
    const state = controller.getState();
    assert.equal(state.openLink.detail, null);
    assert.deepEqual(state.notifications.items, []);
    assert.deepEqual(state.notifications.gaps, [gap]);
    assert.equal(state.stories.items.length, 1);
    assert.equal(state.auth.account, "alice");
  }
});

test("接收用途拒绝时清空通知，任一请求发现本人会话变更时清空所有个人数据", async () => {
  for (const code of ["RECIPIENT_UNAUTHORIZED", "AUTH_CHANGED", "UNAUTHORIZED"]) {
    const { controller, ref, routes, start } = revocationWorkbench();
    await start();
    routes.open_link = () => ({ status: 403, json: { ok: false, error: { code } } });
    await controller.openLinkByRef(ref);
    const state = controller.getState();
    assert.equal(state.openLink.detail, null);
    assert.equal(state.openLink.error.code, code);
    assert.deepEqual(state.notifications.items, []);
    const personal = code === "RECIPIENT_UNAUTHORIZED";
    assert.equal(state.stories.items.length, Number(personal));
    assert.equal(state.products.items.length, Number(personal));
    assert.equal(state.auth.account, personal ? "alice" : null);
    assert.equal(state.stories.requeryRequired, !personal);
    if (!personal) assert.equal(state.stories.pageStamp, null);
  }
});
