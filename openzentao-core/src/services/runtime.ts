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
      },gateway,clock):undefined;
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
