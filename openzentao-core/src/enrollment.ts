import { randomUUID } from "node:crypto";
import { closeSync, openSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ZenTao } from "./api/native.js";
import { member, configSchema, loadConfig, savePrivate, type Config } from "./config.js";
import { clock } from "./core/clock.js";
import { Authority, digest, hash, keys, readJson, secret, userSchema, type User } from "./core/trust.js";

// The OS account with write access to server.json is the operator. These
// commands are deliberately absent from the public catalog and HTTP server.
const purpose=z.enum(["personal","recipient","collector"]);
const account=userSchema.shape.account;
const enrollment=z.strictObject({
  account,purpose,nativeToken:z.string().regex(/^[a-zA-Z0-9,-]{16,128}$/),
  expiresAt:userSchema.shape.expiresAt,grants:userSchema.shape.grants.min(1),
  publicKey:userSchema.shape.publicKey.optional(),
});

export {issueKey} from "./core/signature.js";

function commit(dir:string,before:Config,next:Config,issue?:()=>void) {
  const lock=join(dir,".policy.lock");
  const fd=openSync(lock,"wx",0o600);
  const tmp=join(dir,".policy-"+randomUUID());
  try {
    if(digest(loadConfig(dir))!==digest(before))throw Error("授权已变更");
    issue?.();
    savePrivate(tmp,next);
    try {renameSync(tmp,join(dir,"server.json"));}
    catch(error){unlinkSync(tmp);throw error;}
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

function replace(current:Config,user:User):Config {
  return configSchema.parse({...current,users:[...current.users.filter(u=>
    u.account!==user.account || u.purpose!==user.purpose),user]});
}

export async function enroll(dir:string,input:string,out?:string) {
  const c=loadConfig(dir);
  if(c.mode!=="zentao-22.6" || !c.nativeUrl)throw Error("只接入隔离禅道身份");
  const info=enrollment.parse(readJson(input));
  const personal=info.purpose==="personal";
  if(personal!==!!info.publicKey || personal!==!!out || info.expiresAt<=clock() ||
    info.grants.some(g=>!g.reads.length || (!personal && g.actions.length)))
    throw Error("用途、权限或有效期无效");
  const previous=c.users.find(u=>u.account===info.account && u.purpose===info.purpose);
  if(c.users.some(u=>u!==previous && u.nativeToken===info.nativeToken))
    throw Error("原生令牌须独立签发");
  const token=secret();
  const user:User={...info,tokenHash:hash(token),epoch:(previous?.epoch??0)+1,
    publicKey:info.publicKey??keys().publicKey};
  const next=replace(c,user);
  const auth=new Authority(()=>next,new ZenTao(c.nativeUrl),clock);
  const binding=personal?auth.bind(token):auth.internal(user.account,info.purpose as "recipient"|"collector");
  const ctx=await auth.load(binding.principal);
  for(const g of user.grants) {
    if(!ctx.snapshot.nativeProducts.includes(g.productId) ||
       g.executionIds?.some(id=>!ctx.snapshot.rows.some(row=>row.kind==="execution" &&
         row.productId===g.productId && row.id===id)))throw Error("原生可见范围不匹配");
  }
  await auth.recheck(ctx);
  commit(dir,c,next,out?()=>savePrivate(out,{account:user.account,token}):undefined);
}

// Re-enrollment always advances the member epoch, even if no requests observed the revocation.
export function setMember(dir:string,input:string) {
  const c=loadConfig(dir),a=c.access;
  if(!a?.members)throw Error("请先配置团队名册");
  const value=member.omit({epoch:true}).parse(readJson(input));
  const previous=a.members.find(m=>m.account===value.account);
  const members=[...a.members.filter(m=>m.account!==value.account),{...value,epoch:(previous?.epoch??1)+1}];
  commit(dir,c,configSchema.parse({...c,access:{...a,members,revoked:a.revoked.filter(n=>n!==value.account)}}));
}

export function revoke(dir:string,name:unknown,usage:unknown) {
  const owner=account.parse(name),role=purpose.parse(usage);
  const c=loadConfig(dir);
  if(role==="personal" && c.access?.members?.some(m=>m.account===owner)){
    const revoked=[...new Set([...c.access.revoked,owner])];
    commit(dir,c,configSchema.parse({...c,access:{...c.access,revoked}}));
    return;
  }
  const old=c.users.find(u=>u.account===owner && u.purpose===role);
  if(!old)throw Error("用途不存在");
  const revoked:User={account:owner,purpose:role,epoch:old.epoch+1,expiresAt:0,grants:[],
    tokenHash:hash(secret()),nativeToken:secret(),publicKey:keys().publicKey};
  commit(dir,c,replace(c,revoked));
}
