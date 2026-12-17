import { z } from "zod";
import type { DeadlineEvent, Entity } from "../core/model.js";
import { digest } from "../core/trust.js";
import { responsibleAccounts } from "../domain/util.js";
import { matches, resolvePolicy } from "./schedule.js";
import type { Settings, RecipientSettings } from "./settings.js";
import type { Digest, Unit } from "./reminders.js";

const positive=z.int().positive();
const day=z.iso.date();
const assignment=z.strictObject({kind:z.literal("task_assigned"),assignmentId:positive.nullable()});
const risk=z.strictObject({kind:z.enum(["task_today","task_due","task_overdue"]),deadline:day,repeatOn:day.nullable()});
const summary=z.strictObject({kind:z.literal("task_digest"),day,items:z.array(z.strictObject({
  id:positive,productId:positive,deadline:day,risk:z.enum(["overdue","today","soon"])
}))});
const manager=z.strictObject({kind:z.literal("manager_rescheduled"),actionId:positive,scopeProof:z.string().length(64),actionProof:z.string().length(64),
  previousDeadline:day,deadline:day,reason:z.string().max(500),source:z.enum(["core","native"])});
const feedback={proof:z.string().regex(/^[a-f0-9]{64}$/),openedAt:z.int().positive()};
export const eventStateSchema=z.discriminatedUnion("kind",[
  assignment,risk,summary,manager,
  z.strictObject({kind:z.literal("task_rescheduled"),deadline:day,actionId:positive.optional(),nativeProof:z.string().regex(/^[a-f0-9]{64}$/).optional(),reason:z.string().max(500).optional()}),
  z.strictObject({kind:z.literal("design_handoff"),featureId:positive,storyVersion:positive,reviewActionId:positive}),
  z.strictObject({kind:z.literal("bug_accepted"),...feedback}),
  z.strictObject({kind:z.literal("bug_release_check"),...feedback,approvedReleaseId:positive.optional(),resolvedBuildId:positive,releaseIds:z.array(positive).nonempty()}),
]);
export type EventState=z.infer<typeof eventStateSchema>;
export function parseEventState(raw:string):EventState|null{
  try{return eventStateSchema.safeParse(JSON.parse(raw)).data??null;}catch{return null;}
}
export type ManagerNotice=z.infer<typeof manager>;
export function nativeReason(event:DeadlineEvent){
  return event.reason===""?"未填写（禅道原生修改）":event.reason??"未知（禅道原生修改）";
}
export function actionProof(event:DeadlineEvent){
  return digest([event.actionId,event.actor,event.at,event.from,event.to]);
}
export function scopeProof(t:Entity<"task">){
  return digest([t.productId,t.projectId,t.executionId,t.moduleId,t.parentId,t.isParent,t.assignmentId,
    t.assignedTo,responsibleAccounts(t).sort()]);
}
export function managerMatches(cfg:RecipientSettings,t:Entity<"task">,settings:Settings):boolean {
  if(!cfg.events.includes("manager_rescheduled") || cfg.feedback?.minimalOnly ||
     (cfg.productIds && !cfg.productIds.includes(t.productId)))return false;
  const policy=resolvePolicy(settings.schedule,t,cfg.account);
  if(!policy || (t.isParent && !policy.includeParents))return false;
  return !!cfg.manages?.some(scope=>matches(scope,t,responsibleAccounts(t)));
}
export function riskEvent(unit:Unit) {
  if(unit.risk==="today")return "task_today" as const;
  if(unit.risk==="overdue")return "task_overdue" as const;
  return "task_due" as const;
}
export function digestDetail(value:Pick<Digest,"day"|"items">){
  const data={kind:"digest" as const,day:value.day,overdue:0,today:0,soon:0};
  for(const item of value.items)data[item.risk]++;
  return data;
}

// This field is a varchar, not a directory relationship. A full field could be a truncated
// value. Never join by name resemblance, title, openedBy, assignedTo or resolvedBy.
const normalize=(s:string)=>s.trim().normalize("NFKC").toLowerCase();
export function feedbackTargets(bug:Entity<"bug">,settings:Settings,now:number,team=false) {
  const targets=new Map<string,string>(), gaps=new Set<string>();
  const matched=new Map<string,string[]>();
  // The scoped native projection resolves the original feedbackBy against the complete
  // directory. A null decision is final, even if an alias appears to match locally.
  // Team mode uses many independently approved aliases against the collector's raw field.
  if(!team && settings.channel==="wecom" && bug.verifiedFeedbackAccount!==undefined){
    const account=bug.verifiedFeedbackAccount;
    const cfg=settings.recipients.find(r=>r.account===account);
    if(account && cfg?.feedback && cfg.feedback.validUntil>now && cfg.productIds?.includes(bug.productId) &&
      cfg.feedback.verifiedAliases.includes(account) && bug.feedbackBy?.trim() && Array.from(bug.feedbackBy).length<100){
      const proof=digest([account,bug.feedbackBy]);
      matched.set(account,[proof]);
      targets.set(account,digest([feedbackProof(cfg),proof]));
    }
    return {targets,matched,gaps:[]};
  }
  const raw=bug.feedbackBy?.trim();
  if(!raw)gaps.add("FEEDBACK_MISSING");
  else if(Array.from(bug.feedbackBy!).length>=100)gaps.add("FEEDBACK_TRUNCATED");
  else for(const token of new Set(raw.split(",").map(normalize))){
    if(!token || /[,，;；、|\u0000-\u001f<>]/.test(token)){gaps.add("FEEDBACK_UNVERIFIED");continue;}
    // Resolve ambiguity *before* applying product or event subscriptions.
    const owners=settings.recipients.filter(r=>r.feedback?.verifiedAliases.some(a=>normalize(a)===token));
    const owner=owners[0];
    if(!owner || owners.length!==1){
      gaps.add(owners.length?"FEEDBACK_CONFLICT":"FEEDBACK_UNMAPPED");
      continue;
    }
    if(!owner.feedback || owner.feedback.validUntil<=now ||
       (owner.productIds && !owner.productIds.includes(bug.productId))){
      gaps.add("FEEDBACK_UNAUTHORIZED");
      continue;
    }
    const tokens=matched.get(owner.account)??[];
    tokens.push(digest(token));
    matched.set(owner.account,tokens);
  }
  for (const [account,tokens] of matched) {
    const owner=settings.recipients.find(r=>r.account===account)!;
    targets.set(account,digest([feedbackProof(owner),tokens.sort()]));
  }
  return {targets,matched,gaps:[...gaps]};
}
export function feedbackProof(cfg:RecipientSettings){
  return digest([cfg.account,cfg.externalId,cfg.feedback,cfg.productIds]);
}
export function verifiedRelease(detail:Record<string,unknown> | undefined) {
  if(!detail || detail.resolved!==true || detail.resolution!=="fixed" || detail.officiallyReleased!==true ||
    typeof detail.resolvedBuildId!=="number" || !Array.isArray(detail.releaseIds) || !detail.releaseIds.length)return null;
  const releaseIds=detail.releaseIds.filter((n):n is number=>Number.isSafeInteger(n)&&n>0);
  if(releaseIds.length!==detail.releaseIds.length)return null;
  return {resolvedBuildId:detail.resolvedBuildId,releaseIds:releaseIds.sort((a,b)=>a-b)};
}
