import { clock, today } from "../core/clock.js";
import { schemas } from "../core/catalog.js";
import type { Kind, Method } from "../core/catalog.js";
import { BztError, denied } from "../core/errors.js";
import { find, select } from "../core/policy.js";
import type { Context, Entity, Output, Row } from "../core/model.js";
import {
  addUnique, isClosedStatus, isOfficialReleaseStatus, isTaskDoneStatus,
  leafTasks, mergeGaps, norm, visibleRowsOrNull,
} from "./util.js";

type Formatted = Record<string, unknown> & { gaps: string[] };
type Progress = {
  leafTaskCount: number | null;
  doneLeafTaskCount: number | null;
  openLeafTaskCount: number | null;
};
type Counts = { total: number; done: number; open: number };

const UNKNOWN_PROGRESS: Progress = {
  leafTaskCount: null,
  doneLeafTaskCount: null,
  openLeafTaskCount: null,
};

class Visibility {
  private readonly rowsCache = new Map<Kind, readonly Row[] | null>();
  private readonly idsCache = new Map<Kind, Set<number> | null>();
  private accountsCache: Set<string> | null | undefined = undefined;

  private byProduct?:Map<number,Set<number>>;
  constructor(private readonly ctx: Context) {}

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

function formatMember(row: Entity<"member">, progress: Progress): Formatted {
  const gaps = mergeGaps(row.gaps);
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

function formatExecution(row: Entity<"execution">, vi: Visibility, progress: Progress): Formatted {
  const gaps = mergeGaps(row.gaps);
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

function formatStory(row: Entity<"story">, vi: Visibility, detail = false): Formatted {
  const gaps = mergeGaps(row.gaps);
  if (row.stage === null) addUnique(gaps, "STAGE_UNKNOWN");
  if (row.assignedTo === null) addUnique(gaps, "ASSIGNED_TO_UNKNOWN");
  if (row.openedBy === null) addUnique(gaps, "OPENED_BY_UNKNOWN");
  if (row.category === "unknown") addUnique(gaps, "CATEGORY_UNKNOWN");
  const planIds = maskList(row.planIds, vi.ids("plan"), "PLAN_IDS_HIDDEN", gaps);
  const executionIds = maskList(row.executionIds, vi.executionIds(row.productId), "EXECUTION_IDS_HIDDEN", gaps);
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
    ...(detail && row.spec !== undefined ? { spec: row.spec } : {}),
    ...(detail && row.verify !== undefined ? { verify: row.verify } : {}),
    gaps,
  };
}

function formatTask(row: Entity<"task">, vi: Visibility): Formatted {
  const gaps = mergeGaps(row.gaps);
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
    gaps,
  };
}

type PlanTaskIndex = Map<number, Entity<"task">[]> | null;

function planTaskIndex(vi: Visibility): PlanTaskIndex {
  const tasks = vi.rows("task");
  if (tasks === null) return null;
  const index = new Map<number, Entity<"task">[]>();
  for (const task of leafTasks(tasks)) {
    if (task.storyId === null) continue;
    const list = index.get(task.storyId);
    if (list) list.push(task);
    else index.set(task.storyId, [task]);
  }
  return index;
}

function formatPlan(row: Entity<"plan">, vi: Visibility, taskIndex: PlanTaskIndex): Formatted {
  const gaps = mergeGaps(row.gaps);
  const visibleStories = vi.ids("story");
  const storyIds = maskList(row.storyIds, visibleStories, "STORY_IDS_HIDDEN", gaps);
  let progress: Progress = UNKNOWN_PROGRESS;
  if (taskIndex === null) {
    addUnique(gaps, "TASK_PROGRESS_UNAVAILABLE");
  } else {
    const seen = new Set<number>();
    let total = 0;
    let done = 0;
    let open = 0;
    for (const storyId of storyIds) {
      for (const task of taskIndex.get(storyId) ?? []) {
        if (seen.has(task.id)) continue;
        seen.add(task.id);
        total += 1;
        if (isTaskDoneStatus(task.status)) done += 1;
        else open += 1;
      }
    }
    progress = { leafTaskCount: total, doneLeafTaskCount: done, openLeafTaskCount: open };
    if (hasHiddenId(row.storyIds, visibleStories)) addUnique(gaps, "TASK_PROGRESS_PARTIAL");
  }
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    begin: row.begin,
    end: row.end,
    storyIds,
    leafTaskCount: progress.leafTaskCount,
    doneLeafTaskCount: progress.doneLeafTaskCount,
    openLeafTaskCount: progress.openLeafTaskCount,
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

function memberProgressMap(ctx: Context): Map<string, Counts> | null {
  const tasks = visibleRowsOrNull(ctx, "task");
  if (tasks === null) return null;
  const map = new Map<string, Counts>();
  for (const task of leafTasks(tasks)) {
    if (task.assignedTo === null) continue;
    const key = `${task.productId}:${task.assignedTo}`;
    let counts = map.get(key);
    if (counts === undefined) {
      counts = { total: 0, done: 0, open: 0 };
      map.set(key, counts);
    }
    counts.total += 1;
    if (isTaskDoneStatus(task.status)) counts.done += 1;
    else counts.open += 1;
  }
  return map;
}

function memberProgress(map: Map<string, Counts> | null, productId: number, account: string): Progress {
  if (map === null) return UNKNOWN_PROGRESS;
  const counts = map.get(`${productId}:${account}`) ?? { total: 0, done: 0, open: 0 };
  return {
    leafTaskCount: counts.total,
    doneLeafTaskCount: counts.done,
    openLeafTaskCount: counts.open,
  };
}

function executionProgressMap(ctx: Context): Map<string, Counts> | null {
  const tasks=visibleRowsOrNull(ctx,"task");
  if(!tasks)return null;
  const map=new Map<string,Counts>();
  for(const task of leafTasks(tasks)) {
    const key=task.productId+"/"+task.executionId;
    const counts=map.get(key)??{total:0,done:0,open:0};
    counts.total++;
    if(isTaskDoneStatus(task.status))counts.done++;else counts.open++;
    map.set(key,counts);
  }
  return map;
}

function executionProgress(map: Map<string, Counts> | null, row:Entity<"execution">): Progress {
  if(map===null)return UNKNOWN_PROGRESS;
  const {total,done,open}=map.get(row.productId+"/"+row.id)??{total:0,done:0,open:0};
  return {leafTaskCount:total,doneLeafTaskCount:done,openLeafTaskCount:open};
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
      const progressMap = memberProgressMap(ctx);
      return paginateRows(ctx, rows, q, (r) => formatMember(r, memberProgress(progressMap, r.productId, r.account)));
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
          && (storyId === undefined || r.storyIds.includes(storyId)))
        .sort((a, b) => a.id - b.id);
      const vi = new Visibility(ctx);
      const progressMap = executionProgressMap(ctx);
      return paginateRows(ctx, rows, q, (r) => formatExecution(r, vi, executionProgress(progressMap, r)));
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
      return paginateRows(ctx, rows, q, (r) => formatStory(r, vi));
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
          && (q.assignedToMe !== true || r.assignedTo === account)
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
      const taskIndex = planTaskIndex(vi);
      return paginateRows(ctx, rows, q, (r) => formatPlan(r, vi, taskIndex));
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
      if (q.productId !== undefined) {
        const kinds: readonly Kind[] = q.kind === undefined ? ["story", "task", "bug"] : [q.kind];
        requireProductScope(ctx, kinds, q.productId);
      }
      let partial = false;
      let accessible = 0;
      let storyRows: Entity<"story">[] = [];
      let taskRows: Entity<"task">[] = [];
      let bugRows: Entity<"bug">[] = [];
      if (q.kind === "story" || q.kind === undefined) {
        const rows = q.kind === "story" ? select(ctx, "story") : visibleRowsOrNull(ctx, "story");
        if (rows === null) partial = true;
        else {
          accessible += 1;
          storyRows = rows;
        }
      }
      if (q.kind === "task" || q.kind === undefined) {
        const rows = q.kind === "task" ? select(ctx, "task") : visibleRowsOrNull(ctx, "task");
        if (rows === null) partial = true;
        else {
          accessible += 1;
          taskRows = rows;
        }
      }
      if (q.kind === "bug" || q.kind === undefined) {
        const rows = q.kind === "bug" ? select(ctx, "bug") : visibleRowsOrNull(ctx, "bug");
        if (rows === null) partial = true;
        else {
          accessible += 1;
          bugRows = rows;
        }
      }
      if (accessible === 0) denied();
      const allVisibleIds = new Set<number>();
      for (const r of storyRows) allVisibleIds.add(r.id);
      for (const r of taskRows) allVisibleIds.add(r.id);
      for (const r of bugRows) allVisibleIds.add(r.id);
      if (q.ids !== undefined) {
        for (const id of q.ids) {
          if (!allVisibleIds.has(id)) denied();
        }
      }
      const idSet = toIdSet(q.ids);
      const account = ctx.principal.account;
      const common = (r: { id: number; productId: number; status: string; title: string; assignedTo: string | null }): boolean =>
        r.assignedTo === account
        && (q.productId === undefined || r.productId === q.productId)
        && (idSet === null || idSet.has(r.id))
        && statusMatches(r.status, q)
        && keywordMatches([r.title], q.keyword);
      type Entry =
        | { kind: "story"; row: Entity<"story"> }
        | { kind: "task"; row: Entity<"task"> }
        | { kind: "bug"; row: Entity<"bug"> };
      const entries: Entry[] = [];
      for (const r of storyRows) if (common(r)) entries.push({ kind: "story", row: r });
      for (const r of taskRows) if (common(r)) entries.push({ kind: "task", row: r });
      for (const r of bugRows) if (common(r)) entries.push({ kind: "bug", row: r });
      const order: Record<"story" | "task" | "bug", number> = { story: 0, task: 1, bug: 2 };
      entries.sort((a, b) => order[a.kind] - order[b.kind] || a.row.id - b.row.id);
      const vi = new Visibility(ctx);
      const releases = releaseIndex(vi);
      return paginateRows(
        ctx,
        entries,
        q,
        (entry) => {
          if (entry.kind === "story") return formatStory(entry.row, vi);
          if (entry.kind === "task") return formatTask(entry.row, vi);
          return formatBug(entry.row, vi, releases);
        },
        partial ? ["MY_WORK_SOURCE_PARTIAL"] : [],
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
          const map = memberProgressMap(ctx);
          return singleOutput(ctx, formatMember(row, memberProgress(map, row.productId, row.account)));
        }
        case "execution": {
          const map = executionProgressMap(ctx);
          return singleOutput(ctx, formatExecution(row, vi, executionProgress(map, row)));
        }
        case "story":
          return singleOutput(ctx, formatStory(row, vi, true));
        case "task":
          return singleOutput(ctx, formatTask(row, vi));
        case "plan":
          return singleOutput(ctx, formatPlan(row, vi, planTaskIndex(vi)));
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
