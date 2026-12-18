import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {Store} from "../dist/core/store.js";
import {NoticeAccess} from "../dist/services/notice-access.js";

test("notification consent has its own sealed grant, fails closed across accounts and survives restart",async t=>{
 const store=new Store(":memory:");t.after(()=>store.close());
 const key=randomBytes(32);
 const native={base:"https://test.invalid",login:async()=>"test-notice-session",
   check:async p=>({account:p.account}),read:async p=>({account:p.account,purpose:p.purpose})};
 const active=[];
 const open=()=>new NoticeAccess(store,native,()=>key,()=>active);
 const access=open();
 const consent={password:"fixture",events:["task_due"],productIds:[1]};
 await assert.rejects(access.prepare("alice",consent,()=>["test-notice-session"]),{code:"UNAUTHORIZED"});
 const pending=await access.prepare("alice",consent,()=>[]);
 assert.throws(()=>access.read("alice","recipient"));
 assert.equal("password" in pending.scope,false);
 active.push("test-notice-session");
 assert.throws(pending.save,{code:"UNAUTHORIZED"});
 assert.equal(store.db.prepare("SELECT count(*) n FROM notice_access").get().n,0);
 active.pop();
 pending.save();
 const row=store.db.prepare("SELECT sealed FROM notice_access").get();
 assert(!Buffer.from(row.sealed).includes("test-notice-session"));
 assert.deepEqual(await open().read("alice","recipient"),{account:"alice",purpose:"recipient"});
 store.db.prepare("INSERT INTO notice_access VALUES('bob',?)").run(row.sealed);
 assert.throws(()=>access.read("bob","recipient"));
 active.push("test-notice-session");
 assert.throws(()=>open().read("alice","recipient"),{code:"UNAUTHORIZED"});
 active.pop();
 assert.throws(()=>open().read("alice","recipient"));
});
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openService} from "../dist/services/runtime.js";
import {demoSettings} from "../dist/wecom/settings.js";

test("employee production routes bind, opt in, survive logout and restart, then stop",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"ozt-self-"));
 const creds=mkdtempSync(join(tmpdir(),"ozt-creds-"));
 const env={CREDENTIALS_DIRECTORY:creds,OZT_NATIVE_WEB_ORIGIN:"https://web.example.org"};
 for(const [k,v] of Object.entries(env)){
   const prev=process.env[k];process.env[k]=v;
   t.after(()=>{if(prev===undefined)delete process.env[k];else process.env[k]=prev});
 }
 const previous=global.fetch;
 let service;
 t.after(()=>{global.fetch=previous;service?.app.close();for(const path of [dir,creds])rmSync(path,{recursive:true,force:true})});
 const write=(path,v)=>writeFileSync(path,typeof v==="string"?v:JSON.stringify(v),{mode:0o600});
 write(join(creds,"notice.key"),randomBytes(32).toString("hex"));
 write(join(creds,"wecom.env"),"BZT_WECOM_APP_SECRET=mockedappsecret");
 write(join(dir,"server.json"),{mode:"production",port:7819,nativeUrl:"https://native.example.org",users:[],
   access:{origin:"https://core.example.org",ttlSeconds:600,accounts:"native-employees",revoked:[],reads:["task","product"],readOnly:true},
   channel:"wecom",personalNotice:true});
 write(join(dir,"wecom.json"),{version:1,channel:"wecom",app:{corpId:"testcorp",agentId:100001,workbenchUrl:"https://core.example.org/"},
   recipients:[{account:"alice",externalId:"employee",productIds:[1],events:["task_assigned","task_due","task_overdue","task_today","task_digest","task_rescheduled"]}],schedule:{defaults:{quiet:null,alertSoon:true}},limits:demoSettings().limits});
 let posts=0;
 global.fetch=async (url,init)=>{
   if(new URL(url).pathname==="/cgi-bin/message/send"){
     posts++;
     assert.equal(JSON.parse(init.body).touser,"employee");
     return Response.json({errcode:0,msgid:"welcome123"});
   }
   const path=new URL(url).pathname;
   if(path==="/cgi-bin/gettoken")return Response.json({errcode:0,access_token:"mocked-access-token",expires_in:7200});
   if(path==="/cgi-bin/auth/getuserinfo")return Response.json({errcode:0,userid:"employee"});
   throw Error("unexpected route");
 };
 const identity={account:"alice",revision:"1",visibility:"1"};
 async function start(){
   service=openService(dir);
   service.gateway.login=async()=>randomBytes(18).toString("hex");
   service.gateway.read=async()=>({...identity,nativeProducts:[1],gaps:["STORY_TYPE_RESTRICTED"],unavailable:[],rows:[]});
   service.gateway.check=async()=>identity;
   return (await service.sessions.invoke("login",{account:"alice",password:"fixture",noticeSetup:true},"")).body.data.token;
 }
 let token=await start();
 const call=async (name,input={})=>{
   const reply=await service.app.invoke("notice_"+name,input,token);
   assert.equal(reply.status,200,JSON.stringify(reply.body.error));return reply.body.data;
 };
 assert.equal((await call("status")).bound,false);
 const {authorizationUrl}=await call("begin");
 const state=new URL(authorizationUrl).searchParams.get("state");
 assert.equal((await call("complete",{state,code:"fixturecode"})).bound,true);
 const scope={events:["task_due"],productIds:[1]};
 assert.equal((await call("subscribe",scope)).welcome,"accepted");
 assert.equal((await call("subscribe",scope)).subscribed,true);
 assert.equal(posts,1);
 await service.sessions.invoke("logout",{},token);
 service.app.close();service=undefined;
 token=await start();
 assert.equal((await call("status")).subscribed,true);
 assert.equal((await call("subscribe",{events:["task_due"],productIds:[1],password:"fixture"})).subscribed,true);
 assert.equal(posts,1);
 const before=service.gateway.read;
 service.gateway.read=async()=>{const {expired}=await import("../dist/core/errors.js");expired()};
 const unavailable=await service.app.invoke("notice_status",{},token);
 assert.equal(unavailable.status,503);
 assert.equal((await call("session")).canStop,true);
 assert.equal((await service.app.invoke("notice_session",{},"invalid")).status,401);
 assert.equal(unavailable.body.error.code,"UPSTREAM_UNAVAILABLE");
 assert.equal((await call("stop")).stopped,true);
 service.gateway.read=before;
 assert.equal((await call("status")).subscribed,false);
 assert.equal(service.store.db.prepare("SELECT count(*) n FROM notice_access").get().n,0);
});

test("legacy native snapshots enrich only subscribed products and matching personal assignments", async t=>{
 const store=new Store(":memory:");t.after(()=>store.close());
 const key=randomBytes(32);
 const task={kind:"task",id:10,productId:1,title:"demo",status:"wait",assignedTo:"alice",openedBy:"alice",
   revision:"v1",allowed:[],gaps:[],executionId:101,storyId:null,parentId:null,type:"devel",estimate:1,
   deadline:"2026-12-21",assignmentId:17,deadlineEvents:[]};
 const base={account:"alice",revision:"1",visibility:"1",nativeProducts:[1],gaps:[],unavailable:[]};
 const native={base:"https://test.invalid",login:async()=>"test-notice-session",check:async()=>base,
   read:async()=>({...base,rows:[{...task},{...task,id:11,productId:2}]})};
 const access=new NoticeAccess(store,native,()=>key,()=>[]);
 (await access.prepare("alice",{password:"fixture",events:["task_due"],productIds:[1]},()=>[])).save();
 const previous=global.fetch;t.after(()=>{global.fetch=previous});
 let action=17;
 global.fetch=async(url,options)=>{
   assert.equal(options.headers["X-OZT-Notice-Product"],"1");
   return Response.json({...base,rows:[{...task,assignmentId:action,assignmentAt:1234}]},{headers:{"X-OZT-Notice-Product":"1"}});
 };
 const success=global.fetch;
 const read=()=>access.read("alice","recipient",[1]);
 assert.deepEqual((await read()).rows.map(x=>x.assignmentAt),[1234,undefined]);
 global.fetch=async()=>Response.json({}, {status:503});
 assert.equal((await read()).rows.length,2);
 for(const gap of ["row_budget_or_warning","response_budget"]){
   global.fetch=async()=>Response.json({gaps:[gap]},{status:503});
   assert.deepEqual((await read()).rows.map(x=>[x.id,x.assignmentAt]),[[10,undefined],[11,undefined]]);
 }
 global.fetch=async()=>new Response(null,{status:403});
 await assert.rejects(read(),{code:"AUTH_CHANGED"});
 task.assignmentAt=null;
 global.fetch=async()=>{throw Error("unnecessary request")};
 assert.equal((await read()).rows[0].assignmentAt,null);
 delete task.assignmentAt;
 global.fetch=success;
 action=18;
 assert.equal((await read()).rows[0].assignmentAt,undefined);
});
