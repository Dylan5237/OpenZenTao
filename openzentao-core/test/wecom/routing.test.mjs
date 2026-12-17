import test from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "./_helper.mjs";
import { demoSettings } from "../../dist/wecom/index.js";

function world(t,events,extras={}) {
  const settings=demoSettings();
  settings.schedule={defaults:{quiet:null}};
  for(const r of settings.recipients)r.events=[...events];
  const w=createWorld({settings,...extras});
  t.after(()=>w.close());
  const [a,b]=settings.recipients;
  const task=w.gateway.data.find(r=>r.id===201);
  function bug(feedbackBy,id=450,openedAt=w.now()){
    const bug={...w.gateway.data.find(r=>r.id===401),id,openedAt,openedBy:"alice",
      assignedTo:"alice",resolvedBy:"alice",title:"sample-a 代录",feedbackBy};
    w.gateway.data.push(bug);
    return bug;
  }
  function edit(actionId,to,reason=null){
    (task.deadlineEvents??=[]).push({actionId,from:task.deadline,to,reason,actor:"alice",at:w.now()});
    task.deadline=to;
  }
  const status=()=>w.store.db.prepare("SELECT event_kind,account,status FROM wecom_messages ORDER BY rowid").all();
  const sent=w.transport.sent;
  const list=async account=>(await w.call("list_notifications",{},account)).data.items;
  const tick=()=>w.wecom.tick();
  return {w,settings,a,b,task,edit,bug,status,sent,list,tick};
}
test("原生反馈字段按别名逐人去重，不能把标题、录入人、指派或解决人当反馈人",async t=>{
  const {w,a,b,bug,tick,sent,list}=world(t,["bug_accepted","bug_release_check"]);
  b.feedback.verifiedAliases.push("alternate-b");
  assert.equal((await tick()).sent,0);
  w.advance(1000);
  bug("sample-b, alternate-b, Sample-B, unknown");
  bug(null,451);bug("sample-a，sample-b",452);
  const out=await tick();
  assert.equal(sent.length,2);
  assert.deepEqual(sent.map(x=>x.account),["bob","bob"]);
  assert.ok(out.gaps.includes("FEEDBACK_MISSING"));assert.ok(out.gaps.includes("FEEDBACK_UNMAPPED"));
  assert.equal((await list("alice")).length,0);
  const links=await list("bob");
  const ref=links.find(r=>r.event==="bug_release_check").ref;
  assert.equal((await w.call("open_link",{ref},"alice")).ok,false);
  const detail=(await w.call("open_link",{ref},"bob")).data;
  assert.equal(detail.officiallyReleased,true);assert.equal(detail.acceptance,"unverified");
  assert.equal(detail.accepted,null);assert.equal(detail.feedbackBy,undefined);
  assert.equal((await tick()).sent,0);
  a.feedback.verifiedAliases.push("sample-b");
  assert.ok((await tick()).gaps.includes("FEEDBACK_CONFLICT"));
  assert.equal((await w.call("open_link",{ref},"bob")).ok,false);
});
test("已绑定的反馈者变更后不转投新账号，未映射的旧受理不续期",async t=>{
  const {w,settings,a,b,bug,tick,sent}=world(t,["bug_accepted"]);
  await tick();w.advance(1000);
  bug("sample-a");bug("later",451);
  await tick();assert.deepEqual(sent.map(x=>x.account),["alice"]);
  a.feedback.verifiedAliases=["alias-a"];b.feedback.verifiedAliases.push("sample-a");
  const after=await tick();assert.equal(after.sent,0);assert.ok(after.gaps.includes("FEEDBACK_BINDING_CHANGED"));
  w.advance(settings.limits.linkTtlMs+1);
  b.feedback.verifiedAliases.push("later");
  assert.equal((await tick()).sent,0);
});
test("多个反馈人独立授权，缺失发布证据待核实，发布撤回后旧引用不可用",async t=>{
  const {w,bug,tick,sent,list}=world(t,["bug_accepted","bug_release_check"]);
  await tick();w.advance(1000);
  const item=bug("sample-a,sample-b");
  item.resolvedBuildId=null;
  await tick();assert.equal(sent.length,2);
  const detail=(await w.call("open_link",{ref:(await list("alice"))[0].ref})).data;
  assert.equal(detail.officiallyReleased,false);
  assert.ok(detail.gaps.includes("RELEASE_UNVERIFIED"));
  item.resolvedBuildId=501;
  assert.equal((await tick()).sent,2);
  const ref=(await list("bob")).find(r=>r.event==="bug_release_check").ref;
  w.gateway.data.find(r=>r.id===601).status="terminate";
  assert.equal((await w.call("open_link",{ref},"bob")).ok,false);
});
test("纯企微身份只接收无深链文本，别名授权到期或冲突时停发",async t=>{
  const {w,settings,a,bug,tick,sent}=world(t,["bug_accepted"]);
  settings.recipients.push({account:"contact",externalId:"contact.simulated",events:["bug_accepted"],productIds:[1],
    feedback:{verifiedAliases:["only-card"],minimalOnly:true,validUntil:w.now()+2000}});
  await tick();w.advance(1000);bug("only-card");await tick();
  assert.deepEqual(sent.map(r=>[r.account,r.minimalOnly]),[["contact",true]]);
  assert.equal((await w.call("open_link",{ref:sent[0].ref})).ok,false);
  a.feedback.verifiedAliases.push("only-card");bug("only-card",451);
  assert.equal((await tick()).sent,0);
  a.feedback.verifiedAliases.pop();w.advance(2000);
  assert.equal((await tick()).sent,0);
});
test("旧本人改期回执未保存签名原因时，不把缺失备注解释成未填写",async t=>{
  const {w,task,tick,list}=world(t,["task_rescheduled"]);
  await w.reschedule(201,"2030-03-12");
  await tick();
  const db=w.store.db;
  db.exec("UPDATE wecom_messages SET event_state=json_remove(event_state,'$.reason') WHERE event_kind='task_rescheduled'");
  for(const reason of [null,"","  ","核实原因"]){
    task.deadlineEvents.at(-1).reason=reason;
    const [item]=await list("alice");
    assert.equal(item.actionId,task.deadlineEvents.at(-1).actionId);
    if(reason?.trim())assert.equal(item.reason,reason);
    else assert.equal(Object.hasOwn(item,"reason"),false);
  }
});
test("首次采集前已签名改期仍需通知，本人同时命中管理范围不重复",async t=>{
  const {w,a,tick,sent,list}=world(t,["task_rescheduled","manager_rescheduled"]);
  a.manages=[{kind:"product",productId:1}];
  await w.reschedule(201,"2030-03-12");
  assert.equal((await tick()).accepted,2);
  assert.deepEqual(sent.map(m=>m.account+":"+m.event).sort(),["alice:task_rescheduled","bob:manager_rescheduled"]);
  const personal=(await list("alice"))[0];
  const manager=(await list("bob"))[0];
  assert.equal(manager.reason,"合成排期依赖");
  assert.equal(personal.direction,"later");
  assert.equal(personal.reason,manager.reason);
  assert.ok(personal.actionId>0);
  assert.equal(personal.actionId,manager.actionId);
  assert.equal(personal.previousDeadline,manager.previousDeadline);
  assert.equal((await tick()).sent,0);
  await w.reschedule(201,"2030-03-02");
  assert.equal((await tick()).accepted,2);
  assert.equal((await list("bob")).find(r=>r.deadline==="2030-03-02").direction,"earlier");
});
test("改期本人只订阅管理提醒时仍按管理范围命中，重叠范围只产生一条管理提醒",async t=>{
  const {w,a,tick,sent,list}=world(t,["manager_rescheduled"]);
  a.manages=[{kind:"product",productId:1},{kind:"people",accounts:["alice"]}];
  await tick();
  await w.reschedule(201,"2030-03-12");
  await tick();
  assert.deepEqual(sent.filter(m=>m.account==="alice").map(m=>m.event),["manager_rescheduled"]);
  const rows=await list("alice");
  assert.equal(rows.length,1);
  assert.equal(rows[0].direction,"later");
  assert.equal(rows[0].reason,"合成排期依赖");
  assert.equal((await tick()).sent,0);
});
test("同一轮原生提前与延期，重叠范围去重、全命中、缺原因不臆测、后续改派不改投",async t=>{
  const {w,a,b,tick,edit,list,task}=world(t,["manager_rescheduled"]);
  a.manages=[{kind:"people",accounts:["alice"]},{kind:"execution",executionId:11}];
  b.manages=[{kind:"people",accounts:["bob"]}];
  await tick();w.advance(2000);
  edit(500,"2030-02-03","");edit(501,"2030-04-08","上游依赖");
  assert.equal((await tick()).accepted,2);
  const items=await list("alice");
  assert.equal(items.length,2);assert.equal(items.find(r=>r.actionId===500).reason,"未填写（禅道原生修改）");
  assert.equal(items.find(r=>r.actionId===501).direction,"later");
  task.assignedTo="bob";task.assignmentId=502;
  assert.equal((await tick()).sent,0);
  assert.equal((await list("bob")).length,0);
  edit(503,"2030-04-09");
  assert.equal((await tick()).accepted,2);
});
test("无管理者留待补救，补配不再 PUT；损坏的历史记录不阻塞原生管理事件",async t=>{
  const {w,b,edit,tick,list}=world(t,["manager_rescheduled"]);
  b.manages=[];
  await tick();const p=await w.reschedule(201,"2030-04-01");
  assert.ok((await tick()).gaps.includes("MANAGER_UNROUTED"));
  assert.equal(w.gateway.calls,1);
  b.manages=[{kind:"execution",executionId:11}];
  assert.equal((await tick()).accepted,1);
  assert.equal(w.gateway.calls,1);
  w.store.db.prepare("UPDATE operations SET record='{' WHERE id=?").run(p.opId);
  edit(800,"2030-05-01");
  const outcome=await tick();
  assert.ok(outcome.gaps.includes("OUTBOX_PARTIAL"));
  assert.equal(outcome.accepted,1);
  assert.equal((await list("bob")).length,2);
});
test("汇总出站前变化则更新同一日内容，静默不吞单，受理后只抑制相同风险",async t=>{
  const {w,settings,task,tick,sent,list}=world(t,["task_digest","task_today","task_overdue","task_assigned"]);
  settings.limits.quota.max=0;
  task.deadline="2026-12-16";
  await tick();
  task.deadline="2026-12-15";
  settings.schedule.defaults.quiet={from:"09:00",to:"11:00"};
  await tick();settings.limits.quota.max=20;
  w.advance(3600000);
  assert.equal((await tick()).accepted,1);
  assert.equal(sent[0].event,"task_digest");
  const digest=(await list("alice")).find(r=>r.event==="task_digest");
  const result=await w.call("open_link",{ref:digest.ref});
  assert.deepEqual(result.data,{kind:"digest",day:"2026-12-16",overdue:1,today:0,soon:0});
  task.assignmentId=9;
  assert.equal((await tick()).accepted,1);
  assert.equal(sent[1].event,"task_assigned");
  assert.equal((await tick()).sent,0);
});
test("采集暂时缺口保留待核实的原生事件，撤去授权则永久取消",async t=>{
  const {w,settings,edit,tick,status}=world(t,["manager_rescheduled"]);
  settings.limits.quota.max=0;
  await tick();edit(601,"2030-04-02");await tick();
  const read=w.gateway.read.bind(w.gateway);
  w.gateway.read=async p=>{const s=await read(p);if(p.purpose==="collector")s.gaps=["TEMPORARY"];return s};
  settings.limits.quota.max=20;
  const delayed=await tick();assert.equal(delayed.accepted,0);
  assert.equal(status()[0].status,"pending");
  w.gateway.read=read;
  assert.equal((await tick()).accepted,1);
  settings.limits.quota.max=0;edit(602,"2030-04-03");await tick();
  const user=w.config.users.find(u=>u.account==="bob"&&u.purpose==="recipient");
  user.epoch++;
  await tick();user.epoch--;
  settings.limits.quota.max=20;
  assert.equal((await tick()).sent,0);
  assert.equal(status()[1].status,"canceled");
});

test("变更个人订阅不能让同一原生改期按管理事件再发一次，包括未知回执",async t=>{
  for(const status of ["unknown","accepted"]){
    let sent=0;
    const {a,b,w,tick}=world(t,["manager_rescheduled","task_rescheduled"],{
      transport:{send:async()=>{sent++;return {status}}}});
    a.manages=b.manages;b.events=[];
    await tick();await w.reschedule(201,"2030-02-22");await tick();
    assert.equal(sent,1);
    a.events=["manager_rescheduled"];await tick();
    assert.equal(sent,1);
  }
});
test("采集出现暂时缺口时已经观测的接收方撤权仍永久取消",async t=>{
  const {w,settings,tick,edit,status}=world(t,["manager_rescheduled"]);
  settings.limits.quota.max=0;
  await tick();edit(91,"2030-03-12");await tick();
  const read=w.gateway.read.bind(w.gateway);
  w.gateway.read=async p=>{const s=await read(p);if(p.purpose==="collector")s.gaps=["TEMPORARY"];return s};
  const user=w.config.users.find(u=>u.account==="bob" && u.purpose==="recipient");
  user.epoch++;await tick();user.epoch--;
  w.gateway.read=read;
  settings.limits.quota.max=20;
  assert.equal((await tick()).sent,0);assert.equal(status()[0].status,"canceled");
});
test("首次策略冲突不得建立残缺基线并在修复后把旧任务当成新指派",async t=>{
  const {settings,tick,task}=world(t,["task_assigned"]);
  settings.schedule.overrides=[true,false].map(alertAssigned=>({scope:{kind:"product",productId:1},policy:{alertAssigned}}));
  assert.ok((await tick()).gaps.includes("POLICY_CONFLICT"));
  settings.schedule.overrides.pop();
  assert.equal((await tick()).sent,0);
  task.assignmentId=101;
  assert.equal((await tick()).sent,1);
});

test("新增订阅产品不把既有责任任务当新指派，同一产品新责任仍提示",async t=>{
  const {w,a,tick,task}=world(t,["task_assigned"]);
  const sample={...task,id:9876,productId:2,assignmentId:70};
  w.gateway.data.push(sample);a.productIds=[1];
  await tick();w.advance(1000);
  a.productIds=[1,2];
  assert.equal((await tick()).sent,0);
  sample.assignmentId=72;
  assert.equal((await tick()).accepted,1);
});
test("两次扫描之间改期后改派，不把历史改期按现责任人转给其管理者",async t=>{
  const {a,b,w,tick,task,edit}=world(t,["manager_rescheduled"]);
  a.manages=[{kind:"people",accounts:["bob"]}];b.manages=[];
  await tick();w.advance(1000);
  edit(21,"2030-03-12");task.assignedTo="bob";task.assignmentId=22;
  const r=await tick();assert.equal(r.sent,0);
  assert.ok(r.gaps.includes("MANAGER_SCOPE_CHANGED"));
  edit(23,"2030-03-19");assert.equal((await tick()).accepted,1);
});

test("采集期间停用或暂时读取不到配置，保留有效改期/移交事件，恢复后只发一次", async t => {
  for (const channel of ["disabled", "invalid"]) {
    const {w, settings, tick, sent} = world(t, ["task_rescheduled", "design_handoff"]);
    await w.reschedule(201, "2030-04-03");
    await w.handoff(104, 101, "bob");
    const recheck = w.auth.recheck.bind(w.auth);
    w.auth.recheck = async (...args) => {
      await recheck(...args);
      settings.channel = channel;
      w.auth.recheck = recheck;
    };
    assert.equal((await tick()).sent, 0);
    assert.equal(w.store.db.prepare("SELECT processed FROM outbox WHERE kind='task.reschedule'").get().processed, 0);
    assert.equal(w.store.db.prepare("SELECT processed FROM outbox WHERE kind='story.handoff'").get().processed, 0);
    settings.channel = "simulated";
    assert.equal((await tick()).accepted, 2);
    assert.equal((await tick()).sent, 0);
    assert.deepEqual(sent.map(m => m.event).sort(), ["design_handoff","task_rescheduled"]);
    assert.equal(w.gateway.calls, 2);
  }
});

test("静默期间截止日改回同一天，仅最新本人回执有效，管理者保留三条独立动作", async t => {
  const {w, settings, tick, sent} = world(t, ["task_rescheduled", "manager_rescheduled"]);
  await tick();
  settings.limits.quota.max = 0;
  await w.reschedule(201, "2030-04-08");
  await tick();
  await w.reschedule(201, "2030-04-10");
  await w.reschedule(201, "2030-04-08");
  settings.limits.quota.max = 20;
  await tick(); await tick();
  assert.equal(sent.filter(m => m.event === "task_rescheduled").length, 1);
  assert.equal(sent.filter(m => m.event === "manager_rescheduled").length, 3);
});

test("旧格式改期缺动作编号，不能在改回同一天后恢复旧引用或重复投递", async t => {
  for (const accepted of [false,true]) {
    const {w, settings, tick, sent} = world(t, ["task_rescheduled"]);
    await tick();
    settings.limits.quota.max = accepted ? 20 : 0;
    await w.reschedule(201, "2030-04-08"); await tick();
    const db=w.store.db;
    const old=db.prepare("SELECT ref FROM wecom_messages WHERE event_kind='task_rescheduled'").get().ref;
    db.prepare("UPDATE wecom_messages SET source='',event_state=? WHERE ref=?")
      .run(JSON.stringify({kind:"task_rescheduled",deadline:"2030-04-08"}), old);
    w.advance(2000);
    await w.reschedule(201, "2030-04-10");
    await w.reschedule(201, "2030-04-08");
    settings.limits.quota.max=20;
    await tick();
    assert.equal((await w.call("open_link",{ref:old})).ok,false);
    assert.equal(sent.length,accepted ? 2 : 1);
  }
});

test("任务改期历史的临时缺口禁止出站，消失后原生动作与本人回执均按原编号恢复", async t => {
  for (const prequeued of [true,false]) {
    const {w, task, settings, sent, tick} = world(t, ["task_rescheduled","manager_rescheduled"]);
    await tick();
    await w.reschedule(201, "2030-04-10");
    if (prequeued) {settings.limits.quota.max=0; await tick();}
    settings.limits.quota.max=20;
    task.gaps.push("TASK_DEADLINE_HISTORY_INCOMPLETE");
    assert.equal((await tick()).sent,0);
    task.gaps=[];
    await tick(); await tick();
    assert.deepEqual(sent.map(m=>m.event).sort(),["manager_rescheduled","task_rescheduled"]);
    assert.equal(w.gateway.calls,1);
  }
});
