import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ZenTao } from "../api/native.js";
import type { Config } from "../config.js";
import type { Clock } from "../core/clock.js";
import { BztError, expired, unavailable } from "../core/errors.js";
import type { Principal, Snapshot } from "../core/model.js";
import { changed, digest, hash, secret, userSchema, type User } from "../core/trust.js";
import { failure, type Invoke } from "../core/transport.js";

const login=z.strictObject({account:userSchema.shape.account,password:z.string().min(1).max(1024)});
type Policy=NonNullable<Config["access"]>;

// A restart ends every session. No password, raw Core token or native token is persisted.
export class Sessions {
  private readonly active=new Map<string,User>();
  private revision="";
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
  constructor(private readonly current:()=>Policy, private readonly native:ZenTao, private readonly now:Clock){}
  private policy(){
    const policy=this.current();
    const revision=digest(policy);
    if(revision!==this.revision){
      this.active.clear();
      this.recent=undefined;
      this.revision=revision;
    }
    for(const [key,user] of this.active)if(user.expiresAt<=this.now()){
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
    if(policy.revoked.includes(account) || (policy.accounts!=="native-employees" && !policy.accounts.includes(account)))expired();
    const nativeToken=await this.native.login(account,password);
    const token=secret(),tokenHash=hash(token);
    const expiresAt=this.now()+policy.ttlSeconds*1000;
    const probe:Principal={nativeToken,account,expiresAt,purpose:"personal",grants:[],sessionId:tokenHash};
    const snapshot=await this.native.read(probe);
    const checked=await this.native.check(probe);
    if(snapshot.account!==account || checked.account!==account || snapshot.revision!==checked.revision || digest(this.policy())!==digest(policy) || this.now()>=expiresAt)changed();
    if(snapshot.visibility!==checked.visibility)throw new BztError("RESULT_CHANGED","登录期间数据有变化，请重新接入",409);
    const grants=snapshot.nativeProducts.filter(id=>!policy.productIds || policy.productIds.includes(id))
      .map(productId=>({productId,reads:policy.reads,actions:[]}));
    if(!grants.length)throw new BztError("NOT_VISIBLE","本人当前没有获准读取的产品",403);
    // There is no confirmation key in this read-only profile.
    this.active.set(tokenHash,{account,tokenHash,nativeToken,expiresAt,purpose:"personal",grants,epoch:1,publicKey:""});
    this.remember(digest(this.active.get(tokenHash)),snapshot);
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
        data={signedOut:true};
      }else unavailable();
      return {status:200,body:{ok:true,data,opId,untrusted:true,gaps:[],completeness:"complete"}};
    }catch(e){
      if(e instanceof BztError)return failure(e.status,e.code,e.message,opId);
      return failure(503,"UPSTREAM_UNAVAILABLE","个人接入暂不可用",opId);
    }
  };
}
