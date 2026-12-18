import type { Context, Entity } from "../core/model.js";
import { select } from "../core/policy.js";
import type { Store } from "../core/store.js";
import { digest } from "../core/trust.js";
import { deadlineAction } from "../domain/util.js";
import { ContextView, validateEvent, type ObjectKind } from "./event-view.js";
import { blockingNoticeGaps } from "./notice-gaps.js";
import { nativeReason, actionProof, feedbackTargets, managerMatches, riskEvent, scopeProof, verifiedRelease, type EventState } from "./facts.js";
import { dayAt } from "./schedule.js";
import type { EventKind, RecipientSettings, Settings } from "./settings.js";

export type Destination={cfg:RecipientSettings;sessionId:string;view:ContextView};
export type Candidate={
  account:string; sessionId:string; externalId:string;event:EventKind;eventKey:string;eventState:EventState;
  objectKind:ObjectKind;objectId:number;productId:number;title:string;body:string;now:number;expiresBase?:number;
};
type Baseline={at:number;high:number;initial:string};
type Initial=[number,number,number|null,string|null,string|null];
type Insert=(candidate:Candidate)=>boolean;

export function initDiscovery(store:Store){
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS wecom_baselines (
      source TEXT NOT NULL, topic TEXT NOT NULL, at INTEGER NOT NULL, high INTEGER NOT NULL, initial TEXT NOT NULL,
      PRIMARY KEY(source,topic));
    CREATE TABLE IF NOT EXISTS wecom_attention (
      key TEXT PRIMARY KEY, code TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, resolved INTEGER);
    CREATE TABLE IF NOT EXISTS wecom_event_facts (
      key TEXT PRIMARY KEY, proof TEXT NOT NULL, first_seen INTEGER NOT NULL);
  `);
}

// Only the scan can advance an activation boundary. A failed projection cannot initialize an empty baseline.
export class Discovery {
  private readonly source:ContextView;
  private readonly factsSource: string;
  constructor(private store:Store, private instance:string, private settings:Settings,private ctx:Context,
    private destinations:Map<string,Destination>,private now:number,private gaps:string[],private insert:Insert,
    private readonly selfPilot=false, private readonly team=false, private readonly subscriber?: string){
    this.source = (subscriber ? destinations.get(ctx.principal.account)?.view : undefined) ?? new ContextView(ctx);
    // Each subscription starts from its own visible history. The message ledger still deduplicates
    // by event and account across consent changes and process restarts.
    this.factsSource = subscriber ? digest([instance, ctx.principal.account, subscriber]) : instance;
  }
  private baseline(topic:string,high:number,values:()=>Initial[]=()=>[]):Baseline {
    const read=this.store.db.prepare("SELECT at,high,initial FROM wecom_baselines WHERE source=? AND topic=?");
    const stored=read.get(this.factsSource,topic);
    if(stored)return stored as Baseline;
    const row={at:this.now,high,initial:JSON.stringify(values())};
    this.store.db.prepare("INSERT OR IGNORE INTO wecom_baselines VALUES(?,?,?,?,?)")
      .run(this.factsSource,topic,row.at,row.high,row.initial);
    return read.get(this.factsSource,topic) as Baseline;
  }
  private attention(key:string,code?:string){
    const id=digest([this.factsSource,key]);
    if(!code){
      this.store.db.prepare("UPDATE wecom_attention SET resolved=? WHERE key=? AND resolved IS NULL").run(this.now,id);
      return;
    }
    if(!this.gaps.includes(code))this.gaps.push(code);
    this.store.db.prepare(`INSERT INTO wecom_attention VALUES(?,?,?,?,NULL)
      ON CONFLICT(key) DO UPDATE SET code=excluded.code,last_seen=excluded.last_seen,resolved=NULL`)
      .run(id,code,this.now,this.now);
  }
  // Bind the first verified attribution and the original event clock, independently of delivery.
  // Retrying discovery must not renew a notification or reroute an old event after a reassignment.
  private pin(key:string,proof:string){
    const id=digest([this.factsSource,key]);
    this.store.db.prepare("INSERT OR IGNORE INTO wecom_event_facts VALUES(?,?,?)").run(id,proof,this.now);
    const saved=this.store.db.prepare("SELECT proof, first_seen FROM wecom_event_facts WHERE key=?").get(id)!;
    return saved.proof===proof?Number(saved.first_seen):null;
  }
  private emit(to:Destination,state:EventState,objectKind:ObjectKind,id:number,productId:number,
    key:string,title:string,body:string,expiresBase=this.now){
    if(this.subscriber && blockingNoticeGaps([state.kind],this.ctx.snapshot.gaps).length)return false;
    const row={event_kind:state.kind,object_kind:objectKind,object_id:id,product_id:productId,account:to.cfg.account};
    if(!validateEvent(to.view,row,state,this.settings,this.now,false,this.team) ||
       !validateEvent(this.source,row,state,this.settings,this.now,true,this.team))return false;
    this.insert({account:to.cfg.account,sessionId:to.sessionId,externalId:to.cfg.externalId,event:state.kind,
      eventKey:key,eventState:state,objectKind,objectId:id,productId,title,body,now:this.now,expiresBase});
    return true;
  }

  bugs(){
    const recipients = this.subscriber ? [...this.destinations.values()].map(dst => dst.cfg) : this.settings.recipients;
    if(!recipients.some(r=>r.events.some(e=>e==="bug_accepted" || e==="bug_release_check")))return;
    const bugs=select(this.ctx,"bug");
    const high=new Map<number,number>();
    for(const b of bugs)high.set(b.productId,Math.max(high.get(b.productId)??0,b.id));
    const baselines=new Map<number,Baseline>();
    for(const p of this.ctx.snapshot.nativeProducts){
      if(this.ctx.principal.grants.some(g=>g.productId===p && g.reads.includes("bug") && !g.executionIds && !g.mineOnly))
        baselines.set(p,this.baseline("bug:"+p,high.get(p)??0));
      else this.attention("collector:bug:"+p,"BUG_BASELINE_INCOMPLETE");
    }
    for(const bug of bugs){
      const base=baselines.get(bug.productId);
      if(!base || bug.id<=base.high)continue;
      const key="bug:"+bug.productId+":"+bug.id;
      if(!bug.openedAt || bug.openedAt>this.now){
        this.attention(key,"BUG_OPENED_AT_UNVERIFIED");
        continue;
      }
      if(bug.openedAt<Math.floor(base.at/1000)*1000 || (this.selfPilot && bug.openedAt<=base.at))continue;
      const {targets,matched,gaps}=feedbackTargets(bug,this.settings,this.now,this.team);
      for(const gap of gaps)if(!this.gaps.includes(gap))this.gaps.push(gap);
      this.attention(key,gaps[0]);
      const evidence=this.settings.channel==="simulated" || (this.team && this.settings.approvedReleases?.length)?verifiedRelease(this.source.bug(bug.id)):null;
      const releaseAt=evidence?this.pin(key+":release:"+evidence.resolvedBuildId,"release"):null;
      for(const [account,proof] of targets){
        if (this.subscriber && account !== this.ctx.principal.account) continue;
        const dst=this.destinations.get(account);
        const route=key+":"+account;
        const cfg=this.settings.recipients.find(c=>c.account===account)!;
        const owner=digest([account,cfg.externalId,!!cfg.feedback?.minimalOnly]);
        if(!matched.get(account)!.every(alias=>this.pin(key+":feedback:"+alias,owner)!==null)){
          this.attention(route,"FEEDBACK_BINDING_CHANGED");continue;
        }
        if(!dst){this.attention(route,"FEEDBACK_UNAUTHORIZED");continue;}
        const facts={proof,openedAt:bug.openedAt};
        let ok=true;
        if(dst.cfg.events.includes("bug_accepted")){
          ok=this.emit(dst,{kind:"bug_accepted",...facts},"bug",bug.id,bug.productId,key+":accepted",
            "Bug 已受理","您反馈的问题已确认为 Bug #"+bug.id+"，已受理",bug.openedAt);
        }
        // Live release checks also require an approved product/build/release tuple on both views.
        if((this.settings.channel==="simulated" || this.team) && dst.cfg.events.includes("bug_release_check")){
          const approvedReleaseId=this.team?evidence?.releaseIds.find(id=>this.settings.approvedReleases?.some(r=>
            r.productId===bug.productId && r.buildId===evidence.resolvedBuildId && r.releaseId===id)):undefined;
          if(evidence && releaseAt!==null && (!this.team || approvedReleaseId))ok=this.emit(dst,{kind:"bug_release_check",...facts,...evidence,approvedReleaseId},"bug",bug.id,bug.productId,
            key+":release:"+evidence.resolvedBuildId,this.team?"Bug 修复发布核对":"Bug 修复发布核对（模拟）",
            "Bug #"+bug.id+(this.team?" 已解决，已核实正式发布 ":" 已解决，隔离数据已核实正式发布 ")+(approvedReleaseId?[approvedReleaseId]:evidence.releaseIds).map(id=>"#"+id).join("、")+"，验收未核实",releaseAt) && ok;
        }
        this.attention(route,ok?undefined:"FEEDBACK_UNAUTHORIZED");
      }
    }
  }
  tasks(){
    const personal = this.destinations.get(this.ctx.principal.account);
    if (this.subscriber && !personal?.cfg.events.some(e => e !== "bug_accepted")) return;
    const tasks=select(this.ctx,"task");
    const managers=this.settings.recipients.filter(r=>r.events.includes("manager_rescheduled") &&
      (!this.subscriber || r.account === this.ctx.principal.account));
    // Even an empty manager list is a recoverable routing gap. Discovery never writes a task.
    const high=new Map<number,number>();
    for(const task of tasks){
      for(const e of task.deadlineEvents??[])high.set(task.productId,Math.max(high.get(task.productId)??0,e.actionId));
    }
    const baselines=new Map<number,Baseline>();
    for(const p of this.ctx.snapshot.nativeProducts){
      if(this.ctx.principal.grants.some(g=>g.productId===p && g.reads.includes("task")))
        baselines.set(p,this.baseline("deadline:"+p,high.get(p)??0));
    }
    const reasons = !this.selfPilot || managers.length ? this.confirmedReasons() : undefined;
    const historyGaps=new Set(this.store.db.prepare(
      "SELECT key FROM wecom_attention WHERE code='TASK_DEADLINE_HISTORY_INCOMPLETE' AND resolved IS NULL"
    ).all().map(r=>String(r.key)));
    for(const task of tasks){
      const base=baselines.get(task.productId);
      if(!base)continue;
      const personalAction = this.selfPilot ? this.personalDeadline(task, base, personal) : null;
      if (this.selfPilot && (!this.subscriber || !managers.length)) continue;
      if(task.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE")){
        this.attention("history:"+task.id,"TASK_DEADLINE_HISTORY_INCOMPLETE");
        continue;
      }
      if(historyGaps.size && historyGaps.delete(digest([this.factsSource,"history:"+task.id])))
        this.attention("history:"+task.id);
      for(const event of task.deadlineEvents??[]){
        const own=reasons?.get(task.id+":"+event.actionId);
        const core=own && own.actor===event.actor && own.to===event.to && own.from===event.from ? own : null;
        if((!core && (event.actionId<=base.high || event.at<Math.floor(base.at/1000)*1000)) || event.at>this.now ||
            event.at+Math.min(this.settings.limits.messageTtlMs,this.settings.limits.linkTtlMs)<=this.now)continue;
        const key="deadline:"+task.id+":"+event.actionId;
        if(!event.from || !event.to || event.from===event.to){this.attention(key,"DEADLINE_DIRECTION_UNVERIFIED");continue;}
        const scope=scopeProof(task);
        // A later assignment invalidates responsibility even if we missed the original scan.
        if((task.assignmentId??0)>event.actionId || this.pin(key,scope)===null){
          this.attention(key,"MANAGER_SCOPE_CHANGED");continue;
        }
        const reason=core?.reason??nativeReason(event);
        const hit=managers.filter(m=>managerMatches(m,task,this.settings));
        this.attention(key,hit.length?undefined:"MANAGER_UNROUTED");
        for(const cfg of hit){
          if (personalAction === event.actionId || (core?.actor===cfg.account && cfg.events.includes("task_rescheduled"))) continue;
          const dst=this.destinations.get(cfg.account);
          let ok=false;
          try{
            ok=!!dst && this.emit(dst,{kind:"manager_rescheduled",actionId:event.actionId,scopeProof:scope,actionProof:actionProof(event),
              previousDeadline:event.from,deadline:event.to,reason,source:core?"core":"native"},
              "task",task.id,task.productId,key,"管理范围内的任务改期",
              "任务 #"+task.id+(event.to<event.from?" 提前":" 延期")+"，从 "+event.from+" 调整至 "+event.to,event.at);
          }catch{ok=false;}
          this.attention(key+":"+cfg.account,ok?undefined:"MANAGER_UNAUTHORIZED");
        }
      }
    }
    for(const dst of this.destinations.values()){
      if(!dst.cfg.events.some(e=>["task_today","task_due","task_overdue","task_assigned","task_digest"].includes(e)))continue;
      try{this.personal(dst);}catch{if(!this.gaps.includes("SNAPSHOT_PARTIAL"))this.gaps.push("SNAPSHOT_PARTIAL");}
    }
  }

  private personalDeadline(task: Entity<"task">, base: Baseline, dst: Destination | undefined) {
    // Only the latest native change of a currently assigned leaf task may notify its owner.
    if (!dst?.cfg.events.includes("task_rescheduled") || task.assignedTo !== dst.cfg.account ||
        !this.source.scheduled(dst.cfg, this.now, this.settings).index.has(task.id)) return null;
    const incomplete = task.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE");
    this.attention("history:" + task.id, incomplete ? "TASK_DEADLINE_HISTORY_INCOMPLETE" : undefined);
    const event = task.deadlineEvents?.at(-1);
    if (incomplete || !event?.from || !event.to || event.to === event.from || event.to !== task.deadline ||
        event.actionId <= base.high || event.at <= base.at || event.at > this.now || (task.assignmentId ?? 0) > event.actionId) return null;
    const emitted = this.emit(dst, { kind: "task_rescheduled", deadline: event.to, actionId: event.actionId, nativeProof: actionProof(event) },
      "task", task.id, task.productId, "deadline:" + task.id + ":" + event.actionId, "任务改期",
      "任务 #" + task.id + " 的截止日从 " + event.from + " 调整至 " + event.to, event.at);
    return emitted ? event.actionId : null;
  }

  private personal(dst:Destination){
    const {cfg}=dst;
    const plan=dst.view.scheduled(cfg,this.now,this.settings);
    const source=this.source.scheduled(cfg,this.now,this.settings);
    for(const gap of [...plan.gaps,...source.gaps])if(!this.gaps.includes(gap))this.gaps.push(gap);
    if(plan.gaps.includes("POLICY_CONFLICT") || source.gaps.includes("POLICY_CONFLICT"))return;
    const units=plan.units.filter(u=>source.index.has(u.id));
    // New product subscriptions start at their own first authorized observation. Existing
    // products retain their baseline, including when there were no tasks at activation.
    const groups=new Map<number,Initial[]>();
    for(const productId of this.ctx.snapshot.nativeProducts){
      if((!cfg.productIds || cfg.productIds.includes(productId)) && dst.view.readsTasks(productId))
        groups.set(productId,[]);
    }
    for(const u of units)groups.get(u.productId)?.push([u.productId,u.id,u.assignmentId,u.deadline,u.risk]);
    const activated=new Map<number,number>();
    const original=new Map<string,Initial>();
    for(const [productId,initial] of groups){
      const base=this.baseline("personal:"+cfg.account+":"+productId,0,()=>initial);
      activated.set(productId,base.at);
      for(const row of JSON.parse(base.initial) as Initial[])original.set(row[0]+":"+row[1],row);
    }
    const day=dayAt(this.now);
    for(const unit of units){
      const at=activated.get(unit.productId);
      if(at===undefined)continue;
      const key=unit.productId+":"+unit.id;
      const first=original.get(key);
      const task=dst.view.task(unit.id);
      const assignedAt=task?.assignmentAt;
      const fresh=!this.selfPilot || (!!assignedAt && assignedAt>at && assignedAt<=this.now && !!unit.assignmentId &&
        task.assignedTo===cfg.account && this.source.task(unit.id)?.assignmentAt===assignedAt);
      if(unit.assigned && fresh && (!first || (unit.assignmentId!==null && unit.assignmentId!==first[2])))
        this.emit(dst,{kind:"task_assigned",assignmentId:unit.assignmentId},"task",unit.id,unit.productId,
          "assigned:"+key+":"+(unit.assignmentId??"initial"),"新任务指派","任务 #"+unit.id+" 已指派给您",this.selfPilot?assignedAt??this.now:this.now);
      if(!unit.alert || !unit.risk || !unit.deadline)continue;
      if(this.selfPilot && ((!first && !fresh) || unit.deadline<dayAt(at)))continue;
      const repeatOn=unit.risk==="overdue" && unit.repeatOverdue ? day : null;
      if(first && unit.deadline===first[3] && unit.risk===first[4] && (!repeatOn || day===dayAt(at)))continue;
      const kind=riskEvent(unit);
      const title=unit.risk==="soon"?"任务即将到期":unit.risk==="today"?"任务今日到期":"任务首次逾期";
      this.emit(dst,{kind,deadline:unit.deadline,repeatOn},"task",unit.id,unit.productId,
        kind+":"+key+":"+unit.deadline+":"+(repeatOn??""),title,"任务 #"+unit.id+" 截止 "+unit.deadline);
    }
    const daily=plan.digest;
    if(!daily || plan.gaps.length || source.gaps.length)return;
    // Activating at or after the morning cutoff never backfills a digest for that day.
    if(this.selfPilot && (!activated.size || [...activated.values()].some(at=>dayAt(at)===day &&
      new Date(at+28800000).toISOString().slice(11,16)>="09:00")))return;
    if(!this.emit(dst,{kind:"task_digest",day,items:daily.items},"digest",0,0,"digest:"+day,"工作日任务汇总",
      "逾期 "+daily.overdue+"，今日到期 "+daily.today+"，临期 "+daily.soon))this.attention("summary:"+cfg.account,"DIGEST_INCOMPLETE");
  }

  // A signed reason can only supplement the exact native history entry attributed on read-back.
  private confirmedReasons(){
    const rows=this.store.db.prepare(`SELECT b.id,b.actor,b.object_id,b.product_id,o.record FROM outbox b JOIN operations o
      ON substr(b.id,1,36)=o.id AND b.actor=o.actor WHERE b.kind='task.reschedule' AND b.created>=?`)
      .all(this.now-this.settings.limits.messageTtlMs);
    const reasons=new Map<string,{actor:string;from:string|null;to:string;reason:string}>();
    for(const row of rows){
      const i=Number(String(row.id).slice(37));
      let op;
      try {op=JSON.parse(String(row.record));if(!op || typeof op!=="object")throw Error();}
      catch {if(!this.gaps.includes("OUTBOX_PARTIAL"))this.gaps.push("OUTBOX_PARTIAL");continue;}
      if(op.revoked || (op.notificationSource!==this.instance &&
          (this.settings.channel==="wecom" || op.notificationSource!==undefined)))continue;
      const c=op.changes?.[i],step=op.steps?.[i];
      if(c?.kind!=="task.reschedule" || c.taskId!==row.object_id || !c.reason || step?.status!=="confirmed" ||
        step.id!==c.taskId)continue;
      let actionId=step.actionId;
      const probe=op.deadlineProbes?.[i];
      if(probe){
        const task=this.source.task(c.taskId);
        if(!task || task.productId!==row.product_id)continue;
        actionId=deadlineAction(task,String(row.actor),c.deadline,probe);
      }
      if(!Number.isSafeInteger(actionId))continue;
      reasons.set(c.taskId+":"+actionId,{actor:String(row.actor),from:op.targets?.[i]?.before?.task?.deadline,
        to:c.deadline,reason:c.reason});
    }
    return reasons;
  }
}
