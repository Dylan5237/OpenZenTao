import { BztError, expired, unavailable } from "../core/errors.js";
import { identitySchema, snapshotSchema, type Gateway, type NativeResult, type Principal, type Snapshot } from "../core/model.js";
import { changed } from "../core/trust.js";
import type { Action, Change } from "../core/catalog.js";

import { clock, today, type Clock } from "../core/clock.js";
import { labUrl, nativeWrite, productionUrl, productionWrite } from "./write.js";
import { commentTask, productionCommentTask } from "./comment.js";
import { allowsTeamWrite, productionWritesEnabled, teamWriteActions, type ProductionOptions } from "./team-write.js";
export { labUrl, productionUrl, teamWriteActions };
export class ZenTao implements Gateway {
  // Stock 22.6 has no typed design-review task linked to an approved design revision.
  private static readonly labActions:readonly Action[]=["task.create","task.reschedule","task.assign","task.relink","story.create","story.edit","story.assign"];
  get verified():readonly Action[] {
    if(this.mode!=="production")return ZenTao.labActions;
    return productionWritesEnabled(this.options)?teamWriteActions:[];
  }
  readonly base:string;
  calls=0;
  constructor(url:string,private readonly time:Clock=clock,readonly mode:"zentao-22.6"|"production"="zentao-22.6",
    private readonly noticeProduct?:number,
    private readonly demo?:{prefix:string;projectId:number;executionId:number},
    private readonly options?:ProductionOptions) {
    if(noticeProduct!==undefined && (mode!=="production" || !Number.isSafeInteger(noticeProduct) || noticeProduct<1))
      throw Error("通知产品范围无效");
    this.base=mode==="production"?productionUrl(url):labUrl(url);
  }
  async login(account:string,password:string) {
    if(this.mode!=="production")return unavailable();
    try {
      const sender=this.options?.fetch ?? fetch;
      const response=await sender(this.base+"/api.php/v1/tokens",{
        method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},
        body:JSON.stringify({account,password}),redirect:"error",signal:AbortSignal.timeout(8000)
      });
      if(response.status===401 || response.status===403 || response.status===400)expired();
      if(!response.ok)unavailable();
      const data=await response.json() as {token?:unknown};
      if(typeof data?.token!=="string" || !/^[a-zA-Z0-9,-]{16,128}$/.test(data.token))expired();
      return data.token;
    }catch(error){if(error instanceof BztError)throw error;return unavailable();}
  }
  private async fetchPart(p:Principal,part:"check"|"snapshot"):Promise<unknown> {
    this.calls++;
    try {
      const sender=this.options?.fetch ?? fetch;
      const response=await sender(this.base+"/api.php/v2/my/oztcore?part="+part,{
        headers:{Token:p.nativeToken,Accept:"application/json",
          ...(this.noticeProduct?{"X-OZT-Notice-Product":String(this.noticeProduct)}:{})},redirect:"error",signal:AbortSignal.timeout(this.mode==="production"?10000:5800),
      });
      if(response.status===401)expired();
      if(response.status===403 || response.status===409)changed();
      if(response.ok && this.noticeProduct && response.headers.get("X-OZT-Notice-Product")!==String(this.noticeProduct))changed();
      if(!response.body || (!response.ok && response.status!==503))unavailable();
      const chunks:Buffer[]=[];
      let length=0;
      for await (const chunk of response.body) {
        length+=chunk.length;
        if(length>33554432)throw new BztError("TRUNCATED","原生结果超过投影上限",503);
        chunks.push(Buffer.from(chunk));
      }
      const data:unknown=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if(!response.ok){
        if(data && typeof data==="object" && "gaps" in data && Array.isArray(data.gaps) &&
          data.gaps.includes("read_snapshot_changed"))
          throw new BztError("RESULT_CHANGED","读取期间业务数据变化，请重新核实");
        if(data && typeof data==="object" && "gaps" in data && Array.isArray(data.gaps) &&
          data.gaps.some(g=>g==="row_budget_or_warning" || g==="response_budget"))
          throw new BztError("TRUNCATED","原生批量读取超过限制，已丢弃整批结果",503);
        unavailable();
      }
      return data;
    } catch(e) {if(e instanceof BztError)throw e;return unavailable();}
  }
  async read(p:Principal) {
    const result=snapshotSchema.safeParse(await this.fetchPart(p,"snapshot"));
    if(!result.success)throw new BztError("NATIVE_SCHEMA","原生投影与 22.6 契约不一致",502);
    if(this.noticeProduct && (result.data.nativeProducts.length!==1 || result.data.nativeProducts[0]!==this.noticeProduct ||
       result.data.rows.some(row=>row.productId!==this.noticeProduct || (row.kind==="bug" && row.verifiedFeedbackAccount!==null &&
         row.verifiedFeedbackAccount!==p.account))))changed();
    const demo=this.demo;
    if(demo){
      // Exclude all historical fixtures and unrelated work, including from the daily digest.
      result.data.rows=result.data.rows.filter(row=>{
        if(row.kind==="product")return true;
        if(row.kind!=="task" && row.kind!=="bug")return false;
        if(row.openedBy!==p.account || row.assignedTo!==p.account || !row.title.startsWith(demo.prefix))return false;
        return row.kind==="bug"?row.verifiedFeedbackAccount===p.account
          :row.projectId===demo.projectId && row.executionId===demo.executionId;
      });
    }
    // A pre-upgrade extension may omit the entire field. Only [] proves an empty history.
    for(const row of result.data.rows)if(row.kind==="task" && !row.deadlineEvents &&
      !row.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE"))row.gaps.push("TASK_DEADLINE_HISTORY_INCOMPLETE");
    return result.data;
  }
  async check(p:Principal) {
    const result=identitySchema.safeParse(await this.fetchPart(p,"check"));
    if(!result.success)unavailable();
    return result.data;
  }
  async write(p:Principal,c:Change,before:Snapshot,key:string,dispatchDay?:string):Promise<NativeResult> {
    if(!this.verified.includes(c.kind))return {status:"failed",code:"UNSUPPORTED"};
    if(this.mode==="production" && !allowsTeamWrite(p,c,before))return {status:"failed",code:"FORBIDDEN"};
    this.calls++;
    const day=dispatchDay ?? today(this.time());
    return this.mode==="production"
      ? productionWrite(this.base,p,c,before,key,day,{fetch:this.options?.fetch})
      : nativeWrite(this.base,p,c,before,key,day);
  }
  async comment(p:Principal,taskId:number,reason:string,actionId:number,assertCurrent:()=>void):Promise<NativeResult> {
    if(this.mode==="production" && !this.verified.includes("task.reschedule"))return {status:"failed",code:"UNSUPPORTED"};
    this.calls++;
    return this.mode==="production"
      ? productionCommentTask(this.base,p,taskId,reason,actionId,assertCurrent,{fetch:this.options?.fetch})
      : commentTask(this.base,p,taskId,reason,actionId,assertCurrent);
  }
}
