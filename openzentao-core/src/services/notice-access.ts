import {createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {z} from "zod";
import type {Store} from "../core/store.js";
import {BztError,expired} from "../core/errors.js";
import {ZenTao} from "../api/native.js";
import type {Principal} from "../core/model.js";
import type {SelfServiceProjection} from "../wecom/self-service.js";

// Only a fresh, explicit notification login may issue this grant. Never copy the
// employee's interactive token. No write or generic request method is exposed.
export class NoticeAccess implements SelfServiceProjection {
  constructor(private store:Store,private native:ZenTao,private key:()=>Buffer,private interactive:()=>readonly string[]){
    store.db.exec("CREATE TABLE IF NOT EXISTS notice_access(account TEXT PRIMARY KEY, sealed BLOB NOT NULL)");
  }
  private principal(account:string,nativeToken:string,purpose:"collector"|"recipient"):Principal{
    return {account,nativeToken,purpose,sessionId:"notice",grants:[],expiresAt:Number.MAX_SAFE_INTEGER};
  }
  private open(account:string,purpose:"collector"|"recipient"){
    const row=this.store.db.prepare("SELECT sealed FROM notice_access WHERE account=?").get(account);
    if(!row || !(row.sealed instanceof Uint8Array))expired();
    const bytes=Buffer.from(row.sealed);
    const d=createDecipheriv("aes-256-gcm",this.key(),bytes.subarray(0,12));
    d.setAAD(Buffer.from(JSON.stringify(["notice-access-v2",this.native.base,account])));
    d.setAuthTag(bytes.subarray(12,28));
    let token:string;
    try{token=Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString();}
    catch{expired();}
    if(this.interactive().includes(token)){
      this.stop(account);
      expired();
    }
    return this.principal(account,token,purpose);
  }
  read(account:string,purpose:"collector"|"recipient", products:readonly number[]=[]){
    const principal=this.open(account,purpose);
    if(!products.length)return this.native.read(principal);
    return this.withAssignments(principal,products);
  }
  private async withAssignments(principal:Principal,products:readonly number[]){
    const account=principal.account;
    const snapshot=await this.native.read(principal);
    if(snapshot.account!==account)expired();
    // Older multi-product projections omit assignment dates. Only enrich rows
    // already visible to this subscriber, using the native per-product view.
    const missing=snapshot.rows.filter(row=>row.kind==="task" && row.assignedTo===account &&
      row.assignmentAt===undefined && products.includes(row.productId));
    for(const product of new Set(missing.map(row=>row.productId))){
      const source=new ZenTao(this.native.base,undefined,"production",product);
      let detail;
      try { detail=await source.read(principal); }
      catch(error){
        if(error instanceof BztError && ["UPSTREAM_UNAVAILABLE","RESULT_CHANGED","TRUNCATED"].includes(error.code))continue;
        throw error;
      }
      if(detail.account!==account)expired();
      const tasks=new Map(detail.rows.filter(row=>row.kind==="task").map(row=>[row.id,row]));
      for(const row of missing){
        if(row.kind!=="task" || row.productId!==product)continue;
        const task=tasks.get(row.id);
        if(!task || task.assignedTo!==account || !task.assignmentAt || !task.assignmentId ||
           (row.assignmentId && row.assignmentId!==task.assignmentId))continue;
        row.assignmentAt=task.assignmentAt;
        row.assignmentId=task.assignmentId;
      }
    }
    return snapshot;
  }
  check(account:string,purpose:"collector"|"recipient"){return this.native.check(this.open(account,purpose));}
  stop(account:string){this.store.db.prepare("DELETE FROM notice_access WHERE account=?").run(account);}
  async prepare(account:string,input:unknown,interactive:()=>readonly string[]){
    const r=z.strictObject({password:z.string().min(1).max(1024),productIds:z.array(z.number()),events:z.array(z.string())}).safeParse(input);
    if(!r.success)throw new BztError("INVALID_INPUT","订阅需要本人重新验证",400);
    const {password,...scope}=r.data;
    const token=await this.native.login(account,password);
    if(interactive().includes(token))expired();
    const identity=await this.native.check(this.principal(account,token,"recipient"));
    if(interactive().includes(token) || identity.account!==account)expired();
    const iv=randomBytes(12),c=createCipheriv("aes-256-gcm",this.key(),iv);
    c.setAAD(Buffer.from(JSON.stringify(["notice-access-v2",this.native.base,account])));
    const bytes=Buffer.concat([c.update(token),c.final()]);
    const sealed=Buffer.concat([iv,c.getAuthTag(),bytes]);
    return {scope,save:()=>{
      if(interactive().includes(token) || this.interactive().includes(token))expired();
      this.store.db.prepare("INSERT OR REPLACE INTO notice_access VALUES(?,?)").run(account,sealed);
    }};
  }
}
