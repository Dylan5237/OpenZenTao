import type { Kind } from "../core/catalog.js";
import type { Context, Entity } from "../core/model.js";
import { select } from "../core/policy.js";

const CLOSED_STATUSES = new Set([
  "closed", "cancel", "cancelled", "已关闭", "取消",
]);
const DONE_STATUSES = new Set([
  "done", "closed", "finished", "completed", "已完成", "已关闭",
]);
const MUTABLE_TASK_STATUSES = new Set(["wait", "doing", "pause", "changed"]);
const USABLE_EXECUTION_STATUSES = new Set(["wait", "doing", "active"]);

export function norm(value: string): string {
  return value.trim().toLowerCase();
}

export function isClosedStatus(status: string): boolean {
  return CLOSED_STATUSES.has(norm(status));
}

export function isTaskDoneStatus(status: string): boolean {
  return DONE_STATUSES.has(norm(status));
}

export function isTaskUnfinished(status: string): boolean {
  return MUTABLE_TASK_STATUSES.has(norm(status));
}

// Evidence for a confirmed date change. A later notification scan may verify the native
// action, but it cannot amend the original receipt or send a delayed comment.
export type DeadlineProbe = {
  after:number; from:string|null; dispatchedAt:number; observedAt:number;
};

export function deadlineAction(task:Entity<"task">, actor:string, to:string, probe:DeadlineProbe):number|undefined {
  if(task.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE") || !task.deadlineEvents ||
    !Number.isSafeInteger(probe.after) || probe.after<0 ||
    !Number.isSafeInteger(probe.dispatchedAt) || !Number.isSafeInteger(probe.observedAt) ||
    probe.observedAt<probe.dispatchedAt)return;
  if(probe.after && !task.deadlineEvents.some(e=>e.actionId===probe.after && e.to===probe.from))return;
  const events=task.deadlineEvents.filter(e=>e.actionId>probe.after);
  const [event]=events;
  // Native action times have second precision. Never pick one of several same-date matches.
  if(events.length===1 && event && event.actor===actor && event.from===probe.from && event.to===to &&
    event.at>=Math.floor(probe.dispatchedAt/1000)*1000 && event.at<=probe.observedAt)return event.actionId;
  return undefined;
}

/** Current responsibility is separate from permission to reschedule a task. */
export function responsibleAccounts(task:Entity<"task">): string[] {
  if(!isTaskUnfinished(task.status))return [];
  const mode=norm(task.mode??"");
  if(["","single","personal","普通","单人"].includes(mode))return task.assignedTo?[task.assignedTo]:[];
  const active=task.team?.filter(m=>["doing","wait","pause"].includes(norm(m.status)))??[];
  if(mode==="linear")return task.assignedTo&&active.some(m=>m.account===task.assignedTo)?[task.assignedTo]:[];
  if(mode==="multi")return [...new Set(active.map(m=>m.account))];
  return [];
}

export function isUsableExecution(status: string): boolean {
  return USABLE_EXECUTION_STATUSES.has(norm(status));
}

export function isOfficialReleaseStatus(status: string): boolean {
  return norm(status) === "normal";
}

export function isReviewType(type: string): boolean {
  const value = norm(type);
  return value === "review" || value === "评审" || value === "设计评审";
}

export function isReviewCompleted(status: string): boolean {
  return ["done", "finished", "completed", "已完成"].includes(norm(status));
}

/** A closed task or a review for a previous version cannot authorize a design handoff. */
export function currentReviews(ctx: Context, design: Entity<"story">): Entity<"task">[] {
  if (!design.storyVersion || design.review?.version!==design.storyVersion ||
      design.review.result!=="pass" || !design.review.actionId) return [];
  const round = design.review.actionId;
  const linked = new Set((visibleRowsOrNull(ctx, "execution") ?? [])
    .filter(e => e.productId === design.productId && design.executionIds.includes(e.id) && e.storyIds.includes(design.id))
    .map(e => e.id));
  return (visibleRowsOrNull(ctx, "task") ?? []).filter(t =>
    t.productId === design.productId && t.storyId === design.id && t.storyVersion === design.storyVersion &&
    t.reviewActionId === round && linked.has(t.executionId) && isReviewType(t.type) && isReviewCompleted(t.status));
}

export function visibleRowsOrNull<K extends Kind>(ctx: Context, kind: K): Entity<K>[] | null {
  if (ctx.snapshot.unavailable.includes(kind)) return null;
  if (!ctx.principal.grants.some((g) => g.reads.includes(kind))) return null;
  return select(ctx, kind);
}

export function leafTasks(tasks: readonly Entity<"task">[]): Entity<"task">[] {
  const parentIds = new Set<number>();
  for (const task of tasks) {
    if (task.parentId !== null) parentIds.add(task.parentId);
  }
  return tasks.filter((task) => task.isParent !== true && !parentIds.has(task.id));
}

export function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

export function mergeGaps(base: readonly string[], extra: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const gap of base) addUnique(out, gap);
  for (const gap of extra) addUnique(out, gap);
  return out;
}
