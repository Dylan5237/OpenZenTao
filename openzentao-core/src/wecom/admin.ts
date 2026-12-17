import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ZenTao, labUrl } from "../api/native.js";
import { seed } from "../api/synthetic.js";
import { loadConfig, type Config } from "../config.js";
import { clock, today } from "../core/clock.js";
import { BztError } from "../core/errors.js";
import { rowSchema, type Context, type Entity, type Principal, type Row, type Snapshot } from "../core/model.js";
import { allows, select } from "../core/policy.js";
import { Authority, digest, hash } from "../core/trust.js";
import { responsibleAccounts } from "../domain/util.js";
import { parseAllowlist } from "./app-transport.js";
import { validateApplication } from "./configuration.js";
import { managerMatches } from "./facts.js";
import { reminders } from "./reminders.js";
import { resolvePolicy, type Scope } from "./schedule.js";
import { settingsSchema, type Settings } from "./settings.js";
import { isTeamNoticeConfig, teamNotice } from "./team.js";

export type NotifyCommand = "notify-check" | "notify-apply" | "notify-status";

type Issue = { code: string; message: string; path?: string };
type RiskCounts = { today: number; overdue: number; soon: number };
type PreviewRecipient = {
  account: string;
  minimalOnly: boolean;
  units: number;
  risk: RiskCounts;
  alerts: RiskCounts & { total: number };
  assigned: number;
  digest: { ready: boolean; items: number; overdue: number; today: number; soon: number };
  manager: { tasks: number; events: number };
  ruleHits: Record<string, number>;
  policyConflicts: number;
  gaps: string[];
};
export type PreviewResult = {
  now: number;
  visibleTasks: number;
  sourceGap: string | null;
  gaps: string[];
  recipients: PreviewRecipient[];
};

function errorMessage(error: unknown): string {
  return error instanceof BztError ? error.code : "请检查状态目录、授权用途、映射及配置格式";
}

function addIssue(issues: Issue[], issue: Issue): void {
  if (!issues.some((item) => item.code === issue.code && item.path === issue.path && item.message === issue.message)) {
    issues.push(issue);
  }
}

function addGap(gaps: string[], gap: string): void {
  if (gap && !gaps.includes(gap)) gaps.push(gap);
}

function parseSettings(raw: unknown): { settings?: Settings; issues: Issue[] } {
  const parsed = settingsSchema.safeParse(raw);
  if (parsed.success) return { settings: parsed.data, issues: [] };
  return {
    issues: parsed.error.issues.map((issue) => ({
      code: "INVALID_SETTINGS",
      path: issue.path.map((part) => String(part)).join("."),
      message: "通知策略字段无效，请按配置契约核对",
    })),
  };
}

function readSettingsFile(path: string, label: string): { settings?: Settings; issues: Issue[] } {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return { issues: [{ code: "SETTINGS_FILE", message: `${label}不存在` }] };
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) {
    return { issues: [{ code: "SETTINGS_FILE", message: `${label}不是合规的私有配置文件` }] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { issues: [{ code: "SETTINGS_FILE", message: `${label}不是有效 JSON` }] };
  }
  return parseSettings(raw);
}

type SyntheticRead = { rows: Row[]; source: "synthetic-sqlite" | "synthetic-seed" };

function readSyntheticRows(corePath: string): SyntheticRead {
  if (!existsSync(corePath)) return { rows: seed(), source: "synthetic-seed" };
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(corePath, { readOnly: true });
  } catch {
    throw new Error("无法只读打开合成状态数据库");
  }
  try {
    let table: unknown;
    try {
      table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='demo_state'").get();
    } catch {
      throw new Error("无法只读查询合成状态数据库");
    }
    if (!table) return { rows: seed(), source: "synthetic-seed" };
    const stored = db.prepare("SELECT content FROM demo_state WHERE id=1").get() as Record<string, unknown> | undefined;
    if (!stored) return { rows: seed(), source: "synthetic-seed" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(stored.content));
    } catch {
      throw new Error("合成状态记录不是有效 JSON");
    }
    const checked = z.array(rowSchema).safeParse(parsed);
    if (!checked.success) throw new Error("合成状态记录格式无效");
    return { rows: checked.data, source: "synthetic-sqlite" };
  } finally {
    db.close();
  }
}

async function loadReadOnlyContext(
  dir: string,
  config: Config,
  settings: Settings,
  now: number,
): Promise<{ ctx: Context; source: string }> {
  if (config.mode === "synthetic") {
    const user = config.users.find((u) => u.account === settings.collector && u.purpose === "collector");
    if (!user) throw new Error("采集身份不存在或用途不符");
    const read = readSyntheticRows(join(dir, "core.sqlite"));
    // Match the synthetic gateway's own visibility rule before applying grant selection.
    const visible = user.account === "alice" ? read.rows : read.rows.filter((row) => row.productId === 1);
    const principal: Principal = {
      account: user.account,
      sessionId: digest(user),
      nativeToken: user.nativeToken,
      expiresAt: user.expiresAt,
      grants: user.grants,
      purpose: "collector",
    };
    const snapshot: Snapshot = {
      account: user.account,
      revision: digest([user.account, user.nativeToken]),
      visibility: digest(visible),
      nativeProducts: visible.filter((row) => row.kind === "product").map((row) => row.id),
      rows: structuredClone(visible),
      gaps: [],
      unavailable: [],
    };
    return { ctx: { principal, snapshot, asOfDay: today(now) }, source: read.source };
  }
  if (config.mode === "zentao-22.6") {
    if (!config.nativeUrl) throw new Error("缺少本机回环原生地址");
    const base = labUrl(config.nativeUrl);
    const gateway = new ZenTao(base, clock);
    const auth = new Authority(() => config, gateway, clock);
    const binding = auth.internal(settings.collector, "collector");
    const ctx = await auth.load(binding.principal);
    await auth.recheck(ctx);
    return { ctx, source: "zentao-22.6-loopback" };
  }
  if (config.mode === "production" && isTeamNoticeConfig(config)) {
    if (!config.nativeUrl) throw new Error("缺少正式原生地址");
    const users = teamNotice(config, clock).users(config);
    const gateway = new ZenTao(config.nativeUrl, clock, "production");
    const auth = new Authority(() => ({ users }), gateway, clock);
    const binding = auth.internal(settings.collector, "collector");
    const ctx = await auth.load(binding.principal);
    await auth.recheck(ctx);
    return { ctx, source: "production" };
  }
  throw new Error("未知运行模式");
}

type ScopeFacts = {
  products: Set<number>;
  people: Set<string>;
  executions: Set<number>;
  projects: Set<number>;
  modules: Map<number, Set<number>>;
};

function collectFacts(config: Config, ctx: Context): ScopeFacts {
  const products = new Set<number>();
  try {
    for (const product of select(ctx, "product")) products.add(product.id);
  } catch {
    // A missing product read grant leaves the visible set empty on purpose.
  }
  const people = new Set<string>();
  for (const user of config.users) people.add(user.account);
  for (const member of config.access?.members ?? []) people.add(member.account);
  if (Array.isArray(config.access?.accounts)) for (const account of config.access.accounts) people.add(account);
  const executions = new Set<number>();
  try {
    for (const execution of select(ctx, "execution")) {
      if (products.has(execution.productId)) executions.add(execution.id);
    }
  } catch {
    // Execution scope cannot be confirmed without a readable execution projection.
  }
  const projects = new Set<number>();
  const modules = new Map<number, Set<number>>();
  for (const row of ctx.snapshot.rows) {
    if (!products.has(row.productId) || ctx.snapshot.unavailable.includes(row.kind) || !allows(ctx.principal,row)) continue;
    if (row.kind === "execution" || row.kind === "build" || row.kind === "release") projects.add(row.projectId);
    if (row.kind === "task" && row.projectId) projects.add(row.projectId);
    if (row.kind === "member") people.add(row.account);
    if (row.kind === "execution") for (const account of row.memberAccounts) people.add(account);
    if (row.kind === "task") {
      if (row.assignedTo) people.add(row.assignedTo);
      if (row.openedBy) people.add(row.openedBy);
      for (const member of row.team ?? []) people.add(member.account);
    }
    if (row.kind === "story" || row.kind === "bug") {
      if (row.assignedTo) people.add(row.assignedTo);
      if (row.openedBy) people.add(row.openedBy);
    }
  }
  try {
    for (const task of select(ctx, "task")) {
      if (!task.moduleId) continue;
      const ids = modules.get(task.productId) ?? new Set<number>();
      ids.add(task.moduleId);
      modules.set(task.productId, ids);
    }
  } catch {
    // Module scope references are confirmed only from readable tasks.
  }
  return { products, people, executions, projects, modules };
}

function scopeIssues(scope: Scope, path: string, facts: ScopeFacts): Issue[] {
  const issues: Issue[] = [];
  const push = (code: string, message: string, suffix = ""): void => {
    issues.push({ code, message, path: path + suffix });
  };
  switch (scope.kind) {
    case "people":
    case "team":
    case "department":
      for (const [index, account] of scope.accounts.entries()) {
        if (!facts.people.has(account)) {
          push("MANAGE_ACCOUNT_UNKNOWN", "管理范围人员账号当前不可见或不存在", `.accounts[${index}]`);
        }
      }
      break;
    case "product":
      if (!facts.products.has(scope.productId)) {
        push("MANAGE_SCOPE_UNKNOWN", "管理范围产品当前不可见或不存在");
      }
      break;
    case "module":
      if (!facts.products.has(scope.productId)) {
        push("MANAGE_SCOPE_UNKNOWN", "管理范围产品当前不可见或不存在");
      } else if (!facts.modules.get(scope.productId)?.has(scope.moduleId)) {
        push("MANAGE_SCOPE_UNKNOWN", "管理范围模块当前不可见或不存在");
      }
      break;
    case "project":
      if (!facts.projects.has(scope.projectId)) {
        push("MANAGE_SCOPE_UNKNOWN", "管理范围项目当前不可见或不存在");
      }
      break;
    case "execution":
      if (!facts.executions.has(scope.executionId)) {
        push("MANAGE_SCOPE_UNKNOWN", "管理范围执行当前不可见或不存在");
      }
      break;
  }
  return issues;
}

function staticAdminIssues(config: Config, settings: Settings, now: number): Issue[] {
  const issues: Issue[] = [];
  try {
    validateApplication(config, settings);
  } catch (error) {
    addIssue(issues, { code: "APPLICATION_INVALID", message: errorMessage(error) });
  }
  try {
    parseAllowlist(settings.recipients.map((recipient) => ({
      account: recipient.account,
      recipient: recipient.externalId,
    })));
  } catch (error) {
    addIssue(issues, { code: "MAPPING_CONFLICT", message: errorMessage(error) });
  }
  if (settings.channel === "disabled") return issues;

  const team = isTeamNoticeConfig(config);
  let serviceUsers = config.users;
  if (team) {
    try {
      serviceUsers = teamNotice(config, () => now).users(config);
    } catch {
      serviceUsers = [];
    }
  }
  const collector = serviceUsers.find((u) => u.account === settings.collector && u.purpose === "collector");
  if (!collector) {
    addIssue(issues, { code: "COLLECTOR_IDENTITY", message: "采集身份不存在或用途不是 collector", path: "collector" });
  } else {
    if (!collector.grants.length) {
      addIssue(issues, { code: "COLLECTOR_GRANTS", message: "采集身份缺少读取范围", path: "collector" });
    }
    if (collector.expiresAt <= now) {
      addIssue(issues, { code: "COLLECTOR_EXPIRED", message: "采集身份凭据已过期", path: "collector" });
    }
  }

  const aliasOwners = new Map<string, number>();
  const products = new Set<number>();
  const needsBug = new Set<number>();
  const needsTask = new Set<number>();
  for (const [index, recipient] of settings.recipients.entries()) {
    const path = `recipients[${index}]`;
    if (!recipient.events.length) {
      addIssue(issues, { code: "NO_EVENTS", message: "收件人未订阅任何事件", path: `${path}.events` });
    }
    if (!recipient.productIds) {
      addIssue(issues, {
        code: "NO_PRODUCT_SCOPE",
        message: "收件人必须显式限定订阅产品范围",
        path: `${path}.productIds`,
      });
    } else {
      for (const productId of recipient.productIds) products.add(productId);
    }
    if (recipient.events.some((event) => event === "bug_accepted" || event === "bug_release_check")) {
      for(const id of recipient.productIds??[])needsBug.add(id);
      if(!recipient.feedback)addIssue(issues,{code:"FEEDBACK_UNMAPPED",message:"反馈通知需要核实原生反馈别名",path});
    }
    if (recipient.events.some(event=>event.startsWith("task_") || event==="manager_rescheduled"))
      for(const id of recipient.productIds??[])needsTask.add(id);
    for (const alias of recipient.feedback?.verifiedAliases ?? []) {
      const normalized = alias.trim().normalize("NFKC").toLowerCase();
      const owner = aliasOwners.get(normalized);
      if (owner !== undefined && owner !== index) {
        addIssue(issues, {
          code: "FEEDBACK_ALIAS_CONFLICT",
          message: "反馈别名与其他收件人冲突",
          path: `${path}.feedback.verifiedAliases`,
        });
      } else if (owner === undefined) {
        aliasOwners.set(normalized, index);
      }
    }
    if (recipient.feedback && recipient.feedback.validUntil <= now) {
      addIssue(issues, {
        code: "FEEDBACK_EXPIRED",
        message: "反馈别名授权已过期",
        path: `${path}.feedback.validUntil`,
      });
    }
    if (recipient.feedback?.minimalOnly) {
      if (config.users.some((u) => u.account === recipient.account) ||
          (team && config.access?.members?.some((m) => m.account === recipient.account))) {
        addIssue(issues, {
          code: "MINIMAL_ACCOUNT_REUSE",
          message: "最小接收身份不能复用原生账号",
          path: `${path}.account`,
        });
      }
      if (recipient.productIds && collector) {
        const allowed = new Set(collector.grants.map((grant) => grant.productId));
        for (const [productIndex, productId] of recipient.productIds.entries()) {
          if (!allowed.has(productId)) {
            addIssue(issues, {
              code: "RECIPIENT_PRODUCT",
              message: "最小反馈产品范围超出采集身份授权",
              path: `${path}.productIds[${productIndex}]`,
            });
          }
        }
      }
    } else {
      const user = serviceUsers.find((u) => u.account === recipient.account && u.purpose === "recipient");
      if (!user) {
        addIssue(issues, {
          code: "RECIPIENT_IDENTITY",
          message: "接收身份不存在或用途不是 recipient",
          path: `${path}.account`,
        });
      } else {
        if (!user.grants.length) {
          addIssue(issues, { code: "RECIPIENT_GRANTS", message: "接收身份缺少读取范围", path: `${path}.account` });
        }
        if (user.expiresAt <= now) {
          addIssue(issues, { code: "RECIPIENT_EXPIRED", message: "接收身份凭据已过期", path: `${path}.account` });
        }
        if (recipient.productIds) {
          const granted = new Set(user.grants.map((grant) => grant.productId));
          for (const [productIndex, productId] of recipient.productIds.entries()) {
            if (!granted.has(productId)) {
              addIssue(issues, {
                code: "RECIPIENT_PRODUCT",
                message: "订阅产品超出接收身份授权",
                path: `${path}.productIds[${productIndex}]`,
              });
            }
          }
        }
      }
      // Receive permission is independent of personal workbench access and login expiry.
    }
  }

  if (collector && collector.grants.length && products.size) {
    for (const productId of [...products].sort((a, b) => a - b)) {
      if (needsTask.has(productId) && !collector.grants.some((grant) =>
        grant.productId === productId && grant.reads.includes("task") && !grant.executionIds && !grant.mineOnly)) {
        addIssue(issues, {
          code: "COLLECTOR_GRANT",
          message: `采集身份缺少产品 ${productId} 的完整任务读取范围`,
          path: "collector",
        });
      }
      if (needsBug.has(productId) && !collector.grants.some((grant) =>
        grant.productId === productId && grant.reads.includes("bug") && !grant.executionIds && !grant.mineOnly)) {
        addIssue(issues, {
          code: "COLLECTOR_GRANT",
          message: `采集身份缺少产品 ${productId} 的完整缺陷读取范围`,
          path: "collector",
        });
      }
    }
  }
  return issues;
}

function snapshotAdminIssues(config: Config, settings: Settings, ctx: Context): Issue[] {
  if (settings.channel === "disabled") return [];
  const issues: Issue[] = [];
  const facts = collectFacts(config, ctx);
  for (const [index, recipient] of settings.recipients.entries()) {
    if (recipient.productIds) {
      for (const [productIndex, productId] of recipient.productIds.entries()) {
        if (!facts.products.has(productId)) {
          addIssue(issues, {
            code: "RECIPIENT_PRODUCT",
            message: "订阅产品当前不可见或不存在",
            path: `recipients[${index}].productIds[${productIndex}]`,
          });
        }
      }
    }
    for (const [scopeIndex, scope] of (recipient.manages ?? []).entries()) {
      for (const issue of scopeIssues(scope, `recipients[${index}].manages[${scopeIndex}]`, facts)) {
        addIssue(issues, issue);
      }
    }
  }
  for (const [index, override] of (settings.schedule?.overrides ?? []).entries()) {
    for (const issue of scopeIssues(override.scope, `schedule.overrides[${index}].scope`, facts)) {
      addIssue(issues, issue);
    }
  }
  return issues;
}

/** Pure hit preview over the given already-readable context. Never sends or writes. */
export function previewSettings(settings: Settings, ctx: Context, now: number): PreviewResult {
  const gaps: string[] = [];
  let tasks: Entity<"task">[] = [];
  let sourceGap: string | null = null;
  try {
    if(settings.recipients.some(r=>r.events.some(e=>e.startsWith("task_") || e==="manager_rescheduled")))
      tasks = select(ctx, "task");
  } catch (error) {
    sourceGap = error instanceof BztError ? error.code : "SOURCE_UNAVAILABLE";
    addGap(gaps, sourceGap);
  }
  const recipients: PreviewRecipient[] = settings.recipients.map((recipient) => {
    const accountGaps: string[] = [];
    const addAccountGap = (gap: string): void => {
      addGap(accountGaps, gap);
      addGap(gaps, gap);
    };
    if (recipient.feedback?.minimalOnly) {
      return {
        account: recipient.account,
        minimalOnly: true,
        units: 0,
        risk: { today: 0, overdue: 0, soon: 0 },
        alerts: { today: 0, overdue: 0, soon: 0, total: 0 },
        assigned: 0,
        digest: { ready: false, items: 0, overdue: 0, today: 0, soon: 0 },
        manager: { tasks: 0, events: 0 },
        ruleHits: {
          task_today: 0,
          task_overdue: 0,
          task_due: 0,
          task_assigned: 0,
          task_digest: 0,
          manager_rescheduled: 0,
        },
        policyConflicts: 0,
        gaps: accountGaps,
      };
    }
    const plan = reminders(tasks, recipient, now, settings.schedule);
    for (const gap of plan.gaps) addAccountGap(gap);
    const risk: RiskCounts = { today: 0, overdue: 0, soon: 0 };
    const alerts: RiskCounts & { total: number } = { today: 0, overdue: 0, soon: 0, total: 0 };
    let assigned = 0;
    for (const unit of plan.units) {
      if (unit.risk) risk[unit.risk] += 1;
      if (unit.alert && unit.risk) {
        alerts[unit.risk] += 1;
        alerts.total += 1;
      }
      if (unit.assigned) assigned += 1;
    }
    let policyConflicts = 0;
    for (const task of tasks) {
      if (recipient.productIds && !recipient.productIds.includes(task.productId)) continue;
      if (resolvePolicy(settings.schedule, task, recipient.account) === null) policyConflicts += 1;
    }
    if (resolvePolicy(settings.schedule, undefined, recipient.account) === null) policyConflicts += 1;
    if (policyConflicts > 0) addAccountGap("POLICY_CONFLICT");
    let managerTasks = 0;
    let managerEvents = 0;
    for (const task of tasks) {
      if (!managerMatches(recipient, task, settings)) continue;
      managerTasks += 1;
      managerEvents += task.deadlineEvents?.length ?? 0;
    }
    const digestReady = plan.digest !== null;
    const digest = plan.digest
      ? {
          ready: true,
          items: plan.digest.items.length,
          overdue: plan.digest.overdue,
          today: plan.digest.today,
          soon: plan.digest.soon,
        }
      : { ready: false, items: 0, overdue: 0, today: 0, soon: 0 };
    return {
      account: recipient.account,
      minimalOnly: false,
      units: plan.units.length,
      risk,
      alerts,
      assigned,
      digest,
      manager: { tasks: managerTasks, events: managerEvents },
      ruleHits: {
        task_today: alerts.today,
        task_overdue: alerts.overdue,
        task_due: alerts.soon,
        task_assigned: assigned,
        task_digest: digestReady ? digest.items : 0,
        manager_rescheduled: managerEvents,
      },
      policyConflicts,
      gaps: accountGaps,
    };
  });
  return { now, visibleTasks: tasks.length, sourceGap, gaps, recipients };
}

async function inspectSettings(
  dir: string,
  config: Config,
  settings: Settings,
  now: number,
): Promise<{ issues: Issue[]; preview: PreviewResult | null; source: string | null }> {
  const issues = staticAdminIssues(config, settings, now);
  if (settings.channel === "disabled") return { issues, preview: null, source: null };
  if (issues.length) return { issues, preview: null, source: null };
  try {
    const { ctx, source } = await loadReadOnlyContext(dir, config, settings, now);
    for (const issue of snapshotAdminIssues(config, settings, ctx)) addIssue(issues, issue);
    if(ctx.snapshot.gaps.length) addIssue(issues,{code:"SNAPSHOT_PARTIAL",message:"采集存在缺口，无法确认管理范围"});
    const preview = previewSettings(settings, ctx, now);
    for (const [index, recipient] of preview.recipients.entries()) {
      if (recipient.gaps.includes("POLICY_CONFLICT")) {
        addIssue(issues, {
          code: "POLICY_CONFLICT",
          message: "策略覆盖存在冲突",
          path: `recipients[${index}]`,
        });
      }
    }
    if (preview.sourceGap) {
      addIssue(issues, { code: "PREVIEW_SOURCE", message: `预览数据源不可用: ${preview.sourceGap}` });
    }
    return { issues, preview, source };
  } catch (error) {
    addIssue(issues, { code: "SOURCE_UNAVAILABLE", message: errorMessage(error) });
    return { issues, preview: null, source: null };
  }
}

function writeSettingsAtomic(dir: string, settings: Settings, configDigest: string): void {
  const target = join(dir, "wecom.json");
  try {
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("目标 wecom.json 类型不合规");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const tmp = join(dir, `.wecom-${randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(settings, null, 2) + "\n", { encoding: "utf8" });
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    if (digest(loadConfig(dir)) !== configDigest) throw new Error("授权配置已变更，请重新检查");
    renameSync(tmp, target);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure while cleaning up
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      // temp file may not have been created
    }
    throw error;
  }
}

const KNOWN_STATUSES = ["pending", "retry", "accepted", "failed", "unknown", "expired", "canceled"] as const;
const ATTENTION_ACTIONS: Record<string, string> = {
  BUG_BASELINE_INCOMPLETE: "核对采集身份对相关产品的完整缺陷读取范围并重建基线",
  BUG_OPENED_AT_UNVERIFIED: "核对缺陷 openedAt 来源，缺少可信发生时间时不发送反馈通知",
  FEEDBACK_UNAUTHORIZED: "核对反馈别名授权、有效期、产品范围及接收身份",
  FEEDBACK_UNMAPPED: "核对缺陷反馈人是否匹配已审核别名",
  FEEDBACK_CONFLICT: "同名反馈别名归属冲突，需管理员确认唯一收件人",
  FEEDBACK_MISSING: "缺陷缺少反馈人字段，无法路由反馈通知",
  FEEDBACK_TRUNCATED: "缺陷反馈人字段可能被截断，需核对原文宽度后处理",
  FEEDBACK_UNVERIFIED: "缺陷反馈人字段含不可信字符，需人工核对",
  TASK_DEADLINE_HISTORY_INCOMPLETE: "任务改期历史不完整，需核对原生记录后再启用改期通知",
  DEADLINE_DIRECTION_UNVERIFIED: "改期起止日期缺失或方向无法核实，未发送管理改期通知",
  MANAGER_UNROUTED: "为改期任务配置匹配的管理范围或收件人",
  MANAGER_UNAUTHORIZED: "核对管理收件人接收身份及可见范围",
  DIGEST_INCOMPLETE: "核对摘要所需的可见任务范围与策略配置",
};

type StatusReferences = {
  refHash: string;
  status: string;
  attempts: number;
  receiptStatus: string | null;
  errorCode: string | null;
  nextAttemptAt: number;
  expiresAt: number;
  linkExpiresAt: number;
  expired: boolean;
  claimed: boolean;
  claimStage: string | null;
  createdAt: number;
};

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function emptyStatus(now: number, present: boolean, readable: boolean, tables: {
  wecom_messages: boolean;
  wecom_attention: boolean;
  wecom_quota: boolean;
}) {
  const byStatus: Record<string, number> = {};
  for (const status of KNOWN_STATUSES) byStatus[status] = 0;
  return {
    ok: true as boolean,
    command: "notify-status" as const,
    now,
    database: { file: "core.sqlite", present, readable, tables },
    messages: {
      total: 0,
      byStatus,
      byErrorCode: {} as Record<string, number>,
      references: [] as StatusReferences[],
      referencesTotal: 0,
      referencesTruncated: false,
    },
    attention: {
      total: 0,
      unresolved: 0,
      byCode: [] as Array<{ code: string; total: number; unresolved: number }>,
      unresolvedRefs: [] as Array<{ refHash: string; code: string; firstSeen: number; lastSeen: number }>,
      refsTruncated: false,
    },
    quota: {
      reservations: 0,
      distinctMessages: 0,
      firstAt: null as number | null,
      lastAt: null as number | null,
    },
    remediation: [] as Array<{ code: string; count: number; action: string; detail?: string }>,
    notes: [] as string[],
  };
}

function statusResult(dir: string, now: number) {
  const dbPath = join(dir, "core.sqlite");
  const result = emptyStatus(now, existsSync(dbPath), false, {
    wecom_messages: false,
    wecom_attention: false,
    wecom_quota: false,
  });
  if (!result.database.present) {
    result.notes.push("core.sqlite 不存在，当前状态目录尚未初始化或不含服务数据库");
    return result;
  }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    result.ok = false;
    result.notes.push("core.sqlite 无法以只读方式打开");
    return result;
  }
  try {
    result.database.readable = true;
    const tableNames = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Record<string, unknown>[])
        .map((row) => String(row.name)),
    );
    const hasMessages = tableNames.has("wecom_messages");
    const hasAttention = tableNames.has("wecom_attention");
    const hasQuota = tableNames.has("wecom_quota");
    result.database.tables = {
      wecom_messages: hasMessages,
      wecom_attention: hasAttention,
      wecom_quota: hasQuota,
    };
    if (!hasMessages) result.notes.push("wecom_messages 表不存在，渠道消息尚未初始化");
    if (!hasAttention) result.notes.push("wecom_attention 表不存在，尚无扫描关注项记录");
    if (!hasQuota) result.notes.push("wecom_quota 表不存在，尚无额度预占记录");

    if (hasMessages) {
      const groups = db.prepare(
        "SELECT status, COUNT(*) AS n FROM wecom_messages GROUP BY status ORDER BY status",
      ).all() as Record<string, unknown>[];
      for (const row of groups) {
        const status = String(row.status);
        result.messages.byStatus[status] = num(row.n);
        result.messages.total += num(row.n);
      }
      const errorGroups = db.prepare(
        `SELECT receipt_code, COUNT(*) AS n FROM wecom_messages
         WHERE receipt_code IS NOT NULL AND receipt_code <> ''
         GROUP BY receipt_code ORDER BY n DESC, receipt_code ASC`,
      ).all() as Record<string, unknown>[];
      for (const row of errorGroups) {
        result.messages.byErrorCode[String(row.receipt_code)] = num(row.n);
      }
      const abnormalWhere = `status IN ('pending','retry','failed','unknown') OR (claim_id IS NOT NULL AND claim_id <> '')`;
      const totalAbnormal = num((db.prepare(
        `SELECT COUNT(*) AS n FROM wecom_messages WHERE ${abnormalWhere}`,
      ).get() as Record<string, unknown> | undefined)?.n);
      result.messages.referencesTotal = totalAbnormal;
      const refs = db.prepare(
        `SELECT id, ref, status, attempts, receipt_status, receipt_code, next_attempt_at,
                expires_at, link_expires_at, claim_id IS NOT NULL AS claimed, claim_stage, created_at
         FROM wecom_messages
         WHERE ${abnormalWhere}
         ORDER BY created_at DESC, id ASC LIMIT 100`,
      ).all() as Record<string, unknown>[];
      result.messages.references = refs.map((row) => {
        const expiresAt = num(row.expires_at);
        const linkExpiresAt = num(row.link_expires_at);
        const ref = row.ref === null || row.ref === undefined ? String(row.id ?? "") : String(row.ref);
        return {
          refHash: hash(ref).slice(0, 32),
          status: String(row.status),
          attempts: num(row.attempts),
          receiptStatus: nullableText(row.receipt_status),
          errorCode: nullableText(row.receipt_code),
          nextAttemptAt: num(row.next_attempt_at),
          expiresAt,
          linkExpiresAt,
          expired: now >= expiresAt || now >= linkExpiresAt,
          claimed: num(row.claimed) !== 0,
          claimStage: nullableText(row.claim_stage),
          createdAt: num(row.created_at),
        };
      });
      result.messages.referencesTruncated = totalAbnormal > result.messages.references.length;

      const claimed = num((db.prepare(
        `SELECT COUNT(*) AS n FROM wecom_messages
         WHERE status IN ('pending','retry') AND claim_id IS NOT NULL AND claim_id <> ''`,
      ).get() as Record<string, unknown> | undefined)?.n);
      if (claimed > 0) {
        result.remediation.push({
          code: "CLAIMED_MESSAGES",
          count: claimed,
          action: "存在已领取未释放消息；确认服务进程退出后由服务启动恢复处理，勿并发重发",
        });
      }
      const expiredPending = num((db.prepare(
        `SELECT COUNT(*) AS n FROM wecom_messages
         WHERE status IN ('pending','retry') AND (expires_at <= ? OR link_expires_at <= ?)`,
      ).get(now, now) as Record<string, unknown> | undefined)?.n);
      if (expiredPending > 0) {
        result.remediation.push({
          code: "EXPIRED_PENDING",
          count: expiredPending,
          action: "存在已过期待发消息，等待服务核对并转为过期或取消",
        });
      }
      if ((result.messages.byStatus.unknown ?? 0) > 0) {
        result.remediation.push({
          code: "UNKNOWN_RECEIPTS",
          count: result.messages.byStatus.unknown ?? 0,
          action: "结果不明消息禁止自动重发，按哈希引用核对回执与渠道记录",
        });
      }
      if ((result.messages.byStatus.failed ?? 0) > 0) {
        result.remediation.push({
          code: "FAILED_MESSAGES",
          count: result.messages.byStatus.failed ?? 0,
          action: "按错误码核对接收映射与权限，修复后由管理员决定是否重新通知",
        });
      }
      if ((result.messages.byStatus.retry ?? 0) > 0) {
        result.remediation.push({
          code: "RETRY_PENDING",
          count: result.messages.byStatus.retry ?? 0,
          action: "等待下一轮服务扫描；持续失败时核对错误码与重试上限",
        });
      }
    }

    if (hasAttention) {
      const attentionGroups = db.prepare(
        `SELECT code, COUNT(*) AS total,
                SUM(CASE WHEN resolved IS NULL THEN 1 ELSE 0 END) AS unresolved
         FROM wecom_attention GROUP BY code ORDER BY unresolved DESC, code ASC`,
      ).all() as Record<string, unknown>[];
      result.attention.byCode = attentionGroups.map((row) => ({
        code: String(row.code),
        total: num(row.total),
        unresolved: num(row.unresolved),
      }));
      result.attention.total = result.attention.byCode.reduce((sum, row) => sum + row.total, 0);
      result.attention.unresolved = result.attention.byCode.reduce((sum, row) => sum + row.unresolved, 0);
      const unresolvedRows = db.prepare(
        `SELECT key, code, first_seen, last_seen FROM wecom_attention
         WHERE resolved IS NULL ORDER BY last_seen DESC, key ASC LIMIT 100`,
      ).all() as Record<string, unknown>[];
      result.attention.unresolvedRefs = unresolvedRows.map((row) => ({
        refHash: hash(String(row.key ?? "")).slice(0, 32),
        code: String(row.code),
        firstSeen: num(row.first_seen),
        lastSeen: num(row.last_seen),
      }));
      result.attention.refsTruncated = result.attention.unresolved > result.attention.unresolvedRefs.length;
      for (const entry of result.attention.byCode) {
        if (entry.unresolved <= 0) continue;
        result.remediation.push({
          code: "ATTENTION",
          detail: entry.code,
          count: entry.unresolved,
          action: ATTENTION_ACTIONS[entry.code] ?? "按关注项错误码核对扫描数据源与配置",
        });
      }
    }

    if (hasQuota) {
      const quota = db.prepare(
        `SELECT COUNT(*) AS reservations, COUNT(DISTINCT message_id) AS distinct_messages,
                MIN(at) AS first_at, MAX(at) AS last_at FROM wecom_quota`,
      ).get() as Record<string, unknown> | undefined;
      result.quota = {
        reservations: num(quota?.reservations),
        distinctMessages: num(quota?.distinct_messages),
        firstAt: quota?.first_at === null || quota?.first_at === undefined ? null : num(quota.first_at),
        lastAt: quota?.last_at === null || quota?.last_at === undefined ? null : num(quota.last_at),
      };
    }
    return result;
  } catch {
    result.ok = false;
    result.notes.push("core.sqlite 只读查询失败，请核对数据库结构与完整性");
    return result;
  } finally {
    db.close();
  }
}

export async function manageNotifications(
  dir: string,
  command: NotifyCommand,
  input?: string,
): Promise<unknown> {
  const stateDir = resolve(dir);
  const now = clock();
  if (command === "notify-status") return statusResult(stateDir, now);
  if (command !== "notify-check" && command !== "notify-apply") {
    return {
      ok: false,
      command,
      issues: [{ code: "INVALID_COMMAND", message: "不支持的通知管理命令" }],
      preview: null,
    };
  }

  let config: Config;
  try {
    config = loadConfig(stateDir);
  } catch (error) {
    return {
      ok: false,
      command,
      ...(command === "notify-apply" ? { applied: false } : {}),
      issues: [{ code: "CONFIG", message: `服务配置不可用: ${errorMessage(error)}` }],
      preview: null,
    };
  }

  if (command === "notify-apply" && input === undefined) {
    return {
      ok: false,
      command,
      applied: false,
      issues: [{ code: "INPUT_REQUIRED", message: "notify-apply 需要完整 wecom.json 候选绝对路径" }],
      preview: null,
    };
  }
  if (input !== undefined && !isAbsolute(input)) {
    return {
      ok: false,
      command,
      ...(command === "notify-apply" ? { applied: false } : {}),
      issues: [{ code: "INPUT_PATH", message: "候选 wecom.json 路径必须为绝对路径" }],
      preview: null,
    };
  }
  const settingsPath = input ?? join(stateDir, "wecom.json");
  const loaded = readSettingsFile(settingsPath, input === undefined ? "当前 wecom.json" : "候选 wecom.json");
  if (!loaded.settings) {
    return {
      ok: false,
      command,
      ...(command === "notify-apply" ? { applied: false } : {}),
      issues: loaded.issues,
      preview: null,
    };
  }
  const settings = loaded.settings;

  if (command === "notify-check") {
    try {
      const { issues, preview, source } = await inspectSettings(stateDir, config, settings, now);
      return {
        ok: issues.length === 0,
        command,
        mode: config.mode,
        channel: settings.channel,
        collector: settings.collector,
        recipientCount: settings.recipients.length,
        source: input === undefined ? "current" : "candidate",
        settingsFile: input === undefined ? "wecom.json" : basename(input),
        dataSource: source,
        issues,
        preview,
      };
    } catch (error) {
      return {
        ok: false,
        command,
        issues: [{ code: "CHECK_FAILED", message: errorMessage(error) }],
        preview: null,
      };
    }
  }

  // notify-apply: simulated state can always change offline. A production team
  // instance whose server.json already selected teamNotice may update its own
  // validated wecom.json; it never edits server.json or switches the mode.
  const issues: Issue[] = [];
  const teamApply = isTeamNoticeConfig(config);
  if (config.channel !== "simulated" && !teamApply) {
    addIssue(issues, {
      code: "APPLY_CHANNEL",
      message: "仅允许在 server.json 渠道为 simulated 时应用通知配置",
    });
  }
  if (settings.channel !== "simulated" && settings.channel !== "disabled" &&
      !(teamApply && settings.channel === "wecom")) {
    addIssue(issues, {
      code: "CHANNEL_NOT_ALLOWED",
      message: "命令行工具不能启用真实渠道",
    });
  }
  try {
    const inspected = await inspectSettings(stateDir, config, settings, now);
    for (const issue of inspected.issues) addIssue(issues, issue);
    if (issues.length) {
      return {
        ok: false,
        command,
        applied: false,
        mode: config.mode,
        channel: settings.channel,
        recipientCount: settings.recipients.length,
        issues,
        preview: inspected.preview,
      };
    }
    writeSettingsAtomic(stateDir, settings, digest(config));
    return {
      ok: true,
      command,
      applied: true,
      mode: config.mode,
      channel: settings.channel,
      recipientCount: settings.recipients.length,
      settingsFile: "wecom.json",
      dataSource: inspected.source,
      issues: [],
      preview: inspected.preview,
    };
  } catch (error) {
    return {
      ok: false,
      command,
      applied: false,
      mode: config.mode,
      channel: settings.channel,
      recipientCount: settings.recipients.length,
      issues: [{ code: "APPLY_FAILED", message: errorMessage(error) }],
      preview: null,
    };
  }
}
