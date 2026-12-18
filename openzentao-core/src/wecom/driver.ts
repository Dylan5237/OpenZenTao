import {
  analyzeReply,
  buildAppPayload,
  fixedWorkbenchUrl,
  isValidRef,
  isValidRecipient,
  parseAllowlist,
} from "./app-transport.js";
import type { AppPayload } from "./app-transport.js";
import type { OutgoingMessage, Transport, TransportReceipt } from "./transport.js";
import { BztError } from "../core/errors.js";
import { changed } from "../core/trust.js";

const WECOM_API_ORIGIN = "https://qyapi.weixin.qq.com";
const GET_TOKEN_URL = WECOM_API_ORIGIN + "/cgi-bin/gettoken";
const GET_MEMBER_URL = WECOM_API_ORIGIN + "/cgi-bin/auth/getuserinfo";
const SEND_MESSAGE_URL = WECOM_API_ORIGIN + "/cgi-bin/message/send";

const REQUEST_TIMEOUT_MS = 10_000;
const RESPONSE_LIMIT_BYTES = 16 * 1024;
const TOKEN_SKEW_CAP_MS = 300_000;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const CORP_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Release checks require an additional explicit team grant. */
const REAL_EVENTS: ReadonlySet<string> = new Set([
  "task_due",
  "task_rescheduled",
  "design_handoff",
  "bug_accepted",
  "task_digest",
  "task_today",
  "task_overdue",
  "task_assigned",
  "manager_rescheduled",
]);

const INVALID_TOKEN_CODES: ReadonlySet<number> = new Set([40001, 40014, 41001, 42001]);
const TRANSIENT_API_CODES: ReadonlySet<number> = new Set([-1, 45009, 45011, 45033, 45047]);

export type AppDriverOptions = {
  readonly corpId: string;
  readonly agentId: number;
  readonly workbenchUrl: string;
  readonly secret: () => string;
  readonly allowlist: () => readonly { readonly account: string; readonly recipient: string }[];
  readonly now?: () => number;
  readonly request?: typeof fetch;
  readonly releaseChecks?:()=>boolean;
};

type TokenOutcome =
  | { readonly ok: true; readonly token: string; readonly expiresAt: number }
  | { readonly ok: false; readonly receipt: TransportReceipt };

type RefreshFlight = {
  readonly secret: string;
  readonly id: number;
  readonly promise: Promise<TokenOutcome>;
};

type FetchOutcome =
  | { readonly kind: "response"; readonly ok: boolean; readonly status: number; readonly text: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "too_large" }
  | { readonly kind: "error" };

type PostOutcome = {
  readonly receipt: TransportReceipt;
  readonly errcode: number | null;
};

class TooLargeError extends Error {}

const failed = (code: string, retryable: boolean): TransportReceipt => ({
  status: "failed",
  code,
  retryable,
});

const unknown = (code: string): TransportReceipt => ({
  status: "unknown",
  code,
  retryable: false,
});

const RETRYABLE_BEFORE_POST_CODES: ReadonlyMap<string, string> = new Map([
  ["RESULT_CHANGED", "result_changed"],
  ["SOURCE_UNAVAILABLE", "source_unavailable"],
  ["UPSTREAM_UNAVAILABLE", "upstream_unavailable"],
  ["UPSTREAM_TIMEOUT", "upstream_timeout"],
  ["UPSTREAM_ERROR", "upstream_error"],
]);

const AUTHORIZATION_CHANGE_CODES: ReadonlySet<string> = new Set([
  "UNAUTHORIZED",
  "AUTH_CHANGED",
  "NOT_VISIBLE",
  "FORBIDDEN",
  "RECIPIENT_UNAUTHORIZED",
  "RECIPIENT_UNAVAILABLE",
  "LINK_EXPIRED",
  "CHANNEL_DISABLED",
]);

/** No POST has been sent when beforePost rejects; only explicit availability failures may retry. */
function beforePostFailure(error: unknown): TransportReceipt {
  let code: unknown;
  let status: unknown;
  try {
    if (error !== null && (typeof error === "object" || typeof error === "function")) {
      const record = error as { readonly code?: unknown; readonly status?: unknown };
      code = record.code;
      status = record.status;
    }
  } catch {
    return failed("authorization_changed", false);
  }
  if (typeof code === "string") {
    if (AUTHORIZATION_CHANGE_CODES.has(code)) return failed("authorization_changed", false);
    const mapped = RETRYABLE_BEFORE_POST_CODES.get(code);
    if (mapped !== undefined) return failed(mapped, true);
  }
  if (typeof status === "number" && Number.isInteger(status) && status >= 500 && status <= 599) {
    return failed(httpCode(status), true);
  }
  return failed("authorization_changed", false);
}

function validOpaque(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false;
  if (value !== value.trim()) return false;
  if (/\s/.test(value)) return false;
  if (CONTROL_PATTERN.test(value)) return false;
  return true;
}

function httpCode(status: number): string {
  return Number.isInteger(status) && status >= 100 && status <= 599
    ? "http_" + String(status)
    : "http_error";
}

async function readLimitedText(response: Response, limitBytes: number): Promise<string> {
  const body = response.body;
  if (body === null || body === undefined || typeof body.getReader !== "function") {
    let text: string;
    if (typeof response.text === "function") {
      text = await response.text();
    } else if (typeof response.json === "function") {
      text = JSON.stringify(await response.json());
    } else {
      throw new TypeError("response body unavailable");
    }
    if (Buffer.byteLength(text, "utf8") > limitBytes) throw new TooLargeError();
    return text;
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined && value !== null) {
        total += value.byteLength;
        if (total > limitBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancellation failure
          }
          throw new TooLargeError();
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore release failure
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function limitedRequest(
  request: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  limitBytes: number,
): Promise<FetchOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<FetchOutcome>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      resolve({ kind: "timeout" });
    }, timeoutMs);
  });
  const run = (async (): Promise<FetchOutcome> => {
    try {
      let response: Response;
      try {
        response = await request(url, {
          ...init,
          signal: controller.signal,
          redirect: "error",
        });
      } catch {
        return timedOut ? { kind: "timeout" } : { kind: "error" };
      }
      if (timedOut) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore cancellation failure
        }
        return { kind: "timeout" };
      }
      const contentLength = response.headers?.get?.("content-length");
      if (contentLength !== null && contentLength !== undefined) {
        const parsed = Number(contentLength);
        if (Number.isFinite(parsed) && parsed > limitBytes) {
          try {
            await response.body?.cancel();
          } catch {
            // ignore cancellation failure
          }
          return { kind: "too_large" };
        }
      }
      try {
        const text = await readLimitedText(response, limitBytes);
        return { kind: "response", ok: response.ok, status: response.status, text };
      } catch (error) {
        if (timedOut) return { kind: "timeout" };
        if (error instanceof TooLargeError) return { kind: "too_large" };
        return { kind: "error" };
      }
    } catch {
      return timedOut ? { kind: "timeout" } : { kind: "error" };
    }
  })();
  try {
    return await Promise.race([run, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function parseJson(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function interpretTokenReply(raw: unknown, receivedAt: number): TokenOutcome {
  const bad = (): TokenOutcome => ({
    ok: false,
    receipt: failed("token_bad_response", true),
  });
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad();
  const body = raw as Record<string, unknown>;
  let errcode: unknown;
  let accessToken: unknown;
  let expiresIn: unknown;
  try {
    if (!Object.hasOwn(body, "errcode")) return bad();
    errcode = body.errcode;
    accessToken = Object.hasOwn(body, "access_token") ? body.access_token : undefined;
    expiresIn = Object.hasOwn(body, "expires_in") ? body.expires_in : undefined;
  } catch {
    return bad();
  }
  if (typeof errcode !== "number" || !Number.isInteger(errcode)) return bad();
  if (errcode !== 0) {
    return {
      ok: false,
      receipt: failed("api_error_" + String(errcode), TRANSIENT_API_CODES.has(errcode)),
    };
  }
  if (!validOpaque(accessToken, 2048)) return bad();
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    return bad();
  }
  const ttlMs = Math.floor(expiresIn * 1000);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return bad();
  const skewMs = Math.min(TOKEN_SKEW_CAP_MS, Math.floor(ttlMs / 10));
  return { ok: true, token: accessToken, expiresAt: receivedAt + ttlMs - skewMs };
}

class WecomAppDriver implements Transport {
  readonly name = "wecom-app";
  private readonly corpId: string;
  private readonly agentId: number;
  private readonly workbenchBase: string;
  private readonly secret: () => string;
  private readonly allowlist: () => readonly { readonly account: string; readonly recipient: string }[];
  private readonly now: () => number;
  private readonly request: typeof fetch;
  private readonly releaseChecks?:()=>boolean;
  private token: { readonly token: string; readonly secret: string; readonly expiresAt: number } | null = null;
  private refresh: RefreshFlight | null = null;
  private refreshSeq = 0;

  constructor(options: AppDriverOptions) {
    if (options === null || typeof options !== "object") throw new TypeError("options 无效");
    if (typeof options.corpId !== "string" || !CORP_ID_PATTERN.test(options.corpId)) {
      throw new TypeError("corpId 无效");
    }
    this.corpId = options.corpId;
    if (!Number.isSafeInteger(options.agentId) || options.agentId <= 0) {
      throw new TypeError("agentId 必须为正整数");
    }
    this.agentId = options.agentId;
    this.workbenchBase = fixedWorkbenchUrl(options.workbenchUrl);
    if (typeof options.secret !== "function") throw new TypeError("secret 必须为函数");
    this.secret = options.secret;
    if (typeof options.allowlist !== "function") throw new TypeError("allowlist 必须为函数");
    this.allowlist = options.allowlist;
    if (options.now !== undefined && typeof options.now !== "function") {
      throw new TypeError("now 必须为函数");
    }
    this.now = options.now ?? Date.now;
    if (options.request !== undefined && typeof options.request !== "function") {
      throw new TypeError("request 必须为函数");
    }
    this.releaseChecks=options.releaseChecks;
    this.request = options.request ?? ((input, init) => globalThis.fetch(input, init));
  }

  private readSecret(): string | null {
    try {
      const value = this.secret();
      return validOpaque(value, 512) ? value : null;
    } catch {
      return null;
    }
  }

  private async obtainToken(secret: string): Promise<TokenOutcome> {
    const cached = this.token;
    if (cached !== null && cached.secret === secret && this.now() < cached.expiresAt) {
      return { ok: true, token: cached.token, expiresAt: cached.expiresAt };
    }
    let flight = this.refresh;
    if (flight === null || flight.secret !== secret) {
      const id = ++this.refreshSeq;
      const promise = this.fetchToken(secret).then((outcome) => {
        if (outcome.ok && this.refresh !== null && this.refresh.id === id) {
          this.token = { token: outcome.token, secret, expiresAt: outcome.expiresAt };
        }
        return outcome;
      });
      const created: RefreshFlight = { secret, id, promise };
      this.refresh = created;
      flight = created;
      promise.then(
        () => {
          if (this.refresh !== null && this.refresh.id === id) this.refresh = null;
        },
        () => {
          if (this.refresh !== null && this.refresh.id === id) this.refresh = null;
        },
      );
    }
    return flight.promise;
  }

  private invalidateToken(usedToken: string, secret: string): void {
    if (this.token !== null && this.token.token === usedToken && this.token.secret === secret) {
      this.token = null;
    }
  }

  private async fetchToken(secret: string): Promise<TokenOutcome> {
    try {
      const query = new URLSearchParams([
        ["corpid", this.corpId],
        ["corpsecret", secret],
      ]);
      const outcome = await limitedRequest(
        this.request,
        GET_TOKEN_URL + "?" + query.toString(),
        { method: "GET", redirect: "error" },
        REQUEST_TIMEOUT_MS,
        RESPONSE_LIMIT_BYTES,
      );
      if (outcome.kind === "timeout") {
        return { ok: false, receipt: failed("token_timeout", true) };
      }
      if (outcome.kind === "too_large") {
        return { ok: false, receipt: failed("token_too_large", true) };
      }
      if (outcome.kind === "error") {
        return { ok: false, receipt: failed("token_request_error", true) };
      }
      if (!outcome.ok) {
        return {
          ok: false,
          receipt: failed(
            httpCode(outcome.status),
            outcome.status === 429 || outcome.status >= 500,
          ),
        };
      }
      const parsed = parseJson(outcome.text);
      if (!parsed.ok) {
        return { ok: false, receipt: failed("token_bad_response", true) };
      }
      return interpretTokenReply(parsed.value, this.now());
    } catch {
      return { ok: false, receipt: failed("token_request_error", true) };
    }
  }

  async verifyMember(code: string, assertCurrent: () => void): Promise<string> {
    const unavailable = () => new BztError("WECOM_VERIFY_UNAVAILABLE", "企微身份验证暂不可用", 503);
    if (!validOpaque(code, 512) || Buffer.byteLength(code, "utf8") > 512) {
      throw new BztError("INVALID_INPUT", "企微授权码无效", 400);
    }
    assertCurrent();
    const secret = this.readSecret();
    if (secret === null) throw unavailable();
    const token = await this.obtainToken(secret);
    assertCurrent();
    if (this.readSecret() !== secret) changed();
    if (!token.ok || this.now() >= token.expiresAt) throw unavailable();

    // The authorization code is single-use. Never repeat this request after an ambiguous reply.
    const params = new URLSearchParams({ access_token: token.token, code });
    const response = await limitedRequest(
      this.request, GET_MEMBER_URL + "?" + params,
      { method: "GET", redirect: "error" }, REQUEST_TIMEOUT_MS, RESPONSE_LIMIT_BYTES,
    );
    assertCurrent();
    if (this.readSecret() !== secret) changed();
    if (response.kind !== "response" || !response.ok) throw unavailable();
    const parsed = parseJson(response.text);
    if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
      throw unavailable();
    }
    const { errcode, userid, openid, external_userid } = parsed.value as Record<string, unknown>;
    if (typeof errcode === "number" && INVALID_TOKEN_CODES.has(errcode)) {
      this.invalidateToken(token.token, secret);
      throw unavailable();
    }
    if (typeof errcode === "number" && TRANSIENT_API_CODES.has(errcode)) throw unavailable();
    if (errcode !== 0 || !isValidRecipient(userid) || openid || external_userid) {
      throw new BztError("WECOM_MEMBER_UNVERIFIED", "未核实为本企业企微成员，请重新扫码", 403);
    }
    return userid;
  }

  private checkCurrent(message: OutgoingMessage): TransportReceipt | null {
    if (message.assertCurrent === undefined) return null;
    try {
      message.assertCurrent();
    } catch {
      return failed("canceled", false);
    }
    return null;
  }

  private checkRecipient(message: OutgoingMessage): TransportReceipt | null {
    let recipients: ReadonlyMap<string, string>;
    try {
      recipients = parseAllowlist(this.allowlist());
    } catch {
      return failed("invalid_allowlist", false);
    }
    if (recipients.get(message.account) !== message.recipient) {
      return failed("recipient_not_allowed", false);
    }
    return null;
  }

  private async postPayload(token: string, payload: AppPayload): Promise<PostOutcome> {
    try {
      const query = new URLSearchParams([["access_token", token]]);
      const outcome = await limitedRequest(
        this.request,
        SEND_MESSAGE_URL + "?" + query.toString(),
        {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        REQUEST_TIMEOUT_MS,
        RESPONSE_LIMIT_BYTES,
      );
      if (outcome.kind === "timeout") {
        return { receipt: unknown("timeout"), errcode: null };
      }
      if (outcome.kind === "too_large") {
        return { receipt: unknown("response_too_large"), errcode: null };
      }
      if (outcome.kind === "error") {
        return { receipt: unknown("post_error"), errcode: null };
      }
      if (!outcome.ok) {
        if (outcome.status === 429) {
          return { receipt: failed(httpCode(outcome.status), true), errcode: null };
        }
        if (outcome.status >= 300 && outcome.status <= 399) {
          return { receipt: unknown(httpCode(outcome.status)), errcode: null };
        }
        if (outcome.status >= 500) {
          return { receipt: unknown(httpCode(outcome.status)), errcode: null };
        }
        return { receipt: failed(httpCode(outcome.status), false), errcode: null };
      }
      const parsed = parseJson(outcome.text);
      if (!parsed.ok) {
        return { receipt: unknown("bad_receipt"), errcode: null };
      }
      const analysis = analyzeReply(parsed.value);
      if (analysis.receipt.status === "accepted") {
        return { receipt: analysis.receipt, errcode: analysis.errcode };
      }
      if (analysis.receipt.status === "failed") {
        const retryable =
          analysis.errcode !== null && TRANSIENT_API_CODES.has(analysis.errcode);
        return {
          receipt: { ...analysis.receipt, retryable },
          errcode: analysis.errcode,
        };
      }
      return {
        receipt: { ...analysis.receipt, retryable: false },
        errcode: analysis.errcode,
      };
    } catch {
      return { receipt: unknown("post_error"), errcode: null };
    }
  }

  async welcome(account:string, recipient:string, products:number, events:number, reserve:()=>boolean) {
    const secret=this.readSecret();
    if(!secret) return failed("invalid_secret",false);
    const token=await this.obtainToken(secret);
    if(!token.ok) return token.receipt;
    if(this.readSecret()!==secret || parseAllowlist(this.allowlist()).get(account)!==recipient || !reserve())
      return failed("authorization_changed",false);
    const content="**OpenZenTao · 个人通知已开通**\n\n你已订阅 "+products+" 个产品、"+events+" 类提醒。收到这条消息，说明企业微信通知已打通。\n\n关闭网页后，你仍会收到提醒。\n\n[管理通知]("+this.workbenchBase+")";
    return (await this.postPayload(token.token,{touser:recipient,agentid:this.agentId,msgtype:"markdown",
      markdown:{content},enable_duplicate_check:1,duplicate_check_interval:1800})).receipt;
  }

  async send(message: OutgoingMessage): Promise<TransportReceipt> {
    if (message === null || typeof message !== "object") {
      return failed("invalid_message", false);
    }
    if (message.assertCurrent !== undefined && typeof message.assertCurrent !== "function") {
      return failed("invalid_message", false);
    }
    if (message.beforePost !== undefined && typeof message.beforePost !== "function") {
      return failed("invalid_message", false);
    }
    if (message.commitPost !== undefined && typeof message.commitPost !== "function") {
      return failed("invalid_message", false);
    }
    if (
      typeof message.account !== "string" ||
      typeof message.recipient !== "string" ||
      typeof message.ref !== "string" ||
      !Number.isFinite(message.expiresAt)
    ) {
      return failed("invalid_message", false);
    }
    let recipients: ReadonlyMap<string, string>;
    try {
      recipients = parseAllowlist(this.allowlist());
    } catch {
      return failed("invalid_allowlist", false);
    }
    const recipient = recipients.get(message.account);
    if (recipient === undefined || recipient !== message.recipient) {
      return failed("recipient_not_allowed", false);
    }
    if (this.now() >= message.expiresAt) return failed("expired", false);
    if (!isValidRef(message.ref)) return failed("invalid_ref", false);
    if (typeof message.event !== "string" || (!REAL_EVENTS.has(message.event) && !(message.event==="bug_release_check" && this.releaseChecks?.()===true))) {
      return failed("invalid_event", false);
    }
    const payload = buildAppPayload(
      this.workbenchBase,
      this.agentId,
      recipient,
      message.ref,
      message.event,
      message,
    );
    if (payload === null) return failed("invalid_event", false);

    let secret = this.readSecret();
    if (secret === null) return failed("invalid_secret", false);
    let tokenOutcome = await this.obtainToken(secret);
    if (!tokenOutcome.ok) return tokenOutcome.receipt;
    let recovered = false;
    let expiryRefreshed = false;

    // Synchronous revalidation after every await (token acquisition and beforePost).
    const recheck = (): TransportReceipt | null => {
      const currentSecret = this.readSecret();
      if (currentSecret === null) return failed("invalid_secret", false);
      if (currentSecret !== secret) return failed("authorization_changed", false);
      const recipientGuard = this.checkRecipient(message);
      if (recipientGuard !== null) return recipientGuard;
      if (this.now() >= message.expiresAt) return failed("expired", false);
      return null;
    };

    for (;;) {
      // Token acquisition above is asynchronous; re-check synchronously right before each POST.
      let guard = recheck();
      if (guard !== null) return guard;
      if (this.now() >= tokenOutcome.expiresAt) {
        if (expiryRefreshed) return failed("token_expired", true);
        expiryRefreshed = true;
        this.invalidateToken(tokenOutcome.token, secret);
        const renewed = await this.obtainToken(secret);
        if (!renewed.ok) return renewed.receipt;
        tokenOutcome = renewed;
        guard = recheck();
        if (guard !== null) return guard;
        if (this.now() >= tokenOutcome.expiresAt) return failed("token_expired", true);
      }

      try{await message.beforePost?.();}catch(error){return beforePostFailure(error);}
      guard = recheck();
      if (guard !== null) return guard;
      if (this.now() >= tokenOutcome.expiresAt) {
        if (expiryRefreshed) return failed("token_expired", true);
        expiryRefreshed = true;
        this.invalidateToken(tokenOutcome.token, secret);
        const renewed = await this.obtainToken(secret);
        if (!renewed.ok) return renewed.receipt;
        tokenOutcome = renewed;
        continue;
      }
      const currentGuard = this.checkCurrent(message);
      if (currentGuard !== null) return currentGuard;
      if (message.commitPost !== undefined) {
        let committed: boolean;
        try {
          committed = message.commitPost();
        } catch {
          return failed("canceled", false);
        }
        if (!committed) return failed("quota", true);
      }

      const posted = await this.postPayload(tokenOutcome.token, payload);
      if (
        posted.receipt.status === "failed" &&
        posted.errcode !== null &&
        INVALID_TOKEN_CODES.has(posted.errcode)
      ) {
        if (recovered) return posted.receipt;
        this.invalidateToken(tokenOutcome.token, secret);
        const nextSecret = this.readSecret();
        if (nextSecret === null) return failed("invalid_secret", false);
        secret = nextSecret;
        const refreshed = await this.obtainToken(secret);
        if (!refreshed.ok) return refreshed.receipt;
        tokenOutcome = refreshed;
        recovered = true;
        continue;
      }
      return posted.receipt;
    }
  }
}

/** Real WeCom self-built app driver. The app token stays in this process. */
export function createAppDriver(options: AppDriverOptions): Transport & {
  welcome: WecomAppDriver["welcome"];
  verifyMember(code: string, assertCurrent: () => void): Promise<string>;
} {
  return new WecomAppDriver(options);
}
