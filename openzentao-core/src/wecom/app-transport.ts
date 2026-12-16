import { createHash } from "node:crypto";
import type { EventKind, Settings } from "./settings.js";
import type { OutgoingMessage, Transport, TransportReceipt } from "./transport.js";

export type AppTextCard = {
  readonly title: string;
  readonly description: string;
  readonly url: string;
  readonly btntxt: string;
};

export type AppPayload = {
  readonly touser: string;
  readonly msgtype: "textcard";
  readonly agentid: number;
  readonly textcard: AppTextCard;
  readonly enable_duplicate_check: 1;
  readonly duplicate_check_interval: 1800;
};

const accountPattern = /^[a-zA-Z0-9_.@-]{1,60}$/;
const recipientPattern = /^[a-zA-Z0-9_.-][a-zA-Z0-9_.@-]{0,63}$/;
const refPattern = /^[A-Za-z0-9_-]{24,128}$/;
const controlPattern = /[\u0000-\u001f\u007f]/;
const authorityPattern = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/;

const POST_TIMEOUT_MS = 10_000;
const BTN_TEXT = "重新登录";
const INVALID_KEYS = ["invaliduser", "invalidparty", "invalidtag", "unlicenseduser"] as const;

const noticeCopy: Record<EventKind, { readonly title: string; readonly description: string }> = {
  task_due: {
    title: "任务到期提醒",
    description: "您有任务即将到期，请重新登录工作台查看。",
  },
  task_rescheduled: {
    title: "任务排期变更",
    description: "您有任务排期已调整，请重新登录工作台查看。",
  },
  design_handoff: {
    title: "设计交接待处理",
    description: "您有设计交接待处理，请重新登录工作台查看。",
  },
  bug_release_check: {
    title: "缺陷发布核对",
    description: "您有缺陷发布待核对，请重新登录工作台查看。",
  },
};

function fixedWorkbenchUrl(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value !== value.trim()) {
    throw new TypeError("workbenchUrl 无效");
  }
  if (controlPattern.test(value)) throw new TypeError("workbenchUrl 含控制字符");
  if (value.includes("?") || value.includes("#")) {
    throw new TypeError("workbenchUrl 不得包含查询或片段");
  }
  const authority = authorityPattern.exec(value)?.[1];
  if (authority === undefined || authority.includes("@")) {
    throw new TypeError("workbenchUrl 不得包含用户信息");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError("workbenchUrl 无效");
  }
  if (parsed.protocol !== "https:") throw new TypeError("workbenchUrl 必须为 HTTPS");
  if (parsed.username !== "" || parsed.password !== "") {
    throw new TypeError("workbenchUrl 不得包含用户信息");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new TypeError("workbenchUrl 不得包含查询或片段");
  }
  return parsed.href;
}

function presentNonEmpty(body: Record<string, unknown>, key: string): boolean {
  if (!Object.hasOwn(body, key)) return false;
  const value = body[key];
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function interpretReply(raw: unknown): TransportReceipt {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { status: "unknown", code: "bad_receipt" };
  }
  const body = raw as Record<string, unknown>;
  let errcode: unknown;
  let msgid: unknown;
  let invalid: boolean;
  try {
    if (!Object.hasOwn(body, "errcode")) return { status: "unknown", code: "bad_receipt" };
    errcode = body.errcode;
    msgid = Object.hasOwn(body, "msgid") ? body.msgid : undefined;
    invalid = INVALID_KEYS.some((key) => presentNonEmpty(body, key));
  } catch {
    return { status: "unknown", code: "bad_receipt" };
  }
  if (typeof errcode !== "number" || !Number.isInteger(errcode)) {
    return { status: "unknown", code: "bad_receipt" };
  }
  if (errcode !== 0) return { status: "failed", code: "api_error_" + String(errcode) };
  if (invalid) return { status: "failed", code: "invalid_recipient" };
  if (typeof msgid !== "string" || msgid.trim().length === 0) {
    return { status: "unknown", code: "bad_receipt" };
  }
  return {
    status: "accepted",
    receiptId:
      "wxapp-" + createHash("sha256").update("wecom-app:" + msgid, "utf8").digest("hex"),
  };
}

export class WecomAppTransport implements Transport {
  readonly name = "wecom-app";
  private readonly agentId: number;
  private readonly workbenchBase: string;
  private readonly recipientsByAccount: ReadonlyMap<string, string>;
  private readonly post: (
    body: Readonly<AppPayload>,
    signal: AbortSignal,
  ) => Promise<unknown>;
  private readonly now: () => number;

  constructor(
    options: {
      agentId: number;
      workbenchUrl: string;
      allowlist: readonly { account: string; recipient: string }[];
    },
    post: (body: Readonly<AppPayload>, signal: AbortSignal) => Promise<unknown>,
    now: () => number = Date.now,
  ) {
    if (options === null || typeof options !== "object") throw new TypeError("options 无效");
    if (!Number.isSafeInteger(options.agentId) || options.agentId <= 0) {
      throw new TypeError("agentId 必须为正整数");
    }
    this.agentId = options.agentId;
    this.workbenchBase = fixedWorkbenchUrl(options.workbenchUrl);
    if (typeof post !== "function") throw new TypeError("post 必须由可信宿主注入");
    this.post = post;
    if (typeof now !== "function") throw new TypeError("now 必须为函数");
    this.now = now;
    if (!Array.isArray(options.allowlist)) throw new TypeError("allowlist 必须为数组");
    const mapping = new Map<string, string>();
    const recipients = new Set<string>();
    for (const entry of options.allowlist) {
      if (entry === null || typeof entry !== "object") throw new TypeError("白名单条目无效");
      const { account, recipient } = entry;
      if (typeof account !== "string" || !accountPattern.test(account)) {
        throw new TypeError("白名单账号无效");
      }
      if (
        typeof recipient !== "string" ||
        !recipientPattern.test(recipient) ||
        recipient.toLowerCase().includes("@all")
      ) {
        throw new TypeError("白名单收件人无效");
      }
      if (mapping.has(account)) throw new Error("白名单账号重复");
      if (recipients.has(recipient)) throw new Error("白名单收件人重复");
      mapping.set(account, recipient);
      recipients.add(recipient);
    }
    this.recipientsByAccount = mapping;
  }

  async send(message: OutgoingMessage): Promise<TransportReceipt> {
    if (message === null || typeof message !== "object") {
      return { status: "failed", code: "invalid_message" };
    }
    if (
      typeof message.account !== "string" ||
      typeof message.recipient !== "string" ||
      typeof message.ref !== "string" ||
      !Number.isFinite(message.expiresAt)
    ) {
      return { status: "failed", code: "invalid_message" };
    }
    const recipient = this.recipientsByAccount.get(message.account);
    if (recipient === undefined || recipient !== message.recipient) {
      return { status: "failed", code: "recipient_not_allowed" };
    }
    if (this.now() >= message.expiresAt) return { status: "failed", code: "expired" };
    if (!refPattern.test(message.ref)) return { status: "failed", code: "invalid_ref" };
    const copy = Object.hasOwn(noticeCopy, message.event)
      ? noticeCopy[message.event]
      : undefined;
    if (copy === undefined) return { status: "failed", code: "invalid_event" };

    const textcard = Object.freeze({
      title: copy.title,
      description: copy.description,
      url: this.workbenchBase + "#ref=" + message.ref,
      btntxt: BTN_TEXT,
    });
    const payload: Readonly<AppPayload> = Object.freeze({
      touser: recipient,
      msgtype: "textcard" as const,
      agentid: this.agentId,
      textcard,
      enable_duplicate_check: 1 as const,
      duplicate_check_interval: 1800 as const,
    });

    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error("timeout"));
        controller.abort();
      }, POST_TIMEOUT_MS);
    });
    const post = this.post;
    let raw: unknown;
    try {
      raw = await Promise.race([
        post(payload, controller.signal),
        deadline,
      ]);
    } catch {
      return { status: "unknown", code: timedOut ? "timeout" : "post_error" };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return interpretReply(raw);
  }
}

/** Exercise the actual single-recipient card and receipt mapping offline. No HTTP client is installed. */
export function simulatedApp(settings:()=>Settings,now:()=>number): Transport {
  return {
    name:"simulated",
    async send(message) {
      const current=settings();
      if(current.channel!=="simulated")return {status:"failed",code:"disabled"};
      const app=new WecomAppTransport({
        agentId:1,workbenchUrl:"https://workbench.example.invalid/",
        allowlist:current.recipients.map(r=>({account:r.account,recipient:r.externalId})),
      },async payload=>({
        errcode:0,msgid:createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
      }),now);
      const receipt=await app.send(message);
      if(receipt.status==="accepted" && receipt.receiptId)
        receipt.receiptId=receipt.receiptId.replace(/^wxapp-/,"sim-card-");
      return receipt;
    },
  };
}
