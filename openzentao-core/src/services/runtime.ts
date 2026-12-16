import { join } from "node:path";
import { ZenTao } from "../api/native.js";
import { Synthetic } from "../api/synthetic.js";
import { loadConfig } from "../config.js";
import { clock } from "../core/clock.js";
import { Store } from "../core/store.js";
import { Authority, changed, readJson } from "../core/trust.js";
import { Wecom, settingsSchema } from "../wecom/index.js";
import { simulatedApp } from "../wecom/app-transport.js";
import { Application } from "./application.js";

export function openService(dir:string) {
  const conf=loadConfig(dir);
  const store=new Store(join(dir,"core.sqlite"));
  try {
    const gateway=conf.mode==="synthetic"?new Synthetic(store,conf.users):new ZenTao(conf.nativeUrl!);
    const current=()=>{
      const c=loadConfig(dir);
      if(c.mode!==conf.mode || c.nativeUrl!==conf.nativeUrl)changed();
      return c;
    };
    const auth=new Authority(current,gateway,clock);
    const readSettings=()=>{
      const settings=settingsSchema.parse(readJson(join(dir,"wecom.json")));
      if(current().channel!=="simulated")settings.channel="disabled";
      return settings;
    };
    const channel=conf.channel==="simulated"?new Wecom(store,auth,readSettings,simulatedApp(readSettings,clock)):undefined;
    channel?.recoverInterrupted();
    const app=new Application(store,auth,channel);
    return {conf,gateway,app,auth,store,channel};
  }catch(error){store.close();throw error;}
}
