import { randomUUID } from "node:crypto";
import { schemas, tools, unsupported, actions, type Action, type Input, type Kind, type Method } from "../core/catalog.js";
import { BztError, SessionEnded } from "../core/errors.js";
import { today } from "../core/clock.js";
import type { Context, Output, Snapshot } from "../core/model.js";
import { failure, version, type Invoke, type Reply } from "../core/transport.js";
import type { Store } from "../core/store.js";
import { digest, type Authority } from "../core/trust.js";
import { resultSchemas } from "../core/result.js";
import type { Sessions } from "./sessions.js";
import { Operations } from "./operations.js";
import { allows, storyScope } from "../core/policy.js";
import { query } from "../domain/query.js";
import { currentReviews } from "../domain/util.js";

export interface Channel {
  status():string;
  eventSource?():string|undefined;
  list(ctx:Context,input:Input<"list_notifications">):Promise<Output>;
  open(ctx:Context,ref:string):Promise<Output>;
}
const readKinds:Partial<Record<Method,Kind>> = {
  query_products:"product",query_members:"member",query_executions:"execution",query_stories:"story",query_tasks:"task",
  query_plans:"plan",query_bugs:"bug",query_releases:"release",query_builds:"build",
};
const actionKinds:Record<Action,Kind[]>={
  "task.create":["execution","story"],"task.relink":["task","execution","story"],"task.reschedule":["task"],
  "task.assign":["task"],"story.create":["product"],"story.edit":["story"],"story.assign":["story"],"story.handoff":["story"],
};

function canRead(ctx:Context,kind:Kind) {
  return !ctx.snapshot.unavailable.includes(kind) && ctx.principal.grants.some(g=>
    g.reads.includes(kind) && ctx.snapshot.nativeProducts.includes(g.productId));
}
function canAct(ctx:Context,action:Action) {
  const reads=(kind:Kind,id:number,execution?:number)=>!ctx.snapshot.unavailable.includes(kind) &&
    ctx.principal.grants.some(g=>g.productId===id && g.reads.includes(kind) &&
      (!g.executionIds || (execution!==undefined && g.executionIds.includes(execution))));
  if(action==="task.create" || action==="task.relink"){
    return ctx.snapshot.rows.some(e=>e.kind==="execution" && ctx.snapshot.nativeProducts.includes(e.productId) &&
      !ctx.snapshot.unavailable.includes("execution") && !ctx.snapshot.unavailable.includes("story") &&
      allows(ctx.principal,e,action) && reads("task",e.productId,e.id) && reads("member",e.productId,e.id) &&
      ctx.snapshot.rows.some(s=>s.kind==="story" && s.productId===e.productId && s.type==="story" &&
        s.category==="feature" && s.executionIds.includes(e.id) && e.storyIds.includes(s.id) && allows(ctx.principal,s,action,e.id)) &&
      (action==="task.create" || ctx.snapshot.rows.some(t=>t.kind==="task" && t.productId===e.productId &&
        t.executionId===e.id && allows(ctx.principal,t,action,e.id))));
  }
  if(action==="story.assign"){
    if(!canRead(ctx,"member") || !canRead(ctx,"story"))return false;
    const members=ctx.snapshot.rows.filter(row=>row.kind==="member");
    return ctx.snapshot.rows.some(s=>s.kind==="story" && ctx.snapshot.nativeProducts.includes(s.productId) &&
      s.type==="story" && s.category==="feature" && ["draft","active"].includes(s.status) &&
      allows(ctx.principal,s,action) && members.some(m=>m.account!==s.assignedTo && storyScope(ctx.principal,s,action,m)));
  }
  const has=(kind:Kind,productId:number)=>canRead(ctx,kind) && ctx.snapshot.rows.some(row=>
    row.kind===kind && row.productId===productId && allows(ctx.principal,row,action)
    && (action!=="story.create" || (reads("story",productId) && reads("member",productId)))
    && (action!=="task.reschedule" || (row.kind==="task" && row.assignedTo===ctx.principal.account))
    && (row.kind!=="story" || (action==="story.handoff"?row.category==="design" && currentReviews(ctx,row).length>0:row.type==="story")));
  return ctx.snapshot.nativeProducts.some(id=>actionKinds[action].every(k=>has(k,id)));
}

export class Application {
  readonly operations: Operations;
  // A live native check always precedes delivery of a reused projection.
  private readonly pages=new Map<string,{snapshot:Snapshot; session:string; day:string; until:number}>();
  constructor(readonly store:Store,readonly auth:Authority,readonly channel?:Channel,private readonly sessions?:Sessions) {
    this.operations=new Operations(store,auth,()=>channel?.eventSource?.());
    this.operations.recover();
  }
  personalNotice?: (name:string, raw:unknown, token:string)=>Promise<unknown>;
  invoke:Invoke=(name,raw,token)=>this.invokeRequest(name,raw,token);
  private async invokeRequest(name:string,raw:unknown,token:string,refreshed=false,opId:string=randomUUID()):Promise<Reply> {
    let actor="anonymous";
    let recentSession:string|undefined;
    let refreshableRead=false;
    let cursor:string|undefined,owner:string|undefined;
    const known=Object.hasOwn(schemas,name);
    const method=known ? name as Method : "unsupported";
    try {
      const binding=this.auth.bind(token), p=binding.principal;
      actor=p.account;owner=p.sessionId;
      if(this.personalNotice && /^notice_(session|status|begin|complete|subscribe|stop)$/.test(name)){
        const data=await this.personalNotice(name,raw,token);
        this.store.audit(this.auth.time(),actor,name,opId,"ok");
        return {status:200,body:{ok:true,data,opId,untrusted:true,gaps:[],completeness:"complete"}};
      }
      const readOnly=this.auth.gateway.mode==="production" && !p.grants.some(g=>g.actions.length);
      const receiptAccess=p.receiptGrants?.some(g=>g.actions.length);
      if(readOnly && (name==="get_operation" && !receiptAccess || name==="preview_operation" || name==="confirm_operation"))
        throw new BztError("READ_ONLY","正式只读服务未授权变更",403);
      if(!known || method==="unsupported")
        throw new BztError("UNSUPPORTED","此操作没有开放",422);
      if(method==="preview_operation" && raw && typeof raw==="object" && "changes" in raw && Array.isArray(raw.changes)) {
        for(const change of raw.changes) {
          if(typeof change?.kind==="string" && Object.hasOwn(unsupported,change.kind))
            throw new BztError("UNSUPPORTED",unsupported[change.kind]!,422);
        }
      }
      const parsed=schemas[method].safeParse(raw);
      if(!parsed.success)throw new BztError("INVALID_INPUT","输入不符合该动作的严格契约",400);
      const input=parsed.data;
      if("opId" in input)opId=input.opId;
      if(method!=="list_notifications" && "page" in input && (input.page??1)>1 &&
         (!("pageStamp" in input) || !input.pageStamp))
        throw new BztError("PAGE_STAMP_REQUIRED","从第二页起须携带第一页返回的 pageStamp",400);
      const now=this.auth.time();
      for(const [key,value] of this.pages)if(value.until<=now)this.pages.delete(key);
      cursor="pageStamp" in input?input.pageStamp:undefined;
      let output:Output;
      let pageContext:Context|undefined;
      if (method === "whoami") {
        // The native identity projection already proves the account. No business rows are returned.
        await this.auth.checkIdentity(p);
        output={data:{account:actor,expiresAt:p.expiresAt,mode:this.auth.gateway.mode}};
      } else {
        const reuse=cursor?this.pages.get(cursor):undefined;
        const command=["preview_operation","confirm_operation","get_operation"].includes(method);
        if(command)this.sessions?.forget(p.sessionId);
        refreshableRead=!cursor && this.auth.gateway.mode==="production" &&
          (Object.hasOwn(readKinds,method) || method==="my_work" || method==="get_detail" || method==="capabilities");
        const recent=!refreshed && !cursor && !command?this.sessions?.lookup(p.sessionId):undefined;
        if(recent)recentSession=p.sessionId;
        const ctx:Context=recent?{snapshot:recent,principal:p,asOfDay:today(now)}:reuse && reuse.session===p.sessionId && reuse.day===today(now)
          ? {snapshot:reuse.snapshot,principal:p,asOfDay:reuse.day}:await this.auth.load(p);
        switch(method) {
          case "capabilities":output={data:{version,mode:this.auth.gateway.mode,
            channel:this.channel?.status()??"disabled",tools:tools.map(({name,access})=>{
              const kind=readKinds[name as Method];
              const blocked=readOnly && (access!=="read" || (name==="get_operation" && !receiptAccess)) ? true : kind?!canRead(ctx,kind):name==="list_notifications" || name==="open_link"
                ? !this.channel || this.channel.status()==="disabled"
                : name==="my_work" && !canRead(ctx,"task") && !canRead(ctx,"story") && !canRead(ctx,"bug");
              return {name,access:blocked?"restricted":access};
            }),
            actions:actions.map(kind=>({kind,access:!this.auth.gateway.verified.includes(kind)?"unsupported":
              canAct(ctx,kind)?"confirmation_required":"restricted"})),
            unsupported,confirmation:"独立个人签名，最长 5 分钟，执行前复核对象和授权"}};break;
          case "preview_operation":output=await this.operations.preview(ctx,input as Input<"preview_operation">);break;
          case "confirm_operation":{
            const args=input as Input<"confirm_operation">;
            opId=args.opId;
            output=await this.operations.confirm(ctx,binding,args);break;
          }
          case "get_operation":output=await this.operations.get(ctx,(input as Input<"get_operation">).opId);break;
          case "list_notifications":
            output=this.channel?await this.channel.list(ctx,input as Input<"list_notifications">):
              {data:{items:[],page:1,limit:50,total:0,hasMore:false},gaps:["CHANNEL_DISABLED"]};break;
          case "open_link":
            if(!this.channel)throw new BztError("CHANNEL_DISABLED","未启用企微渠道",409);
            output=await this.channel.open(ctx,(input as Input<"open_link">).ref);break;
          default:{
            output=query(ctx,method,input);
            if(method!=="get_detail"){
              const {page,limit,pageStamp,...where}=input as Input<"query_stories">;
              const stamp=digest([p.sessionId,ctx.asOfDay,ctx.snapshot.revision,ctx.snapshot.visibility,method,limit??50,where,
                ctx.snapshot.rows.map(r=>r.revision)]);
              if(pageStamp && pageStamp!==stamp)
                throw new BztError("RESULT_CHANGED","数据或权限已变化，请从第一页重查");
              output.data={...output.data as object,pageStamp:stamp};
              pageContext=ctx;
            }
          }
        }
        if(!command){
          await this.auth.recheck(ctx,!!cursor || !!recent || refreshableRead);
          if(!recent)this.sessions?.remember(p.sessionId,ctx.snapshot);
        }
      }
      this.auth.assertCurrent(p);
      output.assertDelivery?.();
      if(!resultSchemas[method].safeParse(output.data).success)
        throw new BztError("OUTPUT_SCHEMA","业务结果不符合契约，已停止返回",502);
      opId=output.opId??opId;
      const gaps=[...new Set(output.gaps??[])];
      this.store.audit(this.auth.time(),actor,method,opId,gaps.length?"partial":"ok");
      if(pageContext && output.data && typeof output.data==="object" && "pageStamp" in output.data && typeof output.data.pageStamp==="string") {
        const stamp=output.data.pageStamp;
        if("hasMore" in output.data && output.data.hasMore && !this.pages.has(stamp)) {
          if(this.pages.size>=64)this.pages.delete(this.pages.keys().next().value!);
          this.pages.set(stamp,{snapshot:pageContext.snapshot,session:p.sessionId,day:pageContext.asOfDay!,until:Math.min(p.expiresAt,now+60000)});
        } else if(!("hasMore" in output.data && output.data.hasMore))this.pages.delete(stamp);
      }
      return {status:200,body:{ok:true,opId,untrusted:true,completeness:gaps.length?"partial":"complete",gaps,data:output.data}};
    } catch(e) {
      if(cursor && this.pages.get(cursor)?.session===owner)this.pages.delete(cursor);
      if(recentSession)this.sessions?.forget(recentSession);
      // A refresh reads a new projection once, even if a concurrent request fills the cache.
      if(!refreshed && (recentSession || refreshableRead) && e instanceof BztError && e.code==="RESULT_CHANGED")
        return this.invokeRequest(name,raw,token,true,opId);
      const error=e instanceof BztError?e:new BztError("INTERNAL_ERROR","服务暂时不可用，请按操作编号核实",500);
      try {
        if(owner && !(error instanceof SessionEnded) && (method==="get_operation" || method==="confirm_operation") &&
           ["AUTH_CHANGED","UNAUTHORIZED","FORBIDDEN","NOT_VISIBLE"].includes(error.code))
          this.operations.observeRevocation(actor,opId);
        this.store.audit(this.auth.time(),actor,method,opId,error.code);
      }
      catch {return failure(503,"STORE_UNAVAILABLE","无法保存审计，请按操作编号核实",opId);}
      return failure(error.status,error.code,error.message,opId);
    }
  }
  close(){this.pages.clear();this.store.close();}
}
