import type { Context, Entity } from "../core/model.js";
import { addUnique, isTaskUnfinished, norm, responsibleAccounts, visibleRowsOrNull } from "./util.js";

export type ProgressCounts = {
  leafTaskCount: number | null;
  doneLeafTaskCount: number | null;
  openLeafTaskCount: number | null;
};
export type ProgressResult = ProgressCounts & { gaps: string[] };

export type ReviewResult = "pass" | "reject" | "pending" | "unverified";

const CANCEL_STATUSES = new Set(["cancel", "cancelled", "canceled", "取消", "已取消"]);
const CLOSED_STATUSES = new Set(["closed", "已关闭"]);
const DONE_STATUSES = new Set(["done", "finished", "completed", "已完成"]);
const CLOSE_DONE_REASONS = new Set(["done", "finished", "completed", "已完成", "完成"]);
const CLOSE_CANCEL_REASONS = new Set(["cancel", "cancelled", "canceled", "取消", "已取消"]);
const TEAM_DONE_STATUSES = new Set(["done", "finished", "completed", "已完成"]);
const REVIEW_RESULTS = new Set<ReviewResult>(["pass", "reject", "pending", "unverified"]);

type TaskStateKind = "open" | "done" | "cancelled" | "unverified" | "unknown";
type TaskState = { kind: TaskStateKind; gaps: string[] };

type LeafEntry = {
  key: string;
  productId: number;
  task: Entity<"task">;
  state: TaskState;
};

type MutableCounts = {
  total: number;
  done: number;
  open: number;
  gaps: Set<string>;
};

function taskKey(productId: number, taskId: number): string {
  return `${productId}:${taskId}`;
}

function memberKey(productId: number, account: string): string {
  return `${productId}/${account}`;
}

function pushBucket(map: Map<string, LeafEntry[]>, key: string, entry: LeafEntry): void {
  const list = map.get(key);
  if (list) list.push(entry);
  else map.set(key, [entry]);
}

function unavailableProgress(): ProgressResult {
  return {
    leafTaskCount: null,
    doneLeafTaskCount: null,
    openLeafTaskCount: null,
    gaps: ["TASK_PROGRESS_UNAVAILABLE"],
  };
}

/**
 * Classify a task for progress. Cancelled and closed+cancel tasks are excluded
 * without noise; a closed task without a trusted close reason or a task in an
 * unknown state is excluded and reported rather than guessed.
 */
export function classifyTask(task: Entity<"task">): TaskState {
  const status = norm(task.status);
  if (CANCEL_STATUSES.has(status)) return { kind: "cancelled", gaps: [] };
  if (CLOSED_STATUSES.has(status)) {
    const reason = norm(task.closedReason ?? "");
    if (CLOSE_DONE_REASONS.has(reason)) return { kind: "done", gaps: [] };
    if (CLOSE_CANCEL_REASONS.has(reason)) return { kind: "cancelled", gaps: [] };
    return { kind: "unverified", gaps: ["TASK_CLOSE_REASON_UNKNOWN"] };
  }
  if (DONE_STATUSES.has(status)) return { kind: "done", gaps: [] };
  if (isTaskUnfinished(status)) return { kind: "open", gaps: [] };
  return { kind: "unknown", gaps: ["TASK_STATUS_UNKNOWN"] };
}

export function taskStatusGaps(task: Entity<"task">): string[] {
  return classifyTask(task).gaps;
}

export function taskClosedReason(task: Entity<"task">): string | null {
  const value = task.closedReason;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function storyReviewResult(story: Entity<"story">): ReviewResult {
  const review = story.review;
  if (!review || !REVIEW_RESULTS.has(review.result)) return "unverified";
  if (!story.storyVersion || review.version !== story.storyVersion ||
      ((review.result==="pass" || review.result==="reject") && !review.actionId)) {
    return "unverified";
  }
  return review.result;
}

function isTeamMode(task: Entity<"task">): boolean {
  const mode = norm(task.mode ?? "");
  return mode === "multi" || mode === "linear";
}

function dedupeAccounts(accounts: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const account of accounts) {
    if (!account || seen.has(account)) continue;
    seen.add(account);
    out.push(account);
  }
  return out;
}

/** Team completion attribution comes from trusted member status, never the primary assignee alone. */
function teamDoneAccounts(task: Entity<"task">): string[] {
  if (!task.team || task.team.length === 0) return [];
  const ordered = [...task.team].sort((a, b) => a.order - b.order);
  return dedupeAccounts(
    ordered.filter((member) => TEAM_DONE_STATUSES.has(norm(member.status)))
      .map((member) => member.account),
  );
}

/** Native closed tasks may carry the 'closed' sentinel instead of a real account. */
function usableAccount(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const normalized = norm(value);
  if (normalized === "" || normalized === "closed") return null;
  return value;
}

function completionAccounts(task: Entity<"task">): string[] {
  if (isTeamMode(task)) return teamDoneAccounts(task);
  // In ZenTao a closed task may use the sentinel 'closed' for assignedTo.
  // When the source has an explicit finishedBy field, never credit a later assignee instead.
  const account=usableAccount(task.finishedBy===undefined?task.assignedTo:task.finishedBy);
  return account ? [account] : [];
}

function taskCandidateAccounts(task: Entity<"task">): string[] {
  const accounts: string[] = [];
  for (const value of [task.assignedTo, task.finishedBy, ...(task.team ?? []).map((member) => member.account)]) {
    const account = usableAccount(value);
    if (account) accounts.push(account);
  }
  return dedupeAccounts(accounts);
}

export class ProgressIndex {
  private readonly availableRows: boolean;
  private readonly byStory = new Map<string, LeafEntry[]>();
  private readonly byExecution = new Map<string, LeafEntry[]>();
  private readonly byMember = new Map<string, MutableCounts>();
  private readonly productMemberGaps = new Map<number, Set<string>>();
  private readonly partialProducts = new Set<number>();

  constructor(private readonly ctx: Context, rows: readonly Entity<"task">[] | null) {
    this.availableRows = rows !== null;
    if (rows === null) return;
    // Conflicting duplicate rows never decide progress by input order.
    const states = new Map<string, Entity<"task">>();
    const conflicts = new Set<string>();
    const executions = new Set((visibleRowsOrNull(ctx, "execution") ?? []).map(e=>taskKey(e.productId,e.id)));
    for (const row of ctx.snapshot.rows) {
      if (row.gaps.includes("TASK_PROGRESS_PARTIAL")) this.partialProducts.add(row.productId);
      if (row.kind !== "task") continue;
      const key = taskKey(row.productId, row.id);
      const previous = states.get(key);
      if (!previous) states.set(key, row);
      else if (previous.storyId !== row.storyId || previous.executionId !== row.executionId ||
          previous.parentId !== row.parentId || !!previous.isParent !== !!row.isParent ||
          previous.assignedTo !== row.assignedTo || previous.finishedBy !== row.finishedBy ||
          previous.mode !== row.mode || JSON.stringify(previous.team) !== JSON.stringify(row.team) ||
          norm(previous.status) !== norm(row.status) ||
          norm(previous.closedReason ?? "") !== norm(row.closedReason ?? "")) conflicts.add(key);
    }
    const seen = new Set<string>();
    for (const task of rows) {
      const key = taskKey(task.productId, task.id);
      if (conflicts.has(key)) {
        this.partialProducts.add(task.productId);
        continue;
      }
      if (task.isParent || seen.has(key)) continue;
      seen.add(key);
      const entry: LeafEntry = { key, productId: task.productId, task, state: classifyTask(task) };
      if (entry.state.kind !== "cancelled" && !executions.has(taskKey(task.productId,task.executionId))) {
        entry.state.gaps.push("TASK_PROGRESS_PARTIAL");
        for (const account of taskCandidateAccounts(task))
          this.memberCounts(task.productId,account).gaps.add("TASK_PROGRESS_PARTIAL");
      }
      if (task.storyId !== null) pushBucket(this.byStory, taskKey(task.productId, task.storyId), entry);
      pushBucket(this.byExecution, taskKey(task.productId, task.executionId), entry);
      this.indexMember(entry);
    }
  }

  private available(productId: number): boolean {
    return this.availableRows && this.ctx.principal.grants.some(g =>
      g.productId===productId && g.reads.includes("task") && g.executionIds?.length!==0);
  }

  story(productId: number, storyId: number): ProgressResult {
    if (!this.available(productId)) return unavailableProgress();
    return this.aggregate(this.byStory.get(taskKey(productId, storyId)) ?? [], productId);
  }

  execution(productId: number, executionId: number): ProgressResult {
    if (!this.available(productId)) return unavailableProgress();
    return this.aggregate(this.byExecution.get(taskKey(productId, executionId)) ?? [], productId);
  }

  plan(productId: number, storyIds: readonly number[]): ProgressResult {
    if (!this.available(productId)) return unavailableProgress();
    const entries: LeafEntry[] = [];
    const seen = new Set<string>();
    for (const storyId of storyIds) {
      for (const entry of this.byStory.get(taskKey(productId, storyId)) ?? []) {
        if (seen.has(entry.key)) continue;
        seen.add(entry.key);
        entries.push(entry);
      }
    }
    return this.aggregate(entries, productId);
  }

  member(productId: number, account: string): ProgressResult {
    if (!this.available(productId)) return unavailableProgress();
    const counts = this.byMember.get(memberKey(productId, account));
    const gaps: string[] = [];
    for (const gap of this.productMemberGaps.get(productId) ?? []) addUnique(gaps, gap);
    for (const gap of counts?.gaps ?? []) addUnique(gaps, gap);
    this.addCoverageGap(productId, gaps);
    return {
      leafTaskCount: counts?.total ?? 0,
      doneLeafTaskCount: counts?.done ?? 0,
      openLeafTaskCount: counts?.open ?? 0,
      gaps,
    };
  }

  private aggregate(entries: readonly LeafEntry[], productId: number): ProgressResult {
    let total = 0;
    let done = 0;
    let open = 0;
    const gaps: string[] = [];
    for (const entry of entries) {
      if (entry.state.kind === "done") {
        total += 1;
        done += 1;
      } else if (entry.state.kind === "open") {
        total += 1;
        open += 1;
      }
      for (const gap of entry.state.gaps) addUnique(gaps, gap);
    }
    this.addCoverageGap(productId, gaps);
    return {
      leafTaskCount: total,
      doneLeafTaskCount: done,
      openLeafTaskCount: open,
      gaps,
    };
  }

  private memberCounts(productId: number, account: string): MutableCounts {
    const key = memberKey(productId, account);
    let counts = this.byMember.get(key);
    if (counts === undefined) {
      counts = { total: 0, done: 0, open: 0, gaps: new Set<string>() };
      this.byMember.set(key, counts);
    }
    return counts;
  }

  private addMemberCount(productId: number, account: string, kind: "done" | "open"): void {
    if (!account) return;
    const counts = this.memberCounts(productId, account);
    counts.total += 1;
    if (kind === "done") counts.done += 1;
    else counts.open += 1;
  }

  private indexMember(entry: LeafEntry): void {
    const task = entry.task;
    if (isTeamMode(task) && (entry.state.kind==="open" || entry.state.kind==="done")) {
      const gaps=this.productMemberGaps.get(task.productId)??new Set<string>();
      for(const gap of task.gaps)if(gap==="TASK_TEAM_PARTIAL" || gap==="TASK_TEAM_UNVERIFIED")gaps.add(gap);
      if(!task.team?.length)gaps.add("TASK_TEAM_UNVERIFIED");
      if(gaps.size)this.productMemberGaps.set(task.productId,gaps);
    }
    if (entry.state.kind === "open") {
      const teamDone = new Set(isTeamMode(task) ? teamDoneAccounts(task) : []);
      for (const account of teamDone) this.addMemberCount(task.productId, account, "done");
      for (const account of dedupeAccounts(responsibleAccounts(task))) {
        if (!teamDone.has(account)) this.addMemberCount(task.productId, account, "open");
      }
      return;
    }
    if (entry.state.kind === "done") {
      const accounts=completionAccounts(task);
      if(!accounts.length){
        const gaps=this.productMemberGaps.get(task.productId)??new Set<string>();
        gaps.add("TASK_COMPLETION_OWNER_UNKNOWN");
        this.productMemberGaps.set(task.productId,gaps);
      }
      for (const account of accounts) this.addMemberCount(task.productId, account, "done");
      return;
    }
    if (entry.state.kind === "unverified" || entry.state.kind === "unknown") {
      const accounts = taskCandidateAccounts(task);
      if (accounts.length === 0) {
        let gaps = this.productMemberGaps.get(task.productId);
        if (gaps === undefined) {
          gaps = new Set<string>();
          this.productMemberGaps.set(task.productId, gaps);
        }
        for (const gap of entry.state.gaps) gaps.add(gap);
      } else {
        for (const account of accounts) {
          const counts = this.memberCounts(task.productId, account);
          for (const gap of entry.state.gaps) counts.gaps.add(gap);
        }
      }
    }
  }

  private addCoverageGap(productId: number, gaps: string[]): void {
    if (!this.coverageComplete(productId)) addUnique(gaps, "TASK_PROGRESS_PARTIAL");
  }

  private coverageComplete(productId: number): boolean {
    if(this.ctx.snapshot.gaps.length || this.partialProducts.has(productId))return false;
    return this.ctx.principal.grants.some((grant) =>
      grant.productId === productId && grant.reads.includes("task") &&
      !grant.executionIds && !grant.mineOnly);
  }
}
