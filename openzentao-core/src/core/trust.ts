import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {actions,objects} from "./catalog.js";
import {BztError,expired,unavailable} from "./errors.js";
import {today, type Clock} from "./clock.js";
import type {Context, Gateway, Principal} from "./model.js";

export const secret = () => randomBytes(32).toString("base64url");
export const hash = (value:string) => createHash("sha256").update(value).digest("hex");
export const digest = (obj:unknown) => hash(JSON.stringify(obj));
export const keys = () => generateKeyPairSync("ed25519",{
  privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"},
});
const grant = z.strictObject({
  productId:z.int().positive(), executionIds:z.array(z.int().positive()).optional(),
  reads:z.array(z.enum(objects)), actions:z.array(z.enum(actions)), mineOnly:z.boolean().optional(),
});
export const userSchema=z.strictObject({
  account:z.string().regex(/^[a-zA-Z0-9_.@-]{1,60}$/), nativeToken:z.string().min(16).max(256),
  tokenHash:z.string().regex(/^[a-f0-9]{64}$/), expiresAt:z.int().nonnegative(),
  publicKey:z.string().min(64).max(500), grants:z.array(grant),
  purpose:z.enum(["personal","recipient","admin","collector"]),
  epoch:z.int().min(1),
});
export type User = z.infer<typeof userSchema>;
export type Access = {users:User[]};
export function readJson(path:string) {
  try {return JSON.parse(readFileSync(path,"utf8")) as unknown;} catch {return unavailable();}
}
export function changed():never {throw new BztError("AUTH_CHANGED","身份或授权范围已变化，请重新查询",403);}
export type Binding = {principal:Principal; publicKey:string};

export class Authority {
  constructor(readonly config:()=>Access, readonly gateway:Gateway, readonly time:Clock){}
  private current(tokenHash:string,purpose:Principal["purpose"]):Binding {
    const users=this.config().users;
    const matches=users.filter(u=>u.tokenHash===tokenHash && u.purpose===purpose);
    const user=matches[0];
    if(!user || matches.length!==1 || this.time()>=user.expiresAt) expired();
    const {account,nativeToken,expiresAt,grants,publicKey}=user;
    return {principal:{account,nativeToken,expiresAt,grants,purpose,sessionId:digest(user)},publicKey};
  }
  bind(token:string):Binding {
    if(!/^[a-zA-Z0-9_-]{40,128}$/.test(token)) expired();
    return this.current(hash(token),"personal");
  }
  // Only the server selects service identities. They cannot authenticate to the public API.
  internal(account:string,purpose:"recipient"|"collector"):Binding {
    const matches=this.config().users.filter(u=>u.purpose===purpose && u.account===account);
    if(matches.length!==1) expired();
    return this.current(matches[0]!.tokenHash,purpose);
  }
  assertCurrent(p:Principal):void {
    const user=this.config().users.find(u=>u.account===p.account && u.purpose===p.purpose && digest(u)===p.sessionId);
    if(!user || this.time()>=p.expiresAt) changed();
  }
  async load(p:Principal):Promise<Context> {
    this.assertCurrent(p);
    const snapshot=await this.gateway.read(p);
    this.assertCurrent(p);
    if(snapshot.account!==p.account || !snapshot.revision || !snapshot.visibility) changed();
    return {snapshot,principal:p,asOfDay:today(this.time())};
  }
  async recheck({principal:p,snapshot:s}:Context,continuation=false):Promise<void> {
    this.assertCurrent(p);
    const v=await this.gateway.check(p);
    this.assertCurrent(p);
    if(v.account!==p.account || v.revision!==s.revision) changed();
    if(v.visibility!==s.visibility) {
      if(continuation || p.purpose==="collector" || p.purpose==="recipient")
        throw new BztError("RESULT_CHANGED","采集期间对象变化，等待重新核实");
      changed();
    }
  }
}
export type Challenge={opId:string; account:string; expiresAt:number; digest:string};
function bytes(c:Challenge) {
  return Buffer.from(JSON.stringify(["openzentao-core/1/confirm",c.opId,c.account,c.expiresAt,c.digest]));
}
export function signPreview(c:Challenge,privateKey:string) {
  return sign(null,bytes(c),privateKey).toString("base64url");
}
export function checkProof(c:Challenge,proof:string,publicKey:string) {
  if(/^[A-Za-z0-9_-]{86}$/.test(proof)) {
    try {if(verify(null,bytes(c),publicKey,Buffer.from(proof,"base64url"))) return;} catch { /* deny */ }
  }
  throw new BztError("CONFIRMATION_REQUIRED","请由本人在独立确认端核对该预览并签名",403);
}
