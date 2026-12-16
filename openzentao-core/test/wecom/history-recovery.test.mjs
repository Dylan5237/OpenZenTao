import test from "node:test";
import assert from "node:assert/strict";
import { createWorld, demoSettings, randomUUID } from "./_helper.mjs";
import { Wecom } from "../../dist/wecom/index.js";
import { Application } from "../../dist/services/application.js";

const gap = "TASK_DEADLINE_HISTORY_INCOMPLETE";
const date = "2030-04-08";
const pending = w => w.store.db.prepare("SELECT count(*) n FROM outbox WHERE processed=0").get().n;

test("已撤权的部分批次只由原渠道处置，另一渠道不得提前消费已确认的步骤",async t=>{
  const w=createWorld();t.after(()=>w.close());
  const s=demoSettings();s.channel="wecom";
  s.app={corpId:"demo",agentId:100001,workbenchUrl:"https://workbench.example.test/"};
  for(const r of s.recipients)r.events=["task_rescheduled","design_handoff"];
  let sent=0;
  const channel=new Wecom(w.store,w.auth,()=>s,{name:"wecom-app",async send(){sent++;throw Error("unexpected send");}});
  assert.ok(channel.eventSource());
  const app=new Application(w.store,w.auth,channel);
  const call=async(name,input)=>(await app.invoke(name,input,w.tokens.alice)).body;
  const user=w.config.users.find(u=>u.account==="alice"&&u.purpose==="personal");
  const comment=w.gateway.comment.bind(w.gateway);
  w.gateway.comment=async(...args)=>{const r=await comment(...args);user.epoch++;return r;};
  const changes=[{kind:"task.reschedule",taskId:201,reason:"synthetic",deadline:date},
    {kind:"story.handoff",storyId:104,featureId:101,assignedTo:"bob"}];
  const p=await call("preview_operation",{changes,idempotencyKey:randomUUID()});
  assert.ok(p.ok);
  assert.equal((await call("confirm_operation",{opId:p.opId,previewAck:true,proof:w.sign(p.data,"alice")})).ok,false);
  const op=JSON.parse(w.store.db.prepare("SELECT record FROM operations WHERE id=?").get(p.opId).record);
  assert.equal(op.notificationSource,channel.eventSource());
  assert.ok(op.revoked);assert.equal(op.steps[0].status,"confirmed");
  assert.equal(pending(w),1);
  const other=await w.wecom.tick();
  assert.equal(pending(w),1);
  assert.equal(other.sent,0);
  assert.ok(!other.gaps.includes("OUTBOX_PARTIAL"));
  assert.equal((await channel.tick()).sent,0);
  assert.equal(pending(w),0);
  assert.equal(sent,0);
});

async function interrupted(t,prime=true){
  const s=demoSettings();s.schedule={defaults:{quiet:null}};
  for(const r of s.recipients)r.events=["task_rescheduled","manager_rescheduled"];
  s.recipients[0].manages=[{kind:"product",productId:1}];
  const w=createWorld({settings:s});t.after(()=>w.close());
  const task=w.gateway.data.find(r=>r.kind==="task"&&r.id===201);
  const write=w.gateway.write.bind(w.gateway);
  w.gateway.write=async(...args)=>{
    const result=await write(...args);
    task.gaps.push(gap);
    return result;
  };
  if(prime)await w.wecom.tick();
  w.advance(2000);
  const receipt=await w.reschedule(201,date);
  assert.equal(receipt.data.steps[0].actionId,undefined);
  assert.equal(receipt.data.steps[0].commentStatus,"not_sent");
  assert.equal((await w.wecom.tick()).sent,0);
  assert.equal(pending(w),1);
  task.gaps=[];
  return {w,task,receipt};
}

test("改期已回读但原生历史临时缺失，恢复后按同一动作发送本人和管理者各一条，绝不补写备注",async t=>{
  for(const prime of [true,false]){
    const {w,task,receipt}=await interrupted(t,prime);
    w.advance(4000);
    await w.wecom.tick();await w.wecom.tick();
    assert.equal(pending(w),0);
    assert.deepEqual(w.transport.sent.map(m=>m.account+":"+m.event).sort(),
      ["alice:task_rescheduled","bob:manager_rescheduled"]);
    const notices=(await w.call("list_notifications",{},"bob")).data.items;
    assert.equal(notices[0].reason,"合成排期依赖");
    assert.equal(notices[0].actionId,task.deadlineEvents.at(-1).actionId);
    assert.equal(task.deadlineEvents.at(-1).reason,null);
    assert.equal(w.gateway.calls,1);
    const after=await w.call("get_operation",{opId:receipt.opId});
    assert.deepEqual(after.data.steps,receipt.data.steps);
    const open=w.store.db.prepare("SELECT count(*) n FROM wecom_attention WHERE code=? AND resolved IS NULL").get(gap);
    assert.equal(open.n,0);
  }
});

test("恢复时不能把不明、他人、过时或多次往返的原生历史归给已签署改期",async t=>{
  for(const failure of ["missing","other","late","old","changed","multiple"]){
    const {w,task}=await interrupted(t);
    const event=task.deadlineEvents[0];
    if(failure==="missing")task.deadlineEvents=[];
    if(failure==="other")event.actor="bob";
    if(failure==="old")event.at-=10000;
    if(failure==="late")event.at+=10000;
    if(failure==="changed")event.from="2030-03-02";
    if(failure==="multiple")task.deadlineEvents.push({...event,actionId:2,from:event.to,to:event.from},{...event,actionId:3});
    w.advance(20000);
    await w.wecom.tick();await w.wecom.tick();
    assert.ok(!w.transport.sent.some(m=>m.event==="task_rescheduled"),failure);
    const notices=(await w.call("list_notifications",{},"bob")).data.items;
    assert.ok(!notices.some(m=>m.reason==="合成排期依赖"),failure);
    assert.equal(w.gateway.calls,1);
  }
});

test("缺历史期间撤销接收用途，证据恢复后本人也不能收到旧提醒",async t=>{
  const {w}=await interrupted(t);
  w.config.users.find(u=>u.account==="alice"&&u.purpose==="recipient").grants=[];
  await w.wecom.tick();
  assert.equal(w.transport.sent.filter(m=>m.account==="alice").length,0);
  assert.equal(pending(w),0);
});

test("旧改期历史断链或预览时缺口不能用相同日期补出归属",async t=>{
  for(const mode of ["stable","noBaseline","broken"]){
    const s=demoSettings();s.schedule={defaults:{quiet:null}};
    for(const r of s.recipients)r.events=["task_rescheduled"];
    const w=createWorld({settings:s});t.after(()=>w.close());
    const task=w.gateway.data.find(r=>r.id===201);
    task.deadlineEvents=[{actionId:20,at:w.now()-10000,from:"2030-02-01",to:task.deadline,actor:"alice",reason:null}];
    if(mode==="noBaseline")task.gaps=[gap];
    await w.wecom.tick();
    const write=w.gateway.write.bind(w.gateway);
    w.gateway.write=async(...args)=>{const result=await write(...args);task.gaps=[gap];return result;};
    const result=await w.reschedule(201,date);
    assert.equal(result.data.steps[0].commentStatus,"not_sent");
    if(mode==="broken")task.deadlineEvents.shift();
    task.gaps=[];
    await w.wecom.tick();await w.wecom.tick();
    assert.equal(w.transport.sent.length,mode==="stable"?1:0);
  }
});

test("预览和回读均缺历史，后续明确空历史也不能凭截止日生成新回执",async t=>{
  const s=demoSettings();s.schedule={defaults:{quiet:null}};
  for(const r of s.recipients)r.events=["task_rescheduled"];
  const w=createWorld({settings:s});t.after(()=>w.close());
  const task=w.gateway.data.find(r=>r.id===201);
  task.gaps=[gap];
  await w.wecom.tick();
  const result=await w.reschedule(201,date);
  assert.equal(result.data.steps[0].commentStatus,"not_sent");
  task.gaps=[];task.deadlineEvents=[];
  const tick=await w.wecom.tick();
  assert.equal(tick.sent,0);
  assert.ok(tick.gaps.includes(gap));
  assert.equal((await w.wecom.tick()).sent,0);
  assert.equal((await w.call("list_notifications",{})).data.total,0);
});

test("旧格式待投递记录缺动作编号不再发送，已受理记录才可作历史查阅",async t=>{
  for(const accepted of [false,true]){
    const s=demoSettings();s.schedule={defaults:{quiet:null}};s.limits.quota.max=accepted?20:0;
    for(const r of s.recipients)r.events=["task_rescheduled"];
    const w=createWorld({settings:s});t.after(()=>w.close());
    await w.reschedule(201,date);await w.wecom.tick();
    const row=w.store.db.prepare("SELECT ref FROM wecom_messages WHERE account='alice'").get();
    w.store.db.prepare("UPDATE wecom_messages SET event_state=? WHERE ref=?")
      .run(JSON.stringify({kind:"task_rescheduled",deadline:date}),row.ref);
    w.gateway.data.find(r=>r.id===201).deadlineEvents=[];
    s.limits.quota.max=20;
    assert.equal((await w.wecom.tick()).sent,0);
    assert.equal((await w.call("open_link",{ref:row.ref})).ok,accepted);
  }
});

test("管理者接收投影的动作操作者或发生时间与采集不一致，停发且不展示签署原因",async t=>{
  for(const conflict of ["actor","at"]){
    const {w}=await interrupted(t);
    const read=w.gateway.read.bind(w.gateway);
    let mismatch=true;
    w.gateway.read=async p=>{
      const snap=await read(p);
      if(mismatch && p.account==="bob" && p.purpose==="recipient"){
        const event=snap.rows.find(r=>r.id===201&&r.kind==="task").deadlineEvents.at(-1);
        if(conflict==="actor")event.actor="bob";
        else event.at-=1000;
      }
      return snap;
    };
    await w.wecom.tick();
    assert.deepEqual(w.transport.sent.map(m=>m.account),["alice"],conflict);
    const list=async()=> (await w.call("list_notifications",{},"bob")).data.items;
    assert.equal((await list()).length,0);
    mismatch=false;
    await w.wecom.tick();
    const [notice]=await list();
    assert.equal(notice.reason,"合成排期依赖");
    assert.equal(w.transport.sent.length,2);
    mismatch=true;
    assert.equal((await list()).length,0);
    assert.equal((await w.call("open_link",{ref:notice.ref},"bob")).ok,false);
    assert.equal((await w.wecom.tick()).sent,0);
  }
});
