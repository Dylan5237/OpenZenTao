import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ZenTao } from "../api/native.js";
import type { Config } from "../config.js";
import type { Clock } from "../core/clock.js";
import { BztError, expired, unavailable } from "../core/errors.js";
import type { Principal, Snapshot } from "../core/model.js";
import { changed, digest, hash, secret, userSchema, type User } from "../core/trust.js";
import { failure, type Invoke } from "../core/transport.js";

import {registration,type PersonalKeys} from "./personal-keys.js";
const login=z.strictObject({noticeSetup:z.literal(true).optional(),account:userSchema.shape.account,registration:registration.optional(),password:z.string().min(1).max(1024)});
type Policy=NonNullable<Config["access"]>;

function policyFor(policy:Policy,account:string){
  const {members,accounts,revoked,...common}=policy;
  const member=members?.find(m=>m.account===account);
  const enabled=!revoked.includes(account) && (members?!!member:accounts==="native-employees" || accounts.includes(account));
  return {member,enabled,revision:digest([common,enabled,member])};
}

// A restart ends every session. No password, raw Core token or native token is persisted.
export class Sessions {
  prepareNotice?: (user:User,password:string)=>Promise<void>;
  private readonly active=new Map<string,User>();
  private readonly revisions=new Map<string,string>();
  // Keep at most one recent projection. Application must check it again before delivery.
  private recent?:{session:string;until:number;snapshot:Snapshot};
  remember(session:string,snapshot:Snapshot){
    this.recent={session,until:this.now()+60_000,snapshot};
  }
  lookup(session:string){
    return this.recent?.session===session && this.recent.until>this.now()?this.recent.snapshot:undefined;
  }
  forget(session:string){
    if(this.recent?.session===session)this.recent=undefined;
  }
  constructor(private readonly current:()=>Policy, private readonly native:ZenTao, private readonly now:Clock, private readonly keys?:PersonalKeys){}
  private revision(policy:Policy,account:string){
    return digest([policyFor(policy,account).revision,this.keys?.get(policy.origin,account)?.epoch]);
  }
  private policy(){
    const policy=this.current();
    for(const [key,user] of this.active)if(user.expiresAt<=this.now() ||
      this.revisions.get(key)!==this.revision(policy,user.account)){
      this.revisions.delete(key);
      this.forget(digest(user));
      this.active.delete(key);
    }
    return policy;
  }
  access(){
    this.policy();
    return {users:[...this.active.values()]};
  }
  private async start(raw:unknown){
    const input=login.safeParse(raw);
    if(!input.success)throw new BztError("INVALID_INPUT","请填写本人禅道账号和密码",400);
    const {account,password}=input.data;
    const policy=this.policy();
    const {member,enabled}=policyFor(policy,account);
    const revision=this.revision(policy,account);
    if(!enabled)expired();
    const nativeToken=await this.native.login(account,password);
    const token=secret(),tokenHash=hash(token);
    const expiresAt=this.now()+policy.ttlSeconds*1000;
    const probe:Principal={nativeToken,account,expiresAt,purpose:"personal",grants:[],sessionId:tokenHash};
    let snapshot:Snapshot;
    for(let attempt=0;;attempt++){
      if(this.revision(this.policy(),account)!==revision || this.now()>=expiresAt)changed();
      try {
        snapshot=await this.native.read(probe);
        const checked=await this.native.check(probe);
        if(snapshot.account!==account || checked.account!==account || snapshot.revision!==checked.revision ||
          this.revision(this.policy(),account)!==revision || this.now()>=expiresAt)changed();
        if(snapshot.visibility!==checked.visibility)
          throw new BztError("RESULT_CHANGED","登录期间数据有变化，请重新接入",409);
        break;
      } catch(error) {
        // A content race can be retried with the already authenticated native session.
        if(attempt>0 || !(error instanceof BztError) || error.code!=="RESULT_CHANGED")throw error;
      }
    }
    const grants=member?member.grants.filter(g=>snapshot.nativeProducts.includes(g.productId))
      .map(g=>({...g,actions:policy.readOnly?[]:g.actions})):snapshot.nativeProducts.filter(id=>!policy.productIds || policy.productIds.includes(id))
      .map(productId=>({productId,reads:policy.reads,actions:[]}));
    if(!grants.length)throw new BztError("NOT_VISIBLE","本人当前没有获准读取的产品",403);
    const request=input.data.registration;
    if(request && (!policy.selfWrites || !this.keys))throw new BztError("FORBIDDEN","未启用自助登记",403);
    const key=request?this.keys!.update(policy.origin,account,request,this.now()):this.keys?.get(policy.origin,account);
    if(request==="revoke"){
      this.policy();
      return {account,revoked:true};
    }
    const personal=policy.selfWrites && key?.pem ? grants.map(g=>({...g,
      actions:[...new Set(policy.selfWrites!.filter(w=>w.productId===g.productId &&
        (w.accounts==="native-employees" || w.accounts.includes(account))).flatMap(w=>w.actions))]
    })):undefined;
    this.revisions.set(tokenHash,this.revision(policy,account));
    this.active.set(tokenHash,{account,tokenHash,nativeToken,expiresAt,purpose:"personal",grants:personal && !policy.readOnly?personal:grants,
      receiptGrants:personal??member?.grants.filter(g=>snapshot.nativeProducts.includes(g.productId)),epoch:member?.epoch??key?.epoch??1,publicKey:member?.publicKey??key?.pem??""});
    this.remember(digest(this.active.get(tokenHash)),snapshot);
    if(input.data.noticeSetup && this.prepareNotice){
      try { await this.prepareNotice(this.active.get(tokenHash)!,password); }
      catch(error){this.active.delete(tokenHash);this.revisions.delete(tokenHash);throw error;}
    }
    return {account,token,expiresAt};
  }
  invoke:Invoke=async(name,raw,token)=>{
    const opId=randomUUID();
    try{
      let data;
      if(name==="login")data=await this.start(raw);
      else if(name==="logout" && z.strictObject({}).safeParse(raw).success){
        this.policy();
        const user=this.active.get(hash(token));
        if(!user)expired();
        this.forget(digest(user));
        this.active.delete(user.tokenHash);
        this.revisions.delete(user.tokenHash);
        data={signedOut:true};
      }else unavailable();
      return {status:200,body:{ok:true,data,opId,untrusted:true,gaps:[],completeness:"complete"}};
    }catch(e){
      if(e instanceof BztError)return failure(e.status,e.code,e.message,opId);
      return failure(503,"UPSTREAM_UNAVAILABLE","个人接入暂不可用",opId);
    }
  };
}
