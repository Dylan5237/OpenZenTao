import { createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { issue } from "./demo.js";
import { clock } from "./core/clock.js";
import { readJson, secret, userSchema } from "./core/trust.js";
import { objects } from "./core/catalog.js";
import { labUrl, productionUrl, teamWriteActions } from "./api/native.js";
import { demoSettings } from "./wecom/settings.js";

export const member=z.strictObject({
  account:userSchema.shape.account,
  publicKey:userSchema.shape.publicKey.optional(),
  grants:userSchema.shape.grants.min(1),
  epoch:userSchema.shape.epoch.optional()
});
export const configSchema=z.strictObject({
  mode:z.enum(["synthetic","zentao-22.6","production"]),
  access:z.strictObject({
    origin:z.string().refine(value=>{try{return productionUrl(value)===value;}catch{return false;}}),
    accounts:z.union([z.literal("native-employees"),z.array(userSchema.shape.account)]),
    revoked:z.array(userSchema.shape.account),
    reads:z.array(z.enum(objects)).min(1),
    productIds:z.array(z.int().positive()).optional(),
    ttlSeconds:z.int().min(60).max(28800),
    readOnly:z.boolean(),
    selfWrites:z.array(z.strictObject({
      productId:z.int().positive(),actions:z.array(z.enum(teamWriteActions)).min(1),
      accounts:z.union([z.literal("native-employees"),z.array(userSchema.shape.account).min(1)])
    })).optional(),
    members:z.array(member).optional()
  }).optional(), nativeUrl:z.string().optional(),
  personalNotice:z.literal(true).optional(),
  teamNotice:z.enum(["observe","send"]).optional(),
  selfNotice:z.enum(["observe","send"]).optional(),
  port:z.int().min(0).max(65535),users:z.array(userSchema),channel:z.enum(["disabled","simulated","wecom"]),
}).superRefine((c,ctx)=>{
  if(c.mode==="production"){
    try{productionUrl(c.nativeUrl??"");}catch{ctx.addIssue({code:"custom",message:"正式实例地址无效"});}
    const a=c.access;
    if(a?.selfWrites && (a.members || a.accounts!=="native-employees" || c.selfNotice ||
       a.selfWrites.some(g=>a.productIds && !a.productIds.includes(g.productId))))
      ctx.addIssue({code:"custom",message:"自助写入范围与访问策略冲突"});
    if(a?.members){
      const keys=new Set<string>(), names=new Set<string>();
      if(c.selfNotice || !Array.isArray(a.accounts) || a.accounts.length)
        ctx.addIssue({code:"custom",message:"团队名册与通用账号或本人试点不可混用"});
      for(const m of a.members){
        if(names.has(m.account) || m.grants.some(g=>g.actions.length && !m.publicKey || g.actions.some(k=>!teamWriteActions.some(v=>v===k)) ||
          g.reads.some(k=>!a.reads.includes(k)) || a.productIds && !a.productIds.includes(g.productId)))
          ctx.addIssue({code:"custom",message:"成员重复、缺少确认公钥或授权超出范围"});
        names.add(m.account);
        if(m.publicKey)try{
          const key=createPublicKey(m.publicKey);
          const pem=key.export({type:"spki",format:"pem"});
          if(key.asymmetricKeyType!=="ed25519" || pem!==m.publicKey.replaceAll("\r\n","\n") || keys.has(pem))throw Error();
          keys.add(pem);
        }catch{ctx.addIssue({code:"custom",message:"本人确认公钥必须有效且独立"});}
      }
    }else if(a && !a.readOnly && !a.selfWrites?.length)ctx.addIssue({code:"custom",message:"写入需要逐人授权"});
    if(c.personalNotice && (c.selfNotice || c.teamNotice || c.channel!=="wecom" || a?.accounts!=="native-employees"))
      ctx.addIssue({code:"custom",message:"个人通知需要独立的正式员工配置"});
    if(c.teamNotice && (!a?.members || c.selfNotice || c.channel!=="wecom"))
      ctx.addIssue({code:"custom",message:"团队通知需要独立成员名册和企微渠道"});
    if(!c.access || c.users.length || !c.port || (c.selfNotice
      ? c.channel!=="wecom" || c.access.accounts==="native-employees" || c.access.accounts.length!==1 ||
        c.access.productIds?.length!==1 || !["task","bug","product"].every(k=>c.access!.reads.some(r=>r===k))
      : c.teamNotice || c.personalNotice?c.channel!=="wecom":c.channel!=="disabled"))
      ctx.addIssue({code:"custom",message:"正式环境需要个人登录和显式通知模式"});
    return;
  }
  if(c.access || c.personalNotice || c.selfNotice || c.teamNotice || !c.users.length)ctx.addIssue({code:"custom",message:"非正式模式需要独立配置"});
  const unique=(values:string[])=>values.length===new Set(values).size;
  const normalized=c.users.map(u=>u.publicKey.replaceAll("\r\n","\n").trimEnd()+"\n");
  if(!unique(c.users.map(u=>u.tokenHash)) || !unique(c.users.map(u=>[u.account,u.purpose].join("/")))
    || !unique(normalized)
    || c.users.some(u=>c.users.some(v=>v.account!==u.account && v.nativeToken===u.nativeToken))
    || c.users.some(u=>u.grants.some(g=>u.purpose!=="personal"&&g.actions.length)))
    ctx.addIssue({code:"custom",message:"身份或权限配置冲突"});
  if(c.mode==="zentao-22.6" && !c.nativeUrl || c.mode==="synthetic" && c.nativeUrl)
    ctx.addIssue({code:"custom",message:"必须明确选择独立数据源"});
  if(c.channel==="wecom" && c.mode!=="zentao-22.6")
    ctx.addIssue({code:"custom",message:"合成环境不得接入真实企微"});
  try {
    if(c.nativeUrl)labUrl(c.nativeUrl);
    for(const pem of normalized) {
      const key=createPublicKey(pem);
      if(key.asymmetricKeyType!=="ed25519" || key.export({type:"spki",format:"pem"})!==pem)
        ctx.addIssue({code:"custom",message:"需要独立的 Ed25519 确认公钥"});
    }
  }catch{ctx.addIssue({code:"custom",message:"无效的隔离地址或确认公钥"});}
});
export type Config=z.infer<typeof configSchema>;
export function loadConfig(dir:string):Config {return configSchema.parse(readJson(join(dir,"server.json")));}
export function savePrivate(path:string,value:unknown) {
  writeFileSync(path,JSON.stringify(value,null,2)+"\n",{mode:0o600,flag:"wx"});
}
const lab=z.object({
  baseUrl:z.string(),accounts:z.object({alice:z.object({token:z.string()}),bob:z.object({token:z.string()})}),
  ids:z.object({productId:z.int().positive(),privateProductId:z.int().positive()}),
});
export function provision(dir:string,port:number,runtime?:string,channel:Config["channel"]="disabled") {
  if(channel==="wecom")throw Error("初始化不会启用真实渠道");
  const native=runtime?lab.parse(readJson(runtime)):undefined;
  if(existsSync(join(dir,"server.json")))throw new Error("该目录已初始化");
  const users:Config["users"]=[];
  const personal=[];
  for(const account of ["alice","bob"] as const) {
    const products=[native?.ids.productId??1];
    if(account==="alice")products.push(native?.ids.privateProductId??2);
    const creds=issue(account,native?.accounts[account].token??secret(),products,clock()+86400000);
    users.push(creds.user);
    personal.push({account,token:creds.token,privateKey:creds.privateKey});
    if(channel==="simulated") {
      for(const purpose of ["recipient","collector"] as const) {
        if(purpose==="collector" && account!=="alice")continue;
        const service=issue(account,creds.user.nativeToken,products,creds.user.expiresAt).user;
        users.push({...service,purpose,grants:service.grants.map(g=>({...g,actions:[]}))});
      }
    }
  }
  const config=configSchema.parse({mode:native?"zentao-22.6":"synthetic",nativeUrl:native?.baseUrl,port,users,channel});
  mkdirSync(dir,{recursive:true,mode:0o700});
  for(const target of ["clients","approvers"])mkdirSync(join(dir,target),{recursive:true,mode:0o700});
  for(const {account,token,privateKey} of personal) {
    savePrivate(join(dir,"clients",account+".json"),{account,token});
    savePrivate(join(dir,"approvers",account+".json"),{account,privateKey});
  }
  if(channel==="simulated")savePrivate(join(dir,"wecom.json"),demoSettings());
  savePrivate(join(dir,"server.json"),config);
}
