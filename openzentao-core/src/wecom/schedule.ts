import { z } from "zod";
import type { Entity } from "../core/model.js";
import { today } from "../core/clock.js";

const positiveId = z.int().positive();
const account = z.string().regex(/^[a-zA-Z0-9_.@-]{1,60}$/);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const date = z.iso.date();

const accountList = z.array(account).min(1).refine(
  (value) => new Set(value).size === value.length,
  { message: "账号不能重复" },
);

const namedScope = (kind: "team" | "department") => z.strictObject({
  kind: z.literal(kind),
  name: z.string().min(1).max(200).refine(
    (value) => value.trim().length > 0,
    { message: "名称不能为空" },
  ),
  accounts: accountList,
});

export const scopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("product"), productId: positiveId }),
  z.strictObject({ kind: z.literal("module"), productId: positiveId, moduleId: positiveId }),
  z.strictObject({ kind: z.literal("project"), projectId: positiveId }),
  z.strictObject({ kind: z.literal("execution"), executionId: positiveId }),
  z.strictObject({ kind: z.literal("people"), accounts: accountList }),
  namedScope("team"),
  namedScope("department"),
]);
export type Scope = z.infer<typeof scopeSchema>;

const quietSchema = z.strictObject({ from: hhmm, to: hhmm }).refine(
  (value) => value.from !== value.to,
  { message: "静默时段不能为空或全天", path: ["to"] },
);

const policySchema = z.strictObject({
  digestAt: hhmm,
  workdaysOnly: z.boolean(),
  soonWorkdays: z.int().min(0).max(366),
  quiet: quietSchema.nullable(),
  sendEmpty: z.boolean(),
  includeParents: z.boolean(),
  alertToday: z.boolean(),
  alertOverdue: z.boolean(),
  alertAssigned: z.boolean(),
  alertSoon: z.boolean(),
  repeatOverdue: z.boolean(),
});
const policyPatchSchema = z.strictObject({
  digestAt: hhmm.optional(),
  workdaysOnly: z.boolean().optional(),
  soonWorkdays: z.int().min(0).max(366).optional(),
  quiet: quietSchema.nullable().optional(),
  sendEmpty: z.boolean().optional(),
  includeParents: z.boolean().optional(),
  alertToday: z.boolean().optional(),
  alertOverdue: z.boolean().optional(),
  alertAssigned: z.boolean().optional(),
  alertSoon: z.boolean().optional(),
  repeatOverdue: z.boolean().optional(),
});
export type Policy = z.infer<typeof policySchema>;

const overrideSchema = z.strictObject({
  scope: scopeSchema,
  policy: policyPatchSchema,
});

export const scheduleSchema = z.strictObject({
  defaults: policyPatchSchema.optional(),
  overrides: z.array(overrideSchema).optional(),
  holidays: z.array(date).optional(),
  workdays: z.array(date).optional(),
}).superRefine((value, ctx) => {
  for (const key of ["holidays", "workdays"] as const) {
    const list = value[key];
    if (list && new Set(list).size !== list.length) {
      ctx.addIssue({ code: "custom", path: [key], message: "日期不能重复" });
    }
  }
  const holidays = new Set(value.holidays ?? []);
  for (const [index, day] of (value.workdays ?? []).entries()) {
    if (holidays.has(day)) {
      ctx.addIssue({ code: "custom", path: ["workdays", index], message: "调休工作日不能与假期相交" });
    }
  }
});
export type Schedule = z.infer<typeof scheduleSchema>;

const DEFAULT_POLICY: Policy = {
  digestAt: "09:00",
  workdaysOnly: true,
  soonWorkdays: 3,
  quiet: { from: "20:00", to: "08:30" },
  sendEmpty: false,
  includeParents: false,
  alertToday: true,
  alertOverdue: true,
  alertAssigned: true,
  alertSoon: false,
  repeatOverdue: false,
};

const POLICY_KEYS = [
  "digestAt",
  "workdaysOnly",
  "soonWorkdays",
  "quiet",
  "sendEmpty",
  "includeParents",
  "alertToday",
  "alertOverdue",
  "alertAssigned",
  "alertSoon",
  "repeatOverdue",
] as const;
type PolicyKey = (typeof POLICY_KEYS)[number];

function setField(target: Policy, key: PolicyKey, value: Policy[PolicyKey]): void {
  Object.assign(target, { [key]: value });
}

function sameValue(a: Policy[PolicyKey] | undefined, b: Policy[PolicyKey] | undefined): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== "object" || typeof b !== "object") return false;
  const left = a as { from: string; to: string };
  const right = b as { from: string; to: string };
  return left.from === right.from && left.to === right.to;
}

/** Match explicit task scopes, or people/team/department against the responsible accounts given. */
export function matches(scope: Scope, task: Entity<"task">, accounts: readonly string[]): boolean {
  switch (scope.kind) {
    case "product":
      return task.productId === scope.productId;
    case "module":
      return task.productId === scope.productId && task.moduleId === scope.moduleId;
    case "project":
      return task.projectId === scope.projectId;
    case "execution":
      return task.executionId === scope.executionId;
    case "people":
    case "team":
    case "department": {
      const targets = new Set(accounts);
      return scope.accounts.some((value) => targets.has(value));
    }
  }
}

function scopeApplies(scope: Scope, task: Entity<"task"> | undefined, account: string): boolean {
  if (scope.kind === "people" || scope.kind === "team" || scope.kind === "department") {
    return scope.accounts.includes(account);
  }
  if (task === undefined) return false;
  return matches(scope, task, [account]);
}

/**
 * Merge base defaults, global defaults and every matching override. Two matching
 * overrides that set one field to different values conflict (null); order gives no priority.
 */
export function resolvePolicy(
  schedule: Schedule | undefined,
  task: Entity<"task"> | undefined,
  account: string,
  productId?: number,
): Policy | null {
  const result: Policy = {
    ...DEFAULT_POLICY,
    quiet: DEFAULT_POLICY.quiet === null ? null : { ...DEFAULT_POLICY.quiet },
  };
  const defaults = schedule?.defaults;
  if (defaults) {
    for (const key of POLICY_KEYS) {
      const value = defaults[key];
      if (value !== undefined) setField(result, key, value);
    }
  }
  const applied = new Map<PolicyKey, Policy[PolicyKey]>();
  for (const entry of schedule?.overrides ?? []) {
    const productMatch = !task && entry.scope.kind === "product" && entry.scope.productId === productId;
    if (!productMatch && !scopeApplies(entry.scope, task, account)) continue;
    for (const key of POLICY_KEYS) {
      const value = entry.policy[key];
      if (value === undefined) continue;
      if (applied.has(key)) {
        if (!sameValue(applied.get(key), value)) return null;
      } else {
        applied.set(key, value);
        setField(result, key, value);
      }
    }
  }
  return result;
}

export function dayAt(now: number): string {
  return today(now);
}

const DAY_MS = 86_400_000;

function dayNumber(day: string): number | null {
  const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (parsed === null) return null;
  const year = Number(parsed[1]);
  const month = Number(parsed[2]);
  const dateOfMonth = Number(parsed[3]);
  const value = new Date(0);
  value.setUTCHours(0, 0, 0, 0);
  value.setUTCFullYear(year, month - 1, dateOfMonth);
  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== dateOfMonth
  ) {
    return null;
  }
  return Math.floor(value.getTime() / DAY_MS);
}

function weekday(day: number): number {
  return (((day + 4) % 7) + 7) % 7;
}

function dayNumberSet(days: readonly string[] | undefined): Set<number> {
  const set = new Set<number>();
  for (const day of days ?? []) {
    const value = dayNumber(day);
    if (value !== null) set.add(value);
  }
  return set;
}

function isWorkdayNumber(day: number, workdays: ReadonlySet<number>, holidays: ReadonlySet<number>): boolean {
  if (workdays.has(day)) return true;
  if (holidays.has(day)) return false;
  const dayOfWeek = weekday(day);
  return dayOfWeek !== 0 && dayOfWeek !== 6;
}

export function isWorkday(day: string, schedule?: Schedule): boolean {
  const value = dayNumber(day);
  if (value === null) return false;
  return isWorkdayNumber(value, dayNumberSet(schedule?.workdays), dayNumberSet(schedule?.holidays));
}

function localMinuteOfDay(now: number): number {
  const minutes = Math.floor((now + 8 * 3_600_000) / 60_000);
  return ((minutes % 1440) + 1440) % 1440;
}

function parseHm(value: string): number | null {
  const parsed = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (parsed === null) return null;
  return Number(parsed[1]) * 60 + Number(parsed[2]);
}

/** Local (UTC+8) quiet window: start inclusive, end exclusive; overnight windows wrap. */
export function isQuiet(quiet: Policy["quiet"], now: number): boolean {
  if (quiet === null) return false;
  const from = parseHm(quiet.from);
  const to = parseHm(quiet.to);
  if (from === null || to === null || from === to) return false;
  const minute = localMinuteOfDay(now);
  if (from < to) return minute >= from && minute < to;
  return minute >= from || minute < to;
}

export function digestReady(policy: Policy, now: number, schedule?: Schedule): boolean {
  const day = dayAt(now);
  if (policy.workdaysOnly && !isWorkday(day, schedule)) return false;
  if (isQuiet(policy.quiet, now)) return false;
  const at = parseHm(policy.digestAt);
  if (at === null) return false;
  return localMinuteOfDay(now) >= at;
}

function countWeekdays(from: number, to: number): number {
  if (to < from) return 0;
  const total = to - from + 1;
  let count = Math.floor(total / 7) * 5;
  let dayOfWeek = weekday(from);
  for (let index = 0; index < total % 7; index += 1) {
    if (dayOfWeek !== 0 && dayOfWeek !== 6) count += 1;
    dayOfWeek = (dayOfWeek + 1) % 7;
  }
  return count;
}

/** Deadline risk classification; soon counts workdays unless workdaysOnly is false. */
export function risk(
  deadline: string | null,
  now: number,
  policy: Policy,
  schedule?: Schedule,
): "overdue" | "today" | "soon" | null {
  if (deadline === null) return null;
  const deadlineNumber = dayNumber(deadline);
  const todayNumber = dayNumber(dayAt(now));
  if (deadlineNumber === null || todayNumber === null) return null;
  if (deadlineNumber < todayNumber) return "overdue";
  if (deadlineNumber === todayNumber) return "today";
  if (policy.soonWorkdays <= 0) return null;
  const difference = deadlineNumber - todayNumber;
  if (!policy.workdaysOnly) return difference <= policy.soonWorkdays ? "soon" : null;
  if (difference <= policy.soonWorkdays) return "soon";
  let count = countWeekdays(todayNumber + 1, deadlineNumber);
  for (const day of dayNumberSet(schedule?.workdays)) {
    const dayOfWeek = weekday(day);
    if (day > todayNumber && day <= deadlineNumber && (dayOfWeek === 0 || dayOfWeek === 6)) count += 1;
  }
  for (const day of dayNumberSet(schedule?.holidays)) {
    const dayOfWeek = weekday(day);
    if (day > todayNumber && day <= deadlineNumber && dayOfWeek !== 0 && dayOfWeek !== 6) count -= 1;
  }
  return count <= policy.soonWorkdays ? "soon" : null;
}
