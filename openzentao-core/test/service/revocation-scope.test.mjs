import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDemo } from "../../dist/demo.js";
import { seed } from "../../dist/api/synthetic.js";
import { changed } from "../../dist/core/trust.js";

function setup(t) {
  const rows=seed();
  const d=createDemo({rows,clock:()=>Date.parse("2026-12-16T09:00:00+08:00")});
  t.after(d.close);
  const call=async (name,input)=>(await d.invoke(name,input,d.tokens.alice)).body;
  const preview=change=>call("preview_operation",{changes:[change],idempotencyKey:randomUUID()});
  const confirm=p=>call("confirm_operation",{opId:p.opId,proof:d.sign(p.data,"alice"),previewAck:true});
  const get=p=>call("get_operation",{opId:p.opId});
  return {d,rows,call,preview,confirm,get,grants:d.config.users[0].grants};
}
const change={kind:"task.create",storyId:101,executionId:11,assignedTo:"alice",title:"延迟回执",deadline:"2030-03-01"};
test("正在派发时另一请求证实撤权，随后权限恢复仍不得交付回执或触发事件",async t=>{
  const {d,preview,confirm,get}=setup(t);
  const p=await preview(change);
  const read=d.gateway.read.bind(d.gateway), write=d.gateway.write.bind(d.gateway);
  const gate=Promise.withResolvers(),entered=Promise.withResolvers();
  d.gateway.write=async (...args)=>{const ack=await write(...args);entered.resolve();await gate.promise;return ack};
  const sent=confirm(p);
  await entered.promise;
  try{
    d.gateway.read=async()=>changed();
    assert.equal((await get(p)).error?.code,"AUTH_CHANGED");
  }finally{d.gateway.read=read;gate.resolve()}
  assert.equal((await sent).error?.code,"AUTH_CHANGED");
  const next=await get(p);
  assert.equal(next.data?.status,"unknown");
  assert.ok(next.gaps.includes("AUTH_CHANGED"));
  assert.equal(next.data.steps[0].id,undefined);
  assert.equal(d.store.db.prepare("SELECT COUNT(*) n FROM outbox").get().n,0);
  await confirm(p);assert.equal(d.gateway.calls,1);
});
test("首次查单读取即拒绝，不能在恢复授权后补交延迟创建",async t=>{
  const {d,preview,confirm,get}=setup(t);
  const read=d.gateway.read.bind(d.gateway);
  d.gateway.read=async p=>{const s=await read(p);s.rows=s.rows.filter(r=>r.title!==change.title);return s};
  const p=await preview(change);
  assert.equal((await confirm(p)).data.status,"unknown");
  d.gateway.read=async()=>changed();
  assert.equal((await get(p)).error?.code,"AUTH_CHANGED");
  d.gateway.read=read;
  const r=await get(p);
  assert.equal(r.data.status,"unknown");
  assert.equal(r.data.steps[0].id,undefined);
  assert.ok(r.gaps.includes("AUTH_CHANGED"));
  assert.equal(d.store.db.prepare("SELECT COUNT(*) n FROM outbox").get().n,0);
});
test("需求指派和设计移交不能借另一个执行的接收人、功能需求和评审证据",async t=>{
  const {rows,grants,preview}=setup(t);
  const all=grants[0];
  grants.splice(0,grants.length,{...all,executionIds:[11]}, {...all,actions:[],executionIds:[12]});
  rows.push({...rows.find(r=>r.kind==="execution"),id:12});
  const receiver=rows.find(r=>r.kind==="member" && r.account==="bob");
  receiver.executionIds=[12];
  const assignment={kind:"story.assign",storyId:106,assignedTo:"bob"};
  const transfer={kind:"story.handoff",storyId:104,featureId:101,assignedTo:"bob"};
  assert.equal((await preview(assignment)).error?.code,"FORBIDDEN");
  assert.equal((await preview(transfer)).error?.code,"FORBIDDEN");
  receiver.executionIds=[11,12];
  assert.equal((await preview(assignment)).ok,true);
  assert.equal((await preview(transfer)).ok,true);
  rows.find(r=>r.id===101).executionIds=[12];
  assert.equal((await preview(transfer)).error?.code,"FORBIDDEN");
  rows.find(r=>r.id===101).executionIds=[11,12];
  rows.find(r=>r.id===104).executionIds=[11,12];
  rows.find(r=>r.id===203).executionId=12;
  assert.equal((await preview(transfer)).ok,false);
});
test("仅因当前负责获得可见性时拒绝明知会失去结果可见性的转派",async t=>{
  const {rows,grants,preview,d}=setup(t);
  const all=grants[0];
  grants.splice(0,grants.length,{...all,mineOnly:true},{...all,actions:[],reads:["execution","member","story"]});
  rows.find(r=>r.id===201).openedBy="bob";
  assert.equal((await preview({kind:"task.assign",taskId:201,assignedTo:"bob"})).error?.code,"FORBIDDEN");
  assert.equal(d.gateway.calls,0);
});
test("其他产品可查任务不让本产品的未知进度变成零，隐藏执行保留覆盖缺口",async t=>{
  const {rows,grants,call}=setup(t);
  grants[0].reads=grants[0].reads.filter(k=>k!=="task");
  const query=async()=> (await call("query_stories",{productId:1})).data.items.find(r=>r.id===101);
  const missing=await query();
  assert.equal(missing.leafTaskCount,null);
  assert.ok(missing.gaps.includes("TASK_PROGRESS_UNAVAILABLE"));
  grants[0].reads.push("task");
  rows.find(r=>r.kind==="product" && r.id===1).gaps.push("TASK_PROGRESS_PARTIAL");
  const partial=await query();
  assert.ok(partial.gaps.includes("TASK_PROGRESS_PARTIAL"));
  assert.equal(partial.leafTaskCount,1);
});

test("并发查单发现对象动作已撤销，即使仍可读也要冻结正在派发的请求",async t=>{
  const {rows,d,preview,confirm,get}=setup(t);
  const submitted=await preview(change);
  const exec=rows.find(r=>r.kind==="execution"), allowed=exec.allowed;
  const write=d.gateway.write.bind(d.gateway);
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  d.gateway.write=async(...args)=>{const ack=await write(...args);started.resolve();await gate.promise;return ack};
  const result=confirm(submitted);
  await started.promise;
  try{
    exec.allowed=[];
    assert.equal((await get(submitted)).error?.code,"AUTH_CHANGED");
  }finally{exec.allowed=allowed;gate.resolve()}
  assert.equal((await result).error?.code,"AUTH_CHANGED");
  assert.ok((await get(submitted)).gaps.includes("AUTH_CHANGED"));
  assert.equal(d.store.db.prepare("SELECT COUNT(*) n FROM outbox").get().n,0);
});
test("改期受理到回读之间已被转派，不补写原负责人的备注或回执",async t=>{
  const {rows,d,preview,confirm,get}=setup(t);
  const p=await preview({kind:"task.reschedule",taskId:201,deadline:"2030-03-04",reason:"核验"});
  const write=d.gateway.write.bind(d.gateway);
  const task=rows.find(r=>r.id===201);
  let comments=0;
  d.gateway.comment=async()=>{comments++;return {status:"accepted"}};
  d.gateway.write=async(...args)=>{const ack=await write(...args);task.assignedTo="bob";return ack};
  const res=await confirm(p);
  assert.equal(res.data.status,"unknown");
  task.assignedTo="alice";
  assert.ok((await get(p)).gaps.includes("AUTH_CHANGED"));
  assert.equal(comments,0);
  assert.equal(d.store.db.prepare("SELECT COUNT(*) n FROM outbox").get().n,0);
});
test("同一条需求指派授权须同时包含接收人和指派后的目标",async t=>{
  const {rows,grants,preview,d}=setup(t);
  const story=rows.find(r=>r.id===106);
  story.executionIds=[11,12];
  const grant=grants[0];
  grants.splice(0,grants.length,{...grant,mineOnly:true,executionIds:[11]},
    {...grant,executionIds:[12]},{...grant,executionIds:[11],reads:["member"],actions:[]});
  assert.equal((await preview({kind:"story.assign",storyId:106,assignedTo:"bob"})).error?.code,"FORBIDDEN");
  assert.equal(d.gateway.calls,0);
});
test("原生先隐藏关联、多人责任缺失及另一产品批量编号不能变成完整进度",async t=>{
  const {rows,call}=setup(t);
  const plan=rows.find(r=>r.kind==="plan");
  plan.storyIds=[];plan.gaps=["STORY_UNVERIFIED"];
  const plans=await call("query_plans",{productId:1});
  assert.ok(plans.data.items[0].gaps.includes("TASK_PROGRESS_PARTIAL"));
  const task=rows.find(r=>r.id===201);
  task.mode="multi";task.gaps=["TASK_TEAM_UNVERIFIED"];
  const members=await call("query_members",{productId:1});
  assert.ok(members.data.items.every(r=>r.gaps.includes("TASK_TEAM_UNVERIFIED")));
  rows.push({...task,id:250,productId:2,mode:"single"});
  for(const method of ["my_work","query_tasks"]){
    const result=await call(method,{productId:1,ids:[201,250],...(method==="my_work"?{kind:"task"}:{})});
    assert.equal(result.error?.code,"NOT_VISIBLE");
  }
});
