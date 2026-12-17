import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_TEMPLATE = readFileSync(path.join(HERE, "index.html"), "utf8");
const APP_JS_SOURCE = readFileSync(path.join(HERE, "app.js"), "utf8");
const CONTROLLER_MJS_SOURCE = readFileSync(path.join(HERE, "controller.mjs"), "utf8");

const MAX_BODY_BYTES = 64 * 1024;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const TOOL_NAME_REGEX = /^[a-z][a-z0-9_]{0,63}$/;

export const READ_ONLY_TOOLS = new Set([
  "whoami",
  "capabilities",
  "query_products",
  "query_members",
  "query_executions",
  "query_stories",
  "query_tasks",
  "query_plans",
  "query_bugs",
  "query_releases",
  "query_builds",
  "my_work",
  "get_detail",
  "get_operation",
  "list_notifications",
  "open_link",
]);
const WRITE_TOOLS = new Set(["preview_operation", "confirm_operation"]);

function isLoopbackIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  return nums[0] === 127;
}

function isLoopbackHostname(hostname) {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "[::1]" || lower === "::1" || isLoopbackIpv4(lower);
}

export function validateUpstreamBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw new Error("baseUrl must be a string");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_REGEX.test(trimmed)) {
    throw new Error("baseUrl is empty or contains control characters");
  }
  const parsed = new URL(trimmed);
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("baseUrl must not embed credentials");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("baseUrl must not contain query parameters or hash fragments");
  }
  if (parsed.protocol === "https:") {
    if (!parsed.hostname) throw new Error("HTTPS URL requires a hostname");
  } else if (parsed.protocol === "http:") {
    if (!isLoopbackHostname(parsed.hostname)) {
      throw new Error("Plain HTTP upstream is restricted to loopback hosts");
    }
  } else {
    throw new Error("Only loopback http: and https: are allowed");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function makeFailure(status, code, message, opId) {
  return {
    status,
    body: {
      ok: false,
      opId,
      completeness: "partial",
      gaps: [code],
      untrusted: true,
      error: { code, message },
    },
  };
}

function setCommonHeaders(res, contentType) {
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  setCommonHeaders(res, "application/json; charset=utf-8");
  res.writeHead(status);
  res.end(JSON.stringify(payload));
}

function isAllowedHostHeader(hostHeader) {
  if (typeof hostHeader !== "string" || hostHeader.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function verifyCsrf(req, expectedCsrf) {
  const provided = req.headers["x-workbench-csrf"];
  if (typeof provided !== "string" || provided.length === 0) {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedCsrf, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isSameOriginBrowserRequest(req) {
  const host = req.headers.host;
  if (!isAllowedHostHeader(host)) {
    return false;
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.trim().length > 0) {
    if (origin.trim().toLowerCase() !== `http://${host.trim().toLowerCase()}`) {
      return false;
    }
  }
  const secFetchSite = req.headers["sec-fetch-site"];
  if (typeof secFetchSite === "string") {
    const val = secFetchSite.trim().toLowerCase();
    if (val !== "same-origin" && val !== "none") {
      return false;
    }
  }
  return true;
}

async function readJsonObjectBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks, total).toString("utf8");
  let hasProto = false;
  const parsed = JSON.parse(text, (key, val) => {
    if (key === "__proto__") hasProto = true;
    return val;
  });
  if (hasProto || typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("INVALID_BODY");
  }
  return parsed;
}

/**
 * 创建精简可运行的 OpenZenTao Core 本地验收工作台服务器。
 * 仅提供内存级透传桥接（无持久化、无日志泄漏、无批量外发入口）。
 */
export function createWorkbenchServer(options = {}) {
  const boundSession = options.session;
  if (boundSession && (new URL(boundSession.url).origin !== boundSession.url || !boundSession.url.startsWith("https://") || !boundSession.token)) {
    throw new Error("Invalid bound session");
  }
  const isBound = Boolean(boundSession);
  let activeBoundSession = boundSession ? { ...boundSession } : null;
  const onLogout = typeof options.onLogout === "function" ? options.onLogout : null;
  const allowed = (name) => READ_ONLY_TOOLS.has(name) && !(isBound && name === "get_operation");
  const csrfToken = randomBytes(24).toString("hex");
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  return createServer((req, res) => {
    const opId = `wb_${randomUUID()}`;
    req.on("error", () => {});

    void (async () => {
      if (!isAllowedHostHeader(req.headers.host)) {
        const fail = makeFailure(403, "INVALID_HOST", "Workbench only accepts loopback Host headers", opId);
        sendJson(res, fail.status, fail.body);
        return;
      }

      const rawUrl = req.url ?? "/";
      const pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
      const method = (req.method ?? "GET").toUpperCase();

      if (pathname === "/" && method === "GET") {
        setCommonHeaders(res, "text/html; charset=utf-8");
        res.writeHead(200);
        const page = INDEX_HTML_TEMPLATE.replace("{{OZT_CSRF}}", csrfToken);
        res.end(isBound ? page.replace('value="http://127.0.0.1:7819"', 'readonly data-bound="true" value="' + boundSession.url + '"') : page);
        return;
      }

      if (pathname === "/app.js" && method === "GET") {
        setCommonHeaders(res, "application/javascript; charset=utf-8");
        res.writeHead(200);
        res.end(APP_JS_SOURCE);
        return;
      }

      if (pathname === "/controller.mjs" && method === "GET") {
        setCommonHeaders(res, "application/javascript; charset=utf-8");
        res.writeHead(200);
        res.end(CONTROLLER_MJS_SOURCE);
        return;
      }

      if (pathname.startsWith("/workbench/")) {
        if (method !== "POST") {
          const fail = makeFailure(405, "METHOD_NOT_ALLOWED", "Only POST is allowed on workbench endpoints", opId);
          sendJson(res, fail.status, fail.body);
          return;
        }
        if (!isSameOriginBrowserRequest(req) || !verifyCsrf(req, csrfToken)) {
          const fail = makeFailure(403, "CROSS_SITE_FORBIDDEN", "Invalid CSRF token or cross-origin request", opId);
          sendJson(res, fail.status, fail.body);
          return;
        }

        let payload;
        try {
          payload = await readJsonObjectBody(req, MAX_BODY_BYTES);
        } catch (err) {
          const code = err instanceof Error && err.message === "PAYLOAD_TOO_LARGE" ? "PAYLOAD_TOO_LARGE" : "INVALID_BODY";
          const status = code === "PAYLOAD_TOO_LARGE" ? 413 : 400;
          const fail = makeFailure(status, code, "Invalid workbench JSON payload", opId);
          sendJson(res, fail.status, fail.body);
          return;
        }

        let baseUrl;
        try {
          baseUrl = validateUpstreamBaseUrl(payload.baseUrl);
          if (isBound && baseUrl !== boundSession.url) throw new Error("Service address is fixed for this session");
        } catch (err) {
          const fail = makeFailure(
            400,
            "INVALID_URL",
            err instanceof Error ? err.message : "Invalid baseUrl",
            opId,
          );
          sendJson(res, fail.status, fail.body);
          return;
        }

        if (pathname === "/workbench/session/login") {
          if (isBound) {
            const fail = makeFailure(403, "SESSION_BOUND", "已绑定本机个人会话，请在终端重新登录", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          const account = typeof payload.account === "string" ? payload.account.trim() : "";
          const password = typeof payload.password === "string" ? payload.password : "";
          if (!account || account.length > 60 || CONTROL_CHAR_REGEX.test(account) || !password || password.length > 1024) {
            const fail = makeFailure(400, "INVALID_INPUT", "请填写有效的禅道账号和密码", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          let upstream;
          try {
            upstream = await fetchFn(`${baseUrl}/session/login`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                Accept: "application/json",
              },
              body: JSON.stringify({ account, password }),
              redirect: "manual",
              signal: AbortSignal.timeout(timeoutMs),
            });
          } catch {
            const fail = makeFailure(502, "UPSTREAM_UNREACHABLE", "无法连接登录入口", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (upstream.status >= 300 && upstream.status < 400) {
            await upstream.body?.cancel();
            const fail = makeFailure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (upstream.status === 429) {
            await upstream.body?.cancel();
            const fail = makeFailure(429, "RATE_LIMITED", "请求过于频繁，请稍后重试", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          try {
            const json = await upstream.json();
            sendJson(res, upstream.status, json);
          } catch {
            const fail = makeFailure(502, "INVALID_RESPONSE", "Invalid JSON from /session/login", opId);
            sendJson(res, fail.status, fail.body);
          }
          return;
        }

        if (pathname === "/workbench/session/logout") {
          let logoutToken = "";
          if (isBound) {
            if (!activeBoundSession) {
              sendJson(res, 200, {
                ok: true,
                opId,
                completeness: "complete",
                gaps: [],
                untrusted: true,
                data: { signedOut: true, alreadyCleared: true },
              });
              return;
            }
            logoutToken = activeBoundSession.token;
            activeBoundSession = null;
          } else {
            const rawToken = req.headers["x-ozt-token"];
            logoutToken = typeof rawToken === "string" ? rawToken : "";
            if (logoutToken.trim().length === 0 || CONTROL_CHAR_REGEX.test(logoutToken) || /\s/.test(logoutToken)) {
              const fail = makeFailure(401, "UNAUTHORIZED", "Missing or malformed X-Ozt-Token header", opId);
              sendJson(res, fail.status, fail.body);
              return;
            }
          }

          let upstream;
          try {
            upstream = await fetchFn(`${baseUrl}/session/logout`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${logoutToken}`,
                "Content-Type": "application/json; charset=utf-8",
                Accept: "application/json",
              },
              body: JSON.stringify({}),
              redirect: "manual",
              signal: AbortSignal.timeout(timeoutMs),
            });
          } catch {
            if (isBound && onLogout) {
              try { onLogout(); } catch { /* ignore */ }
            }
            const fail = makeFailure(502, "UPSTREAM_UNREACHABLE", "已清除工作台会话，但无法确认服务端退出状态", opId);
            sendJson(res, fail.status, fail.body);
            return;
          } finally {
            if (isBound && onLogout) {
              try { onLogout(); } catch { /* ignore */ }
            }
          }
          if (upstream.status >= 300 && upstream.status < 400) {
            await upstream.body?.cancel();
            const fail = makeFailure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          try {
            const json = await upstream.json();
            sendJson(res, upstream.status, json);
          } catch {
            const fail = makeFailure(502, "INVALID_RESPONSE", "Invalid JSON from /session/logout", opId);
            sendJson(res, fail.status, fail.body);
          }
          return;
        }

        if (pathname === "/workbench/health") {
          let upstream;
          try {
            upstream = await fetchFn(`${baseUrl}/healthz`, {
              method: "GET",
              redirect: "manual",
              signal: AbortSignal.timeout(timeoutMs),
            });
          } catch {
            const fail = makeFailure(502, "UPSTREAM_UNREACHABLE", "Failed to reach /healthz", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (upstream.status >= 300 && upstream.status < 400) {
            await upstream.body?.cancel();
            const fail = makeFailure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          try {
            const json = await upstream.json();
            sendJson(res, upstream.status, json);
          } catch {
            const fail = makeFailure(502, "INVALID_RESPONSE", "Invalid JSON from /healthz", opId);
            sendJson(res, fail.status, fail.body);
          }
          return;
        }

        if (pathname === "/workbench/openapi") {
          let upstream;
          try {
            upstream = await fetchFn(`${baseUrl}/v1/openapi.json`, {
              method: "GET",
              redirect: "manual",
              signal: AbortSignal.timeout(timeoutMs),
            });
          } catch {
            const fail = makeFailure(502, "UPSTREAM_UNREACHABLE", "Failed to reach /v1/openapi.json", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (upstream.status >= 300 && upstream.status < 400) {
            await upstream.body?.cancel();
            const fail = makeFailure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          try {
            const json = await upstream.json();
            if (isBound && json?.paths) {
              json.paths = Object.fromEntries(Object.entries(json.paths).filter(([key, spec]) =>
                key.startsWith("/v1/") && allowed(key.slice(4)) && spec?.post?.["x-ozt-access"] === "read"));
            }
            sendJson(res, upstream.status, json);
          } catch {
            const fail = makeFailure(502, "INVALID_RESPONSE", "Invalid JSON from /v1/openapi.json", opId);
            sendJson(res, fail.status, fail.body);
          }
          return;
        }

        if (pathname === "/workbench/invoke") {
          const toolName = payload.name;
          if (typeof toolName !== "string" || !TOOL_NAME_REGEX.test(toolName)) {
            const fail = makeFailure(400, "INVALID_TOOL_NAME", "Invalid tool name", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (WRITE_TOOLS.has(toolName)) {
            const fail = makeFailure(
              403,
              "WRITE_NOT_ALLOWED",
              "最小桌面工作台仅提供只读验收，写入操作须经 CLI/MCP 预览并由独立确认通道完成个人确认",
              opId,
            );
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (!allowed(toolName)) {
            const fail = makeFailure(
              403,
              "TOOL_NOT_ALLOWED",
              `Tool ${toolName} is not in the read-only workbench allowlist`,
              opId,
            );
            sendJson(res, fail.status, fail.body);
            return;
          }
          const toolInput = payload.input === undefined ? {} : payload.input;
          if (typeof toolInput !== "object" || toolInput === null || Array.isArray(toolInput)) {
            const fail = makeFailure(400, "INVALID_INPUT", "Tool input must be a JSON object", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          const rawToken = isBound ? activeBoundSession?.token : req.headers["x-ozt-token"];
          const token = typeof rawToken === "string" ? rawToken : "";
          if (token.trim().length === 0 || CONTROL_CHAR_REGEX.test(token) || /\s/.test(token)) {
            const fail = makeFailure(
              401,
              "UNAUTHORIZED",
              isBound ? "本机个人会话已退出或失效，请在终端重新运行 login" : "Missing or malformed X-Ozt-Token header",
              opId,
            );
            sendJson(res, fail.status, fail.body);
            return;
          }

          let upstream;
          try {
            upstream = await fetchFn(`${baseUrl}/v1/${toolName}`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json; charset=utf-8",
                Accept: "application/json",
              },
              body: JSON.stringify(toolInput),
              redirect: "manual",
              signal: AbortSignal.timeout(timeoutMs),
            });
          } catch {
            const fail = makeFailure(502, "UPSTREAM_UNREACHABLE", "Failed to invoke upstream tool", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          if (upstream.status >= 300 && upstream.status < 400) {
            await upstream.body?.cancel();
            const fail = makeFailure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId);
            sendJson(res, fail.status, fail.body);
            return;
          }
          try {
            const json = await upstream.json();
            sendJson(res, upstream.status, json);
          } catch {
            const fail = makeFailure(502, "INVALID_RESPONSE", "Invalid JSON from upstream tool", opId);
            sendJson(res, fail.status, fail.body);
          }
          return;
        }
      }

      const notFound = makeFailure(404, "NOT_FOUND", "Route not found", opId);
      sendJson(res, notFound.status, notFound.body);
    })().catch(() => {
      const fail = makeFailure(500, "INTERNAL_ERROR", "Workbench server error", opId);
      sendJson(res, fail.status, fail.body);
    });
  });
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isEntry) {
  let port = 4173;
  const portFlagIdx = process.argv.indexOf("--port");
  if (portFlagIdx >= 0 && process.argv[portFlagIdx + 1]) {
    const parsed = Number(process.argv[portFlagIdx + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
      port = parsed;
    }
  }
  const server = createWorkbenchServer();
  server.listen(port, "127.0.0.1", () => {
    const addr = server.address();
    const actualPort = addr && typeof addr === "object" ? addr.port : port;
    process.stdout.write(`OpenZenTao Workbench listening on http://127.0.0.1:${actualPort}\n`);
  });
}
