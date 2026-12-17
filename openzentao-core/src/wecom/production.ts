import { lstatSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { loadConfig, type Config } from "../config.js";
import { changed, hash, userSchema, type User } from "../core/trust.js";
import { resolvePolicy } from "./schedule.js";
import type { EventKind, Settings } from "./settings.js";

const positive=z.int().positive();
const session=z.string().regex(/^[a-zA-Z0-9,-]{16,128}$/);
const ticketSchema=z.strictObject({
  account:userSchema.shape.account,productId:positive,externalId:z.string().min(1),
  corpId:z.string().min(1),agentId:positive,origin:z.string(),nativeUrl:z.string(),
  productName:z.string().min(1),grantUpdatedAt:positive,expiresAt:positive,
  collector:session,recipient:session,maximum:z.union([positive,z.literal("unlimited")]),lifetimeMax:positive.optional(),
  // A separately approved demo subject never inherits the receiver's native permissions.
  demo:z.strictObject({owner:userSchema.shape.account,originalProduct:positive,projectId:positive,executionId:positive,
    prefix:z.string().regex(/^【OpenZenTao演示-[a-zA-Z0-9-]{4,32}】$/u)}).optional()
});
type Ticket=z.infer<typeof ticketSchema>;
const events:EventKind[]=["task_digest","task_today","task_assigned","task_overdue","task_rescheduled","bug_accepted"];
const single=(values:unknown,value:unknown)=>Array.isArray(values) && values.length===1 && values[0]===value;

// The only bridge to the incumbent pilot is a read-only view of its live grant and
// delivery fence. Losing that view must stop the channel, even during token acquisition.
function checkLegacy(path:string,t:Ticket,send:boolean){
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec("BEGIN");
    const grant=db.prepare(`SELECT * FROM notification_recipient_grants
      WHERE instance_id='primary' AND zentao_account=?`).get(t.demo?.owner??t.account);
    if(!grant || grant.principal_type!=="zentao" || grant.mapping_status!=="approved" || grant.match_state!=="matched" ||
       grant.revoked_at!==null || grant.updated_at!==t.grantUpdatedAt || grant.wecom_user_id!==t.externalId ||
       grant.task_notify_authorized!==1 || grant.bug_notify_authorized!==1 || grant.bug_minimal_disclosure_approved!==1 ||
       !single(JSON.parse(String(grant.allowed_products_json)),t.demo?.originalProduct??t.productId))changed();
    if(send){
      const row=db.prepare("SELECT payload FROM notification_pilot_scopes WHERE instance_id='primary'").get();
      const policy=JSON.parse(String(row?.payload));
      if(policy.enabled!==true || policy.maxSendCount!==0 || !Array.isArray(policy.accounts) || policy.accounts.length ||
         !Array.isArray(policy.products) || policy.products.length ||
         db.prepare("SELECT 1 FROM notification_outbox WHERE instance_id='primary' LIMIT 1").get())changed();
    }
  }finally{db.close();}
}

// systemd may grant the service user an ACL on a root-owned read-only
// credential. Never accept group-readable files outside its per-unit mount.
export function privateCredential(path:string,stat:Stats){
  if(!stat.isFile() || stat.nlink!==1)return false;
  if(process.platform==="win32" || !(stat.mode&0o077))return true;
  const dir=dirname(path);
  if(process.platform!=="linux" || dir!==process.env.CREDENTIALS_DIRECTORY ||
     !/^\/run\/credentials\/[^/]+\.service$/.test(dir) || realpathSync(dir)!==dir ||
     stat.uid!==0 || stat.gid!==0 || (stat.mode&0o7777)!==0o440)return false;
  const parent=lstatSync(dir);
  return parent.isDirectory() && parent.uid===0 && parent.gid===0 && !(parent.mode&0o027);
}

// The employee-facing ZenTao site may differ from the private projection gateway.
// Only link to an operator-pinned origin. No session, ref, or object text enters a URL.
export function nativeWebOrigin(value:string|undefined){
  if(!value)changed();
  const url=new URL(value);
  const intranet=/^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(url.hostname);
  if(value!==url.origin || !/^[a-zA-Z0-9.-]+$/.test(url.hostname) ||
     (url.protocol!=="https:" && !(url.protocol==="http:" && intranet)))changed();
  return url.origin;
}

export function productionNotice(initial:Config,now:()=>number){
  const dir=process.env.CREDENTIALS_DIRECTORY,legacy=process.env.OZT_GRANT_DB,service=process.env.OZT_POLICY_DIR;
  if(!initial.selfNotice || !dir || !legacy || !service || ![dir,legacy,service].every(isAbsolute))changed();
  const file=join(dir,"notice.json"),stat=lstatSync(file);
  if(!privateCredential(file,stat) || stat.size>4096)changed();
  const t=ticketSchema.parse(JSON.parse(readFileSync(file,"utf8")));
  if(t.collector===t.recipient || t.expiresAt<=now() ||
     (t.maximum==="unlimited" && (!t.demo || t.lifetimeMax!==undefined)) ||
     (t.demo && (t.demo.owner===t.account || t.demo.originalProduct===t.productId)))changed();
  const {account,productId,expiresAt}=t;
  const users:User[]=(["collector","recipient"] as const).map(purpose=>({
    purpose,account,expiresAt,epoch:1,tokenHash:hash(purpose+":"+t[purpose]),publicKey:"",
    nativeToken:t[purpose],grants:[{productId,actions:[],reads:["product","task","bug","member"]}]
  }));
  function assertScope(c:Config){
    const central=loadConfig(service!);
    function permitted(cfg:Config,name:string,product:number){
      const a=cfg.access;
      if(!a || a.revoked.includes(name))return false;
      if(!a.members)return a.accounts==="native-employees" || a.accounts.includes(name);
      return a.members.some(m=>m.account===name && m.grants.some(g=>g.productId===product &&
        !g.executionIds && !g.mineOnly && users[0]!.grants[0]!.reads.every(k=>g.reads.includes(k))));
    }
    if(t.demo && !permitted(central,t.demo.owner,t.demo.originalProduct))changed();
    for(const cfg of [central,c]){
      const a=cfg.access;
      if(cfg.mode!=="production" || cfg.nativeUrl!==t.nativeUrl || a?.origin!==t.origin ||
        !permitted(cfg,account,productId) ||
        (a.productIds && !a.productIds.includes(productId)) ||
        users[0]!.grants[0]!.reads.some(k=>!a.reads.includes(k)))changed();
    }
    if(t.expiresAt<=now() || c.selfNotice!==initial.selfNotice || c.channel!=="wecom" ||
      !single(c.access?.accounts,account) || !single(c.access?.productIds,productId))changed();
    checkLegacy(legacy!,t,c.selfNotice==="send");
  }
  function validate(c:Config,s:Settings){
    assertScope(c);
    const r=s.recipients[0],product=s.feedbackProducts?.[0],q=s.limits.quota;
    const p=resolvePolicy(s.schedule,undefined,account);
    if(!r || s.recipients.length!==1 || r.account!==account || r.externalId!==t.externalId ||
      !single(r.productIds,productId) || s.channel!=="wecom" || s.collector!==account ||
      s.app?.corpId!==t.corpId || s.app.agentId!==t.agentId || s.app.workbenchUrl!==t.origin+"/notify/" ||
      r.manages || r.feedback?.minimalOnly || r.feedback?.validUntil!==t.expiresAt ||
      !single(r.feedback.verifiedAliases,account) || r.events.some(e=>!events.includes(e)) ||
      s.feedbackProducts?.length!==1 || product?.productId!==productId || product.name!==t.productName ||
      product.issues || s.taskModules || s.schedule?.overrides?.length ||
      !p || p.digestAt!=="09:00" || !p.workdaysOnly || p.soonWorkdays!==3 || p.includeParents ||
      p.repeatOverdue || p.alertSoon || r.quiet?.from!=="20:00" || r.quiet.to!=="08:30" ||
      q.windowMs!==86400000 || (t.maximum!=="unlimited" && (q.max==="unlimited" || q.max>t.maximum)) || (t.lifetimeMax && (!q.lifetimeMax || q.lifetimeMax>t.lifetimeMax)) ||
      s.limits.messageTtlMs>86400000 || s.limits.linkTtlMs>86400000)changed();
    if(c.selfNotice==="observe")q.max=0;
    return s;
  }
  return {validate,demo:t.demo,nativeOrigin:nativeWebOrigin(process.env.OZT_NATIVE_WEB_ORIGIN),users:(c:Config)=>{assertScope(c);return users;}};
}
