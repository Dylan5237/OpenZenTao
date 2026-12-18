import { clock, today } from "../core/clock.js";
import { schemas } from "../core/catalog.js";
import type { Kind, Method } from "../core/catalog.js";
import { BztError, denied } from "../core/errors.js";
import { find, select } from "../core/policy.js";
import type { Context, Entity, Output, Row } from "../core/model.js";
import {
  addUnique, isClosedStatus, isOfficialReleaseStatus,
  mergeGaps, norm, responsibleAccounts, visibleRowsOrNull,
} from "./util.js";
import {
  ProgressIndex, type ProgressResult, storyReviewResult, taskClosedReason, taskStatusGaps,
} from "./progress.js";

type Formatted = Record<string, unknown> & { gaps: string[] };

class Visibility {
  private readonly rowsCache = new Map<Kind, readonly Row[] | null>();
  private readonly idsCache = new Map<Kind, Set<number> | null>();
  private accountsCache: Set<string> | null | undefined = undefined;

  private byProduct?:Map<number,Set<number>>;
  private partialStories?:Set<string>;
  constructor(private readonly ctx: Context) {}

  planHasHiddenExecution(plan: Entity<"plan">): boolean {
    if (!this.partialStories) {
      this.partialStories = new Set();
      for (const story of this.rows("story") ?? []) {
        if (story.gaps.includes("EXECUTION_IDS_HIDDEN") || hasHiddenId(story.executionIds, this.executionIds(story.productId)))
          this.partialStories.add(story.productId + ":" + story.id);
      }
    }
    const partial = this.partialStories;
    return plan.storyIds.some(id => partial.has(plan.productId + ":" + id));
  }

  executionIds(product:number):Set<number> {
    if(!this.byProduct) {
      this.byProduct=new Map();
      for(const row of this.rows("execution")??[]) {
        const ids=this.byProduct.get(row.productId)??new Set<number>();
        ids.add(row.id);
        this.byProduct.set(row.productId,ids);
      }
    }
    return this.byProduct.get(product)??new Set();
  }
  get day(){return this.ctx.asOfDay??today(clock());}

  rows<K extends Kind>(kind: K): Entity<K>[] | null {
    if (!this.rowsCache.has(kind)) {
      this.rowsCache.set(kind, visibleRowsOrNull(this.ctx, kind));
    }
    const cached = this.rowsCache.get(kind);
    return (cached ?? null) as Entity<K>[] | null;
  }

  ids(kind: Kind): Set<number> | null {
    if (!this.idsCache.has(kind)) {
      const rows = this.rows(kind);
      this.idsCache.set(kind, rows === null ? null : new Set(rows.map((r) => r.id)));
    }
    return this.idsCache.get(kind) ?? null;
  }

  accounts(): Set<string> | null {
    if (this.accountsCache === undefined) {
      const members = this.rows("member");
      this.accountsCache = members === null ? null : new Set(members.map((m) => m.productId + "/" + m.account));
    }
    return this.accountsCache;
  }
}

function maskList(
  ids: readonly number[],
  visible: Set<number> | null,
  gap: string,
  gaps: string[],
): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  let hidden = false;
  for (const id of ids) {
    if (visible !== null && visible.has(id)) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    } else {
      hidden = true;
    }
  }
  if (hidden) addUnique(gaps, gap);
  return out;
}

function hasHiddenId(ids: readonly number[], visible: Set<number> | null): boolean {
  return ids.some((id) => visible === null || !visible.has(id));
}

function formatProduct(row: Entity<"product">): Formatted {
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    gaps: mergeGaps(row.gaps),
  };
}

function formatMember(row: Entity<"member">, progress: ProgressResult): Formatted {
  const gaps = mergeGaps(row.gaps, progress.gaps);
  if (progress.leafTaskCount === null) addUnique(gaps, "TASK_PROGRESS_UNAVAILABLE");
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    account: row.account,
    title: row.title,
    status: row.status,
    leafTaskCount: progress.leafTaskCount,
    doneLeafTaskCount: progress.doneLeafTaskCount,
    openLeafTaskCount: progress.openLeafTaskCount,
    gaps,
  };
}

function formatExecution(row: Entity<"execution">, vi: Visibility, progress: ProgressResult): Formatted {
  const gaps = mergeGaps(row.gaps, progress.gaps);
  let projectId: number | null = row.projectId;
  if (!row.projectVisible) {
    projectId = null;
    addUnique(gaps, "PROJECT_HIDDEN");
  }
  const storyIds = maskList(row.storyIds, vi.ids("story"), "STORY_IDS_HIDDEN", gaps);
  const memberAccounts: string[] = [];
  const visibleAccounts = vi.accounts();
  let accountHidden = false;
  for (const account of row.memberAccounts) {
    if (visibleAccounts !== null && visibleAccounts.has(row.productId + "/" + account)) {
      memberAccounts.push(account);
    } else {
      accountHidden = true;
    }
  }
  if (accountHidden) addUnique(gaps, "MEMBER_ACCOUNTS_HIDDEN");
  if (progress.leafTaskCount === null) addUnique(gaps, "TASK_PROGRESS_UNAVAILABLE");
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    projectId,
    title: row.title,
    status: row.status,
    begin: row.begin,
    end: row.end,
    storyIds,
    memberAccounts,
    leafTaskCount: progress.leafTaskCount,
    doneLeafTaskCount: progress.doneLeafTaskCount,
    openLeafTaskCount: progress.openLeafTaskCount,
    gaps,
  };
}

function formatStory(row: Entity<"story">, vi: Visibility, progress: ProgressResult, detail = false): Formatted {
  const gaps = mergeGaps(row.gaps, progress.gaps);
  if(row.category==="design" && storyReviewResult(row)==="unverified") addUnique(gaps,"REVIEW_UNVERIFIED");
  if (row.stage === null) addUnique(gaps, "STAGE_UNKNOWN");
  if (row.assignedTo === null) addUnique(gaps, "ASSIGNED_TO_UNKNOWN");
  if (row.openedBy === null) addUnique(gaps, "OPENED_BY_UNKNOWN");
  if (row.category === "unknown") addUnique(gaps, "CATEGORY_UNKNOWN");
  const planIds = maskList(row.planIds, vi.ids("plan"), "PLAN_IDS_HIDDEN", gaps);
  const executionIds = maskList(row.executionIds, vi.executionIds(row.productId), "EXECUTION_IDS_HIDDEN", gaps);
  if (gaps.includes("EXECUTION_IDS_HIDDEN")) addUnique(gaps, "TASK_PROGRESS_PARTIAL");
  const relatedIds = maskList(row.relatedIds, vi.ids("story"), "RELATED_IDS_HIDDEN", gaps);
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    openedBy: row.openedBy,
    assignedTo: row.assignedTo,
    type: row.type,
    category: row.category,
    stage: row.stage,
    planIds,
    executionIds,
    relatedIds,
    leafTaskCount: progress.leafTaskCount,
    doneLeafTaskCount: progress.doneLeafTaskCount,
    openLeafTaskCount: progress.openLeafTaskCount,
    reviewResult: storyReviewResult(row),
    ...(detail && row.spec !== undefined ? { spec: row.spec } : {}),
    ...(detail && row.verify !== undefined ? { verify: row.verify } : {}),
    gaps,
  };
}

function formatTask(row: Entity<"task">, vi: Visibility): Formatted {
  const gaps = mergeGaps(row.gaps, taskStatusGaps(row));
  if (row.assignedTo === null) addUnique(gaps, "ASSIGNED_TO_UNKNOWN");
  if (row.openedBy === null) addUnique(gaps, "OPENED_BY_UNKNOWN");
  let storyId: number | null = row.storyId;
  if (storyId !== null) {
    const stories = vi.ids("story");
    if (stories === null || !stories.has(storyId)) {
      storyId = null;
      addUnique(gaps, "STORY_HIDDEN");
    }
  }
  let parentId: number | null = row.parentId;
  if (parentId !== null) {
    const tasks = vi.ids("task");
    if (tasks === null || !tasks.has(parentId)) {
      parentId = null;
      addUnique(gaps, "PARENT_HIDDEN");
    }
  }
  let executionId: number | null = row.executionId;
  {
    const executions = vi.executionIds(row.productId);
    if (executions === null || !executions.has(row.executionId)) {
      executionId = null;
      addUnique(gaps, "EXECUTION_HIDDEN");
    }
  }
  const responsible: string[] = [];
  const visibleAccounts = vi.accounts();
  const seenResponsible = new Set<string>();
  let responsibleHidden = false;
  for (const account of responsibleAccounts(row)) {
    if (visibleAccounts !== null && visibleAccounts.has(row.productId + "/" + account)) {
      if (!seenResponsible.has(account)) {
        seenResponsible.add(account);
        responsible.push(account);
      }
    } else {
      responsibleHidden = true;
    }
  }
  if (responsibleHidden) addUnique(gaps, "RESPONSIBLE_ACCOUNTS_HIDDEN");
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    openedBy: row.openedBy,
    assignedTo: row.assignedTo,
    storyId,
    executionId,
    parentId,
    type: row.type,
    deadline: row.deadline,
    estimate: row.estimate,
    ...(row.mode !== undefined ? { mode: row.mode } : {}),
    ...(row.isParent !== undefined ? { isParent: row.isParent } : {}),
    closedReason: taskClosedReason(row),
    responsibleAccounts: responsible,
    gaps,
  };
}

function formatPlan(row: Entity<"plan">, vi: Visibility, progress: ProgressIndex): Formatted {
  const gaps = mergeGaps(row.gaps);
  const visibleStories = vi.ids("story");
  const storyIds = maskList(row.storyIds, visibleStories, "STORY_IDS_HIDDEN", gaps);
  const counts = progress.plan(row.productId, storyIds);
  for (const gap of counts.gaps) addUnique(gaps, gap);
  if (counts.leafTaskCount !== null && (hasHiddenId(row.storyIds, visibleStories) || gaps.includes("STORY_UNVERIFIED"))) {
    addUnique(gaps, "TASK_PROGRESS_PARTIAL");
  }
  if (vi.planHasHiddenExecution(row)) addUnique(gaps, "TASK_PROGRESS_PARTIAL");
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    begin: row.begin,
    end: row.end,
    storyIds,
    leafTaskCount: counts.leafTaskCount,
    doneLeafTaskCount: counts.doneLeafTaskCount,
    openLeafTaskCount: counts.openLeafTaskCount,
    gaps,
  };
}

type ReleaseIndex = {
  builds: Map<number, Entity<"build">>;
  officialByBuild: Map<number, Entity<"release">[]>;
};

function releaseIndex(vi: Visibility): ReleaseIndex {
  const builds = new Map<number, Entity<"build">>();
  for (const build of vi.rows("build") ?? []) builds.set(build.id, build);
  const officialByBuild = new Map<number, Entity<"release">[]>();
  for (const release of vi.rows("release") ?? []) {
    if (!isOfficialReleaseStatus(release.status)) continue;
    if (release.date === null || release.date.trim() === "" || release.date > vi.day) continue;
    for (const buildId of new Set(release.buildIds)) {
      const build = builds.get(buildId);
      if (build === undefined) continue;
      if (build.productId !== release.productId || build.projectId !== release.projectId) continue;
      const list = officialByBuild.get(buildId);
      if (list) list.push(release);
      else officialByBuild.set(buildId, [release]);
    }
  }
  return { builds, officialByBuild };
}

function formatBug(row: Entity<"bug">, vi: Visibility, releases: ReleaseIndex): Formatted {
  const gaps = mergeGaps(row.gaps);
  let storyId: number | null = row.storyId;
  if (storyId !== null) {
    const stories = vi.ids("story");
    if (stories === null || !stories.has(storyId)) {
      storyId = null;
      addUnique(gaps, "STORY_HIDDEN");
    }
  }
  let taskId: number | null = row.taskId;
  if (taskId !== null) {
    const tasks = vi.ids("task");
    if (tasks === null || !tasks.has(taskId)) {
      taskId = null;
      addUnique(gaps, "TASK_HIDDEN");
    }
  }
  let resolvedBuildId: number | null = row.resolvedBuildId;
  if (resolvedBuildId !== null) {
    const builds = vi.ids("build");
    if (builds === null || !builds.has(resolvedBuildId)) {
      resolvedBuildId = null;
      addUnique(gaps, "BUILD_HIDDEN");
    }
  }
  let resolvedBy: string | null = null;
  const rawResolvedBy = typeof row.resolvedBy === "string" && row.resolvedBy.trim() !== ""
    ? row.resolvedBy : null;
  if (rawResolvedBy !== null) {
    const accounts = vi.accounts();
    if (accounts !== null && accounts.has(row.productId + "/" + rawResolvedBy)) {
      resolvedBy = rawResolvedBy;
    } else {
      addUnique(gaps, "RESOLVED_BY_HIDDEN");
    }
  }

  const status = norm(row.status);
  const resolution = row.resolution?.trim() ?? "";
  const resolved = status === "resolved" || status === "closed" || status === "verified";
  addUnique(gaps, "ACCEPTANCE_UNVERIFIED");

  const releaseIds: number[] = [];
  if (resolved && norm(resolution) === "fixed" && row.resolvedBuildId !== null) {
    const build = releases.builds.get(row.resolvedBuildId);
    if (build !== undefined && build.productId === row.productId) {
      const candidates = releases.officialByBuild.get(build.id) ?? [];
      for (const release of candidates) {
        if (release.productId === row.productId && !releaseIds.includes(release.id)) {
          releaseIds.push(release.id);
        }
      }
    }
  }
  releaseIds.sort((a, b) => a - b);
  const officiallyReleased = releaseIds.length > 0;
  if (resolved && !officiallyReleased) addUnique(gaps, "RELEASE_UNVERIFIED");

  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    openedBy: row.openedBy,
    assignedTo: row.assignedTo,
    storyId,
    taskId,
    severity: row.severity,
    resolution: row.resolution,
    resolvedBuildId,
    resolvedBy,
    resolved,
    accepted: null,
    acceptance: "unverified",
    officiallyReleased,
    releaseVerified: officiallyReleased,
    releaseIds,
    gaps,
  };
}

function formatBuild(row: Entity<"build">, vi: Visibility): Formatted {
  const gaps = mergeGaps(row.gaps);
  let projectId: number | null = row.projectId;
  if (!row.projectVisible) {
    projectId = null;
    addUnique(gaps, "PROJECT_HIDDEN");
  }
  const bugIds = maskList(row.bugIds, vi.ids("bug"), "BUG_IDS_HIDDEN", gaps);
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    projectId,
    bugIds,
    gaps,
  };
}

function formatRelease(row: Entity<"release">, vi: Visibility): Formatted {
  const gaps = mergeGaps(row.gaps);
  let projectId: number | null = row.projectId;
  if (!row.projectVisible) {
    projectId = null;
    addUnique(gaps, "PROJECT_HIDDEN");
  }
  const buildIds = maskList(row.buildIds, vi.ids("build"), "BUILD_IDS_HIDDEN", gaps);
  const bugIds = maskList(row.bugIds, vi.ids("bug"), "BUG_IDS_HIDDEN", gaps);
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    date: row.date,
    projectId,
    buildIds,
    bugIds,
    gaps,
  };
}

function executionProducts(ctx:Context, id?:number, product?:number):Set<number>|undefined {
  if(id===undefined)return undefined;
  const matching=select(ctx,"execution").filter(r=>r.id===id && (product===undefined || r.productId===product));
  if(!matching.length)denied();
  return new Set(matching.map(r=>r.productId));
}

function ensureIdsVisible(rows: readonly Row[], {ids,productId}: {ids?:number[]|undefined;productId?:number|undefined}): void {
  if (ids === undefined) return;
  const visible = new Set(rows.filter(r=>productId===undefined || r.productId===productId).map(r=>r.id));
  for (const id of ids) {
    if (!visible.has(id)) denied();
  }
}

function keywordMatches(texts: readonly (string | null | undefined)[], keyword: string | undefined): boolean {
  if (keyword === undefined) return true;
  const needle = keyword.toLowerCase();
  return texts.some((text) => typeof text === "string" && text.toLowerCase().includes(needle));
}

function statusMatches(
  status: string,
  q: { status?: string | undefined; openOnly?: boolean | undefined },
): boolean {
  if (q.status !== undefined && status !== q.status) return false;
  if (q.openOnly === true && isClosedStatus(status)) return false;
  return true;
}

function toIdSet(ids: number[] | undefined): Set<number> | null {
  return ids === undefined ? null : new Set(ids);
}

function requireProductScope(ctx: Context, kinds: readonly Kind[], productId: number): void {
  const ok = ctx.principal.grants.some(
    (g) => g.productId === productId && kinds.some((kind) => g.reads.includes(kind)),
  );
  if (!ok || !ctx.snapshot.nativeProducts?.includes(productId)) denied();
}

function paginateRows<R>(
  ctx: Context,
  rows: readonly R[],
  q: { page?: number | undefined; limit?: number | undefined },
  format: (row: R) => Formatted,
  extraGaps: readonly string[] = [],
): Output {
  const page = q.page ?? 1;
  const limit = q.limit ?? 50;
  const total = rows.length;
  const start = (page - 1) * limit;
  const sliced = rows.slice(start, start + limit);
  const items = sliced.map(format);
  const gaps = mergeGaps(ctx.snapshot.gaps, extraGaps);
  for (const item of items) {
    for (const gap of item.gaps) addUnique(gaps, gap);
  }
  return {
    data: { items, page, limit, total, hasMore: start + sliced.length < total },
    gaps,
  };
}

function singleOutput(ctx: Context, item: Formatted): Output {
  return { data: item, gaps: mergeGaps(ctx.snapshot.gaps, item.gaps) };
}

export function query(ctx: Context, name: Method, input: unknown): Output {
  switch (name) {
    case "query_products": {
      const q = schemas.query_products.parse(input);
      const raw = select(ctx, "product");
      ensureIdsVisible(raw, q);
      const idSet = toIdSet(q.ids);
      const rows = raw
        .filter((r) => (idSet === null || idSet.has(r.id)) && keywordMatches([r.title], q.keyword))
        .sort((a, b) => a.id - b.id);
      return paginateRows(ctx, rows, q, formatProduct);
    }
    case "query_members": {
      const q = schemas.query_members.parse(input);
      requireProductScope(ctx, ["member"], q.productId);
      const raw = select(ctx, "member");
      ensureIdsVisible(raw, q);
      const idSet = toIdSet(q.ids);
      const rows = raw
        .filter((r) => r.productId === q.productId
          && (idSet === null || idSet.has(r.id))
          && keywordMatches([r.title, r.account], q.keyword))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      const progress = new ProgressIndex(ctx, vi.rows("task"));
      return paginateRows(ctx, rows, q, (r) => formatMember(r, progress.member(r.productId, r.account)));
    }
    case "query_executions": {
      const q = schemas.query_executions.parse(input);
      const raw = select(ctx, "execution");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["execution"], q.productId);
      if (q.storyId !== undefined) find(ctx, "story", q.storyId);
      const storyId = q.storyId;
      const idSet = toIdSet(q.ids);
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword)
          && (q.projectId===undefined || (r.projectVisible && r.projectId===q.projectId))
          && (storyId === undefined || r.storyIds.includes(storyId)))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      const progress = new ProgressIndex(ctx, vi.rows("task"));
      return paginateRows(ctx, rows, q, (r) => formatExecution(r, vi, progress.execution(r.productId, r.id)));
    }
    case "query_stories": {
      const q = schemas.query_stories.parse(input);
      const raw = select(ctx, "story");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["story"], q.productId);
      const scope=executionProducts(ctx,q.executionId,q.productId);
      if (q.planId !== undefined) find(ctx, "plan", q.planId);
      if (q.relatedTo !== undefined) find(ctx, "story", q.relatedTo);
      const idSet = toIdSet(q.ids);
      const account = ctx.principal.account;
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword)
          && (q.openedByMe !== true || r.openedBy === account)
          && (q.assignedToMe !== true || r.assignedTo === account)
          && (q.type === undefined || r.type === q.type)
          && (q.category === undefined || r.category === q.category)
          && (!scope || scope.has(r.productId))
          && (q.executionId === undefined || r.executionIds.includes(q.executionId))
          && (q.planId === undefined || r.planIds.includes(q.planId))
          && (q.relatedTo === undefined || r.relatedIds.includes(q.relatedTo)))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      const progress = new ProgressIndex(ctx, vi.rows("task"));
      return paginateRows(ctx, rows, q, (r) => formatStory(r, vi, progress.story(r.productId, r.id)));
    }
    case "query_tasks": {
      const q = schemas.query_tasks.parse(input);
      const raw = select(ctx, "task");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["task"], q.productId);
      const scope=executionProducts(ctx,q.executionId,q.productId);
      if (q.storyId !== undefined) find(ctx, "story", q.storyId);
      if (q.parentId !== undefined) find(ctx, "task", q.parentId);
      const idSet = toIdSet(q.ids);
      const account = ctx.principal.account;
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword)
          && (!scope || scope.has(r.productId))
          && (q.executionId === undefined || r.executionId === q.executionId)
          && (q.storyId === undefined || r.storyId === q.storyId)
          && (q.parentId === undefined || r.parentId === q.parentId)
          && (q.assignedToMe !== true || r.assignedTo === account || responsibleAccounts(r).includes(account))
          && (q.assignedTo === undefined || r.assignedTo === q.assignedTo)
          && (q.dueFrom === undefined && q.dueTo === undefined
            || (r.deadline !== null
              && (q.dueFrom === undefined || r.deadline >= q.dueFrom)
              && (q.dueTo === undefined || r.deadline <= q.dueTo))))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      return paginateRows(ctx, rows, q, (r) => formatTask(r, vi));
    }
    case "query_plans": {
      const q = schemas.query_plans.parse(input);
      const raw = select(ctx, "plan");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["plan"], q.productId);
      const idSet = toIdSet(q.ids);
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      const progress = new ProgressIndex(ctx, vi.rows("task"));
      return paginateRows(ctx, rows, q, (r) => formatPlan(r, vi, progress));
    }
    case "query_bugs": {
      const q = schemas.query_bugs.parse(input);
      const raw = select(ctx, "bug");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["bug"], q.productId);
      if (q.storyId !== undefined) find(ctx, "story", q.storyId);
      if (q.taskId !== undefined) find(ctx, "task", q.taskId);
      const idSet = toIdSet(q.ids);
      const account = ctx.principal.account;
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword)
          && (q.storyId === undefined || r.storyId === q.storyId)
          && (q.taskId === undefined || r.taskId === q.taskId)
          && (q.assignedToMe !== true || r.assignedTo === account))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      const releases = releaseIndex(vi);
      return paginateRows(ctx, rows, q, (r) => formatBug(r, vi, releases));
    }
    case "query_releases": {
      const q = schemas.query_releases.parse(input);
      const raw = select(ctx, "release");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["release"], q.productId);
      const bug=q.bugId===undefined?undefined:find(ctx,"bug",q.bugId);
      const vi = new Visibility(ctx);
      // Native bug lists can omit the exact build in which a fix was recorded.
      // Keep those lists intact and also follow the visible, same-project build.
      const fix=bug?.resolvedBuildId
        ? vi.rows("build")?.find(b=>b.id===bug.resolvedBuildId && b.productId===bug.productId)
        : undefined;
      if (q.buildId !== undefined) find(ctx, "build", q.buildId);
      const idSet = toIdSet(q.ids);
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword)
          && (!bug || (r.productId===bug.productId && (r.bugIds.includes(bug.id) ||
            (fix && fix.projectId===r.projectId && r.buildIds.includes(fix.id)))))
          && (q.buildId === undefined || r.buildIds.includes(q.buildId)))
        .sort((a, b) => a.id - b.id);
      return paginateRows(ctx, rows, q, (r) => formatRelease(r, vi),bug?.resolvedBuildId && !fix?["BUILD_HIDDEN"]:[]);
    }
    case "query_builds": {
      const q = schemas.query_builds.parse(input);
      const raw = select(ctx, "build");
      ensureIdsVisible(raw, q);
      if (q.productId !== undefined) requireProductScope(ctx, ["build"], q.productId);
      const bug=q.bugId===undefined?undefined:find(ctx,"bug",q.bugId);
      const idSet = toIdSet(q.ids);
      const rows = raw
        .filter((r) => (q.productId === undefined || r.productId === q.productId)
          && (idSet === null || idSet.has(r.id))
          && statusMatches(r.status, q)
          && keywordMatches([r.title], q.keyword)
          && (!bug || (r.productId===bug.productId && (r.bugIds.includes(bug.id) || r.id===bug.resolvedBuildId))))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      return paginateRows(ctx, rows, q, (r) => formatBuild(r, vi));
    }
    case "my_work": {
      const q = schemas.my_work.parse(input);
      const kinds = q.kind === undefined ? ["story", "task", "bug"] as const : [q.kind];
      if (q.productId !== undefined) {
        requireProductScope(ctx, kinds, q.productId);
      }
      const vi = new Visibility(ctx);
      const nativeProducts = new Set(ctx.snapshot.nativeProducts);
      const grants = ctx.principal.grants.filter(g => nativeProducts.has(g.productId) &&
        (q.productId === undefined || q.productId === g.productId));
      const products = new Set(grants.map(g => g.productId));
      const gaps: string[] = [];
      let accessible = false;
      const workRows = <K extends "story" | "task" | "bug">(kind: K): Entity<K>[] => {
        if (q.kind !== undefined && q.kind !== kind) return [];
        const rows = q.kind === kind ? select(ctx, kind) : vi.rows(kind);
        const readableProducts = new Set(rows === null ? [] : grants.filter(g => g.reads.includes(kind) &&
          (g.executionIds === undefined || (kind !== "bug" && g.executionIds.length > 0))).map(g => g.productId));
        accessible ||= readableProducts.size > 0;
        if (readableProducts.size < products.size) addUnique(gaps, "MY_WORK_SOURCE_PARTIAL");
        if (kind === "task" && ctx.snapshot.rows.some(row => readableProducts.has(row.productId) &&
          row.gaps.includes("TASK_PROGRESS_PARTIAL"))) addUnique(gaps, "TASK_PROGRESS_PARTIAL");
        return rows ?? [];
      };
      const storyRows = workRows("story");
      const taskRows = workRows("task");
      const bugRows = workRows("bug");
      if (!accessible) denied();
      if(q.ids)ensureIdsVisible([...storyRows,...taskRows,...bugRows],q);
      const idSet = toIdSet(q.ids);
      const account = ctx.principal.account;
      const common = (r: { id: number; productId: number; status: string; title: string }): boolean =>
        (q.productId === undefined || r.productId === q.productId)
        && (idSet === null || idSet.has(r.id))
        && statusMatches(r.status, q)
        && keywordMatches([r.title], q.keyword);
      const assignedToMe = (r: { assignedTo: string | null }): boolean => r.assignedTo === account;
      type Entry =
        | { kind: "story"; row: Entity<"story"> }
        | { kind: "task"; row: Entity<"task"> }
        | { kind: "bug"; row: Entity<"bug"> };
      const entries: Entry[] = [];
      for (const r of storyRows) if (common(r) && assignedToMe(r)) entries.push({ kind: "story", row: r });
      for (const r of taskRows) {
        if (common(r) && (assignedToMe(r) || responsibleAccounts(r).includes(account))) {
          entries.push({ kind: "task", row: r });
        }
      }
      for (const r of bugRows) if (common(r) && assignedToMe(r)) entries.push({ kind: "bug", row: r });
      const order: Record<"story" | "task" | "bug", number> = { story: 0, task: 1, bug: 2 };
      entries.sort((a, b) => order[a.kind] - order[b.kind] || a.row.id - b.row.id);
      const progress = new ProgressIndex(ctx, vi.rows("task"));
      const releases = releaseIndex(vi);
      return paginateRows(
        ctx,
        entries,
        q,
        (entry) => {
          if (entry.kind === "story") return formatStory(entry.row, vi, progress.story(entry.row.productId, entry.row.id));
          if (entry.kind === "task") return formatTask(entry.row, vi);
          return formatBug(entry.row, vi, releases);
        },
        gaps,
      );
    }
    case "get_detail": {
      const q = schemas.get_detail.parse(input);
      const row = find(ctx, q.kind, q.id, q.productId);
      const vi = new Visibility(ctx);
      switch (row.kind) {
        case "product":
          return singleOutput(ctx, formatProduct(row));
        case "member": {
          const progress = new ProgressIndex(ctx, vi.rows("task"));
          return singleOutput(ctx, formatMember(row, progress.member(row.productId, row.account)));
        }
        case "execution": {
          const progress = new ProgressIndex(ctx, vi.rows("task"));
          return singleOutput(ctx, formatExecution(row, vi, progress.execution(row.productId, row.id)));
        }
        case "story": {
          const progress = new ProgressIndex(ctx, vi.rows("task"));
          return singleOutput(ctx, formatStory(row, vi, progress.story(row.productId, row.id), true));
        }
        case "task":
          return singleOutput(ctx, formatTask(row, vi));
        case "plan":
          return singleOutput(ctx, formatPlan(row, vi, new ProgressIndex(ctx, vi.rows("task"))));
        case "bug":
          return singleOutput(ctx, formatBug(row, vi, releaseIndex(vi)));
        case "build":
          return singleOutput(ctx, formatBuild(row, vi));
        case "release":
          return singleOutput(ctx, formatRelease(row, vi));
      }
    }
    default:
      throw new BztError("UNSUPPORTED_METHOD", `查询入口不支持方法：${name}`, 400);
  }
}
