import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import type { Config } from "../config.js";
import { changed } from "../core/trust.js";
import { createAppDriver } from "./driver.js";
import { fixedWorkbenchUrl, parseAllowlist, simulatedApp } from "./app-transport.js";
import type { Settings } from "./settings.js";
import { privateCredential, productionNotice } from "./production.js";
import { isTeamNoticeConfig, teamNotice } from "./team.js";
import type { Transport } from "./transport.js";

function mappings(s:Settings){
  return s.recipients.map(r=>({account:r.account,recipient:r.externalId}));
}
function validReceiver(config:Config,recipient:Settings["recipients"][number]){
  const matches=config.users.filter(u=>u.account===recipient.account);
  if(recipient.feedback?.minimalOnly)return !matches.length;
  const user=matches.find(u=>u.purpose==="recipient");
  return !!user && !matches.some(u=>u!==user && u.nativeToken===user.nativeToken);
}
export function validateApplication(config:Config,settings:Settings,strict=true){
  if(settings.channel==="disabled")return;
  if(config.channel!==settings.channel)throw Error("渠道选择不一致");
  parseAllowlist(mappings(settings));
  if(settings.channel!=="wecom")return;
  if(config.mode==="production"){
    if(isTeamNoticeConfig(config)) teamNotice(config,Date.now).validate(config,settings);
    else productionNotice(config,Date.now).validate(config,settings);
    return;
  }
  if(settings.limits.quota.max==="unlimited")throw Error("演示以外必须明确限额");
  if(config.mode!=="zentao-22.6" || !settings.app)throw Error("真实渠道须配置原生模式与应用");
  fixedWorkbenchUrl(settings.app.workbenchUrl);
  const collector=config.users.find(u=>u.account===settings.collector && u.purpose==="collector");
  if(!collector || !collector.grants.length ||
    config.users.some(u=>u!==collector && (u.nativeToken===collector.nativeToken || u.account===collector.account)))
    throw Error("必须单独配置只读采集身份");
  if(strict && settings.recipients.some(r=>!validReceiver(config,r)))
    throw Error("必须独立签发接收授权，最小接收身份不能复用原生账号");
}

export function liveSettings(config:Config,settings:Settings):Settings {
  validateApplication(config,settings,false);
  if(settings.channel!=="wecom" || config.mode==="production")return settings;
  // Retain aliases for ambiguity checks. A missing or reused grant invalidates only its owner.
  return {...settings,recipients:settings.recipients.map(r=>validReceiver(config,r)?r:{...r,events:[]})};
}

// Service-managed secret file, outside the state backup. No secret in CLI args or JSON.
export function readAppSecret(dir:string,path:string|undefined,applicationEnv=false){
  if(!path || !isAbsolute(path))throw Error("需要专用凭据文件");
  const stat=lstatSync(path), rel=relative(realpathSync(dir),realpathSync(path));
  if(!privateCredential(path,stat) || (!isAbsolute(rel) && !rel.startsWith(".."+sep)) || stat.size>514)throw Error("凭据文件权限或位置不合规");
  const raw=readFileSync(path,"utf8").trimEnd();
  const value=applicationEnv?/^BZT_WECOM_APP_SECRET=([a-zA-Z0-9_.-]+)$/.exec(raw)?.[1]??"":raw;
  if(!/^[\x21-\x7e]{1,512}$/.test(value))throw Error("凭据无效");
  return value;
}

export function configuredTransport(config:Config,read:()=>Settings,now:()=>number,secret:()=>string,request?:typeof fetch):Transport{
  if(config.channel==="simulated")return simulatedApp(read,now);
  if(config.channel!=="wecom")throw Error("未启用渠道");
  const first=read();
  validateApplication(config,first,false);
  if(!first.app || first.channel!=="wecom")throw Error("需要应用配置");
  const binding=JSON.stringify(first.app);
  return createAppDriver({...first.app,now,secret,request,
    releaseChecks:()=>config.teamNotice==="send" && !!read().approvedReleases?.length,
    allowlist:()=>{
    const next=read();
    if(next.channel!=="wecom" || JSON.stringify(next.app)!==binding)changed();
    return mappings(next);
  }});
}
