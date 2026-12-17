import { join } from "node:path";
import { ZenTao } from "../api/native.js";
import { Synthetic } from "../api/synthetic.js";
import { loadConfig } from "../config.js";
import { clock } from "../core/clock.js";
import { Store } from "../core/store.js";
import { Authority, changed, readJson } from "../core/trust.js";
import { Wecom, settingsSchema } from "../wecom/index.js";
import { configuredTransport, liveSettings, readAppSecret } from "../wecom/configuration.js";
import { productionNotice } from "../wecom/production.js";
import { Sessions } from "./sessions.js";
import { Application } from "./application.js";

export function openService(dir:string) {
  const conf=loadConfig(dir);
  const store=new Store(join(dir,"core.sqlite"));
  try {
    const pilot=conf.selfNotice?productionNotice(conf,clock):undefined;
    const gateway=conf.mode==="synthetic"?new Synthetic(store,conf.users):
      new ZenTao(conf.nativeUrl!,clock,conf.mode,pilot?conf.access!.productIds![0]:undefined,pilot?.demo);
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
      users:[...sessions.access().users,...(pilot?.users(current())??[])]
    }):current,gateway,clock);
    let application:string|undefined;
    const readSettings=()=>{
      const settings=settingsSchema.parse(readJson(join(dir,"wecom.json")));
      const live=current();
      if(live.channel!==conf.channel || settings.channel!==conf.channel)settings.channel="disabled";
      if(settings.channel==="wecom"){
        const next=JSON.stringify(settings.app);
        if(application && application!==next)changed();
        application=next;
        return pilot?pilot.validate(live,settings):liveSettings(live,settings);
      }
      return settings;
    };
    const secret=()=>pilot
      ?readAppSecret(dir,join(process.env.CREDENTIALS_DIRECTORY!,"wecom.env"),true)
      :readAppSecret(dir,process.env.OZT_WECOM_SECRET_FILE);
    let channel:Wecom|undefined;
    if(conf.channel!=="disabled"){
      try{
        const transport=configuredTransport(conf,readSettings,clock,secret);
        if(conf.channel==="wecom" && conf.selfNotice!=="observe")secret();
        channel=new Wecom(store,auth,readSettings,transport);
      }catch(error){
        if(conf.channel!=="wecom" || pilot)throw error;
        // Keep normal business available. A configuration error never selects simulation or sends.
        channel=new Wecom(store,auth,()=>{throw Error("渠道配置无效");},{name:"blocked",send:async()=>({status:"failed",retryable:false})});
      }
    }
    channel?.recoverInterrupted();
    const app=new Application(store,auth,channel,sessions);
    const demo=pilot?.demo;
    const demoCard=demo && conf.selfNotice==="send" && channel
      ?(ref:string)=>channel.demoCard(ref,demo.prefix):undefined;
    return {conf,gateway,app,auth,store,channel,sessions,demoCard};
  }catch(error){store.close();throw error;}
}
