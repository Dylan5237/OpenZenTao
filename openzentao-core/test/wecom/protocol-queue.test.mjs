import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createWorld } from "./_helper.mjs";
import { demoSettings, settingsSchema, Wecom } from "../../dist/wecom/index.js";
import { configuredTransport, liveSettings, readAppSecret, validateApplication } from "../../dist/wecom/configuration.js";
import { issue } from "../../dist/demo.js";
import { secret, changed } from "../../dist/core/trust.js";
import { BztError } from "../../dist/core/errors.js";

function queue(t,handler=()=>({errcode:0,msgid:"simulated-id"})){
  const w=createWorld();t.after(()=>w.close());
  const s=demoSettings();
  s.channel="wecom";
  s.app={corpId:"demo",agentId:100001,workbenchUrl:"https://workbench.example.test/"};
  s.collector="reader";s.schedule={defaults:{quiet:null}};
  for(const r of s.recipients)r.events=["manager_rescheduled"];
  const reader=issue("reader",secret(),[1],w.now()+86400000).user;
  reader.purpose="collector";reader.grants[0].actions=[];
  const users=[...w.config.users.filter(u=>u.purpose!=="collector"),reader];
  for(const u of users){
    if(u.purpose==="recipient")u.nativeToken=secret();
    w.gateway.identities.set(u.nativeToken,u.account);
  }
  w.config.users=users;
  const cfg={mode:"zentao-22.6",channel:"wecom",users};
  const read=()=>liveSettings(cfg,settingsSchema.parse(s));
  const calls={token:0,posts:[]};
  const request=async (url,init)=>{
    assert.equal(init.redirect,"error");
    const path=new URL(url).pathname;
    if(path==="/cgi-bin/gettoken"){
      calls.token++;
      await handler("GET",calls.token,w);
      return Response.json({errcode:0,access_token:"ephemeral-"+calls.token,expires_in:7200});
    }
    assert.equal(path,"/cgi-bin/message/send");
    assert.equal(init.method,"POST");
    calls.posts.push(JSON.parse(init.body));
    return Response.json(await handler("POST",calls.posts.length,w));
  };
  const transport=configuredTransport(cfg,read,w.now,()=>"temporary-protocol-fixture",request);
  const q=new Wecom(w.store,w.auth,read,transport);
  function edit(actionId=1,deadline="2030-04-12"){
    const task=w.gateway.data.find(r=>r.id===201);
    w.advance(1000);
    (task.deadlineEvents??=[]).push({actionId,from:task.deadline,to:deadline,at:w.now(),actor:"alice",reason:null});
    task.deadline=deadline;
  }
  const count=table=>w.store.db.prepare("SELECT COUNT(*) n FROM "+table).get().n;
  return {w,cfg,s,calls,q,edit,count};
}
test("默认关闭，模拟与实发配置隔离，真实应用需要独立用途，D1 明确拒绝",t=>{
  const {cfg,s,calls}=queue(t);
  validateApplication(cfg,s);
  assert.throws(()=>validateApplication({...cfg,mode:"synthetic"},s));
  assert.throws(()=>validateApplication({...cfg,users:cfg.users.filter(u=>u.purpose!=="recipient")},s));
  s.recipients[0].events.push("bug_release_check");
  assert.equal(settingsSchema.safeParse(s).success,false);
  assert.equal(calls.token,0);
});
test("仅在实际 POST 持久预占，刷新无效令牌的第二次 POST 另计额度；重放及重启不重复",async t=>{
  const {w,q,edit,calls,count}=queue(t,(method,n,w)=>{
    if(method==="GET" && n===1){
      assert.equal(w.store.db.prepare("SELECT claim_stage FROM wecom_messages").get().claim_stage,"prepared");
      assert.equal(w.store.db.prepare("SELECT COUNT(*) n FROM wecom_quota").get().n,0);
    }
    if(method==="POST"){
      assert.equal(w.store.db.prepare("SELECT claim_stage FROM wecom_messages").get().claim_stage,"sending");
      return n===1?{errcode:42001}:{errcode:0,msgid:"injected-receipt"};
    }
  });
  await q.tick();edit();
  const r=await q.tick();
  assert.deepEqual([r.accepted,r.sent,calls.token,calls.posts.length],[1,2,2,2]);
  assert.equal(count("wecom_quota"),2);
  assert.equal(count("wecom_receipts"),1);
  assert.equal(calls.posts[0].touser,"bob.simulated");
  assert.match(calls.posts[0].markdown.content,/https:\/\/workbench\.example\.test\/#ref=[a-zA-Z0-9_-]+\)$/);
  assert.equal(JSON.stringify(w.store.db.prepare("SELECT * FROM wecom_receipts").all()).includes("injected-receipt"),false);
  assert.deepEqual(q.recoverInterrupted(),{unknown:0,released:0});
  await q.tick();assert.equal(calls.posts.length,2);
});
test("网络异常回执不明不重试，限额与明确限流独立于消息是否送达",async t=>{
  for(const fail of ["timeout","limit"]){
    const {w,s,q,edit,calls}=queue(t,(method,n)=>{
      if(method==="POST" && n===1){
        if(fail==="timeout")throw Error();
        return {errcode:45009};
      }
      return {errcode:0,msgid:"injected"};
    });
    await q.tick();edit();await q.tick();
    w.advance(s.limits.retryBaseMs+10);await q.tick();
    const status=w.store.db.prepare("SELECT status FROM wecom_messages").get().status;
    assert.equal(status,fail==="timeout"?"unknown":"accepted");
    assert.equal(calls.posts.length,fail==="timeout"?1:2);
  }
});
test("取令牌期间临时不可用保留重试，撤权立即停发，均未消耗消息额度",async t=>{
  for(const transient of [true,false]){
    const {w,s,q,edit,calls,count}=queue(t,(method,n,w)=>{
      if(method==="GET"){
        const recheck=w.auth.recheck.bind(w.auth);
        w.auth.recheck=async(...args)=>{
          w.auth.recheck=recheck;
          if(transient)throw new BztError("UPSTREAM_UNAVAILABLE","fixture",503);
          changed();
        };
      }
      return {errcode:0,msgid:"injected"};
    });
    await q.tick();edit();
    const r=await q.tick();
    assert.equal(r.sent,0);assert.equal(count("wecom_quota"),0);
    w.advance(s.limits.retryBaseMs+10);await q.tick();
    assert.equal(calls.posts.length,transient?1:0);
  }
});
test("单人撤权取消静默队列，其他人持续可用；恢复旧授权不恢复旧消息",async t=>{
  const {s,cfg,q,edit,calls,w}=queue(t);
  s.recipients[0].manages=[{kind:"product",productId:1}];
  s.limits.quota.max=0;
  await q.tick();edit();await q.tick();
  const user=cfg.users.find(u=>u.account==="bob" && u.purpose==="recipient");
  cfg.users.splice(cfg.users.indexOf(user),1);
  s.limits.quota.max=20;
  assert.equal((await q.tick()).accepted,1);
  assert.equal(w.store.db.prepare("SELECT status FROM wecom_messages WHERE account='bob'").get().status,"canceled");
  cfg.users.push(user);
  await q.tick();assert.deepEqual(calls.posts.map(c=>c.touser),["alice.simulated"]);
});
test("令牌过期时额度不足，第二次 POST 不得偷偷越限",async t=>{
  const {q,s,edit,calls,count}=queue(t,()=>({errcode:42001}));
  s.limits.quota.max=1;
  await q.tick();edit();
  const r=await q.tick();
  assert.equal(calls.posts.length,1);assert.equal(count("wecom_quota"),1);
  assert.equal(r.status,"stopped");assert.ok(r.gaps.includes("QUOTA_STOPPED"));
});
test("服务凭据必须在状态目录外，拒绝开放权限与多行，且配置不暴露凭据",t=>{
  mkdirSync(".local",{recursive:true});
  const dir=mkdtempSync(join(process.cwd(),".local","isolated-secret-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const state=join(dir,"state");mkdirSync(state);
  const path=join(dir,"fixture"),nested=join(state,"fixture");
  const value=randomBytes(32).toString("hex");
  for(const file of [nested,path])writeFileSync(file,value,{mode:0o600});
  assert.throws(()=>readAppSecret(state,nested));
  assert.throws(()=>readAppSecret(state,"relative"));
  assert.equal(readAppSecret(state,path),value);
  writeFileSync(path,value+"\n"+value);
  assert.throws(()=>readAppSecret(state,path));
  if(process.platform!=="win32"){
    writeFileSync(path,value);
    for(const mode of [0o644,0o440]){
      chmodSync(path,mode);
      assert.throws(()=>readAppSecret(state,path));
    }
  }
});

test("真实驱动继承策略静默，取令牌期间跨入静默也等到重新授权后发送",async t=>{
  for(const before of [true,false]){
    const {q,w,s,edit,calls,count}=queue(t,(method,n,ctx)=>{
      if(method==="GET" && !before)ctx.setNow(Date.parse("2026-12-16T10:30:00+08:00"));
      return {errcode:0,msgid:"injected"};
    });
    s.schedule.defaults.quiet={from:before?"09:00":"10:15",to:"11:00"};
    await q.tick();edit();
    await q.tick();
    assert.equal(calls.posts.length,0);
    assert.equal(count("wecom_quota"),0);
    assert.equal(w.store.db.prepare("SELECT status FROM wecom_messages").get().status,"pending");
    w.setNow(Date.parse("2026-12-16T11:00:01+08:00"));
    assert.equal((await q.tick()).accepted,1);
    assert.equal(calls.posts.length,1);
  }
});

test("反馈受理仅出站经管理员核准的对外文案，不转发缺陷原文",async t=>{
  const {s,w,calls,q}=queue(t);
  s.recipients=s.recipients.filter(r=>r.account==="bob");
  s.recipients[0].events=["bug_accepted"];
  assert.equal(settingsSchema.safeParse(s).success,false);
  s.feedbackProducts=[{productId:1,name:"协作演示"}];
  assert.equal(settingsSchema.safeParse(s).success,true);
  assert.equal(settingsSchema.safeParse({...s,feedbackProducts:[...s.feedbackProducts,...s.feedbackProducts]}).success,false);
  assert.equal(settingsSchema.safeParse({...s,feedbackProducts:[{productId:1,name:"<test>"}]}).success,false);
  await q.tick();w.advance(2000);
  w.gateway.data.push({...w.gateway.data.find(r=>r.id===401),id:772,title:"隐私内容",feedbackBy:"sample-b",openedAt:w.now()});
  const r=await q.tick();assert.equal(r.accepted,1,JSON.stringify(r));
  assert.match(calls.posts[0].markdown.content,/协作演示[\s\S]*#772[\s\S]*已受理/);
  assert.doesNotMatch(JSON.stringify(calls.posts),/隐私内容|sample-b/);
  s.feedbackProducts[0].issues=[{id:773,title:"【测试】导出统计",module:"报表中心"}];
  w.advance(2000);
  w.gateway.data.push({...w.gateway.data.find(r=>r.id===401),id:773,title:"内部摘要",feedbackBy:"sample-b",openedAt:w.now()});
  assert.equal((await q.tick()).accepted,1);
  const body=calls.posts.at(-1);
  assert.equal(body.msgtype,"markdown");
  assert.match(body.markdown.content,/> 问题：#773 【测试】导出统计\n> 模块：报表中心/);
  assert.doesNotMatch(JSON.stringify(body),/内部摘要|sample-b/);
});

test("获取令牌期间撤销另一接收人，不应终止当前接收人的合规出站", async t => {
  const {cfg, q, edit, calls, s, w} = queue(t, method => {
    if (method === "GET") {
      const index = cfg.users.findIndex(u => u.account === "bob" && u.purpose === "recipient");
      assert.notEqual(index, -1);
      cfg.users.splice(index, 1);
    }
    return {errcode: 0, msgid: "fixture"};
  });
  s.recipients[0].manages = [{kind: "product", productId: 1}];
  s.recipients[1].manages = [];
  await q.tick(); edit();
  await q.tick(); await q.tick();
  assert.deepEqual(calls.posts.map(c => c.touser), ["alice.simulated"]);
  assert.equal(w.store.db.prepare("SELECT status FROM wecom_messages").get().status, "accepted");
});

test("同库模拟记录不占用应用额度，跨渠道重启不替他方认领中断投递", async t => {
  const {w, q, edit, calls, s} = queue(t);
  const mock = structuredClone(s);
  delete mock.app;
  mock.channel = "simulated";
  const simulated = new Wecom(w.store, w.auth, () => mock);
  await simulated.tick(); edit();
  assert.equal((await simulated.tick()).accepted, 1);
  s.limits.quota.max = 1;
  assert.equal(q.status(), "wecom");
  mock.limits.quota.max = 1;
  edit(2, "2030-04-10");
  await simulated.tick();
  const db = w.store.db;
  assert.equal(db.prepare("UPDATE wecom_messages SET claim_id='holder',claim_stage='sending' WHERE status='pending'").run().changes, 1);
  assert.deepEqual(q.recoverInterrupted(), {unknown:0, released:0});
  assert.deepEqual(simulated.recoverInterrupted(), {unknown:1, released:0});
  assert.equal(db.prepare("SELECT transport FROM wecom_receipts WHERE status='unknown'").get().transport, "simulated");
  await q.tick(); edit(3, "2030-04-11");
  assert.equal((await q.tick()).accepted, 1);
  assert.equal(calls.posts.length, 1);
  assert.equal(q.status(), "stopped");
});

test("获取令牌后、首次出站前停用或配置不可读，恢复后重核，不耗额度和投递次数", async t => {
  for (const blocked of ["disabled","unreadable"]) {
    const {q, s, w, edit, calls, count} = queue(t, (method) => {
      if (method === "GET") s.channel = blocked;
      return {errcode:0, msgid:"fixture"};
    });
    await q.tick(); edit();
    assert.equal((await q.tick()).sent, 0);
    assert.equal(count("wecom_quota"), 0);
    assert.equal(count("wecom_receipts"), 0);
    const row = w.store.db.prepare("SELECT status,attempts,claim_id FROM wecom_messages").get();
    assert.deepEqual([row.status, row.attempts, row.claim_id], ["pending",0,null]);
    s.channel="wecom";
    assert.equal((await q.tick()).accepted, 1);
    assert.equal((await q.tick()).sent, 0);
    assert.equal(calls.posts.length, 1);
  }
});

test("其他渠道扫描不会消耗或取消模拟渠道尚未投递的确认记录和已释放的占用", async t => {
  const {w, q, calls} = queue(t);
  const mock = w.getSettings();
  mock.collector = "reader";
  mock.limits.quota.max=0;
  await w.reschedule(201, "2030-04-04");
  await q.tick();
  const db=w.store.db;
  assert.equal(db.prepare("SELECT processed FROM outbox WHERE kind='task.reschedule'").get().processed, 0);
  await w.wecom.tick();
  assert.equal(db.prepare("UPDATE wecom_messages SET claim_id='local',claim_stage='prepared' WHERE event_kind='task_rescheduled'").run().changes, 1);
  assert.equal(w.wecom.recoverInterrupted().released, 1);
  await q.tick();
  assert.equal(db.prepare("SELECT status FROM wecom_messages WHERE event_kind='task_rescheduled'").get().status, "pending");
  mock.limits.quota.max=20;
  assert.equal((await w.wecom.tick()).accepted, 1);
  assert.equal(calls.posts.length, 0);
});

test("原生管理改期按产品与模块双重匹配核准的归属名称",async t=>{
  const {w,s,q,edit,calls}=queue(t);
  w.gateway.data.find(r=>r.id===201).moduleId=8;
  s.taskModules=[{productId:2,moduleId:8,name:"其他产品"},{productId:1,moduleId:8,name:"报表中心"}];
  assert.equal(settingsSchema.safeParse({...s,taskModules:[s.taskModules[1],s.taskModules[1]]}).success,false);
  await q.tick();edit();await q.tick();
  const md=calls.posts[0].markdown.content;
  assert.match(md,/> 归属：.*报表中心/);
  assert.match(md,/> 原因：未知/);
  assert.doesNotMatch(md,/其他产品/);
});
