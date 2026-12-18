import { randomBytes } from "node:crypto";
import { schemas, type Change, type Input } from "../core/catalog.js";
import { digestDetail, feedbackProof, parseEventState, type EventState } from "./facts.js";
import { ContextView, validateEvent, type EventRow, type ObjectKind } from "./event-view.js";
import { Discovery, initDiscovery, type Candidate, type Destination } from "./discovery.js";
import { blockingNoticeGaps } from "./notice-gaps.js";
import { dayAt, isQuiet as inQuiet, resolvePolicy } from "./schedule.js";
import { BztError, denied } from "../core/errors.js";
import type { Context, Output } from "../core/model.js";
import { allows } from "../core/policy.js";
import type { Store } from "../core/store.js";
import { changed, hash, type Authority } from "../core/trust.js";
import { query } from "../domain/query.js";
import { deadlineAction, type DeadlineProbe } from "../domain/util.js";
import type { Channel } from "../services/application.js";
import { demoSettings, eventKinds, selfServiceSettingsSchema, settingsSchema } from "./settings.js";
import type { EventKind, RecipientSettings, Settings } from "./settings.js";
import { SimulatedTransport } from "./transport.js";
import type { OutgoingMessage, Transport, TransportReceipt } from "./transport.js";

export { demoSettings, settingsSchema, selfServiceSettingsSchema, eventKinds } from "./settings.js";
export type { EventKind, RecipientSettings, Settings } from "./settings.js";
export { isTeamNoticeConfig, teamNotice } from "./team.js";
export type { TeamNoticeRuntime } from "./team.js";
export { openSelfServiceWecom } from "./self-service.js";
export type { SelfServiceProjection, SelfServiceWecomOptions } from "./self-service.js";
export { SimulatedTransport } from "./transport.js";
export type { OutgoingMessage, Transport, TransportReceipt } from "./transport.js";

export type WecomOptions = { team?: boolean; selfService?: boolean; personalAuthority?: Authority };

type MessageStatus = "pending" | "retry" | "accepted" | "failed" | "unknown" | "expired" | "canceled";

type MessageRow = {
  id: string;
  account: string;
  recipient_session: string;
  external_id: string;
  event_kind: EventKind;
  event_key: string;
  source: string;
  event_state: string;
  object_kind: ObjectKind;
  object_id: number;
  product_id: number;
  title: string;
  body: string;
  ref: string;
  status: MessageStatus;
  attempts: number;
  next_attempt_at: number;
  expires_at: number;
  link_expires_at: number;
  created_at: number;
  receipt_status: string | null;
  receipt_code: string | null;
  receipt_id: string | null;
  receipt_at: number | null;
};

type OutboxRow = {
  id: string;
  actor: string;
  kind: string;
  object_id: number;
  product_id: number;
  created: number;
};

type RecipientRuntime = {
  cfg: RecipientSettings;
  sessionId: string | null;
  ctx: Context | null;
  state: "ready" | "transient" | "revoked";
  gap?: string;
  view?: ContextView;
};

type CollectorState = {
  state: "ready" | "transient" | "revoked";
  ctx: Context | null;
};

export type TickResult = {
  ok: boolean;
  status: string;
  generated: number;
  sent: number;
  accepted: number;
  failed: number;
  canceled: number;
  expired: number;
  gaps: string[];
};

const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_RECEIPT_ID = /^[A-Za-z0-9_.-]{1,80}$/;
const SAFE_TRANSPORT = /^[A-Za-z0-9_.-]{1,32}$/;

const safeCode = (value: unknown, fallback: string | null): string | null =>
  typeof value === "string" && SAFE_CODE.test(value) ? value : fallback;
const safeReceiptId = (value: unknown): string | null =>
  typeof value === "string" && SAFE_RECEIPT_ID.test(value) ? value : null;
const safeTransport = (value: unknown): string =>
  typeof value === "string" && SAFE_TRANSPORT.test(value) ? value : "transport";

const str = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));
const num = (value: unknown): number => (typeof value === "number" ? value : Number(value ?? 0));
const nullableStr = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const nullableNum = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

function toMessageRow(raw: Record<string, unknown>): MessageRow {
  return {
    id: str(raw.id),
    account: str(raw.account),
    recipient_session: str(raw.recipient_session),
    external_id: str(raw.external_id),
    event_kind: str(raw.event_kind) as EventKind,
    event_key: str(raw.event_key),
    source: str(raw.source),
    event_state: str(raw.event_state),
    object_kind: str(raw.object_kind) as ObjectKind,
    object_id: num(raw.object_id),
    product_id: num(raw.product_id),
    title: str(raw.title),
    body: str(raw.body),
    ref: str(raw.ref),
    status: str(raw.status) as MessageStatus,
    attempts: num(raw.attempts),
    next_attempt_at: num(raw.next_attempt_at),
    expires_at: num(raw.expires_at),
    link_expires_at: num(raw.link_expires_at),
    created_at: num(raw.created_at),
    receipt_status: nullableStr(raw.receipt_status),
    receipt_code: nullableStr(raw.receipt_code),
    receipt_id: nullableStr(raw.receipt_id),
    receipt_at: nullableNum(raw.receipt_at),
  };
}

function isRevocation(error: unknown): boolean {
  return error instanceof BztError &&
    ["UNAUTHORIZED", "AUTH_CHANGED", "NOT_VISIBLE", "FORBIDDEN"].includes(error.code);
}

function addGap(gaps: string[], value: string): void {
  if (!gaps.includes(value)) gaps.push(value);
}

function classifyCheckError(error: unknown): { state: "revoked" | "stale" | "unavailable"; gap: string } {
  if (error instanceof BztError) {
    if (["UNAUTHORIZED", "AUTH_CHANGED"].includes(error.code)) {
      return { state: "revoked", gap: "RECIPIENT_UNAVAILABLE" };
    }
    if (["NOT_VISIBLE", "FORBIDDEN"].includes(error.code)) {
      return { state: "stale", gap: "" };
    }
    if (error.code === "SOURCE_UNAVAILABLE") {
      return { state: "unavailable", gap: "SNAPSHOT_PARTIAL" };
    }
    if (error.code === "SNAPSHOT_TRUNCATED") {
      return { state: "unavailable", gap: "SNAPSHOT_TRUNCATED" };
    }
    if (["UPSTREAM_UNAVAILABLE", "TRUNCATED", "RESULT_CHANGED", "TASK_DEADLINE_HISTORY_INCOMPLETE"].includes(error.code)) {
      return { state: "unavailable", gap: error.code };
    }
    return { state: "unavailable", gap: "SNAPSHOT_PARTIAL" };
  }
  return { state: "unavailable", gap: "SNAPSHOT_PARTIAL" };
}

export class Wecom implements Channel {
  private readonly transport: Transport;
  private readonly instanceId = randomBytes(12).toString("base64url");
  private readonly team: boolean;
  private readonly selfService: boolean;
  private readonly personalAuthority: Authority;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly auth: Authority,
    private readonly settings: () => Settings,
    transport?: Transport,
    private readonly nativeOrigin?:string,
    options?: WecomOptions,
  ) {
    this.transport = transport ?? new SimulatedTransport();
    this.team = options?.team === true;
    this.selfService = options?.selfService === true;
    this.personalAuthority = options?.personalAuthority ?? auth;
    this.migrate();
  }

  private needsCollector(event:EventKind){
    return !this.selfService && (this.auth.gateway.mode==="production" || (event!=="task_rescheduled" && event!=="design_handoff"));
  }

  private validEvent(view: ContextView, row: EventRow, state: EventState, settings: Settings, now: number, collector = false) {
    const scope = this.selfService ? { ...settings, collector: row.account } : settings;
    return validateEvent(view, row, state, scope, now, collector, this.team);
  }

  private migrate(): void {
    initDiscovery(this.store);
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS wecom_messages (
        id TEXT PRIMARY KEY,
        account TEXT NOT NULL,
        recipient_session TEXT NOT NULL,
        external_id TEXT NOT NULL DEFAULT '',
        event_kind TEXT NOT NULL,
        event_key TEXT NOT NULL,
        event_state TEXT NOT NULL DEFAULT '',
        object_kind TEXT NOT NULL,
        object_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        ref TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        link_expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        receipt_status TEXT,
        receipt_code TEXT,
        receipt_id TEXT,
        receipt_at INTEGER,
        claim_id TEXT,
        claimed_at INTEGER,
        claim_stage TEXT,
        UNIQUE(account, event_key)
      );
      CREATE INDEX IF NOT EXISTS wecom_messages_account ON wecom_messages(account, created_at);
      CREATE TABLE IF NOT EXISTS wecom_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        transport TEXT NOT NULL,
        status TEXT NOT NULL,
        code TEXT,
        receipt_id TEXT,
        at INTEGER NOT NULL,
        UNIQUE(message_id, attempt)
      );
      CREATE TABLE IF NOT EXISTS wecom_quota (
        message_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY(message_id, attempt)
      );
      CREATE INDEX IF NOT EXISTS wecom_quota_at ON wecom_quota(at);
    `);
    const columns = new Set(
      this.store.db.prepare("PRAGMA table_info(wecom_messages)").all()
        .map((row) => str((row as Record<string, unknown>).name)),
    );
    const additions: Array<[string, string]> = [
      ["source", "TEXT NOT NULL DEFAULT ''"],
      ["external_id", "TEXT NOT NULL DEFAULT ''"],
      ["event_state", "TEXT NOT NULL DEFAULT ''"],
      ["claim_id", "TEXT"],
      ["claimed_at", "INTEGER"],
      ["claim_stage", "TEXT"],
    ];
    for (const [name, definition] of additions) {
      if (!columns.has(name)) {
        this.store.db.exec(`ALTER TABLE wecom_messages ADD COLUMN ${name} ${definition}`);
      }
    }
    this.store.db.exec("CREATE INDEX IF NOT EXISTS wecom_messages_pending ON wecom_messages(status, claim_id)");
  }

  private currentSettings(): Settings | null {
    try {
      const schema = this.selfService ? selfServiceSettingsSchema : settingsSchema;
      const settings = schema.parse(this.settings());
      if(settings.channel!=="disabled" && (settings.channel==="wecom")!==(this.transport.name==="wecom-app"))return null;
      return settings;
    } catch {
      return null;
    }
  }

  private instance(settings:Settings){
    const g=this.auth.gateway;
    return hash(JSON.stringify([...(this.selfService?["self-service"]:this.team?["team"]:[]),
      g.mode,"base" in g?g.base:null,settings.channel,settings.app?.corpId,settings.app?.agentId]));
  }
  eventSource():string|undefined {
    const settings=this.currentSettings();
    return settings && settings.channel!=="disabled"?this.instance(settings):undefined;
  }
  private inSource(row:MessageRow,settings:Settings){
    // Legacy simulated receipts remain inspectable. Never replay them on a live channel.
    return row.source===this.instance(settings) || (!row.source && settings.channel==="simulated");
  }
  reserveWelcome(id:string,settings:Settings,now:number){
    if(this.quotaExhausted(now,settings))return false;
    return this.store.db.prepare("INSERT OR IGNORE INTO wecom_quota VALUES(?,1,?)").run("welcome:"+id,now).changes===1;
  }

  private quotaExhausted(now: number, settings: Settings): boolean {
    const {windowMs,max} = settings.limits.quota;
    if(max==="unlimited")return this.auth.gateway.mode!=="production";
    const start = this.auth.gateway.mode==="production" ? now-windowMs : Math.floor(now / windowMs) * windowMs;
    const lifetime=settings.limits.quota.lifetimeMax;
    if(lifetime!==undefined && Number(this.store.db.prepare("SELECT count(*) n FROM wecom_quota").get()!.n)>=lifetime)
      return true;
    // A token refresh reserves a second POST under the original message id plus ".refresh".
    // Keep both reservations, but attribute them to the same source as the original message.
    const row = this.store.db.prepare(`
      SELECT COUNT(*) AS n FROM (
        SELECT message_id, attempt FROM wecom_quota WHERE at >= ?
        UNION
        SELECT r.message_id, r.attempt FROM wecom_receipts r
        WHERE r.at >= ? AND r.transport <> 'wecom-app' AND NOT EXISTS (
          SELECT 1 FROM wecom_quota q WHERE q.message_id = r.message_id AND q.attempt = r.attempt
        )
      ) AS usage
      JOIN wecom_messages m ON m.id = replace(usage.message_id, '.refresh', '')
      WHERE m.source = ? OR (m.source = '' AND ? = 'simulated')
    `).get(start, start, this.instance(settings), settings.channel);
    const welcomes=this.selfService?Number(this.store.db.prepare("SELECT count(*) n FROM wecom_quota WHERE at>=? AND message_id LIKE 'welcome:%'").get(start)!.n):0;
    return Number(row ? row.n : 0)+welcomes>=max;
  }

  /** Called once when this process owns the data directory exclusively. */
  recoverInterrupted(): { unknown: number; released: number } {
    let unknown = 0;
    let released = 0;
    const current = this.currentSettings();
    if (!current) return {unknown, released};
    // A restart during an emergency stop must still settle claims from the pinned app.
    const settings: Settings = this.selfService && current.channel === "disabled" && current.app
      ? { ...current, channel: "wecom" } : current;
    if (settings.channel === "disabled") return {unknown, released};
    this.store.transaction(() => {
      const rows = this.store.db.prepare(
        `SELECT * FROM wecom_messages WHERE claim_id IS NOT NULL AND claim_id <> ''
         AND (source = ? OR (source = '' AND ? = 'simulated'))`,
      ).all(this.instance(settings), settings.channel) as Record<string, unknown>[];
      for (const raw of rows) {
        const id = str(raw.id);
        const claimId = str(raw.claim_id);
        const status = str(raw.status);
        const stage = raw.claim_stage === null || raw.claim_stage === undefined ? null : str(raw.claim_stage);
        const attempts = num(raw.attempts);
        const attempt = attempts + 1;
        const claimedAt = nullableNum(raw.claimed_at) ?? this.auth.time();
        const reservation = this.store.db.prepare(
          "SELECT at FROM wecom_quota WHERE message_id = ? AND attempt = ?",
        ).get(id, attempt) as Record<string, unknown> | undefined;
        if (stage === "prepared" && !reservation && (status === "pending" || status === "retry")) {
          const cleared = this.store.db.prepare(
            "UPDATE wecom_messages SET claim_id = NULL, claimed_at = NULL, claim_stage = NULL WHERE id = ? AND claim_id = ?",
          ).run(id, claimId);
          if (Number(cleared.changes) > 0) released++;
          continue;
        }
        const receiptAt = reservation ? num(reservation.at) : claimedAt;
        if (!reservation) {
          this.store.db.prepare(
            "INSERT OR IGNORE INTO wecom_quota (message_id, attempt, at) VALUES (?, ?, ?)",
          ).run(id, attempt, receiptAt);
        }
        const code = "RECOVERED_UNKNOWN";
        this.store.db.prepare(`
          INSERT OR IGNORE INTO wecom_receipts (message_id, attempt, transport, status, code, receipt_id, at)
          VALUES (?, ?, ?, 'unknown', ?, NULL, ?)
        `).run(id, attempt, safeTransport(this.transport.name ?? "simulated"), code, receiptAt);
        const updated = this.store.db.prepare(`
          UPDATE wecom_messages
          SET status = 'unknown', attempts = ?, next_attempt_at = 0, receipt_status = 'unknown',
              receipt_code = ?, receipt_id = NULL, receipt_at = ?, claim_id = NULL, claimed_at = NULL,
              claim_stage = NULL
          WHERE id = ? AND claim_id = ?
        `).run(attempt, code, receiptAt, id, claimId);
        if (Number(updated.changes) > 0) unknown++;
      }
    });
    return { unknown, released };
  }

  private reserveQuota(
    messageId: string,
    attempt: number,
    claimId: string,
    settings: Settings,
    quiet?: { from: string; to: string },
    refresh = false,
  ): { status: "reserved"; at: number } | { status: "quota" | "expired" | "lost" | "quiet" } {
    return this.store.transaction(() => {
      const now = this.auth.time();
      if (quiet && inQuiet(quiet, now)) return { status: "quiet" } as const;
      const row = this.store.db.prepare(
        "SELECT status, claim_id, attempts, next_attempt_at, expires_at, link_expires_at FROM wecom_messages WHERE id = ?",
      ).get(messageId) as Record<string, unknown> | undefined;
      if (!row || str(row.claim_id) !== claimId || num(row.attempts) !== attempt - 1 ||
          !["pending", "retry"].includes(str(row.status))) {
        return { status: "lost" } as const;
      }
      if (now >= num(row.expires_at) || now >= num(row.link_expires_at)) {
        return { status: "expired" } as const;
      }
      if (now < num(row.next_attempt_at)) return { status: "lost" } as const;
      if (this.quotaExhausted(now, settings)) {
        return { status: "quota" } as const;
      }
      const marked = this.store.db.prepare(
        "UPDATE wecom_messages SET claim_stage = 'sending' WHERE id = ? AND claim_id = ?",
      ).run(messageId, claimId);
      if (Number(marked.changes) !== 1) return { status: "lost" } as const;
      const inserted = this.store.db.prepare(
        "INSERT OR IGNORE INTO wecom_quota (message_id, attempt, at) VALUES (?, ?, ?)",
      ).run(refresh?messageId+".refresh":messageId, attempt, now);
      if (Number(inserted.changes) !== 1) throw new Error("额度预占冲突");
      return { status: "reserved", at: now } as const;
    });
  }

  private attachDeliveryAssertion(
    output: Output,
    settingsSnapshot: string,
    account: string,
    recipient: Context,
    recipientSession: string,
    rows: MessageRow[],
  ): Output {
    const assertDelivery = (): void => {
      const now = this.auth.time();
      try {
        this.auth.assertCurrent(recipient.principal);
        const binding = this.auth.internal(account, "recipient");
        if (binding.principal.sessionId !== recipientSession ||
            binding.principal.sessionId !== recipient.principal.sessionId) {
          throw new BztError("RECIPIENT_UNAUTHORIZED", "接收身份不可用", 403);
        }
        this.auth.assertCurrent(binding.principal);
      } catch (error) {
        if (error instanceof BztError && error.code === "RECIPIENT_UNAUTHORIZED") throw error;
        throw new BztError("RECIPIENT_UNAUTHORIZED", "接收身份不可用", 403);
      }
      const settings = this.currentSettings();
      if (!settings || settings.channel === "disabled") changed();
      if (JSON.stringify(settings) !== settingsSnapshot) changed();
      for (const row of rows) {
        const cfg = this.subscription(settings, row.account, row.event_kind, row.product_id);
        if (!cfg || row.external_id !== cfg.externalId || row.recipient_session !== recipientSession) {
          changed();
        }
        const raw = this.store.db.prepare(
          "SELECT * FROM wecom_messages WHERE id = ? AND ref = ?",
        ).get(row.id, row.ref);
        if (!raw) denied();
        const fresh = toMessageRow(raw as Record<string, unknown>);
        if (fresh.status === "canceled") denied();
        if (fresh.status === "expired" || now >= fresh.expires_at || now >= fresh.link_expires_at) {
          throw new BztError("LINK_EXPIRED", "消息链接已过期", 410);
        }
        if (fresh.recipient_session !== row.recipient_session ||
            fresh.external_id !== row.external_id ||
            fresh.expires_at !== row.expires_at ||
            fresh.link_expires_at !== row.link_expires_at ||
            fresh.event_state !== row.event_state ||
            fresh.event_kind !== row.event_kind ||
            fresh.object_kind !== row.object_kind ||
            fresh.object_id !== row.object_id ||
            fresh.product_id !== row.product_id) {
          changed();
        }
      }
    };
    Object.defineProperty(output, "assertDelivery", {
      value: assertDelivery,
      enumerable: false,
      configurable: false,
      writable: false,
    });
    return output;
  }

  status(): string {
    if(this.transport.name==="blocked")return "stopped";
    const settings = this.currentSettings();
    if (!settings || settings.channel === "disabled") return "disabled";
    if (this.quotaExhausted(this.auth.time(), settings)) {
      return "stopped";
    }
    return settings.channel;
  }

  private subscription(
    settings: Settings,
    account: string,
    event: EventKind,
    productId: number,
  ): RecipientSettings | null {
    const cfg = settings.recipients.find((r) => r.account === account);
    if (!cfg) return null;
    if (!cfg.events.includes(event)) return null;
    if (event!=="task_digest" && cfg.productIds && !cfg.productIds.includes(productId)) return null;
    return cfg;
  }

  private itemView(row: MessageRow, state: EventState): Record<string, unknown> {
    return {
      ref: row.ref,
      kind: row.object_kind,
      status: row.status,
      event: row.event_kind,
      deadline: "deadline" in state ? state.deadline : null,
      objectId: row.object_kind==="digest"?null:row.object_id,
      productId: row.object_kind==="digest"?null:row.product_id,
      ...(state.kind==="manager_rescheduled"?{previousDeadline:state.previousDeadline,
        direction:state.deadline<state.previousDeadline?"earlier":"later",reason:state.reason,actionId:state.actionId}:{}),
      title: row.title,
      body: row.body,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      linkExpiresAt: row.link_expires_at,
      receipt: row.receipt_status === null ? null : {
        status: row.receipt_status,
        code: safeCode(row.receipt_code, null),
        receiptId: safeReceiptId(row.receipt_id),
        at: row.receipt_at,
      },
    };
  }

  async list(ctx: Context, input: Input<"list_notifications">): Promise<Output> {
    const parsed = schemas.list_notifications.parse(input);
    const page = parsed.page ?? 1;
    const limit = parsed.limit ?? 50;
    const gaps: string[] = [];
    const empty = (gapList: string[]): Output => ({
      data: { items: [], page, limit, total: 0, hasMore: false },
      gaps: gapList,
    });
    const settings = this.currentSettings();
    if (!settings || settings.channel === "disabled") {
      const output = empty(["CHANNEL_DISABLED"]);
      const snapshot = settings === null ? null : JSON.stringify(settings);
      Object.defineProperty(output, "assertDelivery", {
        value: () => {
          const current = this.currentSettings();
          const value = current === null ? null : JSON.stringify(current);
          if (value !== snapshot || (current !== null && current.channel !== "disabled")) changed();
        },
        enumerable: false,
        configurable: false,
        writable: false,
      });
      return output;
    }
    if (ctx.principal.purpose !== "personal") {
      throw new BztError("FORBIDDEN", "仅本人可查看消息", 403);
    }
    await this.personalAuthority.recheck(ctx);
    const account = ctx.principal.account;
    let recipientCtx: Context;
    let recipientSession: string;
    try {
      const binding = this.auth.internal(account, "recipient");
      recipientCtx = await this.auth.load(binding.principal);
      await this.auth.recheck(recipientCtx);
      recipientSession = binding.principal.sessionId;
    } catch (error) {
      if (isRevocation(error)) return empty(["RECIPIENT_UNAVAILABLE"]);
      throw error;
    }
    const now = this.auth.time();
    const rows = this.store.db.prepare(
      "SELECT * FROM wecom_messages WHERE account = ? ORDER BY created_at DESC, rowid DESC",
    ).all(account).map((row) => toMessageRow(row as Record<string, unknown>));
    let openerView: ContextView | null = null;
    let recipientView: ContextView | null = null;
    const items: Record<string, unknown>[] = [];
    const included: MessageRow[] = [];
    for (const row of rows) {
      if (row.status === "canceled" || row.status === "expired") continue;
      if (row.expires_at <= now || row.link_expires_at <= now) continue;
      if (!this.inSource(row,settings) || row.recipient_session !== recipientSession) continue;
      const cfg = this.subscription(settings, account, row.event_kind, row.product_id);
      if (!cfg || cfg.feedback?.minimalOnly) continue;
      if (row.external_id !== cfg.externalId) continue;
      const state = parseEventState(row.event_state);
      if (!state) {
        addGap(gaps, "REVALIDATION_FAILED");
        continue;
      }
      try {
        openerView ??= new ContextView(ctx);
        recipientView ??= new ContextView(recipientCtx);
        if (!openerView.hasVisible(row.object_kind, row.object_id, row.product_id)) continue;
        if (!recipientView.hasVisible(row.object_kind, row.object_id, row.product_id)) continue;
        if (!this.validEvent(openerView, row, state, settings, now)) continue;
        if (!this.validEvent(recipientView, row, state, settings, now)) continue;
      } catch (error) {
        const failure = classifyCheckError(error);
        if (failure.state === "stale" || failure.state === "revoked") continue;
        addGap(gaps, failure.gap);
        continue;
      }
      const item=this.itemView(row,state);
      if(state.kind==="task_rescheduled" && state.actionId!==undefined){
        const event=openerView.task(row.object_id)?.deadlineEvents?.at(-1);
        const recipient=recipientView.task(row.object_id)?.deadlineEvents?.at(-1);
        if(event && recipient && event.actionId===state.actionId && event.from===recipient.from){
          item.actionId=event.actionId;
          item.previousDeadline=event.from;
          if(event.from && event.from!==state.deadline)item.direction=state.deadline<event.from?"earlier":"later";
          if(state.reason!==undefined)item.reason=state.reason;
          else if(event.reason?.trim() && event.reason===recipient.reason)item.reason=event.reason;
        }
      }
      items.push(item);
      included.push(row);
    }
    const total = items.length;
    const start = (page - 1) * limit;
    const sliced = items.slice(start, start + limit);
    const output: Output = {
      data: { items: sliced, page, limit, total, hasMore: start + sliced.length < total },
      gaps,
    };
    return this.attachDeliveryAssertion(
      output, JSON.stringify(settings), account, recipientCtx, recipientSession, included,
    );
  }

  async open(ctx: Context, ref: string): Promise<Output> {
    const settings = this.currentSettings();
    if (!settings || settings.channel === "disabled") {
      throw new BztError("CHANNEL_DISABLED", "未启用企微渠道", 409);
    }
    if (ctx.principal.purpose !== "personal") {
      throw new BztError("FORBIDDEN", "仅本人可打开消息链接", 403);
    }
    if (!/^[A-Za-z0-9_-]{24,128}$/.test(ref)) {
      throw new BztError("INVALID_INPUT", "消息引用无效", 400);
    }
    await this.personalAuthority.recheck(ctx);
    const account = ctx.principal.account;
    const raw = this.store.db.prepare("SELECT * FROM wecom_messages WHERE ref = ?").get(ref);
    if (!raw) denied();
    const row = toMessageRow(raw as Record<string, unknown>);
    if (row.account !== account || !this.inSource(row,settings)) denied();
    let recipientCtx: Context;
    let recipientSession: string;
    try {
      const binding = this.auth.internal(account, "recipient");
      recipientCtx = await this.auth.load(binding.principal);
      await this.auth.recheck(recipientCtx);
      recipientSession = binding.principal.sessionId;
    } catch (error) {
      if (isRevocation(error)) throw new BztError("RECIPIENT_UNAUTHORIZED", "接收身份不可用", 403);
      throw error;
    }
    if (row.status === "canceled") denied();
    const now = this.auth.time();
    if (row.status === "expired" || now >= row.expires_at || now >= row.link_expires_at) {
      throw new BztError("LINK_EXPIRED", "消息链接已过期", 410);
    }
    const cfg = this.subscription(settings, account, row.event_kind, row.product_id);
    if (!cfg || cfg.feedback?.minimalOnly) denied();
    if (row.recipient_session !== recipientSession) changed();
    if (row.external_id !== cfg.externalId) changed();
    const state = parseEventState(row.event_state);
    if (!state) {
      throw new BztError("REVALIDATION_FAILED", "消息事件状态无法复核", 409);
    }
    try {
      const recipientView = new ContextView(recipientCtx);
      const openerView = new ContextView(ctx);
      if (!openerView.hasVisible(row.object_kind, row.object_id, row.product_id)) denied();
      if (!recipientView.hasVisible(row.object_kind, row.object_id, row.product_id)) denied();
      if (!this.validEvent(recipientView, row, state, settings, now)) denied();
      if (!this.validEvent(openerView, row, state, settings, now)) denied();
    } catch (error) {
      const failure = classifyCheckError(error);
      if (failure.state === "revoked") changed();
      if (failure.state === "stale") denied();
      if (error instanceof Error) throw error;
      throw new BztError("INTERNAL_ERROR", "服务暂时不可用，请按操作编号核实", 500);
    }
    // Always re-query under the opener's current personal context; never return a stored snapshot.
    const detail = state.kind==="task_digest"?{data:digestDetail(state)}:
      query(ctx,"get_detail",{kind:row.object_kind,id:row.object_id,productId:row.product_id});
    return this.attachDeliveryAssertion(
      detail, JSON.stringify(settings), account, recipientCtx, recipientSession, [row],
    );
  }

  /** Trusted internal method for serial or overlapping timer calls. */
  tick(): Promise<TickResult> {
    const run = this.queue.then(() => this.runTick());
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async loadRecipientRuntime(cfg: RecipientSettings): Promise<RecipientRuntime> {
    try {
      const binding = this.auth.internal(cfg.account, "recipient");
      const ctx = await this.auth.load(binding.principal);
      await this.auth.recheck(ctx);
      const gapsBlock = this.selfService
        ? cfg.events.length === 0 || cfg.events.every(event => blockingNoticeGaps([event], ctx.snapshot.gaps).length > 0)
        : ctx.snapshot.gaps.length > 0;
      if (gapsBlock) return {cfg,sessionId:null,ctx:null,state:"transient",gap:"SNAPSHOT_PARTIAL"};
      return { cfg, sessionId: binding.principal.sessionId, ctx, state: "ready" };
    } catch (error) {
      if (isRevocation(error)) {
        return { cfg, sessionId: null, ctx: null, state: "revoked", gap: "RECIPIENT_UNAVAILABLE" };
      }
      const failure = classifyCheckError(error);
      return {
        cfg,
        sessionId: null,
        ctx: null,
        state: "transient",
        gap: failure.gap || "RECIPIENT_UNAVAILABLE",
      };
    }
  }

  private runtimeView(runtime: RecipientRuntime): ContextView {
    if (!runtime.view) runtime.view = new ContextView(runtime.ctx!);
    return runtime.view;
  }

  private async runTick(): Promise<TickResult> {
    const gaps: string[] = [];
    const result: TickResult = {
      ok: true, status: "disabled", generated: 0, sent: 0, accepted: 0, failed: 0,
      canceled: 0, expired: 0, gaps,
    };
    const settings = this.currentSettings();
    if (!settings || settings.channel === "disabled") {
      if(!settings){result.ok=false;addGap(gaps,"CHANNEL_INVALID");}
      result.status = this.status();
      return result;
    }
    const now = this.auth.time();
    const runtimes = new Map<string, RecipientRuntime>();
    for (const cfg of settings.recipients) {
      if(cfg.feedback?.minimalOnly || (this.selfService && !cfg.events.length))continue;
      const runtime = await this.loadRecipientRuntime(cfg);
      runtimes.set(cfg.account, runtime);
      if (runtime.state !== "ready") addGap(gaps, runtime.gap ?? "RECIPIENT_UNAVAILABLE");
    }
    let collectorState: CollectorState = { state: "transient", ctx: null };
    if (!this.selfService) {
      try {
        const binding = this.auth.internal(settings.collector, "collector");
        const ctx = await this.auth.load(binding.principal);
        await this.auth.recheck(ctx);
        collectorState = { state: "ready", ctx };
      } catch (error) {
        if (isRevocation(error)) {
          collectorState = { state: "revoked", ctx: null };
          addGap(gaps, "COLLECTOR_UNAVAILABLE");
        } else {
          const failure = classifyCheckError(error);
          addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
        }
      }
    }
    // No baseline, candidate or outbox acknowledgement may cross a settings change
    // during the asynchronous reads. The following scan and enqueue are synchronous.
    const current = this.currentSettings();
    if (!current || JSON.stringify(current) !== JSON.stringify(settings)) {
      addGap(gaps, !current ? "CHANNEL_INVALID" : current.channel === "disabled" ? "CHANNEL_DISABLED" : "SETTINGS_CHANGED");
      result.ok = false;
      result.status = this.status();
      return result;
    }
    const production=this.auth.gateway.mode==="production";
    const observe=production && settings.limits.quota.max===0;
    const target=runtimes.get(settings.collector)?.ctx;
    if(production && !this.team && !this.selfService && (!target || !collectorState.ctx || collectorState.ctx.snapshot.gaps.length ||
       target.snapshot.revision!==collectorState.ctx.snapshot.revision || target.snapshot.visibility!==collectorState.ctx.snapshot.visibility)){
      addGap(gaps,"SNAPSHOT_PARTIAL");
      result.ok=false;
      result.status=this.status();
      return result;
    }
    const scan = (ctx: Context, destinations: Map<string, Destination>, subscriber?: string) => {
      const scope = subscriber ? { ...settings, collector: ctx.principal.account } : settings;
      const scanner = new Discovery(this.store, this.instance(settings), scope, ctx, destinations, now, gaps,
        candidate => {
          if (observe) return false;
          const inserted = this.insertMessage(settings, candidate);
          if (inserted) result.generated++;
          return inserted;
        }, production && !this.team, this.team, subscriber);
      for (const kind of ["tasks", "bugs"] as const) {
        try { this.store.transaction(() => scanner[kind]()); }
        catch { addGap(gaps, "SNAPSHOT_PARTIAL"); }
      }
    };
    if (this.selfService) {
      for (const runtime of runtimes.values()) {
        const { ctx, cfg, sessionId } = runtime;
        if (!ctx || !sessionId || runtime.state !== "ready") continue;
        try { this.auth.assertCurrent(ctx.principal); }
        catch { addGap(gaps, "RECIPIENT_UNAVAILABLE"); continue; }
        scan(ctx, new Map([[cfg.account, { cfg, sessionId, view: this.runtimeView(runtime) }]]), sessionId);
      }
    } else if(collectorState.ctx && !collectorState.ctx.snapshot.gaps.length){
      const collector=collectorState.ctx;
      const destinations=new Map<string,Destination>();
      for(const cfg of settings.recipients){
        if(cfg.feedback?.minimalOnly){
          // The collector supplies evidence only. A minimal identity is never a native principal.
          runtimes.set(cfg.account,{cfg,sessionId:feedbackProof(cfg),ctx:collector,state:"ready"});
        }
        const r=runtimes.get(cfg.account);
        if(r?.ctx && r.sessionId && r.state==="ready")
          destinations.set(cfg.account,{cfg,sessionId:r.sessionId,view:this.runtimeView(r)});
      }
      scan(collector, destinations);
    }else if(collectorState.ctx){
      addGap(gaps,"SNAPSHOT_PARTIAL");
      collectorState={state:"transient",ctx:null};
    }
    if(observe){
      result.status="stopped";
      result.ok=gaps.length===0;
      return result;
    }
    if(!production || this.team)result.generated += this.consumeOutbox(settings, runtimes, now, gaps);
    const reconciled = this.reconcile(settings, runtimes, now, collectorState, gaps);
    result.expired += reconciled.expired;
    result.canceled += reconciled.canceled;
    const delivered = await this.deliver(gaps);
    result.sent += delivered.sent;
    result.accepted += delivered.accepted;
    result.failed += delivered.failed;
    result.canceled += delivered.canceled;
    result.expired += delivered.expired;
    result.status = this.status();
    result.ok = gaps.length === 0;
    return result;
  }

  private insertMessage(
    settings: Settings,
    input: Candidate,
  ): boolean {
    const source=this.instance(settings);
    const key=source+":"+input.eventKey;
    const id=hash("wecom:v1:"+input.account+":"+key).slice(0,32);
    const ref = randomBytes(24).toString("base64url");
    const expiresBase = input.expiresBase ?? input.now;
    const expiresAt = expiresBase + settings.limits.messageTtlMs;
    const linkExpiresAt = Math.min(expiresAt, expiresBase + settings.limits.linkTtlMs);
    if(linkExpiresAt<=input.now)return false;
    if(input.event==="task_digest"){
      this.store.db.prepare(`UPDATE wecom_messages SET event_state=?,body=?
        WHERE id=? AND recipient_session=? AND external_id=? AND status IN ('pending','retry')
        AND claim_id IS NULL AND expires_at>? AND link_expires_at>? AND event_state<>?`)
        .run(JSON.stringify(input.eventState),input.body,id,input.sessionId,input.externalId,
          input.now,input.now,JSON.stringify(input.eventState));
    }
    const result = this.store.db.prepare(`
      INSERT OR IGNORE INTO wecom_messages
        (id, account, recipient_session, external_id, event_kind, event_key, event_state, source,
         object_kind, object_id, product_id, title, body, ref, status, attempts,
         next_attempt_at, expires_at, link_expires_at, created_at,
         receipt_status, receipt_code, receipt_id, receipt_at, claim_id, claimed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)
    `).run(
      id, input.account, input.sessionId, input.externalId, input.event, key,
      JSON.stringify(input.eventState), source, input.objectKind, input.objectId, input.productId,
      input.title, input.body, ref, expiresAt, linkExpiresAt, input.now,
    );
    return Number(result.changes) > 0;
  }

  private outboxChange(row: OutboxRow, settings: Settings): (Change & { approvedVersion?: number; reviewActionId?:number; actionId?:number; probe?:DeadlineProbe }) | "foreign" | null {
    const dot = row.id.lastIndexOf(".");
    if (dot <= 0) return null;
    const opId = row.id.slice(0, dot);
    const index = Number(row.id.slice(dot + 1));
    if (!Number.isInteger(index) || index < 0) return null;
    const record = this.store.db.prepare("SELECT record FROM operations WHERE id = ? AND actor = ?")
      .get(opId, row.actor);
    if (!record) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(record.record));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const op=parsed as {revoked?:boolean;notificationSource?:string;deadlineProbes?:Record<number,DeadlineProbe>};
    if(op.notificationSource!==this.instance(settings) &&
      (settings.channel==="wecom" || op.notificationSource!==undefined))return "foreign";
    if(op.revoked)return null;
    const changes = (parsed as { changes?: unknown }).changes;
    const steps = (parsed as { steps?: unknown }).steps;
    if (!Array.isArray(changes) || !Array.isArray(steps)) return null;
    const change = changes[index];
    const step = steps[index];
    if (!change || typeof change !== "object" || !step || typeof step !== "object") return null;
    if ((change as { kind?: unknown }).kind !== row.kind) return null;
    const state = step as { id?: unknown; status?: unknown; actionId?:number };
    if (state.status !== "confirmed" || state.id !== row.object_id) return null;
    if (row.kind === "story.handoff") {
      const {targets} = parsed as {targets?: {before?: {design?: {storyVersion?: unknown;reviewActionId?:number}}}[]};
      const version = targets?.[index]?.before?.design?.storyVersion;
      if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return null;
      return {...(change as Change), approvedVersion:version,reviewActionId:targets?.[index]?.before?.design?.reviewActionId};
    }
    return {...change as Change,actionId:state.actionId,probe:op.deadlineProbes?.[index]};
  }

  private consumeOutbox(
    settings: Settings,
    runtimes: Map<string, RecipientRuntime>,
    now: number,
    gaps: string[],
  ): number {
    let created = 0;
    let rawRows: unknown[];
    try {
      rawRows = this.store.db.prepare(
        "SELECT id, actor, kind, object_id, product_id, created FROM outbox WHERE processed = 0 ORDER BY created, id",
      ).all();
    } catch {
      addGap(gaps, "OUTBOX_PARTIAL");
      return 0;
    }
    for (const raw of rawRows) {
      const row: OutboxRow = {
        id: str((raw as Record<string, unknown>).id),
        actor: str((raw as Record<string, unknown>).actor),
        kind: str((raw as Record<string, unknown>).kind),
        object_id: num((raw as Record<string, unknown>).object_id),
        product_id: num((raw as Record<string, unknown>).product_id),
        created: num((raw as Record<string, unknown>).created),
      };
      let added = false;
      try {
        added = this.store.transaction(() => {
          let defer = false;
          let createdNow = false;
          if (row.kind === "task.reschedule") {
            const change = this.outboxChange(row, settings);
            if (change === "foreign") return false;
            if (!change) {
              addGap(gaps, "OUTBOX_PARTIAL");
            } else if (change.kind === "task.reschedule" && change.taskId === row.object_id &&
                       typeof change.deadline === "string") {
              const account = row.actor;
              const expiresAt = row.created + settings.limits.messageTtlMs;
              const linkExpiresAt = Math.min(expiresAt, row.created + settings.limits.linkTtlMs);
              const cfg = this.subscription(settings, account, "task_rescheduled", row.product_id);
              const runtime = runtimes.get(account);
              if (now < expiresAt && now < linkExpiresAt && cfg && runtime) {
                if (runtime.state === "ready" && runtime.ctx && runtime.sessionId) {
                  const state: EventState = { kind: "task_rescheduled", deadline: change.deadline, actionId: change.actionId, reason:change.reason };
                  const eventRow: EventRow = {
                    event_kind: "task_rescheduled",
                    object_kind: "task",
                    object_id: change.taskId,
                    product_id: row.product_id,
                    account,
                  };
                  let valid = false;
                  try {
                    const view=this.runtimeView(runtime);
                    if(change.probe){
                      const task=view.task(change.taskId);
                      if(task && task.productId===row.product_id && task.assignedTo===account && task.deadline===change.deadline){
                        state.actionId=deadlineAction(task,account,change.deadline,change.probe);
                        if(!state.actionId)defer=true;
                      }
                    }
                    if(!state.actionId)addGap(gaps,"TASK_DEADLINE_HISTORY_INCOMPLETE");
                    else valid = validateEvent(view, eventRow, state, settings, now, false, this.team);
                  } catch (error) {
                    const failure = classifyCheckError(error);
                    if (failure.state === "unavailable") {
                      addGap(gaps, failure.gap === "" ? "OUTBOX_PARTIAL" : failure.gap);
                      defer = true;
                    }
                    valid = false;
                  }
                  if (valid && state.actionId) {
                    createdNow = this.insertMessage(settings, {
                      account,
                      sessionId: runtime.sessionId,
                      externalId: cfg.externalId,
                      event: "task_rescheduled",
                      eventKey: `deadline:${change.taskId}:${state.actionId}`,
                      eventState: state,
                      objectKind: "task",
                      objectId: change.taskId,
                      productId: row.product_id,
                      title: "任务改期",
                      body: `任务 #${change.taskId} 截止日期已调整为 ${change.deadline}`,
                      now,
                      expiresBase: row.created,
                    });
                  }
                } else if (runtime.state === "transient") {
                  defer = true;
                }
              }
            } else {
              addGap(gaps, "OUTBOX_PARTIAL");
            }
          } else if (row.kind === "story.handoff") {
            const change = this.outboxChange(row, settings);
            if (change === "foreign") return false;
            if (!change) {
              addGap(gaps, "OUTBOX_PARTIAL");
            } else if (change.kind === "story.handoff" && change.storyId === row.object_id && change.approvedVersion && change.reviewActionId &&
                       typeof change.assignedTo === "string" && typeof change.featureId === "number") {
              const account = change.assignedTo;
              const expiresAt = row.created + settings.limits.messageTtlMs;
              const linkExpiresAt = Math.min(expiresAt, row.created + settings.limits.linkTtlMs);
              const cfg = this.subscription(settings, account, "design_handoff", row.product_id);
              const runtime = runtimes.get(account);
              if (now < expiresAt && now < linkExpiresAt && cfg && runtime) {
                if (runtime.state === "ready" && runtime.ctx && runtime.sessionId) {
                  const state: EventState = { kind: "design_handoff", featureId: change.featureId, storyVersion: change.approvedVersion, reviewActionId:change.reviewActionId };
                  const eventRow: EventRow = {
                    event_kind: "design_handoff",
                    object_kind: "story",
                    object_id: change.storyId,
                    product_id: row.product_id,
                    account,
                  };
                  let valid = false;
                  try {
                    valid = validateEvent(this.runtimeView(runtime), eventRow, state, settings, now, false, this.team);
                  } catch (error) {
                    const failure = classifyCheckError(error);
                    if (failure.state === "unavailable") {
                      addGap(gaps, failure.gap === "" ? "OUTBOX_PARTIAL" : failure.gap);
                      defer = true;
                    }
                    valid = false;
                  }
                  if (valid) {
                    createdNow = this.insertMessage(settings, {
                      account,
                      sessionId: runtime.sessionId,
                      externalId: cfg.externalId,
                      event: "design_handoff",
                      eventKey: `outbox:${row.id}:story.handoff:${change.storyId}:${change.featureId}:${account}`,
                      eventState: state,
                      objectKind: "story",
                      objectId: change.storyId,
                      productId: row.product_id,
                      title: "设计移交",
                      body: `设计需求 #${change.storyId} 已移交至功能需求 #${change.featureId}`,
                      now,
                      expiresBase: row.created,
                    });
                  }
                } else if (runtime.state === "transient") {
                  defer = true;
                }
              }
            } else {
              addGap(gaps, "OUTBOX_PARTIAL");
            }
          }
          if (!defer) this.store.db.prepare("UPDATE outbox SET processed = 1 WHERE id = ?").run(row.id);
          return createdNow;
        });
      } catch {
        addGap(gaps, "OUTBOX_PARTIAL");
        continue;
      }
      if (added) created++;
    }
    return created;
  }

  private reconcile(
    settings: Settings,
    runtimes: Map<string, RecipientRuntime>,
    now: number,
    collector: CollectorState,
    gaps: string[],
  ): { expired: number; canceled: number } {
    let expired = 0;
    let canceled = 0;
    const collectorView=collector.ctx?new ContextView(collector.ctx):null;
    this.store.transaction(() => {
      const expiredResult = this.store.db.prepare(
        `UPDATE wecom_messages SET status = 'expired'
         WHERE status IN ('pending', 'retry') AND claim_id IS NULL
           AND (expires_at <= ? OR link_expires_at <= ?)
           AND (source = ? OR (source = '' AND ? = 'simulated'))`,
      ).run(now, now, this.instance(settings), settings.channel);
      expired = Number(expiredResult.changes);
      const rows = this.store.db.prepare(
        "SELECT * FROM wecom_messages WHERE status IN ('pending', 'retry') AND claim_id IS NULL",
      ).all().map((row) => toMessageRow(row as Record<string, unknown>));
      const cancelRow = (id: string): void => {
        const result = this.store.db.prepare(
          `UPDATE wecom_messages SET status = 'canceled'
           WHERE id = ? AND status IN ('pending', 'retry') AND claim_id IS NULL`,
        ).run(id);
        canceled += Number(result.changes);
      };
      for (const row of rows) {
        if (!this.inSource(row,settings)) continue;
        if (row.expires_at <= now || row.link_expires_at <= now) continue;
        // A known loss of recipient authority is final even during a collector outage.
        const cfg = this.subscription(settings, row.account, row.event_kind, row.product_id);
        const runtime = runtimes.get(row.account);
        if(!cfg || cfg.externalId!==row.external_id || runtime?.state==="revoked" ||
           (runtime?.state==="ready" && runtime.sessionId!==row.recipient_session) ||
           (cfg.feedback?.minimalOnly && (cfg.feedback.validUntil<=now || feedbackProof(cfg)!==row.recipient_session))){
          cancelRow(row.id);continue;
        }
        if (this.needsCollector(row.event_kind)) {
          if (collector.state === "revoked") {
            cancelRow(row.id);
            continue;
          }
          if (collector.state === "transient" || !collector.ctx) continue;
          if (collector.ctx.principal.account !== settings.collector) {
            cancelRow(row.id);
            continue;
          }
          try {
            this.auth.assertCurrent(collector.ctx.principal);
          } catch (error) {
            if (isRevocation(error)) {
              cancelRow(row.id);
            } else {
              const failure = classifyCheckError(error);
              addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
            }
            continue;
          }
          try {
            if (!collectorView?.hasVisible(row.object_kind, row.object_id, row.product_id)) {
              cancelRow(row.id);
              continue;
            }
          } catch (error) {
            const failure = classifyCheckError(error);
            if (failure.state === "stale" || failure.state === "revoked") {
              cancelRow(row.id);
            } else {
              addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
            }
            continue;
          }
        }
        if (!runtime) {
          cancelRow(row.id);
          continue;
        }
        if (runtime.state === "transient") continue;
        if (!runtime.sessionId || runtime.sessionId !== row.recipient_session || !runtime.ctx) {
          cancelRow(row.id);
          continue;
        }
        if (row.external_id !== cfg.externalId) {
          cancelRow(row.id);
          continue;
        }
        const state = parseEventState(row.event_state);
        if (!state) {
          addGap(gaps, "REVALIDATION_FAILED");
          continue;
        }
        let valid: boolean;
        try {
          valid = this.validEvent(this.runtimeView(runtime), row, state, settings, now) &&
            (!this.needsCollector(row.event_kind) || (!!collectorView && this.validEvent(collectorView, row, state, settings, now, true)));
        } catch (error) {
          const failure = classifyCheckError(error);
          if (failure.state === "stale" || failure.state === "revoked") {
            valid = false;
          } else {
            addGap(gaps, failure.gap);
            continue;
          }
        }
        if (!valid && !(state.kind==="task_digest" && state.day===dayAt(now))) cancelRow(row.id);
      }
    });
    return { expired, canceled };
  }

  private covered(row:MessageRow,state:EventState,now:number):boolean{
    if(state.kind!=="task_due" && state.kind!=="task_today" && state.kind!=="task_overdue")return false;
    const daily=this.store.db.prepare("SELECT event_state FROM wecom_messages WHERE account=? AND event_key=? AND status='accepted'")
      .get(row.account,row.source+":digest:"+dayAt(now));
    if(!daily)return false;
    const digest=parseEventState(String(daily.event_state));
    const risk=state.kind==="task_due"?"soon":state.kind==="task_today"?"today":"overdue";
    return digest?.kind==="task_digest" && digest.items.some(item=>item.productId===row.product_id &&
      item.id===row.object_id && item.deadline===state.deadline && item.risk===risk);
  }
  private async deliver(
    gaps: string[],
  ): Promise<{ sent: number; accepted: number; failed: number; canceled: number; expired: number }> {
    const out = { sent: 0, accepted: 0, failed: 0, canceled: 0, expired: 0 };
    const startNow = this.auth.time();
    const rows = this.store.db.prepare(`
      SELECT * FROM wecom_messages
      WHERE status IN ('pending', 'retry') AND claim_id IS NULL
        AND expires_at > ? AND link_expires_at > ? AND next_attempt_at <= ?
      ORDER BY (event_kind='task_digest') DESC, created_at DESC, rowid DESC
    `).all(startNow, startNow, startNow).map((row) => toMessageRow(row as Record<string, unknown>));
    for (const row of rows) {
      const preSettings = this.currentSettings();
      if (!preSettings) {
        addGap(gaps, "CHANNEL_INVALID");
        break;
      }
      if (preSettings.channel === "disabled") break;
      const preCfg = this.subscription(preSettings, row.account, row.event_kind, row.product_id);
      if (!this.inSource(row,preSettings)) continue;
      if (!preCfg || row.external_id !== preCfg.externalId) {
        const canceled = this.store.db.prepare(
          `UPDATE wecom_messages SET status = 'canceled'
           WHERE id = ? AND status IN ('pending', 'retry') AND claim_id IS NULL`,
        ).run(row.id);
        if (Number(canceled.changes) > 0) out.canceled++;
        continue;
      }
      const preNow = this.auth.time();
      const early=parseEventState(row.event_state);
      if(early && this.covered(row,early,preNow)){
        this.store.db.prepare("UPDATE wecom_messages SET status='canceled' WHERE id=? AND status IN ('pending','retry') AND claim_id IS NULL").run(row.id);
        continue;
      }
      if (preCfg.quiet && inQuiet(preCfg.quiet, preNow)) continue;
      if (this.quotaExhausted(preNow, preSettings)) {
        addGap(gaps, "QUOTA_STOPPED");
        break;
      }
      const claimId = `${this.instanceId}:${randomBytes(8).toString("hex")}`;
      const claimNow = this.auth.time();
      const claimed = this.store.db.prepare(`
        UPDATE wecom_messages SET claim_id = ?, claimed_at = ?, claim_stage = 'prepared'
        WHERE id = ? AND status IN ('pending', 'retry') AND claim_id IS NULL
          AND next_attempt_at <= ? AND expires_at > ? AND link_expires_at > ?
      `).run(claimId, claimNow, row.id, claimNow, claimNow, claimNow);
      if (Number(claimed.changes) !== 1) continue;
      const releaseClaim = (): void => {
        this.store.db.prepare(
          `UPDATE wecom_messages SET claim_id = NULL, claimed_at = NULL, claim_stage = NULL
           WHERE id = ? AND claim_id = ?`,
        ).run(row.id, claimId);
      };
      const cancelClaimed = (): boolean => {
        const result = this.store.db.prepare(
          `UPDATE wecom_messages SET status = 'canceled', claim_id = NULL, claimed_at = NULL, claim_stage = NULL
           WHERE id = ? AND claim_id = ? AND status IN ('pending', 'retry')`,
        ).run(row.id, claimId);
        return Number(result.changes) > 0;
      };
      const expireClaimed = (): boolean => {
        const result = this.store.db.prepare(
          `UPDATE wecom_messages SET status = 'expired', claim_id = NULL, claimed_at = NULL, claim_stage = NULL
           WHERE id = ? AND claim_id = ? AND status IN ('pending', 'retry')`,
        ).run(row.id, claimId);
        return Number(result.changes) > 0;
      };
      let settings = this.currentSettings();
      if (!settings) {
        addGap(gaps, "CHANNEL_INVALID");
        releaseClaim();
        break;
      }
      if (settings.channel === "disabled") {
        releaseClaim();
        break;
      }
      let cfg = this.subscription(settings, row.account, row.event_kind, row.product_id);
      if (!cfg) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      if (row.external_id !== cfg.externalId) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      let recipientBindingSession: string;
      let recipientPrincipal: Context["principal"];
      let recipientCtx: Context;
      try {
        const binding = cfg.feedback?.minimalOnly?this.auth.internal(settings.collector,"collector"):
          this.auth.internal(row.account,"recipient");
        recipientPrincipal = binding.principal;
        recipientBindingSession = cfg.feedback?.minimalOnly?feedbackProof(cfg):binding.principal.sessionId;
        recipientCtx = await this.auth.load(recipientPrincipal);
        await this.auth.recheck(recipientCtx);
      } catch (error) {
        if (isRevocation(error)) {
          addGap(gaps, "RECIPIENT_UNAVAILABLE");
          if (cancelClaimed()) out.canceled++;
        } else {
          const failure = classifyCheckError(error);
          addGap(gaps, failure.gap || "RECIPIENT_UNAVAILABLE");
          releaseClaim();
        }
        continue;
      }
      if (recipientBindingSession !== row.recipient_session) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      let freshCollector: Context | null = null;
      if (this.needsCollector(row.event_kind)) {
        settings = this.currentSettings();
        if (!settings) {
          addGap(gaps, "CHANNEL_INVALID");
          releaseClaim();
          break;
        }
        if (settings.channel === "disabled") {
          releaseClaim();
          break;
        }
        cfg = this.subscription(settings, row.account, row.event_kind, row.product_id);
        if (!cfg || row.external_id !== cfg.externalId) {
          if (cancelClaimed()) out.canceled++;
          continue;
        }
        try {
          const collectorBinding = this.auth.internal(settings.collector, "collector");
          const collectorCtx = await this.auth.load(collectorBinding.principal);
          await this.auth.recheck(collectorCtx);
          if(collectorCtx.snapshot.gaps.length){addGap(gaps,"SNAPSHOT_PARTIAL");releaseClaim();continue;}
          freshCollector = collectorCtx;
        } catch (error) {
          if (isRevocation(error)) {
            addGap(gaps, "COLLECTOR_UNAVAILABLE");
            if (cancelClaimed()) out.canceled++;
          } else {
            const failure = classifyCheckError(error);
            addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
            releaseClaim();
          }
          continue;
        }
      }
      // The self-service scan and delivery use the same employee projection. A separate
      // collector read needs a new recipient snapshot before checking both views.
      if (!this.selfService) {
        try {
          recipientCtx = await this.auth.load(recipientPrincipal);
        } catch (error) {
          if (isRevocation(error)) {
            addGap(gaps, "RECIPIENT_UNAVAILABLE");
            if (cancelClaimed()) out.canceled++;
          } else {
            const failure = classifyCheckError(error);
            addGap(gaps, failure.gap || "RECIPIENT_UNAVAILABLE");
            releaseClaim();
          }
          continue;
        }
      }
      const snapshotGaps = this.selfService
        ? blockingNoticeGaps([row.event_kind], recipientCtx.snapshot.gaps)
        : recipientCtx.snapshot.gaps;
      if (snapshotGaps.length) {
        addGap(gaps, "SNAPSHOT_PARTIAL");
        releaseClaim();
        continue;
      }
      let sendNow = this.auth.time();
      settings = this.currentSettings();
      if (!settings) {
        addGap(gaps, "CHANNEL_INVALID");
        releaseClaim();
        break;
      }
      if (settings.channel === "disabled") {
        releaseClaim();
        break;
      }
      cfg = this.subscription(settings, row.account, row.event_kind, row.product_id);
      if (!cfg) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      if (row.external_id !== cfg.externalId) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      if (cfg.quiet && inQuiet(cfg.quiet, sendNow)) {
        releaseClaim();
        continue;
      }
      try {
        this.auth.assertCurrent(recipientCtx.principal);
      } catch (error) {
        if (isRevocation(error)) {
          addGap(gaps, "RECIPIENT_UNAVAILABLE");
          if (cancelClaimed()) out.canceled++;
        } else {
          const failure = classifyCheckError(error);
          addGap(gaps, failure.gap || "RECIPIENT_UNAVAILABLE");
          releaseClaim();
        }
        continue;
      }
      if (!this.inSource(row,settings) || (cfg.feedback?.minimalOnly
          ? feedbackProof(cfg)!==row.recipient_session || recipientCtx.principal.purpose!=="collector" || recipientCtx.principal.account!==settings.collector
          : recipientCtx.principal.sessionId !== row.recipient_session || recipientCtx.principal.purpose!=="recipient")) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      sendNow = this.auth.time();
      if (sendNow >= row.expires_at || sendNow >= row.link_expires_at) {
        if (expireClaimed()) out.expired++;
        continue;
      }
      if (this.needsCollector(row.event_kind)) {
        if (!freshCollector || settings.collector !== freshCollector.principal.account) {
          if (cancelClaimed()) out.canceled++;
          continue;
        }
        try {
          this.auth.assertCurrent(freshCollector.principal);
        } catch (error) {
          if (isRevocation(error)) {
            addGap(gaps, "COLLECTOR_UNAVAILABLE");
            if (cancelClaimed()) out.canceled++;
          } else {
            const failure = classifyCheckError(error);
            addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
            releaseClaim();
          }
          continue;
        }
        try {
          if (!new ContextView(freshCollector).hasVisible(row.object_kind, row.object_id, row.product_id)) {
            if (cancelClaimed()) out.canceled++;
            continue;
          }
        } catch (error) {
          const failure = classifyCheckError(error);
          if (failure.state === "stale" || failure.state === "revoked") {
            if (cancelClaimed()) out.canceled++;
          } else {
            addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
            releaseClaim();
          }
          continue;
        }
      }
      const state = parseEventState(row.event_state);
      if (!state) {
        addGap(gaps, "REVALIDATION_FAILED");
        releaseClaim();
        continue;
      }
      let valid = false;
      try {
        valid = this.validEvent(new ContextView(recipientCtx), row, state, settings, sendNow) &&
          (!freshCollector || (!freshCollector.snapshot.gaps.length &&
            this.validEvent(new ContextView(freshCollector), row, state, settings, sendNow, true)));
      } catch (error) {
        const failure = classifyCheckError(error);
        if (failure.state === "stale" || failure.state === "revoked") {
          if (failure.state === "revoked") addGap(gaps, "RECIPIENT_UNAVAILABLE");
          if (cancelClaimed()) out.canceled++;
        } else {
          addGap(gaps, failure.gap);
          releaseClaim();
        }
        continue;
      }
      if (!valid) {
        if(state.kind==="task_digest" && state.day===dayAt(sendNow)){releaseClaim();continue;}
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      const view=new ContextView(recipientCtx);
      const policy=resolvePolicy(settings.schedule,row.object_kind==="task"?view.task(row.object_id):undefined,cfg.account);
      if(!policy){releaseClaim();addGap(gaps,"POLICY_CONFLICT");continue;}
      const window=cfg.quiet??(state.kind==="task_digest"?view.scheduled(cfg,sendNow,settings).digest?.quiet:policy.quiet)??undefined;
      if(window && inQuiet(window,sendNow)){releaseClaim();continue;}
      // For the real driver the only ambiguous boundary is the message POST. A process killed
      // while fetching a token leaves a prepared claim and has spent no message quota.
      const live=settings.channel==="wecom";
      const reservation = live?{status:"prepared" as const}:this.reserveQuota(row.id, row.attempts + 1, claimId, settings, window);
      if (reservation.status === "quiet") {
        releaseClaim();
        continue;
      }
      if (reservation.status === "quota") {
        addGap(gaps, "QUOTA_STOPPED");
        releaseClaim();
        break;
      }
      if (reservation.status === "expired") {
        if (expireClaimed()) out.expired++;
        continue;
      }
      if (reservation.status === "lost") continue;
      let posts=live?0:1;
      const approvedSettings=settings;
      const commitPost=()=>{
        const slot=this.reserveQuota(row.id,row.attempts+1,claimId,approvedSettings,window,posts>0);
        if(slot.status==="quiet")return false;
        if(slot.status==="quota"){addGap(gaps,"QUOTA_STOPPED");return false;}
        if(slot.status!=="reserved")changed();
        posts++;
        return true;
      };
      // Another receiver's revocation must not consume this message. Re-evaluate all
      // feedback aliases against the live configuration in validateEvent below.
      const deliverySettings = ({recipients, ...shared}: Settings) =>
        JSON.stringify([shared, recipients.find(r => r.account === row.account)]);
      const sealed = deliverySettings(settings);
      const assertCurrent=()=>{
        const actual=this.currentSettings(),now=this.auth.time();
        if(!actual || actual.channel==="disabled" || deliverySettings(actual)!==sealed ||
           now>=row.link_expires_at || now>=row.expires_at)changed();
        this.auth.assertCurrent(recipientCtx.principal);
        if(freshCollector)this.auth.assertCurrent(freshCollector.principal);
        if(window && inQuiet(window,now)){
          if(live)return; // commitPost rechecks the window before any POST.
          changed();
        }
        const owned=this.store.db.prepare("SELECT id FROM wecom_messages WHERE id=? AND claim_id=? AND claim_stage=? AND event_state=?")
          .get(row.id,claimId,posts?"sending":"prepared",row.event_state);
        if(!owned || !this.validEvent(new ContextView(recipientCtx), row, state, actual, now) ||
          (freshCollector && !this.validEvent(new ContextView(freshCollector), row, state, actual, now, true)))changed();
      };
      // Rebuild from the authorized snapshot. Do not render the stored queue body or collector titles.
      const feedback=settings.feedbackProducts?.find(p=>p.productId===row.product_id);
      const issue=(state.kind==="bug_accepted" || state.kind==="bug_release_check") && !cfg.feedback?.minimalOnly
        ? feedback?.issues?.find(i=>i.id===row.object_id) : undefined;
      const task=row.object_kind==="task"?view.task(row.object_id):undefined;
      const visible=(kind:"product"|"member"|"release",account?:string)=>recipientCtx.snapshot.rows.find(r=>
        r.kind===kind && r.productId===row.product_id && !recipientCtx.snapshot.unavailable.includes(kind) &&
        (r.kind!=="release" || (state.kind==="bug_release_check" && (state.approvedReleaseId!==undefined?state.approvedReleaseId===r.id:state.releaseIds.includes(r.id)))) &&
        (r.kind!=="member" || r.account===account) && allows(recipientCtx.principal,r));
      const change=state.kind==="task_rescheduled" || state.kind==="manager_rescheduled"?state:undefined;
      const action=change?task?.deadlineEvents?.find(a=>a.actionId===change.actionId):undefined;
      const restricted=!!action?.actor && action.actor!==row.account && !visible("member",action.actor);
      const outgoing: OutgoingMessage = {
        assertCurrent, minimalOnly:cfg.feedback?.minimalOnly===true,
        approvedProduct:feedback?.name,
        template:{
          readOnly:this.auth.gateway.mode==="production",nativeOrigin:this.nativeOrigin,
          product:task?visible("product")?.title:undefined,
          name:task?.title??issue?.title??(state.kind==="design_handoff"?view.story(row.object_id)?.title:undefined),
          module:task?.moduleId ? settings.taskModules?.find(m=>m.productId===row.product_id &&
            m.moduleId===task.moduleId)?.name : issue?.module,
          release:state.kind==="bug_release_check" && !cfg.feedback?.minimalOnly?visible("release")?.title:undefined,
          deadline:change?.deadline??task?.deadline??undefined,previousDeadline:action?.from,
          reason:change?.reason??action?.reason,at:action?.at,
          missingHistory:!!change && !action,
          operatorRestricted:restricted,
          operator:restricted?undefined:action?.actor,
          featureId:state.kind==="design_handoff"?state.featureId:undefined,
          items:state.kind==="task_digest"?state.items.map(i=>({...i,name:view.task(i.id)?.title})):undefined
        },
        ...(live?{commitPost}:{}),
        beforePost:async()=>{
          if(freshCollector)await this.auth.recheck(freshCollector,true);
          await this.auth.recheck(recipientCtx,true);
        },
        messageId: row.id,
        recipient: cfg.externalId,
        account: row.account,
        event: row.event_kind,
        target: { kind: row.object_kind, id: row.object_id },
        title: row.title,
        body: row.body,
        ref: row.ref,
        expiresAt: row.link_expires_at,
      };
      let outcome: "accepted" | "failed" | "unknown";
      let retryable=true;
      let receiptCode: string | null = null;
      let receiptId: string | null = null;
      try {
        const rawReceipt: TransportReceipt | null = await this.transport.send(outgoing);
        if (rawReceipt && typeof rawReceipt === "object") {
          const status = (rawReceipt as { status?: unknown }).status;
          const code = (rawReceipt as { code?: unknown }).code;
          const id = (rawReceipt as { receiptId?: unknown }).receiptId;
          if (status === "accepted") {
            outcome = "accepted";
            receiptCode = safeCode(code, null);
            receiptId = safeReceiptId(id);
          } else if (status === "failed") {
            outcome = "failed";
            retryable=rawReceipt.retryable!==false;
            receiptCode = safeCode(code, "TRANSPORT_REJECTED");
          } else {
            outcome = "unknown";
            receiptCode = safeCode(code, "TRANSPORT_UNKNOWN");
          }
        } else {
          outcome = "unknown";
          receiptCode = "TRANSPORT_UNKNOWN";
        }
      } catch (error) {
        outcome = "unknown";
        const code = error && typeof error === "object" && "code" in error &&
          typeof (error as { code?: unknown }).code === "string"
          ? (error as { code: string }).code : null;
        receiptCode = safeCode(code, "TRANSPORT_UNKNOWN");
      }
      const attempt = row.attempts + 1;
      const at = this.auth.time();
      if (live && !posts) {
        const latest = this.currentSettings();
        if (!latest || latest.channel === "disabled") {
          // No message POST has started. Preserve the original claim's event for
          // a later tick under its original channel and current authorization.
          addGap(gaps, latest ? "CHANNEL_DISABLED" : "CHANNEL_INVALID");
          releaseClaim();
          break;
        }
      }
      if(live && !posts && receiptCode==="quota"){
        releaseClaim();
        if(gaps.includes("QUOTA_STOPPED"))break;
        continue;
      }
      if(live && !posts && outcome==="accepted"){
        outcome="unknown";receiptCode="POST_UNVERIFIED";receiptId=null;
      }
      let nextStatus: MessageStatus;
      let receiptStatus: string;
      let nextAttemptAt = 0;
      if (outcome === "accepted") {
        nextStatus = "accepted";
        receiptStatus = "accepted";
      } else if (outcome === "failed") {
        receiptStatus = "failed";
        if (!retryable || attempt >= settings.limits.maxAttempts) {
          nextStatus = "failed";
        } else {
          nextStatus = "retry";
          nextAttemptAt = at + settings.limits.retryBaseMs * 2 ** Math.min(attempt - 1, 10);
        }
      } else {
        nextStatus = "unknown";
        receiptStatus = "unknown";
      }
      const transportName = safeTransport(this.transport.name ?? "simulated");
      this.store.transaction(() => {
        this.store.db.prepare(`
          INSERT OR IGNORE INTO wecom_receipts (message_id, attempt, transport, status, code, receipt_id, at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(row.id, attempt, transportName, receiptStatus, receiptCode, receiptId, at);
        this.store.db.prepare(`
          UPDATE wecom_messages
          SET status = ?, attempts = ?, next_attempt_at = ?, receipt_status = ?, receipt_code = ?,
              receipt_id = ?, receipt_at = ?, claim_id = NULL, claimed_at = NULL, claim_stage = NULL
          WHERE id = ? AND status IN ('pending', 'retry') AND claim_id = ?
        `).run(nextStatus, attempt, nextAttemptAt, receiptStatus, receiptCode, receiptId, at, row.id, claimId);
      });
      out.sent += posts;
      if (outcome === "accepted") out.accepted += 1;
      else out.failed += 1;
    }
    return out;
  }
}
