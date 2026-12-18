import { renderNotice } from "./templates.js";
import { createHash } from "node:crypto";
import type { Settings } from "./settings.js";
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
} | {
  readonly touser:string;
  readonly agentid:number;
  readonly msgtype:"markdown";
  readonly markdown:{readonly content:string};
  readonly enable_duplicate_check:1;
  readonly duplicate_check_interval:1800;
};

const accountPattern = /^[a-zA-Z0-9_.@-]{1,60}$/;
const recipientPattern = /^[a-zA-Z0-9_.-][a-zA-Z0-9_.@-]{0,63}$/;
const refPattern = /^[A-Za-z0-9_-]{24,128}$/;
const controlPattern = /[\u0000-\u001f\u007f]/;
const authorityPattern = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/;

const POST_TIMEOUT_MS = 10_000;
const BTN_TEXT = "重新登录";
const INVALID_KEYS = ["invaliduser", "invalidparty", "invalidtag", "unlicenseduser"] as const;

export type AppEventCopy = { readonly title: string; readonly description: string };

const noticeCopy = new Map<string, AppEventCopy>([
  [
    "task_due",
    {
      title: "任务到期提醒",
      description: "您有任务即将到期，请重新登录工作台查看。",
    },
  ],
  [
    "task_rescheduled",
    {
      title: "任务排期变更",
      description: "您有任务排期已调整，请重新登录工作台查看。",
    },
  ],
  [
    "design_handoff",
    {
      title: "设计交接待处理",
      description: "您有设计交接待处理，请重新登录工作台查看。",
    },
  ],
  [
    "bug_release_check",
    {
      title: "缺陷发布核对",
      description: "您有缺陷发布待核对，请重新登录工作台查看。",
    },
  ],
  [
    "bug_accepted",
    {
      title: "缺陷已受理",
      description: "您反馈的问题已确认为缺陷并受理，请重新登录工作台查看。",
    },
  ],
  [
    "task_digest",
    {
      title: "任务摘要提醒",
      description: "您有任务摘要待查看，请重新登录工作台查看。",
    },
  ],
  [
    "task_today",
    {
      title: "今日任务提醒",
      description: "您有今日任务待处理，请重新登录工作台查看。",
    },
  ],
  [
    "task_overdue",
    {
      title: "任务逾期提醒",
      description: "您有任务已逾期，请重新登录工作台查看。",
    },
  ],
  [
    "task_assigned",
    {
      title: "任务指派提醒",
      description: "您有新的任务指派，请重新登录工作台查看。",
    },
  ],
  [
    "manager_rescheduled",
    {
      title: "管理排期调整",
      description: "您有任务排期已被调整，请重新登录工作台查看。",
    },
  ],
]);

export function fixedWorkbenchUrl(value: string): string {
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

export function isValidRecipient(value: unknown): value is string {
  return typeof value === "string" && recipientPattern.test(value) && !value.toLowerCase().includes("@all");
}

export function parseAllowlist(
  allowlist: readonly { account: string; recipient: string }[],
): ReadonlyMap<string, string> {
  if (!Array.isArray(allowlist)) throw new TypeError("allowlist 必须为数组");
  const mapping = new Map<string, string>();
  const recipients = new Set<string>();
  for (const entry of allowlist) {
    if (entry === null || typeof entry !== "object") throw new TypeError("白名单条目无效");
    const { account, recipient } = entry;
    if (typeof account !== "string" || !accountPattern.test(account)) {
      throw new TypeError("白名单账号无效");
    }
    if (!isValidRecipient(recipient)) {
      throw new TypeError("白名单收件人无效");
    }
    if (mapping.has(account)) throw new Error("白名单账号重复");
    if (recipients.has(recipient.toLowerCase())) throw new Error("白名单收件人重复");
    mapping.set(account, recipient);
    recipients.add(recipient.toLowerCase());
  }
  return mapping;
}

export function isValidRef(ref: string): boolean {
  return refPattern.test(ref);
}

export function appEventCopy(event: unknown): AppEventCopy | undefined {
  return typeof event === "string" ? noticeCopy.get(event) : undefined;
}

export function buildAppPayload(
  workbenchBase: string,
  agentId: number,
  recipient: string,
  ref: string,
  event: unknown,
  message?: OutgoingMessage,
): AppPayload | null {
  const copy = appEventCopy(event);
  if (copy === undefined) return null;
  const label=message?.approvedProduct;
  const summary=label && event==="bug_accepted" && message.target.kind==="bug" &&
    Number.isSafeInteger(message.target.id) && message.target.id>0 && /^[\p{L}\p{N} _（）()-]{1,48}$/u.test(label)
    ? label+"，您反馈的问题已确认为 Bug #"+message.target.id+"，已受理。" : undefined;
  if(message && (message.template || message.minimalOnly)){
    const bug=event==="bug_accepted" || event==="bug_release_check";
    if(message.minimalOnly && !bug)return null;
    const kind=bug?"bug":event==="task_digest"?"digest":event==="design_handoff"?"story":"task";
    if(message.target.kind!==kind || !Number.isSafeInteger(message.target.id) ||
      (kind!=="digest" && message.target.id<1))return null;
    const fields=bug?{...(message.minimalOnly?{omitLink:true}:message.template),product:label}:message.template!;
    const content=renderNotice(message.event,message.target.id,fields,
      message.minimalOnly?undefined:workbenchBase+"#ref="+ref);
    if(!content)return null;
    return Object.freeze({touser:recipient,agentid:agentId,msgtype:"markdown" as const,markdown:Object.freeze({content}),
      enable_duplicate_check:1 as const,duplicate_check_interval:1800 as const});
  }
  const textcard = Object.freeze({
    title: copy.title,
    description: summary?summary+"请重新登录工作台查看。":copy.description,
    url: workbenchBase + "#ref=" + ref,
    btntxt: BTN_TEXT,
  });
  return Object.freeze({
    touser: recipient,
    msgtype: "textcard" as const,
    agentid: agentId,
    textcard,
    enable_duplicate_check: 1 as const,
    duplicate_check_interval: 1800 as const,
  });
}

function presentNonEmpty(body: Record<string, unknown>, key: string): boolean {
  if (!Object.hasOwn(body, key)) return false;
  const value = body[key];
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export type ReplyAnalysis = {
  readonly receipt: TransportReceipt;
  readonly errcode: number | null;
};

export function analyzeReply(raw: unknown): ReplyAnalysis {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { receipt: { status: "unknown", code: "bad_receipt" }, errcode: null };
  }
  const body = raw as Record<string, unknown>;
  let errcode: unknown;
  let msgid: unknown;
  let invalid: boolean;
  try {
    if (!Object.hasOwn(body, "errcode")) {
      return { receipt: { status: "unknown", code: "bad_receipt" }, errcode: null };
    }
    errcode = body.errcode;
    msgid = Object.hasOwn(body, "msgid") ? body.msgid : undefined;
    invalid = INVALID_KEYS.some((key) => presentNonEmpty(body, key));
  } catch {
    return { receipt: { status: "unknown", code: "bad_receipt" }, errcode: null };
  }
  if (typeof errcode !== "number" || !Number.isInteger(errcode)) {
    return { receipt: { status: "unknown", code: "bad_receipt" }, errcode: null };
  }
  if (errcode !== 0) {
    return {
      receipt: { status: "failed", code: "api_error_" + String(errcode) },
      errcode,
    };
  }
  if (invalid) {
    return { receipt: { status: "failed", code: "invalid_recipient" }, errcode };
  }
  if (typeof msgid !== "string" || msgid.trim().length === 0) {
    return { receipt: { status: "unknown", code: "bad_receipt" }, errcode };
  }
  return {
    receipt: {
      status: "accepted",
      receiptId:
        "wxapp-" + createHash("sha256").update("wecom-app:" + msgid, "utf8").digest("hex"),
    },
    errcode,
  };
}

export class WecomAppTransport implements Transport {
  readonly name = "injected-card";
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
    this.recipientsByAccount = parseAllowlist(options.allowlist);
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
    if (!isValidRef(message.ref)) return { status: "failed", code: "invalid_ref" };
    const payload = buildAppPayload(
      this.workbenchBase,
      this.agentId,
      recipient,
      message.ref,
      message.event,
      message,
    );
    if (payload === null) return { status: "failed", code: "invalid_event" };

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
      try{message.assertCurrent?.();}catch{return {status:"failed",code:"canceled",retryable:false};}
      raw = await Promise.race([
        post(payload, controller.signal),
        deadline,
      ]);
    } catch {
      return { status: "unknown", code: timedOut ? "timeout" : "post_error" };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return analyzeReply(raw).receipt;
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
