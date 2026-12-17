import { BztError } from "../core/errors.js";
import type { Context, Entity } from "../core/model.js";
import { select } from "../core/policy.js";
import { query } from "../domain/query.js";
import { currentReviews, isTaskUnfinished } from "../domain/util.js";
import { nativeReason, actionProof,feedbackTargets,managerMatches,riskEvent,scopeProof,verifiedRelease,type EventState } from "./facts.js";
import { reminders,type Unit } from "./reminders.js";
import { dayAt } from "./schedule.js";
import type { EventKind,RecipientSettings,Settings } from "./settings.js";

export type ObjectKind = "task"|"story"|"bug"|"digest";
export type EventRow = {
  event_kind: EventKind;
  status?: string;
  object_kind: ObjectKind;
  object_id: number;
  product_id: number;
  account: string;
};

/**
 * Batch view over one context snapshot. Each kind is selected at most once per view so
 * scanning many objects does not re-run the full query per object.
 */
export class ContextView {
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

  readsTasks(productId:number){
    return this.ctx.snapshot.nativeProducts.includes(productId) &&
      this.ctx.principal.grants.some(g=>g.productId===productId && g.reads.includes("task"));
  }

  private rawBugs?:Map<number,Entity<"bug">>;
  rawBug(id:number){
    this.rawBugs??=new Map(select(this.ctx,"bug").map(b=>[b.id,b]));
    return this.rawBugs.get(id);
  }
  private schedules=new Map<string,ReturnType<typeof reminders> & {index:Map<number,Unit>}>();
  scheduled(cfg:RecipientSettings,now:number,settings:Settings){
    let result=this.schedules.get(cfg.account);
    if(!result){
      this.task(0);
      const plan=reminders([...this.tasks!.values()],cfg,now,settings.schedule);
      result={...plan,index:new Map(plan.units.map(u=>[u.id,u]))};
      this.schedules.set(cfg.account,result);
    }
    return result;
  }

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
    if (kind==="digest"){this.task(0);return true;}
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


export function validateEvent(view:ContextView,row:EventRow,state:EventState,settings:Settings,now:number,collector=false,team=false):boolean {
  const cfg=settings.recipients.find(c=>c.account===row.account);
  if(!cfg || state.kind!==row.event_kind || !cfg.events.includes(row.event_kind))return false;
  if(row.object_kind==="digest"){
    if(state.kind!=="task_digest" || state.day!==dayAt(now))return false;
    const plan=view.scheduled(cfg,now,settings);
    if(!collector)return !!plan.digest && JSON.stringify(plan.digest.items)===JSON.stringify(state.items);
    return state.items.every(item=>{
      const unit=plan.index.get(item.id);
      return unit && unit.productId===item.productId && unit.risk===item.risk && unit.deadline===item.deadline;
    });
  }
  if(cfg.productIds && !cfg.productIds.includes(row.product_id))return false;
  if(state.kind==="bug_release_check" || state.kind==="bug_accepted"){
    if(row.object_kind!=="bug")return false;
    const bug=view.rawBug(row.object_id);
    if(!bug || bug.productId!==row.product_id || bug.openedAt!==state.openedAt ||
      feedbackTargets(bug,settings,now,team).targets.get(row.account)!==state.proof)return false;
    if(state.kind==="bug_accepted")return true;
    if(settings.channel!=="simulated" && (!team || !settings.approvedReleases?.some(r=>
      r.productId===bug.productId && r.buildId===state.resolvedBuildId && r.releaseId===state.approvedReleaseId && state.releaseIds.includes(r.releaseId))))return false;
    const release=verifiedRelease(view.bug(bug.id));
    return release?.resolvedBuildId===state.resolvedBuildId &&
      JSON.stringify(release.releaseIds)===JSON.stringify(state.releaseIds);
  }
  if(row.object_kind!==(state.kind==="design_handoff"?"story":"task"))return false;
  if(state.kind==="manager_rescheduled"){
    const task=view.task(row.object_id);
    if(!task || task.productId!==row.product_id || state.scopeProof!==scopeProof(task) || !managerMatches(cfg,task,settings))return false;
    if(task.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE"))
      throw new BztError("TASK_DEADLINE_HISTORY_INCOMPLETE","暂时无法核实改期历史",503);
    return !!task.deadlineEvents?.some(e=>e.actionId===state.actionId && e.from===state.previousDeadline && e.to===state.deadline &&
      actionProof(e)===state.actionProof &&
      (state.source==="core" || nativeReason(e)===state.reason));
  }
  if (state.kind === "task_rescheduled") {
    const task = view.task(row.object_id);
    if (!task || task.productId !== row.product_id || task.assignedTo !== row.account) return false;
    if (typeof task.status !== "string" || !isTaskUnfinished(task.status)) return false;
    if (typeof task.deadline !== "string" || task.deadline !== state.deadline) return false;
    if(task.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE"))
      throw new BztError("TASK_DEADLINE_HISTORY_INCOMPLETE","暂时无法核实改期历史",503);
    const last = task.deadlineEvents?.at(-1);
    // A first-round receipt may be inspected, but can never authorize a new delivery.
    if (state.actionId === undefined) return row.status==="accepted" && !last;
    if(state.nativeProof){
      return settings.channel==="wecom" && settings.collector===row.account && !!last?.from && last.to!==last.from &&
        last.actionId===state.actionId && last.to===state.deadline && actionProof(last)===state.nativeProof &&
        (task.assignmentId??0)<=last.actionId && view.scheduled(cfg,now,settings).index.has(task.id);
    }
    return last?.actionId === state.actionId && last.actor === row.account && last.to === state.deadline;
  }
  if (state.kind === "design_handoff") {
    const story = view.story(row.object_id);
    if (!story || story.productId !== row.product_id || story.assignedTo !== row.account) return false;
    if (story.status !== "active" || story.type !== "story" || story.category !== "design") return false;
    if (story.review?.actionId!==state.reviewActionId || story.storyVersion !== state.storyVersion || !view.hasCurrentReview(story)) return false;
    if (!Array.isArray(story.relatedIds) || !story.relatedIds.includes(state.featureId)) return false;
    const feature = view.story(state.featureId);
    if (!feature || feature.productId !== row.product_id || feature.assignedTo !== row.account) return false;
    if (feature.status !== "active" || feature.type !== "story" || feature.category !== "feature") return false;
    if (!Array.isArray(feature.relatedIds) || !feature.relatedIds.includes(story.id)) return false;
    return true;
  }

  const unit=view.scheduled(cfg,now,settings).index.get(row.object_id);
  if(!unit || unit.productId!==row.product_id)return false;
  if(state.kind==="task_assigned")return unit.assigned && unit.assignmentId===state.assignmentId;
  return state.kind!=="task_digest" && unit.alert && unit.risk!==null && riskEvent(unit)===state.kind &&
    unit.deadline===state.deadline && (!state.repeatOn || state.repeatOn===dayAt(now));
}
