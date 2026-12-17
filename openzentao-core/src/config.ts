import { createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { issue } from "./demo.js";
import { clock } from "./core/clock.js";
import { readJson, secret, userSchema } from "./core/trust.js";
import { objects } from "./core/catalog.js";
import { labUrl, productionUrl } from "./api/native.js";
import { demoSettings } from "./wecom/settings.js";

export const configSchema=z.strictObject({
  mode:z.enum(["synthetic","zentao-22.6","production"]),
  access:z.strictObject({
    origin:z.string().refine(value=>{try{return productionUrl(value)===value;}catch{return false;}}),
    accounts:z.union([z.literal("native-employees"),z.array(userSchema.shape.account)]),
    revoked:z.array(userSchema.shape.account),
    reads:z.array(z.enum(objects)).min(1),
    productIds:z.array(z.int().positive()).optional(),
    ttlSeconds:z.int().min(60).max(28800),
    readOnly:z.literal(true)
  }).optional(), nativeUrl:z.string().optional(),
  selfNotice:z.enum(["observe","send"]).optional(),
  port:z.int().min(0).max(65535),users:z.array(userSchema),channel:z.enum(["disabled","simulated","wecom"]),
}).superRefine((c,ctx)=>{
  if(c.mode==="production"){
    try{productionUrl(c.nativeUrl??"");}catch{ctx.addIssue({code:"custom",message:"正式实例地址无效"});}
    if(!c.access || c.users.length || !c.port || (c.selfNotice
      ? c.channel!=="wecom" || c.access.accounts==="native-employees" || c.access.accounts.length!==1 ||
        c.access.productIds?.length!==1 || !["task","bug","product"].every(k=>c.access!.reads.some(r=>r===k))
      : c.channel!=="disabled"))
      ctx.addIssue({code:"custom",message:"正式环境仅允许本人登录，独立通知须限制为单人和单产品"});
    return;
  }
  if(c.access || c.selfNotice || !c.users.length)ctx.addIssue({code:"custom",message:"非正式模式需要独立配置"});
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
