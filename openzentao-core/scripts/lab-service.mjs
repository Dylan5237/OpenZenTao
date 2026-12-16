import assert from "node:assert/strict";
// Exclusive to this repository's disposable Docker lab. Never accepts a URL or external credentials.
import { once } from "node:events";
import { mkdtempSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { getLab } from "./lab-context.mjs";
import { provision } from "../dist/config.js";
import { openService } from "../dist/services/runtime.js";
import { createHttpClient } from "../dist/adapters/client.js";
import { createHttpServer } from "../dist/adapters/http.js";
import { digest,signPreview } from "../dist/core/trust.js";

export async function startLab(simulate=false) {
  const lab=getLab();
  const dir=mkdtempSync(".local/validation-");
  provision(dir,0,".local/lab/runtime.json",simulate?"simulated":"disabled");
  const file=name=>join(dir,name+".json");
  const read=name=>JSON.parse(readFileSync(file(name),"utf8"));
  const alter=change=>{
    const config=read("server");change(config.users);
    writeFileSync(file("server"),JSON.stringify(config),{mode:0o600});
  };
  const configure=change=>{
    if(!simulate)throw Error("Configure only the isolated simulated channel");
    const settings=read("wecom");change(settings);
    assert.equal(settings.channel,"simulated");
    writeFileSync(file("wecom"),JSON.stringify(settings),{mode:0o600});
  };
  const {app,gateway,channel,store}=openService(dir);
  const server=createHttpServer(app.invoke);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port;
  const env=account=>({OZT_URL:url,OZT_TOKEN:read("clients/"+account).token});
  const clients=Object.fromEntries(["alice","bob"].map(a=>[a,createHttpClient({url,token:env(a).OZT_TOKEN,timeoutMs:60000})]));
  const invoke=async(name,input={},account="alice")=>(await clients[account].invoke(name,input)).body;
  // Uses only the isolated test pair generated above. Public clients never receive the signing key.
  const proof=(p,account="alice")=>{
    if(!p.ok || p.data?.account!==account || p.data.status!=="preview" || p.data.opId!==p.opId ||
       p.data.digest!==digest([p.data.binding,p.data.changes,p.data.targets]))throw Error("invalid isolated challenge");
    return {opId:p.opId,previewAck:true,proof:signPreview(p.data,read("approvers/"+account).privateKey)};
  };
  const stop=async()=>{
    const closed=once(server,"close");
    server.close();server.closeIdleConnections();await closed;app.close();
  };
  return {lab,dir,url,env,invoke,proof,alter,configure,stop,gateway,channel,store};
}
