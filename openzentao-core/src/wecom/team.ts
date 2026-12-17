import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { Config } from "../config.js";
import { changed, hash, userSchema, type User } from "../core/trust.js";
import { fixedWorkbenchUrl } from "./app-transport.js";
import { nativeWebOrigin, privateCredential } from "./production.js";
import type { Settings } from "./settings.js";

export const TEAM_NOTICE_FILE = "team-notice.json";
const MAX_TICKET_BYTES = 512 * 1024;
const positive = z.int().positive();
const session = z.string().regex(/^[a-zA-Z0-9,-]{16,128}$/);

const teamTicketSchema = z.strictObject({
  version: z.literal(1),
  expiresAt: positive,
  collector: z.strictObject({ account: userSchema.shape.account, session }),
  recipients: z.array(z.strictObject({
    account: userSchema.shape.account,
    session,
    expiresAt: positive.optional(),
  })).min(1).max(1000),
  // Optional operator-pinned bindings. When present they must match live configuration.
  nativeUrl: z.string().optional(),
  origin: z.string().optional(),
  corpId: z.string().optional(),
  agentId: positive.optional(),
  maximum: z.int().min(0).max(1000000).optional(),
  lifetimeMax: positive.optional(),
}).superRefine((value, ctx) => {
  const accounts = new Set<string>();
  const sessions = new Set<string>([value.collector.session]);
  for (const [index, recipient] of value.recipients.entries()) {
    if (accounts.has(recipient.account)) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "account"], message: "团队成员账号重复" });
    }
    accounts.add(recipient.account);
    if (sessions.has(recipient.session)) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "session"], message: "团队原生会话必须独立" });
    }
    sessions.add(recipient.session);
  }
});
export type TeamTicket = z.infer<typeof teamTicketSchema>;

function ticketPath(): string {
  const dir = process.env.CREDENTIALS_DIRECTORY;
  if (!dir || !isAbsolute(dir)) changed();
  return join(dir, TEAM_NOTICE_FILE);
}

function readTicket(now: number): TeamTicket {
  const file = ticketPath();
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    changed();
  }
  if (!privateCredential(file, stat) || stat.size > MAX_TICKET_BYTES) changed();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    changed();
  }
  const parsed = teamTicketSchema.safeParse(raw);
  if (!parsed.success) changed();
  if (parsed.data.expiresAt <= now) changed();
  return parsed.data;
}

function assertConfig(config: Config): void {
  if (config.mode !== "production" || config.selfNotice || config.channel !== "wecom" ||
      !config.nativeUrl || config.users.length || !Array.isArray(config.access?.members)) changed();
}

function bindTicket(ticket: TeamTicket, config: Config): void {
  if (ticket.nativeUrl !== undefined && ticket.nativeUrl !== config.nativeUrl) changed();
  if (ticket.origin !== undefined && ticket.origin !== config.access?.origin) changed();
}

export type TeamNoticeRuntime = {
  readonly team: true;
  readonly nativeOrigin: string;
  validate(config: Config, settings: Settings): Settings;
  users(config: Config): User[];
};

/**
 * Team production notification mode. It shares no credential file, grant heap or
 * single-pilot restrictions with productionNotice(); recipients remain independent
 * read-only identities and each member's roster grants and subscription scope are
 * re-evaluated on every read.
 */
export function isTeamNoticeConfig(config: Config): boolean {
  if (config.mode !== "production" || config.selfNotice || !config.access?.members) return false;
  const flag = config.teamNotice;
  if (flag !== "observe" && flag !== "send") return false;
  return config.channel === "wecom";
}

export function teamNotice(initial: Config, now: () => number): TeamNoticeRuntime {
  const nativeOrigin = nativeWebOrigin(process.env.OZT_NATIVE_WEB_ORIGIN);
  const observe = initial.teamNotice === "observe";

  const users = (config: Config): User[] => {
    assertConfig(config);
    const ticket = readTicket(now());
    bindTicket(ticket, config);
    const access = config.access!;
    const members = access.members ?? [];
    const revoked = new Set(access.revoked);
    const allowedProducts = access.productIds ? new Set(access.productIds) : null;
    const productIds = [...new Set(members.filter(m=>!revoked.has(m.account)).flatMap(member => member.grants.map(grant => grant.productId)))]
      .filter(productId => !allowedProducts || allowedProducts.has(productId))
      .sort((a, b) => a - b);
    const reads = [...new Set(access.reads)];
    const collector: User = {
      account: ticket.collector.account,
      nativeToken: ticket.collector.session,
      tokenHash: hash("collector:" + ticket.collector.session),
      expiresAt: ticket.expiresAt,
      publicKey: "",
      grants: productIds.map(productId => ({ productId, reads: [...reads], actions: [] })),
      purpose: "collector",
      epoch: 1,
    };
    const result: User[] = [collector];
    for (const entry of ticket.recipients) {
      const member = members.find(item => item.account === entry.account);
      const expiresAt = Math.min(ticket.expiresAt, entry.expiresAt ?? ticket.expiresAt);
      if (!member || revoked.has(entry.account) || expiresAt <= now()) continue;
      const grants = member.grants
        .filter(grant => !allowedProducts || allowedProducts.has(grant.productId))
        .map(grant => ({
          productId: grant.productId,
          ...(grant.executionIds ? { executionIds: [...grant.executionIds] } : {}),
          reads: [...grant.reads],
          actions: [],
          ...(grant.mineOnly ? { mineOnly: true } : {}),
        }));
      if (!grants.length || !grants.some(grant => grant.reads.length)) continue;
      result.push({
        account: entry.account,
        nativeToken: entry.session,
        tokenHash: hash("recipient:" + entry.session),
        expiresAt,
        publicKey: "",
        grants,
        purpose: "recipient",
        epoch: member.epoch??1,
      });
    }
    return result;
  };

  const validate = (config: Config, settings: Settings): Settings => {
    assertConfig(config);
    const ticket = readTicket(now());
    bindTicket(ticket, config);
    if (settings.channel !== "wecom" || !settings.app || settings.collector !== ticket.collector.account) changed();
    if (ticket.corpId !== undefined && settings.app.corpId !== ticket.corpId) changed();
    if (ticket.agentId !== undefined && settings.app.agentId !== ticket.agentId) changed();
    try {
      fixedWorkbenchUrl(settings.app.workbenchUrl);
    } catch {
      changed();
    }
    const quota = settings.limits.quota;
    if (quota.max === "unlimited") changed();
    if (ticket.maximum !== undefined && quota.max > ticket.maximum) changed();
    if (ticket.lifetimeMax !== undefined &&
        (quota.lifetimeMax === undefined || quota.lifetimeMax > ticket.lifetimeMax)) changed();
    // A pure WeCom minimal identity must not reuse a native member, collector or
    // interactive identity. Disable only that recipient; others stay independent.
    const memberAccounts = new Set(config.access?.members?.map(member => member.account) ?? []);
    const serviceAccounts = new Set(ticket.recipients.map(entry => entry.account));
    for (const recipient of settings.recipients) {
      if (recipient.feedback?.minimalOnly &&
          (config.access?.revoked.includes(recipient.account) || memberAccounts.has(recipient.account) || serviceAccounts.has(recipient.account) ||
           recipient.account === ticket.collector.account)) {
        recipient.events = [];
      }
    }
    if (observe) quota.max = 0;
    return settings;
  };

  return { team: true, nativeOrigin, validate, users };
}
