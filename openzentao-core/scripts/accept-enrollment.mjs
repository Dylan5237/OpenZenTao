// Fixed to the third synthetic account in the validated 22.6 lab.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startLab } from "./lab-service.mjs";
import { createHttpClient } from "../dist/adapters/client.js";

const instance=await startLab();
const {dir,url,lab,stop}=instance;
const file=name=>join(dir,name);
const read=name=>JSON.parse(readFileSync(file(name),"utf8"));
const account="outsider";
const req=file("admin-input.json");
const results=[];
function cli(ok,...args) {
  const r=spawnSync(process.execPath,["dist/main.js",...args,"--state",dir],{windowsHide:true,encoding:"utf8"});
  const log=r.stdout+r.stderr;
  assert.equal(log.includes(lab.accounts.outsider.token),false);
  assert.equal(log.includes("PRIVATE KEY"),false);
  assert.equal(r.status,ok?0:1,"unexpected local configuration result for "+args[0]);
}
try {
  cli(true,"keygen","--account",account,"--out",file("personal-key"));
  const {publicKey}=read("personal-key/public.json");
  const base={account,purpose:"personal",publicKey,expiresAt:Date.now()+3600000,
    nativeToken:lab.accounts.outsider.token,grants:[{productId:lab.ids.productId,reads:["product","story"],actions:[]}]};
  const issue=(ok,data,out)=>{
    writeFileSync(req,JSON.stringify(data),{mode:0o600});
    try {cli(ok,"enroll","--input",req,"--out",file(out));}
    finally {unlinkSync(req);}
    assert.equal(existsSync(file(out)),ok);
  };
  issue(false,{...base,account:"unverified"},"rejected-identity.json");
  issue(false,{...base,grants:[{...base.grants[0],productId:lab.ids.privateProductId}]},"rejected-scope.json");
  results.push("native identity mismatch and inaccessible product rejected");
  issue(true,base,"first.json");
  const issued=read("first.json");
  assert.deepEqual(Object.keys(issued).sort(),["account","token"]);
  assert.ok(!JSON.stringify(read("server.json")).includes(issued.token));
  assert.ok(!JSON.stringify(read("server.json")).includes("PRIVATE KEY"));
  const client=name=>createHttpClient({url,token:read(name).token});
  const first=client("first.json");
  const input={productId:lab.ids.productId,limit:1};
  const query=await first.invoke("query_stories",input);
  assert.ok(query.body.ok && query.body.data.items.length===1);
  assert.equal((await first.invoke("whoami",{})).body.data.account,account);
  assert.equal((await first.invoke("query_tasks",{})).body.ok,false);
  assert.equal((await first.invoke("preview_operation",{idempotencyKey:"read-only-guard",changes:[
    {kind:"story.assign",storyId:lab.ids.storyId,assignedTo:"bob"}]})).body.ok,false);
  results.push("read-only grant allowed stories, refused tasks and writes");
  issue(true,base,"rotated.json");
  const second=client("rotated.json");
  assert.equal((await first.invoke("whoami",{})).body.error.code,"UNAUTHORIZED");
  assert.equal((await second.invoke("query_stories",{...input,page:2,pageStamp:query.body.data.pageStamp})).body.error.code,"RESULT_CHANGED");
  assert.equal((await second.invoke("whoami",{})).body.data.account,account);
  results.push("rotation invalidated the first token and page continuation");
  cli(true,"revoke","--account",account,"--purpose","personal");
  assert.equal((await second.invoke("whoami",{})).body.error.code,"UNAUTHORIZED");
  assert.equal((await instance.invoke("whoami")).ok,true);
  results.push("live revocation isolated to the selected personal identity");
  writeFileSync(file("enrollment.json"),JSON.stringify({runtime:"ZenTao OSS 22.6",source:"isolated",results},null,2)+"\n");
  console.log("Verified",results.length,"identity scenarios in",dir);
} finally {await stop();}
