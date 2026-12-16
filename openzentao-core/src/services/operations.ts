import { randomUUID } from "node:crypto";
import type { Change, Input, Kind } from "../core/catalog.js";
import type { Context, NativeResult, Output } from "../core/model.js";
import { BztError, denied } from "../core/errors.js";
import { today } from "../core/clock.js";
import { allows, find } from "../core/policy.js";
import { Authority, changed, checkProof, digest, type Binding, type Challenge } from "../core/trust.js";
import type { Store } from "../core/store.js";
import { plan, verify } from "../domain/changes.js";

type Step = {kind:Change["kind"]; status:"not_executed"|"dispatching"|"confirmed"|"unknown"|"failed"; id?:number; code?:string};
type State = "preview"|"executing"|"confirmed"|"unknown"|"partial"|"not_executed"|"failed";
type Preview = ReturnType<typeof plan>;
type Operation = Challenge & {
  binding:string; key:string; changes:Change[]; targets:Preview[]; status:State; steps:Step[];
  dispatchedAt?:number[];
};
function bind(ctx:Context) {return digest([ctx.principal.sessionId,ctx.snapshot.revision]);}
function objectKind(c:Change):Kind {return c.kind.startsWith("task.")?"task":"story";}
function challenge(r:Operation) {
  const {opId,account,expiresAt,digest}=r;
  return {opId,account,expiresAt,digest};
}
function settle(steps:Step[]):State {
  if(steps.some(s=>s.status==="unknown" || s.status==="dispatching")) return "unknown";
  if(steps.every(s=>s.status==="confirmed"))return "confirmed";
  if(steps.some(s=>s.status==="confirmed"))return "partial";
  return steps.some(s=>s.status==="failed")?"failed":"not_executed";
}
function stale():never {throw new BztError("PLAN_STALE","目标、权限或影响已变化，请重新预览");}
function assertCurrent(ctx:Context,r:Operation,now:number,confirming=false) {
  if(ctx.principal.account!==r.account)denied();
  if((r.status==="preview" || r.status==="executing" || confirming) && bind(ctx)!==r.binding)changed();
  if(r.status==="preview"){
    if(r.expiresAt<=now)throw new BztError("PREVIEW_EXPIRED","预览已过期，请重新核对");
    const plans=r.changes.map(c=>plan(ctx,c,today(now)));
    if(digest([bind(ctx),r.changes,plans])!==r.digest)stale();
  }
  for(const [i,p] of r.targets.entries()) {
    const target=find(ctx,p.target.kind,p.target.id,p.productId);
    // The grant must still cover the original target. Never return the old preview after removal.
    const c=r.changes[i]!;
    if(c.kind==="task.create") {
      find(ctx,"execution",c.executionId,p.productId);
      if(c.parentId)find(ctx,"task",c.parentId,p.productId);
      if(c.templateTaskId)find(ctx,"task",c.templateTaskId,p.productId);
    }
    if(c.kind==="task.relink")find(ctx,"story",c.storyId,p.productId);
    if(c.kind==="story.handoff")find(ctx,"story",c.featureId,p.productId);
    if(target.productId!==p.productId)denied();
    const id=r.steps[i]!.id;
    if(id)find(ctx,objectKind(c),id,p.productId);
  }
}
function receipt(r:Operation):Output {
  const {status,steps}=r;
  const gaps=steps.flatMap(s=>s.status==="unknown"?["RESULT_UNKNOWN",...(s.code==="AUTH_CHANGED"?[s.code]:[])]:s.code?[s.code]:[]);
  if(status==="partial")gaps.push("PARTIAL_WRITE");
  return {opId:r.opId,gaps,data:{...challenge(r),status,steps,
    ...(status==="preview"?{changes:r.changes,targets:r.targets,binding:r.binding}:{}),
    ...(status==="unknown"?{recovery:"只用原操作编号重新核实，禁止重复创建"}:{})}};
}
export class Operations {
  constructor(private store:Store, private auth:Authority){}
  private lookup(actor:string,field:"id"|"request_key",key:string):Operation|undefined {
    const row=this.store.db.prepare(`SELECT record FROM operations WHERE actor=? AND ${field}=?`).get(actor,key);
    if(row) return JSON.parse(String(row.record)) as Operation;
    return undefined;
  }
  private save(r:Operation) {
    this.store.db.prepare("UPDATE operations SET status=?,updated=?,record=? WHERE id=?")
      .run(r.status,this.auth.time(),JSON.stringify(r),r.opId);
  }
  private reserve(r:Operation) {
    this.store.transaction(()=>{
      const claimed=this.store.db.prepare("UPDATE operations SET status='executing' WHERE id=? AND status='preview'").run(r.opId);
      if(!claimed.changes)throw new BztError("IN_PROGRESS","操作已提交，请按编号核实");
      for(const c of r.changes) {
        const lock=this.store.db.prepare("INSERT OR IGNORE INTO pending(actor,fingerprint,op_id) VALUES(?,?,?)")
          .run(r.account,digest(c),r.opId);
        if(!lock.changes)throw new BztError("PENDING_RESULT","存在执行中或结果未核实的同一变更");
      }
      r.status="executing";
      this.save(r);
    });
  }
  private checkpoint(r:Operation,i:number) {
    const step=r.steps[i]!,c=r.changes[i]!;
    this.store.transaction(()=>{
      if(step.status==="confirmed" && step.id) {
        this.store.db.prepare("INSERT OR IGNORE INTO outbox(id,actor,kind,object_id,product_id,created) VALUES(?,?,?,?,?,?)")
          .run(r.opId+"."+i,r.account,c.kind,step.id,r.targets[i]!.productId,r.dispatchedAt?.[i]??0);
      }
      this.store.audit(this.auth.time(),r.account,c.kind,r.opId,step.status,step.id);
      this.save(r);
    });
  }
  /** A role may still grant reads while the native object has lost this specific action. */
  private reconcile(ctx:Context,r:Operation,i:number):boolean {
    const step=r.steps[i]!,c=r.changes[i]!,p=r.targets[i]!;
    if(step.status!=="unknown" || !step.id || step.code==="AUTH_CHANGED")return false;
    let authorized=bind(ctx)===r.binding && this.auth.gateway.verified.includes(c.kind);
    try {
      const target=find(ctx,p.target.kind,p.target.id,p.productId);
      authorized &&= allows(ctx.principal,target,c.kind);
      if(c.kind==="task.create" || c.kind==="task.relink"){
        const executionId=c.kind==="task.create"?c.executionId:find(ctx,"task",c.taskId,p.productId).executionId;
        authorized &&= allows(ctx.principal,find(ctx,"execution",executionId,p.productId),c.kind)
          && allows(ctx.principal,find(ctx,"story",c.storyId,p.productId),c.kind);
        if(c.kind==="task.create"){
          if(c.parentId)find(ctx,"task",c.parentId,p.productId);
          if(c.templateTaskId)find(ctx,"task",c.templateTaskId,p.productId);
        }
      }
      if(c.kind==="story.handoff")find(ctx,"story",c.featureId,p.productId);
      find(ctx,objectKind(c),step.id,p.productId);
    } catch(error) {
      if(!(error instanceof BztError) || !["NOT_VISIBLE","FORBIDDEN"].includes(error.code))throw error;
      authorized=false;
    }
    if(!authorized){
      // Once observed, loss of authority is terminal for this dispatch, even after regrant.
      step.code="AUTH_CHANGED";
      this.checkpoint(r,i);
      return false;
    }
    if(!verify(ctx,c,step.id,p))return false;
    step.status="confirmed";
    delete step.code;
    this.checkpoint(r,i);
    return true;
  }
  private finish(r:Operation) {
    this.store.transaction(()=>{
      // Only committed checkpoints are evidence. A failed audit/outbox transaction
      // must not escape through a mutated in-memory step in the finally block.
      const saved=this.lookup(r.account,"id",r.opId);
      if(!saved)denied();
      r.steps=saved.steps;
      for(const s of r.steps)if(s.status==="dispatching")s.status="unknown";
      r.status=settle(r.steps);
      for(const [i,s] of r.steps.entries()) if(s.status!=="unknown" && s.status!=="dispatching")
        this.store.db.prepare("DELETE FROM pending WHERE op_id=? AND fingerprint=?").run(r.opId,digest(r.changes[i]));
      this.save(r);
    });
  }
  /** Called once on exclusive service startup. Never submit an interrupted operation again. */
  recover() {
    for(const row of this.store.db.prepare("SELECT record FROM operations WHERE status='executing'").all()) {
      const r=JSON.parse(String(row.record)) as Operation;
      this.finish(r);
    }
  }
  async preview(ctx:Context,{changes,idempotencyKey:key}:Input<"preview_operation">):Promise<Output> {
    const account=ctx.principal.account;
    const existing=this.lookup(account,"request_key",key);
    if(existing) {
      if(digest(existing.changes)!==digest(changes))throw new BztError("IDEMPOTENCY_CONFLICT","该请求键已经绑定其他内容");
      return this.get(ctx,existing.opId);
    }
    if(new Set(changes.map(c=>digest(c))).size!==changes.length)
      throw new BztError("DUPLICATE_CHANGE","一次预览中存在完全重复的变更",400);
    const now=this.auth.time();
    const targets=changes.map(c=>{
      if(!this.auth.gateway.verified.includes(c.kind))
        throw new BztError("UNSUPPORTED","当前环境未核实此写入，禁止执行",422);
      return plan(ctx,c,today(now));
    });
    const r:Operation={opId:randomUUID(),account,key,expiresAt:Math.min(now+300000,ctx.principal.expiresAt),
      binding:bind(ctx),changes,targets,status:"preview",digest:"",
      steps:changes.map(c=>({kind:c.kind,status:"not_executed"}))};
    r.digest=digest([r.binding,changes,targets]);
    await this.auth.recheck(ctx);
    const result=this.store.db.prepare("INSERT OR IGNORE INTO operations VALUES(?,?,?,?,?,?)")
      .run(r.opId,account,key,r.status,now,JSON.stringify(r));
    if(!result.changes)return this.preview(ctx,{changes,idempotencyKey:key});
    return receipt(r);
  }
  async get(ctx:Context,id:string):Promise<Output> {
    await this.auth.recheck(ctx);
    // Re-read after the await. Another lookup can already have confirmed this receipt.
    const r=this.lookup(ctx.principal.account,"id",id);
    if(!r)denied();
    if(r.status==="unknown") {
      for(const i of r.steps.keys())this.reconcile(ctx,r,i);
      this.finish(r);
    }
    assertCurrent(ctx,r,this.auth.time());
    return receipt(r);
  }
  async confirm(ctx:Context,binding:Binding,input:Input<"confirm_operation">):Promise<Output> {
    const r=this.lookup(ctx.principal.account,"id",input.opId);
    if(!r)denied();
    assertCurrent(ctx,r,this.auth.time(),true);
    checkProof(r,input.proof,binding.publicKey);
    if(r.status!=="preview")return this.get(ctx,r.opId);
    this.reserve(r);
    let current=ctx;
    try {
      for(const [i,c] of r.changes.entries()) {
        const s=r.steps[i]!;
        if(i!==0)current=await this.auth.load(ctx.principal);
        if(bind(current)!==r.binding)changed();
        if(!this.auth.gateway.verified.includes(c.kind) || digest(plan(current,c,today(this.auth.time())))!==digest(r.targets[i]))stale();
        await this.auth.recheck(current);
        const dispatchedAt=this.auth.time();
        if(r.expiresAt<=dispatchedAt)stale();
        (r.dispatchedAt??=[])[i]=dispatchedAt;
        s.status="dispatching";
        this.checkpoint(r,i);
        let result:NativeResult;
        try {result=await this.auth.gateway.write(ctx.principal,c,current.snapshot,r.opId+"."+i);}
        catch {result={status:"unknown"};}
        const isCreate=c.kind==="task.create" || c.kind==="story.create";
        const existed=isCreate && current.snapshot.rows.some(row=>row.kind===objectKind(c) && row.id===result.id);
        const expectedId=isCreate ? undefined : "taskId" in c ? c.taskId : "storyId" in c ? c.storyId : undefined;
        const attributable=result.status==="accepted" && !existed && !!result.id && Number.isSafeInteger(result.id)
          && result.id>0 && (isCreate || expectedId===result.id);
        if(attributable)s.id=result.id;
        s.status=result.status==="failed" && !result.id?"failed":"unknown";
        if(result.code && /^[A-Z0-9_]{1,48}$/.test(result.code))s.code=result.code;
        this.checkpoint(r,i);
        if(!s.id)break;
        current=await this.auth.load(ctx.principal);
        if(bind(current)!==r.binding)changed();
        await this.auth.recheck(current);
        if(!this.reconcile(current,r,i))break;
      }
    } catch(error) {
      if(error instanceof BztError && ["UNAUTHORIZED","AUTH_CHANGED","NOT_VISIBLE","FORBIDDEN"].includes(error.code))throw error;
      const saved=this.lookup(r.account,"id",r.opId);
      const i=saved?.steps.findIndex(s=>s.status==="not_executed")??-1;
      if(saved && i>=0 && !saved.steps.some(s=>s.status==="dispatching")) {
        saved.steps[i]!.code=error instanceof BztError?error.code:"UPSTREAM_UNAVAILABLE";
        this.checkpoint(saved,i);
      }
    } finally {this.finish(r);}
    return this.get(await this.auth.load(ctx.principal),r.opId);
  }
}
