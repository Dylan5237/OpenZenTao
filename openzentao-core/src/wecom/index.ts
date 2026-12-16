import { randomBytes } from "node:crypto";
import { schemas, type Change, type Input } from "../core/catalog.js";
import { today } from "../core/clock.js";
import { BztError, denied } from "../core/errors.js";
import type { Context, Entity, Output } from "../core/model.js";
import { select } from "../core/policy.js";
import type { Store } from "../core/store.js";
import { changed, hash, type Authority } from "../core/trust.js";
import { query } from "../domain/query.js";
import { currentReviews, isTaskUnfinished } from "../domain/util.js";
import type { Channel } from "../services/application.js";
import { demoSettings, eventKinds, settingsSchema } from "./settings.js";
import type { EventKind, RecipientSettings, Settings } from "./settings.js";
import { SimulatedTransport } from "./transport.js";
import type { OutgoingMessage, Transport, TransportReceipt } from "./transport.js";

export { demoSettings, settingsSchema, eventKinds } from "./settings.js";
export type { EventKind, RecipientSettings, Settings } from "./settings.js";
export { SimulatedTransport } from "./transport.js";
export type { OutgoingMessage, Transport, TransportReceipt } from "./transport.js";

type ObjectKind = "task" | "story" | "bug";
type MessageStatus = "pending" | "retry" | "accepted" | "failed" | "unknown" | "expired" | "canceled";

type EventState =
  | { kind: "task_due"; deadline: string }
  | { kind: "task_rescheduled"; deadline: string }
  | { kind: "design_handoff"; featureId: number; storyVersion: number }
  | {
    kind: "bug_release_check";
    resolvedBuildId: number | null;
    releaseIds: number[];
    officiallyReleased: boolean;
  };

type MessageRow = {
  id: string;
  account: string;
  recipient_session: string;
  external_id: string;
  event_kind: EventKind;
  event_key: string;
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

type EventRow = {
  event_kind: EventKind;
  object_kind: ObjectKind;
  object_id: number;
  product_id: number;
  account: string;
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

const SHANGHAI_OFFSET = 8 * 3600000;
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_RECEIPT_ID = /^[A-Za-z0-9_.-]{1,80}$/;
const SAFE_TRANSPORT = /^[A-Za-z0-9_.-]{1,32}$/;

const safeCode = (value: unknown, fallback: string | null): string | null =>
  typeof value === "string" && SAFE_CODE.test(value) ? value : fallback;
const safeReceiptId = (value: unknown): string | null =>
  typeof value === "string" && SAFE_RECEIPT_ID.test(value) ? value : null;
const safeTransport = (value: unknown): string =>
  typeof value === "string" && SAFE_TRANSPORT.test(value) ? value : "transport";

const isScanEvent = (event: EventKind): boolean =>
  event === "task_due" || event === "bug_release_check";

const str = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));
const num = (value: unknown): number => (typeof value === "number" ? value : Number(value ?? 0));
const nullableStr = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const nullableNum = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);
const norm = (value: unknown): string => str(value).trim().toLowerCase();

function toMessageRow(raw: Record<string, unknown>): MessageRow {
  return {
    id: str(raw.id),
    account: str(raw.account),
    recipient_session: str(raw.recipient_session),
    external_id: str(raw.external_id),
    event_kind: str(raw.event_kind) as EventKind,
    event_key: str(raw.event_key),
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
    if (["UPSTREAM_UNAVAILABLE", "TRUNCATED", "RESULT_CHANGED"].includes(error.code)) {
      return { state: "unavailable", gap: error.code };
    }
    return { state: "unavailable", gap: "SNAPSHOT_PARTIAL" };
  }
  return { state: "unavailable", gap: "SNAPSHOT_PARTIAL" };
}

function inQuiet(quiet: { from: string; to: string }, now: number): boolean {
  const local = new Date(now + SHANGHAI_OFFSET);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const parse = (value: string): number => {
    const [hours, mins] = value.split(":");
    return Number(hours ?? 0) * 60 + Number(mins ?? 0);
  };
  const from = parse(quiet.from);
  const to = parse(quiet.to);
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function parseEventState(raw: string): EventState | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Record<string, unknown>;
  if (value.kind === "task_due" || value.kind === "task_rescheduled") {
    if (typeof value.deadline !== "string") return null;
    return { kind: value.kind, deadline: value.deadline };
  }
  if (value.kind === "design_handoff") {
    if (typeof value.featureId !== "number" || !Number.isInteger(value.featureId)) return null;
    if (typeof value.storyVersion !== "number" || !Number.isSafeInteger(value.storyVersion) || value.storyVersion < 1) return null;
    return { kind: "design_handoff", featureId: value.featureId, storyVersion: value.storyVersion };
  }
  if (value.kind === "bug_release_check") {
    if (!Array.isArray(value.releaseIds)) return null;
    if (typeof value.officiallyReleased !== "boolean") return null;
    const resolvedBuildId = value.resolvedBuildId === null
      ? null
      : typeof value.resolvedBuildId === "number" ? value.resolvedBuildId : undefined;
    if (resolvedBuildId === undefined) return null;
    const releaseIds: number[] = [];
    for (const id of value.releaseIds) {
      if (typeof id !== "number" || !Number.isInteger(id)) return null;
      releaseIds.push(id);
    }
    releaseIds.sort((a, b) => a - b);
    return {
      kind: "bug_release_check",
      resolvedBuildId,
      releaseIds,
      officiallyReleased: value.officiallyReleased,
    };
  }
  return null;
}

/**
 * Batch view over one context snapshot. Each kind is selected at most once per view so
 * scanning many objects does not re-run the full query per object.
 */
class ContextView {
  private tasks: Map<number, Entity<"task">> | null = null;
  private tasksError: unknown = null;
  private tasksFailed = false;
  private stories: Map<number, Entity<"story">> | null = null;
  private storiesError: unknown = null;
  private storiesFailed = false;
  private bugs: Map<number, Record<string, unknown>> | null = null;
  private bugsError: unknown = null;
  private bugsLoaded = false;

  constructor(private readonly ctx: Context) {}

  hasCurrentReview(story: Entity<"story">): boolean {
    return currentReviews(this.ctx,story).length > 0;
  }

  task(id: number): Entity<"task"> | undefined {
    if (!this.tasksFailed && this.tasks === null) {
      try {
        const map = new Map<number, Entity<"task">>();
        for (const row of select(this.ctx, "task")) map.set(row.id, row);
        this.tasks = map;
      } catch (error) {
        this.tasksFailed = true;
        this.tasksError = error;
      }
    }
    if (this.tasksFailed) throw this.tasksError;
    return this.tasks?.get(id);
  }

  story(id: number): Entity<"story"> | undefined {
    if (!this.storiesFailed && this.stories === null) {
      try {
        const map = new Map<number, Entity<"story">>();
        for (const row of select(this.ctx, "story")) map.set(row.id, row);
        this.stories = map;
      } catch (error) {
        this.storiesFailed = true;
        this.storiesError = error;
      }
    }
    if (this.storiesFailed) throw this.storiesError;
    return this.stories?.get(id);
  }

  bug(id: number): Record<string, unknown> | undefined {
    if (!this.bugsLoaded) {
      this.bugsLoaded = true;
      try {
        const map = new Map<number, Record<string, unknown>>();
        let page = 1;
        for (;;) {
          const out = query(this.ctx, "query_bugs", { page, limit: 200 });
          const data = out.data as { items?: unknown; hasMore?: unknown };
          const items = Array.isArray(data.items) ? data.items : [];
          for (const item of items) {
            if (!item || typeof item !== "object") continue;
            const row = item as Record<string, unknown>;
            if (typeof row.id === "number") map.set(row.id, row);
          }
          if (data.hasMore !== true) break;
          page++;
          if (page > 10000) {
            throw new BztError("SNAPSHOT_TRUNCATED", "Bug 快照过大", 409);
          }
        }
        this.bugs = map;
      } catch (error) {
        this.bugsError = error;
      }
    }
    if (this.bugsError) throw this.bugsError;
    return this.bugs?.get(id);
  }

  hasVisible(kind: ObjectKind, id: number, productId: number): boolean {
    if (kind === "task") {
      const row = this.task(id);
      return row !== undefined && row.productId === productId;
    }
    if (kind === "story") {
      const row = this.story(id);
      return row !== undefined && row.productId === productId;
    }
    const row = this.bug(id);
    return row !== undefined && row.productId === productId;
  }
}

function validateEvent(
  view: ContextView,
  row: EventRow,
  state: EventState,
  settings: Settings,
  now: number,
): boolean {
  const expected: Record<EventState["kind"], { event: EventKind; object: ObjectKind }> = {
    task_due: { event: "task_due", object: "task" },
    task_rescheduled: { event: "task_rescheduled", object: "task" },
    design_handoff: { event: "design_handoff", object: "story" },
    bug_release_check: { event: "bug_release_check", object: "bug" },
  };
  const expectedKind = expected[state.kind];
  if (row.event_kind !== expectedKind.event || row.object_kind !== expectedKind.object) return false;
  if (state.kind === "task_due") {
    const task = view.task(row.object_id);
    if (!task || task.productId !== row.product_id || task.assignedTo !== row.account) return false;
    if (typeof task.status !== "string" || !isTaskUnfinished(task.status)) return false;
    if (typeof task.deadline !== "string" || task.deadline !== state.deadline) return false;
    if (task.deadline > addDays(today(now), settings.limits.dueWithinDays)) return false;
    return true;
  }
  if (state.kind === "task_rescheduled") {
    const task = view.task(row.object_id);
    if (!task || task.productId !== row.product_id || task.assignedTo !== row.account) return false;
    if (typeof task.status !== "string" || !isTaskUnfinished(task.status)) return false;
    if (typeof task.deadline !== "string" || task.deadline !== state.deadline) return false;
    return true;
  }
  if (state.kind === "design_handoff") {
    const story = view.story(row.object_id);
    if (!story || story.productId !== row.product_id || story.assignedTo !== row.account) return false;
    if (story.status !== "active" || story.type !== "story" || story.category !== "design") return false;
    if (story.storyVersion !== state.storyVersion || !view.hasCurrentReview(story)) return false;
    if (!Array.isArray(story.relatedIds) || !story.relatedIds.includes(state.featureId)) return false;
    const feature = view.story(state.featureId);
    if (!feature || feature.productId !== row.product_id || feature.assignedTo !== row.account) return false;
    if (feature.status !== "active" || feature.type !== "story" || feature.category !== "feature") return false;
    if (!Array.isArray(feature.relatedIds) || !feature.relatedIds.includes(story.id)) return false;
    return true;
  }
  const bug = view.bug(row.object_id);
  if (!bug || bug.productId !== row.product_id || bug.openedBy !== row.account) return false;
  if (bug.resolved !== true) return false;
  if (typeof bug.resolution !== "string" || norm(bug.resolution) !== "fixed") return false;
  const resolvedBuildId = bug.resolvedBuildId === null || bug.resolvedBuildId === undefined
    ? null : Number(bug.resolvedBuildId);
  if (resolvedBuildId !== state.resolvedBuildId) return false;
  const releaseIds: number[] = [];
  if (Array.isArray(bug.releaseIds)) {
    for (const id of bug.releaseIds) {
      if (typeof id === "number" && Number.isInteger(id)) releaseIds.push(id);
    }
  }
  releaseIds.sort((a, b) => a - b);
  if (releaseIds.length !== state.releaseIds.length) return false;
  for (let i = 0; i < releaseIds.length; i++) {
    if (releaseIds[i] !== state.releaseIds[i]) return false;
  }
  if ((bug.officiallyReleased === true) !== state.officiallyReleased) return false;
  return true;
}

/** Simulated Enterprise WeChat channel. One store, server-selected recipient/collector identities. */
export class Wecom implements Channel {
  private readonly transport: Transport;
  private readonly instanceId = randomBytes(12).toString("base64url");
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly auth: Authority,
    private readonly settings: () => Settings,
    transport?: Transport,
  ) {
    this.transport = transport ?? new SimulatedTransport();
    this.migrate();
  }

  private migrate(): void {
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
      return settingsSchema.parse(this.settings());
    } catch {
      return null;
    }
  }

  private attemptsInWindow(now: number, windowMs: number): number {
    const start = Math.floor(now / windowMs) * windowMs;
    const row = this.store.db.prepare(`
      SELECT COUNT(*) AS n FROM (
        SELECT message_id, attempt FROM wecom_quota WHERE at >= ?
        UNION
        SELECT r.message_id, r.attempt FROM wecom_receipts r
        WHERE r.at >= ? AND NOT EXISTS (
          SELECT 1 FROM wecom_quota q WHERE q.message_id = r.message_id AND q.attempt = r.attempt
        )
      )
    `).get(start, start);
    return Number(row ? row.n : 0);
  }

  /** Called once when this process owns the data directory exclusively. */
  recoverInterrupted(): { unknown: number; released: number } {
    let unknown = 0;
    let released = 0;
    this.store.transaction(() => {
      const rows = this.store.db.prepare(
        "SELECT * FROM wecom_messages WHERE claim_id IS NOT NULL AND claim_id <> ''",
      ).all() as Record<string, unknown>[];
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
      if (this.attemptsInWindow(now, settings.limits.quota.windowMs) >= settings.limits.quota.max) {
        return { status: "quota" } as const;
      }
      const marked = this.store.db.prepare(
        "UPDATE wecom_messages SET claim_stage = 'sending' WHERE id = ? AND claim_id = ?",
      ).run(messageId, claimId);
      if (Number(marked.changes) !== 1) return { status: "lost" } as const;
      const inserted = this.store.db.prepare(
        "INSERT OR IGNORE INTO wecom_quota (message_id, attempt, at) VALUES (?, ?, ?)",
      ).run(messageId, attempt, now);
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
    const settings = this.currentSettings();
    if (!settings || settings.channel === "disabled") return "disabled";
    if (this.attemptsInWindow(this.auth.time(), settings.limits.quota.windowMs) >= settings.limits.quota.max) {
      return "stopped";
    }
    return "simulated";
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
    if (cfg.productIds && !cfg.productIds.includes(productId)) return null;
    return cfg;
  }

  private itemView(row: MessageRow, state: EventState): Record<string, unknown> {
    return {
      ref: row.ref,
      kind: row.object_kind,
      status: row.status,
      event: row.event_kind,
      deadline: "deadline" in state ? state.deadline : null,
      objectId: row.object_id,
      productId: row.product_id,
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
    await this.auth.recheck(ctx);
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
      if (row.recipient_session !== recipientSession) continue;
      const cfg = this.subscription(settings, account, row.event_kind, row.product_id);
      if (!cfg) continue;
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
        if (!validateEvent(openerView, row, state, settings, now)) continue;
        if (!validateEvent(recipientView, row, state, settings, now)) continue;
      } catch (error) {
        const failure = classifyCheckError(error);
        if (failure.state === "stale" || failure.state === "revoked") continue;
        addGap(gaps, failure.gap);
        continue;
      }
      items.push(this.itemView(row,state));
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
    await this.auth.recheck(ctx);
    const account = ctx.principal.account;
    const raw = this.store.db.prepare("SELECT * FROM wecom_messages WHERE ref = ?").get(ref);
    if (!raw) denied();
    const row = toMessageRow(raw as Record<string, unknown>);
    if (row.account !== account) denied();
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
    if (!cfg) denied();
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
      if (!validateEvent(recipientView, row, state, settings, now)) denied();
      if (!validateEvent(openerView, row, state, settings, now)) denied();
    } catch (error) {
      const failure = classifyCheckError(error);
      if (failure.state === "revoked") changed();
      if (failure.state === "stale") denied();
      if (error instanceof Error) throw error;
      throw new BztError("INTERNAL_ERROR", "服务暂时不可用，请按操作编号核实", 500);
    }
    // Always re-query under the opener's current personal context; never return a stored snapshot.
    const detail = query(ctx, "get_detail", { kind: row.object_kind, id: row.object_id });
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
      result.status = "disabled";
      return result;
    }
    const now = this.auth.time();
    const runtimes = new Map<string, RecipientRuntime>();
    for (const cfg of settings.recipients) {
      const runtime = await this.loadRecipientRuntime(cfg);
      runtimes.set(cfg.account, runtime);
      if (runtime.state !== "ready") addGap(gaps, runtime.gap ?? "RECIPIENT_UNAVAILABLE");
    }
    let collectorState: CollectorState = { state: "transient", ctx: null };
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
        collectorState = { state: "transient", ctx: null };
        addGap(gaps, failure.gap || "COLLECTOR_UNAVAILABLE");
      }
    }
    if (collectorState.ctx) {
      try {
        result.generated += this.scanTasks(settings, collectorState.ctx, runtimes, now, gaps);
      } catch {
        addGap(gaps, "SNAPSHOT_PARTIAL");
      }
      try {
        result.generated += this.scanBugs(settings, collectorState.ctx, runtimes, now, gaps);
      } catch {
        addGap(gaps, "SNAPSHOT_PARTIAL");
      }
    }
    result.generated += this.consumeOutbox(settings, runtimes, now, gaps);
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
    input: {
      account: string;
      sessionId: string;
      externalId: string;
      event: EventKind;
      eventKey: string;
      eventState: EventState;
      objectKind: ObjectKind;
      objectId: number;
      productId: number;
      title: string;
      body: string;
      now: number;
      expiresBase?: number;
    },
  ): boolean {
    const id = hash(`wecom:v1:${input.account}:${input.eventKey}`).slice(0, 32);
    const ref = randomBytes(24).toString("base64url");
    const expiresBase = input.expiresBase ?? input.now;
    const expiresAt = expiresBase + settings.limits.messageTtlMs;
    const linkExpiresAt = Math.min(expiresAt, expiresBase + settings.limits.linkTtlMs);
    const result = this.store.db.prepare(`
      INSERT OR IGNORE INTO wecom_messages
        (id, account, recipient_session, external_id, event_kind, event_key, event_state,
         object_kind, object_id, product_id, title, body, ref, status, attempts,
         next_attempt_at, expires_at, link_expires_at, created_at,
         receipt_status, receipt_code, receipt_id, receipt_at, claim_id, claimed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)
    `).run(
      id, input.account, input.sessionId, input.externalId, input.event, input.eventKey,
      JSON.stringify(input.eventState), input.objectKind, input.objectId, input.productId,
      input.title, input.body, ref, expiresAt, linkExpiresAt, input.now,
    );
    return Number(result.changes) > 0;
  }

  private scanTasks(
    settings: Settings,
    collectorCtx: Context,
    runtimes: Map<string, RecipientRuntime>,
    now: number,
    gaps: string[],
  ): number {
    let created = 0;
    const todayStr = today(now);
    const dueLimit = addDays(todayStr, settings.limits.dueWithinDays);
    let page = 1;
    for (;;) {
      let out: Output;
      try {
        out = query(collectorCtx, "query_tasks", { page, limit: 200 });
      } catch {
        addGap(gaps, "SNAPSHOT_PARTIAL");
        break;
      }
      const data = out.data as { items?: unknown; hasMore?: unknown };
      const items = Array.isArray(data.items) ? data.items : [];
      for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const task = raw as {
          kind?: unknown; id?: unknown; productId?: unknown; status?: unknown;
          deadline?: unknown; assignedTo?: unknown;
        };
        if (task.kind !== "task" || typeof task.id !== "number" || typeof task.productId !== "number" ||
            typeof task.status !== "string" || typeof task.deadline !== "string" ||
            typeof task.assignedTo !== "string") continue;
        if (!isTaskUnfinished(task.status)) continue;
        if (task.deadline > dueLimit) continue;
        const account = task.assignedTo;
        if (!this.subscription(settings, account, "task_due", task.productId)) continue;
        const runtime = runtimes.get(account);
        if (!runtime || runtime.state !== "ready" || !runtime.ctx || !runtime.sessionId) continue;
        let detail: Entity<"task"> | undefined;
        try {
          detail = this.runtimeView(runtime).task(task.id);
        } catch (error) {
          const failure = classifyCheckError(error);
          if (failure.state === "unavailable") addGap(gaps, failure.gap);
          continue;
        }
        if (!detail || detail.productId !== task.productId || detail.assignedTo !== account ||
            typeof detail.deadline !== "string" || detail.deadline !== task.deadline ||
            typeof detail.status !== "string" || !isTaskUnfinished(detail.status)) continue;
        const overdue = task.deadline < todayStr;
        const title = overdue ? "任务已逾期" : "任务即将到期";
        const body = overdue
          ? `任务 #${task.id} 已逾期，截止日期 ${task.deadline}`
          : `任务 #${task.id} 将于 ${task.deadline} 到期`;
        try {
          if (this.insertMessage(settings, {
            account,
            sessionId: runtime.sessionId,
            externalId: runtime.cfg.externalId,
            event: "task_due",
            eventKey: `task_due:task:${task.id}:${task.deadline}`,
            eventState: { kind: "task_due", deadline: task.deadline },
            objectKind: "task",
            objectId: task.id,
            productId: task.productId,
            title,
            body,
            now,
          })) created++;
        } catch {
          addGap(gaps, "SNAPSHOT_PARTIAL");
        }
      }
      if (data.hasMore !== true) break;
      page++;
      if (page > 10000) {
        addGap(gaps, "SNAPSHOT_TRUNCATED");
        break;
      }
    }
    return created;
  }

  private scanBugs(
    settings: Settings,
    collectorCtx: Context,
    runtimes: Map<string, RecipientRuntime>,
    now: number,
    gaps: string[],
  ): number {
    let created = 0;
    let page = 1;
    for (;;) {
      let out: Output;
      try {
        out = query(collectorCtx, "query_bugs", { page, limit: 200 });
      } catch {
        addGap(gaps, "SNAPSHOT_PARTIAL");
        break;
      }
      const data = out.data as { items?: unknown; hasMore?: unknown };
      const items = Array.isArray(data.items) ? data.items : [];
      for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const bug = raw as {
          kind?: unknown; id?: unknown; productId?: unknown; openedBy?: unknown;
          resolved?: unknown; resolution?: unknown;
        };
        if (bug.kind !== "bug" || typeof bug.id !== "number" || typeof bug.productId !== "number" ||
            typeof bug.openedBy !== "string" || bug.resolved !== true) continue;
        if (typeof bug.resolution !== "string" || norm(bug.resolution) !== "fixed") continue;
        const account = bug.openedBy;
        if (!this.subscription(settings, account, "bug_release_check", bug.productId)) continue;
        const runtime = runtimes.get(account);
        if (!runtime || runtime.state !== "ready" || !runtime.ctx || !runtime.sessionId) continue;
        let detail: Record<string, unknown> | undefined;
        try {
          detail = this.runtimeView(runtime).bug(bug.id);
        } catch (error) {
          const failure = classifyCheckError(error);
          if (failure.state === "unavailable") addGap(gaps, failure.gap);
          continue;
        }
        if (!detail || detail.productId !== bug.productId || detail.openedBy !== account ||
            detail.resolved !== true) continue;
        if (typeof detail.resolution !== "string" || norm(detail.resolution) !== "fixed") continue;
        const releaseIds: number[] = [];
        if (Array.isArray(detail.releaseIds)) {
          for (const value of detail.releaseIds) {
            if (typeof value === "number" && Number.isInteger(value) && !releaseIds.includes(value)) {
              releaseIds.push(value);
            }
          }
        }
        releaseIds.sort((a, b) => a - b);
        const verified = detail.officiallyReleased === true && releaseIds.length > 0;
        const resolvedBuildId = detail.resolvedBuildId === null || detail.resolvedBuildId === undefined
          ? null : Number(detail.resolvedBuildId);
        const buildKey = resolvedBuildId === null ? "none" : String(resolvedBuildId);
        const eventKey =
          `bug_release_check:bug:${bug.id}:build:${buildKey}:release:${verified ? releaseIds.join(",") : "unverified"}`;
        const title = verified ? "Bug 修复发布已核实" : "Bug 修复发布待核实";
        const body = verified
          ? `Bug #${bug.id} 已解决，已核实正式发布 ${releaseIds.map((id) => `#${id}`).join("、")}；验收未核实`
          : `Bug #${bug.id} 已解决，正式发布证据待核实；验收未核实`;
        try {
          if (this.insertMessage(settings, {
            account,
            sessionId: runtime.sessionId,
            externalId: runtime.cfg.externalId,
            event: "bug_release_check",
            eventKey,
            eventState: {
              kind: "bug_release_check",
              resolvedBuildId,
              releaseIds,
              officiallyReleased: verified,
            },
            objectKind: "bug",
            objectId: bug.id,
            productId: bug.productId,
            title,
            body,
            now,
          })) created++;
        } catch {
          addGap(gaps, "SNAPSHOT_PARTIAL");
        }
      }
      if (data.hasMore !== true) break;
      page++;
      if (page > 10000) {
        addGap(gaps, "SNAPSHOT_TRUNCATED");
        break;
      }
    }
    return created;
  }

  private outboxChange(row: OutboxRow): (Change & { approvedVersion?: number }) | null {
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
    const changes = (parsed as { changes?: unknown }).changes;
    const steps = (parsed as { steps?: unknown }).steps;
    if (!Array.isArray(changes) || !Array.isArray(steps)) return null;
    const change = changes[index];
    const step = steps[index];
    if (!change || typeof change !== "object" || !step || typeof step !== "object") return null;
    if ((change as { kind?: unknown }).kind !== row.kind) return null;
    const state = step as { id?: unknown; status?: unknown };
    if (state.status !== "confirmed" || state.id !== row.object_id) return null;
    if (row.kind === "story.handoff") {
      const {targets} = parsed as {targets?: {before?: {design?: {storyVersion?: unknown}}}[]};
      const version = targets?.[index]?.before?.design?.storyVersion;
      if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return null;
      return {...(change as Change), approvedVersion:version};
    }
    return change as Change;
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
            const change = this.outboxChange(row);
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
                  const state: EventState = { kind: "task_rescheduled", deadline: change.deadline };
                  const eventRow: EventRow = {
                    event_kind: "task_rescheduled",
                    object_kind: "task",
                    object_id: change.taskId,
                    product_id: row.product_id,
                    account,
                  };
                  let valid = false;
                  try {
                    valid = validateEvent(this.runtimeView(runtime), eventRow, state, settings, now);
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
                      event: "task_rescheduled",
                      eventKey: `outbox:${row.id}:task.reschedule:${change.taskId}:${change.deadline}`,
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
            const change = this.outboxChange(row);
            if (!change) {
              addGap(gaps, "OUTBOX_PARTIAL");
            } else if (change.kind === "story.handoff" && change.storyId === row.object_id && change.approvedVersion &&
                       typeof change.assignedTo === "string" && typeof change.featureId === "number") {
              const account = change.assignedTo;
              const expiresAt = row.created + settings.limits.messageTtlMs;
              const linkExpiresAt = Math.min(expiresAt, row.created + settings.limits.linkTtlMs);
              const cfg = this.subscription(settings, account, "design_handoff", row.product_id);
              const runtime = runtimes.get(account);
              if (now < expiresAt && now < linkExpiresAt && cfg && runtime) {
                if (runtime.state === "ready" && runtime.ctx && runtime.sessionId) {
                  const state: EventState = { kind: "design_handoff", featureId: change.featureId, storyVersion: change.approvedVersion };
                  const eventRow: EventRow = {
                    event_kind: "design_handoff",
                    object_kind: "story",
                    object_id: change.storyId,
                    product_id: row.product_id,
                    account,
                  };
                  let valid = false;
                  try {
                    valid = validateEvent(this.runtimeView(runtime), eventRow, state, settings, now);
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
    this.store.transaction(() => {
      const expiredResult = this.store.db.prepare(
        `UPDATE wecom_messages SET status = 'expired'
         WHERE status IN ('pending', 'retry') AND claim_id IS NULL
           AND (expires_at <= ? OR link_expires_at <= ?)`,
      ).run(now, now);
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
        if (row.expires_at <= now || row.link_expires_at <= now) continue;
        if (isScanEvent(row.event_kind)) {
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
            if (!new ContextView(collector.ctx).hasVisible(row.object_kind, row.object_id, row.product_id)) {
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
        const cfg = this.subscription(settings, row.account, row.event_kind, row.product_id);
        if (!cfg) {
          cancelRow(row.id);
          continue;
        }
        const runtime = runtimes.get(row.account);
        if (!runtime || runtime.state === "revoked") {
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
          valid = validateEvent(this.runtimeView(runtime), row, state, settings, now);
        } catch (error) {
          const failure = classifyCheckError(error);
          if (failure.state === "stale" || failure.state === "revoked") {
            valid = false;
          } else {
            addGap(gaps, failure.gap);
            continue;
          }
        }
        if (!valid) cancelRow(row.id);
      }
    });
    return { expired, canceled };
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
      ORDER BY created_at DESC, rowid DESC
    `).all(startNow, startNow, startNow).map((row) => toMessageRow(row as Record<string, unknown>));
    for (const row of rows) {
      const preSettings = this.currentSettings();
      if (!preSettings) {
        addGap(gaps, "CHANNEL_INVALID");
        break;
      }
      if (preSettings.channel === "disabled") break;
      const preCfg = this.subscription(preSettings, row.account, row.event_kind, row.product_id);
      if (!preCfg || row.external_id !== preCfg.externalId) {
        const canceled = this.store.db.prepare(
          `UPDATE wecom_messages SET status = 'canceled'
           WHERE id = ? AND status IN ('pending', 'retry') AND claim_id IS NULL`,
        ).run(row.id);
        if (Number(canceled.changes) > 0) out.canceled++;
        continue;
      }
      const preNow = this.auth.time();
      if (preCfg.quiet && inQuiet(preCfg.quiet, preNow)) continue;
      if (this.attemptsInWindow(preNow, preSettings.limits.quota.windowMs) >= preSettings.limits.quota.max) {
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
        const binding = this.auth.internal(row.account, "recipient");
        recipientPrincipal = binding.principal;
        recipientBindingSession = binding.principal.sessionId;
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
      if (isScanEvent(row.event_kind)) {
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
      // Load the recipient snapshot again after every other await; the final checks below are synchronous.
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
      if (recipientCtx.principal.sessionId !== row.recipient_session) {
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      sendNow = this.auth.time();
      if (sendNow >= row.expires_at || sendNow >= row.link_expires_at) {
        if (expireClaimed()) out.expired++;
        continue;
      }
      if (isScanEvent(row.event_kind)) {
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
        valid = validateEvent(new ContextView(recipientCtx), row, state, settings, sendNow);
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
        if (cancelClaimed()) out.canceled++;
        continue;
      }
      const reservation = this.reserveQuota(row.id, row.attempts + 1, claimId, settings, cfg.quiet);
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
      const outgoing: OutgoingMessage = {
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
      let nextStatus: MessageStatus;
      let receiptStatus: string;
      let nextAttemptAt = 0;
      if (outcome === "accepted") {
        nextStatus = "accepted";
        receiptStatus = "accepted";
      } else if (outcome === "failed") {
        receiptStatus = "failed";
        if (attempt >= settings.limits.maxAttempts) {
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
      out.sent += 1;
      if (outcome === "accepted") out.accepted += 1;
      else out.failed += 1;
    }
    return out;
  }
}
