import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {createHttpServer,listenLoopback} from "../../dist/adapters/http.js";
import {openService} from "../../dist/services/runtime.js";
import {configSchema} from "../../dist/config.js";

const localFetch=globalThis.fetch;
const minute=60000,day=1440*minute;
function pilot(t,mode="send"){
  const dir=mkdtempSync(join(tmpdir(),"ozt-notice-"));
  const vault=join(dir,"credentials"),state=join(dir,"state"),central=join(dir,"policy");
  for(const path of [vault,state,central])mkdirSync(path);
  const env={CREDENTIALS_DIRECTORY:vault,OZT_GRANT_DB:join(dir,"grant.db"),OZT_POLICY_DIR:central};
  for(const [key,value] of Object.entries(env)){
    const saved=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(saved===undefined)delete process.env[key];else process.env[key]=saved;});
  }
  const db=new DatabaseSync(env.OZT_GRANT_DB);
  db.exec(`CREATE TABLE notification_recipient_grants (instance_id,zentao_account,principal_type,mapping_status,
    match_state,revoked_at,updated_at,wecom_user_id,task_notify_authorized,bug_notify_authorized,
    bug_minimal_disclosure_approved,allowed_products_json);
    INSERT INTO notification_recipient_grants VALUES ('primary','owner','zentao','approved','matched',NULL,42,'test-id',1,1,1,'[3]');
    CREATE TABLE notification_pilot_scopes (instance_id,payload);
    INSERT INTO notification_pilot_scopes VALUES ('primary','{"enabled":true,"accounts":[],"products":[],"maxSendCount":0}');
    CREATE TABLE notification_outbox (instance_id);`);
  const now=Date.UTC(2026,11,16,6),expiresAt=now+14*day;
  const origin="https://office.example.invalid",nativeUrl="https://native.example.invalid";
  const access={accounts:["owner"],revoked:[],productIds:[3],reads:["task","bug","member","product"],origin,ttlSeconds:3600,readOnly:true};
  const server={mode:"production",nativeUrl,access,channel:"wecom",users:[],selfNotice:mode,port:7890};
  const ticket={account:"owner",productId:3,externalId:"test-id",corpId:"ww-test",agentId:1,origin,nativeUrl,productName:"产品",
    grantUpdatedAt:42,expiresAt,collector:"testCollectorSession",recipient:"testRecipientSession",maximum:10};
  const recipient={account:ticket.account,externalId:ticket.externalId,events:["task_digest","task_today","task_assigned",
    "task_overdue","task_rescheduled","bug_accepted"],feedback:{verifiedAliases:["owner"],validUntil:expiresAt},
    productIds:[3],quiet:{from:"20:00",to:"08:30"}};
  const settings={version:1,channel:"wecom",collector:"owner",recipients:[recipient],feedbackProducts:[{productId:3,name:"产品"}],
    app:{corpId:ticket.corpId,agentId:1,workbenchUrl:origin+"/notify/"},
    schedule:{defaults:{sendEmpty:true}},limits:{messageTtlMs:day,linkTtlMs:day,maxAttempts:2,retryBaseMs:60000,
      quota:{max:10,windowMs:day}}};
  const write=(dir,name,obj)=>writeFileSync(join(dir,name),JSON.stringify(obj),{mode:0o600});
  const policy={...server,channel:"disabled",selfNotice:undefined,access:{...access,accounts:"native-employees"}};
  const save=()=>{
    write(central,"server.json",policy);
    write(state,"server.json",server);
    write(state,"wecom.json",settings);
    write(vault,"notice.json",ticket);
  };
  save();
  if(mode==="send")writeFileSync(join(vault,"wecom.env"),"BZT_WECOM_APP_SECRET=test-only",{mode:0o600});
  let service;
  const w={now,settings,recipient,server,ticket,policy,db,save,posts:[],calls:[],rows:[],
    tick:()=>service.channel.tick(),start(){service?.app.close();service=undefined;save();service=openService(state);return service;},
    get service(){return service;},
    task:(id,deadline="2026-12-22")=>({kind:"task",id,productId:3,allowed:[],title:"需求核对",status:"doing",
      assignedTo:"owner",openedBy:"owner",revision:"r",storyId:null,executionId:8,parentId:null,type:"devel",estimate:1,
      deadline,deadlineEvents:[],assignmentAt:w.now,assignmentId:id,gaps:[]}),
    bug:id=>({kind:"bug",id,productId:3,allowed:[],title:"不外发的原文",status:"active",openedAt:w.now,assignedTo:null,
      openedBy:"other",feedbackBy:"唯一反馈人",verifiedFeedbackAccount:"owner",revision:"r",severity:2,storyId:null,taskId:null,
      resolution:null,resolvedBuildId:null,gaps:[]})};
  t.after(()=>{service?.app.close();db.close();rmSync(dir,{recursive:true,force:true});});
  t.mock.method(Date,"now",()=>w.now);
  t.mock.method(globalThis,"fetch",async(input,init)=>{
    const u=new URL(input);
    w.calls.push(u.pathname);
    if(u.origin===nativeUrl){
      if(u.pathname==="/api.php/v1/tokens")return Response.json({token:"separatePersonalToken"});
      assert.equal(init.method??"GET","GET");
      assert.equal(init.headers["X-OZT-Notice-Product"],"3");
      assert.ok([ticket.collector,ticket.recipient,"separatePersonalToken"].includes(init.headers.Token));
      const identity={account:"owner",revision:"policy",visibility:"stable"};
      if(w.mismatch && init.headers.Token===ticket.collector)identity.visibility="new";
      return Response.json(u.searchParams.get("part")==="check"?identity:{...identity,rows:w.rows,nativeProducts:[3],
        unavailable:["build","release","story","execution","plan"],gaps:[]},
        {headers:w.noProof?{}:{"X-OZT-Notice-Product":"3"}});
    }
    assert.equal(u.origin,"https://qyapi.weixin.qq.com");
    if(u.pathname==="/cgi-bin/gettoken"){
      w.onToken?.();
      return Response.json({errcode:0,access_token:"only-a-fixture-token",expires_in:7200});
    }
    assert.equal(u.pathname,"/cgi-bin/message/send");
    w.posts.push(JSON.parse(init.body));
    if(w.ambiguous)throw Error("timeout");
    return Response.json({errcode:0,msgid:"fake-id-"+w.posts.length});
  });
  return w;
}

test("只读观察不取企微令牌、不产生可重放队列，原服务实发时拒绝新端启动",async t=>{
  const w=pilot(t,"observe");
  w.db.exec(`UPDATE notification_pilot_scopes SET payload='{"enabled":true,"accounts":["owner"],"products":[3],"maxSendCount":2}'`);
  w.start();
  assert.deepEqual((await w.tick()).gaps,[]);
  w.now+=minute;w.rows.push(w.bug(101),w.task(202));
  assert.equal((await w.tick()).generated,0);
  assert.ok(w.calls.every(x=>x==="/api.php/v2/my/oztcore"));
  assert.equal(w.service.store.db.prepare("SELECT count(*) n FROM wecom_messages").get().n,0);
  w.server.selfNotice="send";
  assert.throws(()=>w.start());
});

test("授权只允许一个实名接收人、独立会话、明确产品、固定应用和许可事件",async t=>{
  const w=pilot(t);
  const {server,settings,recipient:r,ticket}=w;
  for(const accounts of ["native-employees",[],["owner","other"]])
    assert.equal(configSchema.safeParse({...server,access:{...server.access,accounts}}).success,false);
  for(const [obj,key,bad] of [[ticket,"collector",ticket.recipient],[ticket,"expiresAt",w.now],[settings,"collector","other"],
    [settings.app,"workbenchUrl","https://else.example.invalid/notify/"],[r,"account","other"],[r,"externalId","unapproved"],
    [r,"productIds",[3,4]],[r,"quiet",undefined],[r,"events",["manager_rescheduled"]],[r,"events",["design_handoff"]],
    [r,"events",["bug_release_check"]],[r,"events",["task_due"]],[settings.limits.quota,"max",11],
    [w.policy.access,"revoked",["owner"]],[server.access,"productIds",[1,3]]]){
    const old=obj[key];obj[key]=bad;assert.throws(()=>w.start());obj[key]=old;
  }
  w.start();
  assert.equal(w.service.gateway.verified.length,0);
  w.noProof=true;
  assert.equal((await w.tick()).ok,false);
  w.noProof=false;w.mismatch=true;
  assert.equal((await w.tick()).ok,false);
  assert.equal(w.service.store.db.prepare("SELECT count(*) n FROM wecom_baselines").get().n,0);
  assert.equal(w.posts.length,0);
});

test("新旧任务边界、改期真实历史、原生反馈唯一命中、只读详情、重启和重复扫描",async t=>{
  const w=pilot(t);
  const original=w.task(11);
  w.rows.push(original,w.bug(100));
  w.start();
  assert.equal((await w.tick()).generated,0);
  w.now+=minute;
  w.rows.push({...w.task(12),assignmentAt:w.now-2*minute},
    {...w.bug(101),openedAt:w.now-2*minute},{...w.bug(102),verifiedFeedbackAccount:null,feedbackBy:"owner"});
  assert.equal((await w.tick()).generated,0);
  w.now+=minute;w.rows.push(w.task(13),w.bug(103));
  original.deadlineEvents.push({actionId:1001,from:original.deadline,to:"2026-12-24",at:w.now,reason:"核对进度",actor:"other"});
  original.deadline="2026-12-24";
  const result=await w.tick();
  assert.equal(result.accepted,3,JSON.stringify(result));
  assert.ok(w.posts.every(p=>p.touser==="test-id" && p.agentid===1));
  const all=w.posts.map(p=>p.markdown.content).join("\n");
  assert.match(all,/【新任务】/);assert.match(all,/【Bug 已受理】/);assert.match(all,/【任务改期】/);
  assert.doesNotMatch(all,/不外发的原文|唯一反馈人|other|#12\b/);
  assert.match(all,/2026-12-22 → .*2026-12-24/);
  w.start();
  await Promise.all([w.tick(),w.tick()]);
  assert.equal(w.posts.length,3);
  const login=await w.service.sessions.invoke("login",{account:"owner",password:"test"},"");
  for(const item of w.posts){
    const ref=item.markdown.content.match(/\/notify\/#ref=([\w-]+)/)[1];
    const out=await w.service.app.invoke("open_link",{ref},login.body.data.token);
    assert.ok(out.body.ok,JSON.stringify(out.body.error));
    assert.ok([11,13,103].includes(out.body.data.id));
  }
  w.db.exec("UPDATE notification_recipient_grants SET revoked_at=1");
  w.now+=minute;w.rows.push(w.bug(104));assert.equal((await w.tick()).sent,0);
  assert.equal(w.posts.length,3);
});

test("20:00 静默，08:30 当日及首次逾期，工作日 09:00 日报包含三个工作日内的任务",async t=>{
  const w=pilot(t);
  w.rows.push(w.task(11,"2026-12-16"),w.task(12,"2026-12-17"),w.task(13,"2026-12-22"));
  w.start();await w.tick();w.now=Date.UTC(2026,11,16,12);
  w.rows.push(w.bug(105));await w.tick();assert.equal(w.posts.length,0);
  w.now=Date.UTC(2026,11,17,0,29);await w.tick();assert.equal(w.posts.length,0);
  w.now+=minute;
  assert.equal((await w.tick()).accepted,3);
  assert.match(JSON.stringify(w.posts),/【今日到期】/);assert.match(JSON.stringify(w.posts),/【已逾期】/);
  assert.doesNotMatch(JSON.stringify(w.posts),/【即将到期】/);
  w.now+=30*minute;
  assert.equal((await w.tick()).accepted,1);
  assert.match(w.posts.at(-1).markdown.content,/逾期 1 项.*今日到期 1 项.*临期 1 项/);
  w.start();await w.tick();assert.equal(w.posts.length,4);
  w.now=Date.UTC(2026,11,19,1);await w.tick();
  assert.equal(w.posts.filter(x=>x.markdown.content.includes("任务日报")).length,1);
});

test("取应用令牌期间撤权，真实消息 POST 和配额预占均为零",async t=>{
  const w=pilot(t);w.start();await w.tick();
  w.onToken=()=>w.db.exec("UPDATE notification_recipient_grants SET revoked_at=1");
  w.now+=minute;w.rows.push(w.bug(1));await w.tick();
  assert.ok(w.calls.includes("/cgi-bin/gettoken"));
  assert.equal(w.posts.length,0);
  assert.equal(w.service.store.db.prepare("SELECT count(*) n FROM wecom_quota").get().n,0);
});

test("未知回执不重发，跨午夜按滚动 24 小时计数，重启后保留总额",async t=>{
  const w=pilot(t);w.ticket.lifetimeMax=2;
  w.settings.limits.quota={max:1,lifetimeMax:2,windowMs:day};
  w.recipient.events=["bug_accepted"];
  w.start();await w.tick();
  w.ambiguous=true;w.now+=minute;w.rows.push(w.bug(1));await w.tick();
  w.start();w.ambiguous=false;
  w.now+=20*60*minute;w.rows.push(w.bug(2));await w.tick();assert.equal(w.posts.length,1);
  assert.equal(w.service.store.db.prepare("select status from wecom_messages where object_id=1").get().status,"unknown");
  w.now+=5*60*minute;await w.tick();assert.equal(w.posts.length,2);
  w.start();w.now+=day;w.rows.push(w.bug(3));await w.tick();assert.equal(w.posts.length,2);
});

test("经单独批准的测试账号只投本轮记录给原唯一收件人，不继承其权限或累计上限",async t=>{
  const w=pilot(t);
  w.start();
  assert.equal(w.service.demoCard,undefined);
  w.settings.limits.quota.max="unlimited";
  assert.throws(()=>w.start());
  w.ticket.maximum="unlimited";
  assert.throws(()=>w.start());
  const prefix="【OpenZenTao演示-only】";
  w.ticket.demo={owner:"receiver",originalProduct:7,projectId:6,executionId:8,prefix};
  assert.throws(()=>w.start());
  w.db.exec("UPDATE notification_recipient_grants SET zentao_account='receiver',allowed_products_json='[7]'");
  w.rows.push({...w.task(10),deadline:"2026-12-16"});
  w.start();await w.tick();
  w.now+=minute;
  const task={...w.task(34),title:prefix+"验收",projectId:6};
  w.rows.push({...task,executionId:5},{...task,id:35,openedBy:"someone"},w.task(36),w.bug(66));
  await w.tick();
  assert.equal(w.posts.length,0);
  w.rows.push({...task,id:37},{...w.bug(68),openedBy:"owner",assignedTo:"owner",title:prefix+"验收反馈"});
  w.now+=minute;
  for(let i=0;i<5;i++)w.rows.push({...task,id:41+i,assignmentId:100+i});
  assert.equal((await w.tick()).accepted,7);
  assert.ok(w.posts.every(p=>p.touser==="test-id"));
  assert.equal(w.service.store.db.prepare("select count(*) n from wecom_quota").get().n,7);
  w.start();await w.tick();assert.equal(w.posts.length,7);
  const {demoCard,sessions,app,store}=w.service;
  const refFor=id=>store.db.prepare("select ref from wecom_messages where object_id=?").get(id).ref;
  const ref=refFor(37);
  const card=await demoCard(ref);
  assert.deepEqual(card,{event:"task_assigned",at:w.now,kind:"task",id:37,title:"验收",status:"doing",deadline:"2026-12-22"});
  assert.equal((await demoCard(refFor(68))).event,"bug_accepted");
  await assert.rejects(demoCard("A".repeat(32)));
  const origin=w.server.access.origin;
  const server=createHttpServer(app.invoke,{sessions:sessions.invoke,origin,demoCard});
  t.after(()=>server.close());
  const base="http://127.0.0.1:"+await listenLoopback(server);
  const headers={origin,"sec-fetch-site":"same-origin",Authorization:"Bearer "+ref};
  const request=(path,opts={})=>localFetch(base+path,{method:"POST",headers,...opts});
  const ok=await request("/demo/card");
  assert.equal(ok.status,200);
  assert.deepEqual((await ok.json()).data,card);
  assert.equal((await request("/demo/card",{headers:{...headers,origin:"https://other.invalid"}})).status,403);
  assert.equal((await request("/demo/card",{body:"{}"})).status,403);
  assert.equal((await request("/demo/card",{headers:{origin}})).status,403);
  const denied=await request("/v1/open_link",{headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({ref})});
  assert.notEqual(denied.status,200);
  const then=w.now;
  w.now+=day;
  await assert.rejects(demoCard(ref));
  w.now=then;
  store.db.prepare("update wecom_messages set status='unknown' where ref=?").run(ref);
  await assert.rejects(demoCard(ref));
  store.db.prepare("update wecom_messages set status='accepted' where ref=?").run(ref);
  w.policy.access.revoked=["receiver"];w.save();
  await assert.rejects(demoCard(ref));
  w.now+=minute;w.rows.push({...task,id:65,assignmentId:165,assignmentAt:w.now});await w.tick();
  assert.equal(w.posts.length,7);
});
