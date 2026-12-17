import { randomUUID } from "node:crypto";
import { failure, type Envelope, type Reply, type Tool } from "../core/transport.js";
import { isValidToolName, toolsFromOpenApi } from "./spec.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const RETRYABLE_GET_SOCKET_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);

// A nested socket error may also accompany cancellation. Timeouts always win.
function networkFailure(err: unknown, signal: AbortSignal): "timeout" | "socket" | "other" {
  if (signal.aborted) return "timeout";
  let socket = false;
  for (let depth = 0; depth < 8 && err !== null && typeof err === "object"; depth += 1) {
    const { name, code, cause } = err as { name?: unknown; code?: unknown; cause?: unknown };
    if (name === "TimeoutError" || name === "AbortError") return "timeout";
    if (typeof code === "string" && RETRYABLE_GET_SOCKET_CODES.has(code)) socket = true;
    err = cause;
  }
  return socket ? "socket" : "other";
}

export interface HttpClientOptions {
  url?: string;
  token?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
}

export type OpenApiToolsResult =
  | { ok: true; tools: Tool[] }
  | { ok: false; reply: Reply };

function isLoopbackIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return false;
    }
    nums.push(n);
  }
  return nums[0] === 127;
}

/**
 * 校验服务基址：只允许回环 HTTP（localhost / [::1] / 127.0.0.0/8）或 HTTPS，
 * 且禁止 URL 中包含用户名密码、查询串、片段或 '..' 路径穿越。
 */
export function validateBaseUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new Error("Base URL must be a string");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_REGEX.test(trimmed)) {
    throw new Error("Base URL is empty or contains control characters");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Base URL is not a valid URL");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Base URL must not embed credentials");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("Base URL must not contain query parameters or hash fragments");
  }

  const normalizedSegments = parsed.pathname.split("/");
  if (normalizedSegments.some((seg) => seg === ".." || seg.toLowerCase() === "%2e%2e")) {
    throw new Error("Base URL path must not contain traversal segments");
  }

  if (parsed.protocol === "https:") {
    if (parsed.hostname.length === 0) {
      throw new Error("HTTPS URL requires a hostname");
    }
  } else if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "localhost" || host === "[::1]" || host === "::1" || isLoopbackIpv4(host);
    if (!isLoopback) {
      throw new Error("Plain HTTP is permitted only for loopback hosts (127.0.0.0/8, localhost, [::1])");
    }
  } else {
    throw new Error("Unsupported URL scheme: only loopback http: and https: are allowed");
  }

  return parsed.toString().replace(/\/+$/, "");
}

export function isEnvelope(value: unknown): value is Envelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.ok !== "boolean") return false;
  if (typeof rec.opId !== "string") return false;
  if (rec.completeness !== "complete" && rec.completeness !== "partial") return false;
  if (!Array.isArray(rec.gaps) || !rec.gaps.every((g) => typeof g === "string")) return false;
  if (rec.untrusted !== true) return false;
  if (rec.ok ? rec.data === undefined || rec.error !== undefined : rec.error === undefined || rec.data !== undefined) return false;
  if (rec.error !== undefined) {
    if (typeof rec.error !== "object" || rec.error === null || Array.isArray(rec.error)) {
      return false;
    }
    const err = rec.error as Record<string, unknown>;
    if (typeof err.code !== "string" || typeof err.message !== "string") {
      return false;
    }
  }
  return true;
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = res.headers.get("content-length");
  if (contentLength !== null && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error("RESPONSE_TOO_LARGE");
    }
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("RESPONSE_TOO_LARGE");
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error("RESPONSE_TOO_LARGE");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(merged);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function createHttpClient(options: HttpClientOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  async function invoke(name: string, input: unknown): Promise<Reply> {
    const opId = (name==="confirm_operation" || name==="get_operation") && isPlainObject(input)
      && typeof input.opId==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.opId)
      ? input.opId : `cli_${randomUUID()}`;
    const rawUrl = options.url ?? "";
    const rawToken = options.token ?? "";

    if (rawUrl.trim().length === 0 || rawToken.trim().length === 0) {
      return failure(401, "MISSING_CONFIG", "OZT_URL and OZT_TOKEN must be configured", opId);
    }
    if (CONTROL_CHAR_REGEX.test(rawToken) || /\s/.test(rawToken)) {
      return failure(400, "INVALID_TOKEN", "OZT_TOKEN must be a non-whitespace opaque token", opId);
    }

    let baseUrl: string;
    try {
      baseUrl = validateBaseUrl(rawUrl);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invalid OZT_URL";
      return failure(400, "INVALID_URL", message, opId);
    }

    if (!isValidToolName(name)) {
      return failure(400, "INVALID_TOOL_NAME", "Tool name must match /^[a-z][a-z0-9_]{0,63}$/", opId);
    }
    if (!isPlainObject(input)) {
      return failure(400, "INVALID_INPUT", "Tool input must be a JSON object", opId);
    }

    const signal = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(`${baseUrl}/v1/${name}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rawToken}`,
          "Content-Type": "application/json; charset=utf-8",
          Accept: "application/json",
        },
        body: JSON.stringify(input),
        redirect: "manual",
        signal,
      });
    } catch (err) {
      const isTimeout = networkFailure(err, signal) === "timeout";
      return failure(
        isTimeout ? 504 : 502,
        isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNREACHABLE",
        isTimeout ? "HTTP request timed out; inspect operation status before retrying" : "Failed to reach HTTP endpoint",
        opId,
      );
    }

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      return failure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId);
    }

    let text: string;
    try {
      text = await readBoundedResponseText(res, maxResponseBytes);
    } catch (err) {
      const kind = networkFailure(err, signal);
      if (kind === "socket") return failure(502, "UPSTREAM_UNREACHABLE", "Response interrupted. Check operation status before retrying", opId);
      if (kind === "timeout") {
        return failure(504, "UPSTREAM_TIMEOUT", "HTTP request timed out; inspect operation status before retrying", opId);
      }
      const code = err instanceof Error && err.message === "RESPONSE_TOO_LARGE" ? "RESPONSE_TOO_LARGE" : "INVALID_RESPONSE";
      return failure(502, code, "Failed to read upstream response body", opId);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return failure(502, "INVALID_RESPONSE", "Upstream returned non-JSON response", opId);
    }

    if (!isEnvelope(parsed) || parsed.ok!==res.ok) {
      return failure(502, "INVALID_ENVELOPE", "Upstream response does not conform to Envelope contract", opId);
    }

    return { status: res.status, body: parsed };
  }

  async function fetchOpenApiTools(): Promise<OpenApiToolsResult> {
    const opId = `spec_${randomUUID()}`;
    const rawUrl = options.url ?? "";
    if (rawUrl.trim().length === 0) {
      return {
        ok: false,
        reply: failure(400, "MISSING_CONFIG", "OZT_URL must be configured", opId),
      };
    }

    let baseUrl: string;
    try {
      baseUrl = validateBaseUrl(rawUrl);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invalid OZT_URL";
      return {
        ok: false,
        reply: failure(400, "INVALID_URL", message, opId),
      };
    }

    const deadline = Date.now() + timeoutMs;
    const signal = AbortSignal.timeout(timeoutMs);

    for (let attempt = 0; ; attempt += 1) {
      let res: Response | undefined;
      try {
        res = await fetchFn(`${baseUrl}/v1/openapi.json`, {
          method: "GET",
          headers: { Accept: "application/json" },
          redirect: "manual",
          signal,
        });
        if (!res.ok) {
          // A failed cleanup cannot change the HTTP status into a retryable socket error.
          await res.body?.cancel().catch(() => undefined);
          const reply = res.status >= 300 && res.status < 400
            ? failure(502, "REDIRECT_FORBIDDEN", "HTTP redirects are not allowed", opId)
            : failure(res.status, "OPENAPI_FETCH_FAILED", `GET /v1/openapi.json failed with status ${res.status}`, opId);
          return { ok: false, reply };
        }
        const text = await readBoundedResponseText(res, maxResponseBytes);
        return { ok: true, tools: toolsFromOpenApi(JSON.parse(text)) };
      } catch (err) {
        if (err instanceof Error && err.message === "RESPONSE_TOO_LARGE") {
          return { ok: false, reply: failure(502, "RESPONSE_TOO_LARGE", "Upstream /v1/openapi.json exceeds maximum allowed size", opId) };
        }
        const kind = networkFailure(err, signal);
        if (kind === "timeout") {
          return { ok: false, reply: failure(504, "UPSTREAM_TIMEOUT", "GET /v1/openapi.json timed out", opId) };
        }
        if (attempt === 0 && kind === "socket" && Date.now() < deadline) continue;
        if (!res || kind === "socket") {
          return { ok: false, reply: failure(502, "UPSTREAM_UNREACHABLE", "Failed to fetch /v1/openapi.json", opId) };
        }
        return { ok: false, reply: failure(502, "INVALID_OPENAPI", "Upstream /v1/openapi.json could not be parsed", opId) };
      }
    }
  }

  return { invoke, fetchOpenApiTools };
}
