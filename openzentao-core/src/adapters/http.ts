import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { failure, version, type Invoke, type Tool } from "../core/transport.js";
import { loadCatalogTools } from "./catalog.js";
import { isValidToolName, openapi } from "./spec.js";

// https://fetch.spec.whatwg.org/#port-blocking
// On some hosts the dynamic TCP range starts at 1024 and includes Fetch-blocked ports.
const blockedPorts = new Set([
  1,7,9,11,13,15,17,19,20,21,22,23,25,37,42,43,53,69,77,79,87,95,101,102,103,104,
  109,110,111,113,115,117,119,123,135,137,139,143,161,179,389,427,465,512,513,514,
  515,526,530,531,532,540,548,554,556,563,587,601,636,989,990,993,995,1719,1720,
  1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080,
]);

export async function listenLoopback(server: Server, port = 0): Promise<number> {
  if (blockedPorts.has(port)) throw new Error("FETCH_BLOCKED_PORT");
  for (let attempt = 0; attempt < 16; attempt++) {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address && typeof address !== "string" && !blockedPorts.has(address.port)) return address.port;
    const closed = once(server, "close");
    server.close();
    await closed;
    if (port !== 0) break;
  }
  throw new Error("NO_USABLE_HTTP_PORT");
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const CREDENTIAL_QUERY_KEYS = new Set([
  "token",
  "accesstoken",
  "ozttoken",
  "auth",
  "authorization",
  "bearer",
  "key",
  "apikey",
  "secret",
  "password",
  "passwd",
  "credential",
  "confirmtoken",
  "jwt",
  "session",
  "cookie",
  "cookies",
]);

export interface HttpServerOptions {
  sessions?: Invoke;
  demoCard?: (ref:string)=>Promise<unknown>;
  origin?: string;
  tools?: readonly Tool[];
  maxBodyBytes?: number;
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
}

function sendJson(res: ServerResponse, status: number, payload: unknown, closeConnection = false): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  setSecurityHeaders(res);
  if (closeConnection) {
    res.setHeader("Connection", "close");
  }
  const body = JSON.stringify(payload);
  res.writeHead(status);
  res.end(body);
}

function sendFailure(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  opId: string,
  closeConnection = false,
): void {
  const reply = failure(status, code, message, opId);
  sendJson(res, reply.status, reply.body, closeConnection);
}

function normalizeQueryKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function hasHeader(req: IncomingMessage, name: string): boolean {
  const value = req.headers[name];
  if (Array.isArray(value)) {
    return value.some((v) => v.trim().length > 0);
  }
  return typeof value === "string" && value.trim().length > 0;
}

function isCrossSiteRequest(req: IncomingMessage): boolean {
  if (
    hasHeader(req, "origin") ||
    hasHeader(req, "access-control-request-method") ||
    hasHeader(req, "access-control-request-headers") ||
    hasHeader(req, "referer")
  ) {
    return true;
  }

  const secFetchSite = req.headers["sec-fetch-site"];
  if (secFetchSite !== undefined) {
    const val = Array.isArray(secFetchSite) ? secFetchSite.join(",") : secFetchSite;
    if (val.trim().toLowerCase() !== "none") {
      return true;
    }
  }

  const secFetchMode = req.headers["sec-fetch-mode"];
  if (secFetchMode !== undefined) {
    const val = Array.isArray(secFetchMode) ? secFetchMode.join(",").trim().toLowerCase() : secFetchMode.trim().toLowerCase();
    // Node fetch also sets mode=cors on ordinary server-to-server requests.
    // A browser's Origin, preflight or cross-site metadata was rejected above.
    if (val === "no-cors") {
      return true;
    }
  }

  return false;
}

function hasCredentialQueryParam(rawSearch: string, url: URL): boolean {
  for (const key of url.searchParams.keys()) {
    if (CREDENTIAL_QUERY_KEYS.has(normalizeQueryKey(key))) {
      return true;
    }
  }
  const trimmed = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  for (const pair of trimmed.split("&")) {
    if (pair.length === 0) continue;
    const eqIndex = pair.indexOf("=");
    const rawKey = eqIndex >= 0 ? pair.slice(0, eqIndex) : pair;
    try {
      const decoded = decodeURIComponent(rawKey);
      if (CREDENTIAL_QUERY_KEYS.has(normalizeQueryKey(decoded))) {
        return true;
      }
    } catch {
      if (CREDENTIAL_QUERY_KEYS.has(normalizeQueryKey(rawKey))) {
        return true;
      }
    }
  }
  return false;
}

function isJsonContentType(rawHeader: string | string[] | undefined): boolean {
  if (typeof rawHeader !== "string") {
    return false;
  }
  const [mediaType, ...params] = rawHeader.split(";");
  if (!mediaType || mediaType.trim().toLowerCase() !== "application/json") {
    return false;
  }
  for (const param of params) {
    const trimmed = param.trim();
    if (trimmed.length === 0) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) return false;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const val = trimmed.slice(eq + 1).trim().toLowerCase().replace(/^"|"$/g, "");
    if (key === "charset" && val !== "utf-8" && val !== "utf8") {
      return false;
    }
  }
  return true;
}

function extractBearerToken(rawHeaders: readonly string[]): string | null {
  let foundValue: string | null = null;
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (typeof name === "string" && name.toLowerCase() === "authorization") {
      count += 1;
      foundValue = typeof value === "string" ? value : "";
    }
  }
  if (count !== 1 || foundValue === null) {
    return null;
  }
  const match = /^Bearer[ \t]+([^\s\x00-\x1f\x7f]+)$/i.exec(foundValue);
  return match?.[1] ?? null;
}

function parseContentLength(rawHeaders: readonly string[]): { ok: true; value: number | null } | { ok: false } {
  let value: string | null = null;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const headerVal = rawHeaders[i + 1];
    if (typeof name === "string" && name.toLowerCase() === "content-length") {
      if (typeof headerVal !== "string" || !/^\d+$/.test(headerVal.trim())) {
        return { ok: false };
      }
      if (value !== null && value !== headerVal.trim()) {
        return { ok: false };
      }
      value = headerVal.trim();
    }
  }
  if (value === null) {
    return { ok: true, value: null };
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 0) {
    return { ok: false };
  }
  return { ok: true, value: num };
}

async function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<
  | { ok: true; buffer: Buffer }
  | { ok: false; status: number; code: string; message: string }
> {
  return await new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (
      result:
        | { ok: true; buffer: Buffer }
        | { ok: false; status: number; code: string; message: string },
    ) => {
      if (settled) return;
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
      resolve(result);
    };

    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        finish({
          ok: false,
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          message: "Request body exceeds maximum allowed size",
        });
        req.resume();
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = () => {
      finish({ ok: true, buffer: Buffer.concat(chunks, total) });
    };

    const onError = () => {
      finish({
        ok: false,
        status: 400,
        code: "INVALID_STREAM",
        message: "Failed to read request body",
      });
    };

    const onAborted = () => {
      finish({
        ok: false,
        status: 400,
        code: "REQUEST_ABORTED",
        message: "Request stream aborted",
      });
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });
}

function isPlainObjectStrict(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseSafeJsonObject(buffer: Buffer): { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string } {
  if (buffer.length === 0) {
    return { ok: false, code: "INVALID_JSON", message: "Request body must be a JSON object" };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Request body is not valid UTF-8" };
  }

  let hasProtoKey = false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, (key, val) => {
      if (key === "__proto__") {
        hasProtoKey = true;
      }
      return val;
    });
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Malformed JSON body" };
  }

  if (hasProtoKey || !isPlainObjectStrict(parsed)) {
    return { ok: false, code: "INVALID_BODY", message: "Request body must be a safe plain JSON object" };
  }

  return { ok: true, data: parsed };
}

/**
 * 创建 OpenZenTao Core HTTP 适配器：
 * 仅暴露 GET /healthz、GET /v1/openapi.json 与 POST /v1/{name}，
 * 禁止 CORS、跨站、过大请求、非 JSON、查询串传凭据及日志泄漏。
 */
export function createHttpServer(invoke: Invoke, options: HttpServerOptions = {}): Server {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return createServer((req, res) => {
    const opId = `http_${randomUUID()}`;
    req.on("error", () => {
      // 防止流提前关闭时触发未捕获异常
    });

    void (async () => {
      const ownPage=options.sessions && options.origin && req.headers.origin===options.origin &&
        req.headers["sec-fetch-site"]==="same-origin" && req.method==="POST" &&
        !hasHeader(req,"access-control-request-method") && !hasHeader(req,"access-control-request-headers");
      if (!ownPage && isCrossSiteRequest(req)) {
        sendFailure(res, 403, "CROSS_SITE_FORBIDDEN", "Cross-site and CORS requests are forbidden", opId);
        return;
      }

      const rawUrl = req.url ?? "/";
      if (CONTROL_CHAR_REGEX.test(rawUrl)) {
        sendFailure(res, 400, "INVALID_URL", "Request target contains invalid characters", opId);
        return;
      }

      const qIndex = rawUrl.indexOf("?");
      const rawPath = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
      const rawSearch = qIndex >= 0 ? rawUrl.slice(qIndex) : "";
      if (/(?:^|\/)\.\.(?:$|\/)|%2f|%5c|%2e%2e/i.test(rawPath)) {
        sendFailure(res, 400, "INVALID_PATH", "Path traversal or encoded slash is forbidden", opId);
        return;
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl, "http://localhost");
      } catch {
        sendFailure(res, 400, "INVALID_URL", "Malformed request URL", opId);
        return;
      }

      if (rawSearch.length > 0 || parsedUrl.search.length > 0) {
        if (hasCredentialQueryParam(rawSearch, parsedUrl)) {
          sendFailure(
            res,
            400,
            "QUERY_CREDENTIALS_FORBIDDEN",
            "Credentials in query string are forbidden",
            opId,
          );
          return;
        }
        sendFailure(res, 400, "QUERY_NOT_ALLOWED", "Query parameters are not allowed on this endpoint", opId);
        return;
      }

      const pathname = parsedUrl.pathname;
      const method = (req.method ?? "GET").toUpperCase();

      if(pathname==="/demo/card" && options.demoCard){
        const ref=extractBearerToken(req.rawHeaders);
        if(!ownPage || !ref || !/^[A-Za-z0-9_-]{32}$/.test(ref) ||
           hasHeader(req,"transfer-encoding") || (req.headers["content-length"]??"0")!=="0"){
          sendFailure(res,403,"NOT_VISIBLE","演示链接无效",opId,true);
          return;
        }
        try{
          const data=await options.demoCard(ref);
          sendJson(res,200,{ok:true,data});
        }catch{
          sendFailure(res,403,"NOT_VISIBLE","演示链接已过期或当前不可用",opId);
        }
        return;
      }

      if (pathname === "/healthz") {
        if (method !== "GET") {
          sendFailure(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed for /healthz", opId);
          return;
        }
        sendJson(res, 200, { ok: true, status: "ok", version });
        return;
      }

      if (pathname === "/v1/openapi.json") {
        if (method !== "GET") {
          sendFailure(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed for /v1/openapi.json", opId);
          return;
        }
        try {
          const toolList = options.tools ? [...options.tools] : await loadCatalogTools();
          sendJson(res, 200, openapi(toolList));
        } catch {
          sendFailure(res, 500, "INTERNAL_ERROR", "Failed to generate OpenAPI specification", opId);
        }
        return;
      }

      const toolMatch = /^\/v1\/([^/]+)$/.exec(pathname);
      const session=options.sessions && (pathname==="/session/login" || pathname==="/session/logout")
        ? pathname.slice("/session/".length) : undefined;
      const operation=session ?? toolMatch?.[1];
      if (operation && isValidToolName(operation)) {
        if (method !== "POST") {
          sendFailure(res, 405, "METHOD_NOT_ALLOWED", "Only POST is allowed for tool invocations", opId);
          return;
        }

        const token = session==="login" ? "" : extractBearerToken(req.rawHeaders);
        if (token === null) {
          sendFailure(res, 401, "UNAUTHORIZED", "Missing or malformed Authorization Bearer header", opId);
          return;
        }

        if (!isJsonContentType(req.headers["content-type"])) {
          sendFailure(res, 415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json", opId);
          return;
        }

        const clCheck = parseContentLength(req.rawHeaders);
        if (!clCheck.ok) {
          sendFailure(res, 400, "INVALID_CONTENT_LENGTH", "Invalid Content-Length header", opId, true);
          return;
        }
        if (clCheck.value !== null && clCheck.value > maxBodyBytes) {
          sendFailure(
            res,
            413,
            "PAYLOAD_TOO_LARGE",
            "Request body exceeds maximum allowed size",
            opId,
            true,
          );
          req.resume();
          return;
        }

        const readRes = await readBoundedBody(req, maxBodyBytes);
        if (!readRes.ok) {
          sendFailure(res, readRes.status, readRes.code, readRes.message, opId, readRes.status === 413);
          return;
        }

        const parsedBody = parseSafeJsonObject(readRes.buffer);
        if (!parsedBody.ok) {
          sendFailure(res, 400, parsedBody.code, parsedBody.message, opId);
          return;
        }

        try {
          const reply = await (session?options.sessions!:invoke)(operation, parsedBody.data, token);
          sendJson(res, reply.status, reply.body);
        } catch {
          sendFailure(res, 500, "INTERNAL_ERROR", "Internal server error", opId);
        }
        return;
      }

      sendFailure(res, 404, "NOT_FOUND", "Endpoint not found", opId);
    })().catch(() => {
      sendFailure(res, 500, "INTERNAL_ERROR", "Internal server error", opId, true);
    });
  });
}

const _createHttpServerSigCheck: (invoke: Invoke) => Server = createHttpServer;
void _createHttpServerSigCheck;
