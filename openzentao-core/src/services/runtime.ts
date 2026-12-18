import {expired} from "../core/errors.js";
import { BztError } from "../core/errors.js";
import { NoticeAccess } from "./notice-access.js";
import { openSelfServiceWecom } from "../wecom/self-service.js";
import { selfServiceSettingsSchema } from "../wecom/settings.js";
import { digest, hash } from "../core/trust.js";
import { join } from "node:path";
import { ZenTao } from "../api/native.js";
import { Synthetic } from "../api/synthetic.js";
import { loadConfig } from "../config.js";
import { clock } from "../core/clock.js";
import { Store } from "../core/store.js";
import { Authority, changed, readJson } from "../core/trust.js";
import { Wecom, settingsSchema, teamNotice } from "../wecom/index.js";
import { configuredTransport, liveSettings, readAppSecret } from "../wecom/configuration.js";
import { productionNotice } from "../wecom/production.js";
import { PersonalKeys } from "./personal-keys.js";
import { Sessions } from "./sessions.js";
import { Application } from "./application.js";

export function openService(dir:string) {
  const conf=loadConfig(dir);
  const store=new Store(join(dir,"core.sqlite"));
  try {
    const pilot=conf.selfNotice?productionNotice(conf,clock):undefined;
    const team=()=>teamNotice(conf,clock);
    const teamUsers=()=>{
      if(!conf.teamNotice)return [];
      try{
        const c=current();
        if(c.teamNotice!==conf.teamNotice)return [];
        return team().users(c);
      }catch{return [];} // A broken delivery credential must not take personal queries offline.
    };
    const gateway=conf.mode==="synthetic"?new Synthetic(store,conf.users):
      new ZenTao(conf.nativeUrl!,clock,conf.mode,pilot?conf.access!.productIds![0]:undefined,pilot?.demo,
        {productionWrites:()=>current().access?.readOnly===false});
    const current=()=>{
      const c=loadConfig(dir);
      if(c.mode!==conf.mode || c.nativeUrl!==conf.nativeUrl || c.access?.origin!==conf.access?.origin)changed();
      return c;
    };
    const sessions=gateway instanceof ZenTao && conf.mode==="production"
      ?new Sessions(()=>{
        const c=current();
        pilot?.users(c);
        return c.access!;
      },gateway,clock,new PersonalKeys(store)):undefined;
    const auth=new Authority(sessions?()=>({
      users:[...sessions.access().users,...(pilot?.users(current())??[]),...teamUsers()]
    }):current,gateway,clock);
    let application:string|undefined;
    const readSettings=()=>{
      const settings=settingsSchema.parse(readJson(join(dir,"wecom.json")));
      const live=current();
      if(live.teamNotice!==conf.teamNotice)changed();
      if(live.channel!==conf.channel || settings.channel!==conf.channel)settings.channel="disabled";
      if(settings.channel==="wecom"){
        const next=JSON.stringify(settings.app);
        if(application && application!==next)changed();
        application=next;
        if(conf.teamNotice)return team().validate(live,settings);
        return pilot?pilot.validate(live,settings):liveSettings(live,settings);
      }
      return settings;
    };
    const secret=()=>conf.teamNotice==="observe"?changed():pilot
      ?readAppSecret(dir,join(process.env.CREDENTIALS_DIRECTORY!,"wecom.env"),true)
      :readAppSecret(dir,process.env.OZT_WECOM_SECRET_FILE);
    let channel:Wecom|undefined;
    if(conf.personalNotice && sessions && gateway instanceof ZenTao){
      const creds=process.env.CREDENTIALS_DIRECTORY;
      if(!creds)throw Error("员工通知凭据目录缺失");
      const key=()=>Buffer.from(readAppSecret(dir,join(creds,"notice.key")),"hex");
      if(key().length!==32)throw Error("通知授权加密密钥无效");
      const projection=new NoticeAccess(store,gateway,key,()=>sessions.access().users.map(u=>u.nativeToken));
      const check=()=>{const c=current();if(!c.personalNotice)changed();return c;};
      const {service,channel:personal}=openSelfServiceWecom({
        store,config:check,settings:()=>selfServiceSettingsSchema.parse(readJson(join(dir,"wecom.json"))),
        projection,personalAuthority:auth,now:clock,nativeOrigin:process.env.OZT_NATIVE_WEB_ORIGIN!,
        callbackUrl:conf.access!.origin+"/",secret:()=>readAppSecret(dir,join(creds,"wecom.env"),true),
        assertCurrent:user=>{
          check();
          if(!sessions.access().users.some(u=>digest(u)===digest(user)))changed();
        }
      });
      personal.recoverInterrupted();
      const app=new Application(store,auth,personal,sessions);
      // Keep a distinct, uncommitted notification grant only for this live onboarding session.
      const setup=new WeakMap<object,{until:number;save:()=>void}>();
      sessions.prepareNotice=async(user,password)=>{
        const grant=await projection.prepare(user.account,{password,productIds:[],events:[]},
          ()=>[user.nativeToken,...sessions.access().users.map(u=>u.nativeToken)]);
        setup.set(user,{until:clock()+15*60_000,save:grant.save});
      };
      const pending=new Map<string,symbol>();
      app.personalNotice=async(name,raw,token)=>{
        const p=auth.bind(token).principal;
        const user=sessions.access().users.find(u=>u.tokenHash===hash(token));
        if(!user)changed();
        check();
        if(name==="notice_session"){
          if(!raw || typeof raw!=="object" || Array.isArray(raw) || Object.keys(raw).length)
            throw new BztError("INVALID_INPUT","此操作不接受参数",400);
          return {canStop:true};
        }
        if(name==="notice_stop"){
          pending.delete(p.account);
          return store.transaction(()=>{
            const result=service.stop(user,undefined,raw);
            for(const u of sessions.access().users)if(u.account===p.account)setup.delete(u);
            projection.stop(p.account);
            return result;
          });
        }
        const subscription=name==="notice_subscribe"?Symbol():undefined;
        if(subscription)pending.set(p.account,subscription);
        try{
          const guided=subscription && raw && typeof raw==="object" && !("password" in raw);
          const grant=guided?setup.get(user):undefined;
          if(guided && (!grant || grant.until<=clock()))throw new BztError("INVALID_INPUT","请重新登录后开通通知",400);
          const access=grant?{scope:raw,save:()=>{
            if(setup.get(user)!==grant || grant.until<=clock())expired();
            grant.save();
          }}:subscription?await projection.prepare(p.account,raw,()=>[p.nativeToken,...sessions.access().users.map(u=>u.nativeToken)]):undefined;
          const ctx=await auth.load(p);
          await auth.recheck(ctx,true);
          check();
          if(access){
            if(pending.get(p.account)!==subscription)changed();
            const {result,welcome}=store.transaction(()=>{
              const first=grant && !service.status(user,ctx.snapshot,{}).subscribed;
              const result=service.subscribe(user,ctx.snapshot,access.scope);
              access.save();
              return {result,welcome:first?service.claimWelcome(user):undefined};
            });
            if(!welcome)return result;
            return {...result,welcome:await welcome().catch(()=>"unknown")};
          }
          switch(name){
            case "notice_begin":return service.beginBinding(user,ctx.snapshot,raw);
            case "notice_complete":return service.completeBinding(user,ctx.snapshot,raw);
            default:return service.status(user,ctx.snapshot,raw);
          }
        }catch(error){
          // A native failure does not end a valid Core session or its local stop capability.
          if(error instanceof BztError && ["UNAUTHORIZED","AUTH_CHANGED"].includes(error.code)){
            auth.assertCurrent(p);
            throw new BztError("UPSTREAM_UNAVAILABLE","禅道身份暂不可用，仍可停止通知",503);
          }
          throw error;
        }finally{
          if(subscription && pending.get(p.account)===subscription)pending.delete(p.account);
        }
      };
      return {conf,gateway,app,auth,store,channel:personal,sessions};
    }
    if(conf.channel!=="disabled"){
      try{
        const transport=configuredTransport(conf,readSettings,clock,secret);
        if(conf.channel==="wecom" && conf.selfNotice!=="observe" && conf.teamNotice!=="observe")secret();
        channel=new Wecom(store,auth,readSettings,transport,conf.teamNotice?team().nativeOrigin:pilot?.nativeOrigin,{team:!!conf.teamNotice});
      }catch(error){
        if(conf.channel!=="wecom" || pilot)throw error;
        // Keep normal business available. A configuration error never selects simulation or sends.
        channel=new Wecom(store,auth,()=>{throw Error("渠道配置无效");},{name:"blocked",send:async()=>({status:"failed",retryable:false})});
      }
    }
    channel?.recoverInterrupted();
    const app=new Application(store,auth,channel,sessions);
    return {conf,gateway,app,auth,store,channel,sessions};
  }catch(error){store.close();throw error;}
}
