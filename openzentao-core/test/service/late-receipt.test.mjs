import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDemo } from "../../dist/demo.js";
import { seed } from "../../dist/api/synthetic.js";

const start=Date.UTC(2026,11,16);
const move={kind:"task.reschedule",reason:"合成排期依赖",taskId:201,deadline:"2027-02-16"};
function fixture(t) {
  let now=start;
  const rows=seed(),d=createDemo({rows,clock:()=>now});
  t.after(d.close);
  const call=async (name,input)=>(await d.invoke(name,input,d.tokens.alice)).body;
  const preview=(...changes)=>call("preview_operation",{idempotencyKey:randomUUID(),changes});
  const confirm=p=>call("confirm_operation",{opId:p.opId,previewAck:true,proof:d.sign(p.data,"alice")});
  const events=()=>d.store.db.prepare("select created from outbox").all();
  const waitForReadback=async () => {
    const p=await preview(move);
    const read=d.gateway.read.bind(d.gateway);
    d.gateway.read=async principal=>{
      const view=await read(principal);
      if(d.gateway.calls) view.rows.find(r=>r.kind==="task" && r.id===201).deadline="2030-03-01";
      return view;
    };
    const result=await confirm(p);
    assert.equal(result.data.status,"unknown");
    assert.deepEqual(events(),[]);
    d.gateway.read=read;
    return p.opId;
  };
  return {d,rows,preview,confirm,call,events,waitForReadback,advance:ms=>now+=ms};
}
test("没有实际变化的提交不能触发改期回执、写记录或空操作",async t=>{
  const {d,preview,events}=fixture(t);
  const noop=[
    {...move,deadline:"2030-03-01"},
    {kind:"task.assign",taskId:201,assignedTo:"alice"},
    {kind:"task.relink",taskId:201,storyId:101},
    {kind:"story.assign",storyId:101,assignedTo:"bob"},
    {kind:"story.edit",storyId:101,title:"补齐空列表反馈",spec:"合成验收范围",verify:"可独立核对"}
  ];
  for(const c of noop)assert.equal((await preview(c)).error?.code,"NO_CHANGE",c.kind);
  assert.equal(d.gateway.calls,0);
  assert.deepEqual(events(),[]);
});
test("旧会话有可信回执但回读延迟，授权变更后不得补发事件或确认旧结果",async t=>{
  const {d,waitForReadback,call,events}=fixture(t);
  const opId=await waitForReadback();
  d.config.users[0].epoch++;
  d.config.users[0].grants[0].actions=[];
  const result=await call("get_operation",{opId});
  assert.equal(result.data.status,"unknown");
  assert.ok(result.gaps.includes("AUTH_CHANGED"));
  assert.equal(result.data.changes,undefined);
  assert.deepEqual(events(),[]);
});
test("延后查证的消息保留派发时刻，不能因延迟回读而重新获得有效期",async t=>{
  const {waitForReadback,call,events,advance}=fixture(t);
  const opId=await waitForReadback();
  advance(3600000);
  const result=await call("get_operation",{opId});
  assert.equal(result.data.status,"confirmed");
  assert.deepEqual(events().map(e=>e.created),[start]);
});

const create={kind:"task.create",storyId:101,executionId:11,assignedTo:"alice",title:"锁定回执",deadline:"2027-02-16"};
test("模板后续变化不能把与签署工时不符的写入回填为成功",async t=>{
  const {d,rows,preview,confirm,call,events}=fixture(t);
  const p=await preview({...create,templateTaskId:201});
  assert.equal(p.data.targets[0].before.template.estimate,4);
  const write=d.gateway.write.bind(d.gateway);
  d.gateway.write=async(...args)=>{
    const result=await write(...args);
    rows.find(r=>r.id===result.id).estimate=40;
    return result;
  };
  const result=await confirm(p);
  assert.equal(result.data.status,"unknown");
  rows.find(r=>r.id===201).estimate=40;
  assert.equal((await call("get_operation",{opId:p.opId})).data.status,"unknown");
  assert.deepEqual(events(),[]);
  rows.find(r=>r.id===result.data.steps[0].id).estimate=4;
  assert.equal((await call("get_operation",{opId:p.opId})).data.status,"confirmed");
  assert.equal(events().length,1);
});

for(const id of [11,101])test("目标对象撤去写权限后不能核实旧结果或补发事件 #"+id,async t=>{
  const {d,rows,preview,confirm,call,events}=fixture(t);
  const p=await preview(create);
  const write=d.gateway.write.bind(d.gateway);
  const object=rows.find(r=>r.id===id),old=object.allowed;
  let upstreamId;
  d.gateway.write=async(...args)=>{
    const result=await write(...args);
    upstreamId=result.id;
    if(id===11)object.allowed=[];
    else rows.find(r=>r.id===result.id).estimate=10;
    return result;
  };
  const result=await confirm(p);
  assert.equal(result.data.status,"unknown");
  if(id===11)assert.equal(result.data.steps[0].id,undefined);
  object.allowed=[];
  rows.find(r=>r.id===upstreamId).estimate=0;
  const again=await call("get_operation",{opId:p.opId});
  assert.equal(again.data.status,"unknown");
  assert.ok(again.gaps.includes("AUTH_CHANGED"));
  object.allowed=old;
  assert.equal((await call("get_operation",{opId:p.opId})).data.status,"unknown");
  assert.deepEqual(events(),[]);
});

const handoff={kind:"story.handoff",storyId:104,featureId:101,assignedTo:"bob"};
test("设计内容变更后，旧版本的评审不能用于移交",async t=>{
  const {preview,confirm,rows}=fixture(t);
  assert.equal((await preview(handoff)).ok,true);
  const changed=await confirm(await preview({kind:"story.edit",storyId:104,title:"新方案",spec:"重做",verify:"复核"}));
  assert.equal(changed.data.status,"confirmed");
  assert.equal((await preview(handoff)).error?.code,"REVIEW_UNVERIFIED");
  rows.find(r=>r.id===203).storyVersion=2;
  assert.equal((await preview(handoff)).error?.code,"REVIEW_UNVERIFIED");
  rows.find(r=>r.id===104).review={version:2,result:"pass",actionId:2};
  assert.equal((await preview(handoff)).error?.code,"REVIEW_NOT_COMPLETED");
  rows.find(r=>r.id===203).reviewActionId=2;
  assert.equal((await preview(handoff)).ok,true);
});
test("隐藏执行、单向关联、无版本或仅关闭的评审均不能移交",async t=>{
  const {preview,rows,d}=fixture(t);
  const grant=d.config.users[0].grants[0],reads=grant.reads;
  grant.reads=reads.filter(k=>k!=="execution");
  assert.equal((await preview(handoff)).ok,false);
  grant.reads=reads;
  const e=rows.find(r=>r.id===11),review=rows.find(r=>r.id===203);
  e.storyIds=e.storyIds.filter(id=>id!==104);
  assert.equal((await preview(handoff)).ok,false);
  e.storyIds.push(104);
  review.status="closed";
  assert.equal((await preview(handoff)).ok,false);
  review.status="done";
  delete review.storyVersion;
  assert.equal((await preview(handoff)).ok,false);
});
test("模板也须具备可读且双向关联的研发需求，历史记录不越权复用",async t=>{
  const {preview,rows,d}=fixture(t);
  d.config.users[0].grants[0].executionIds=[11];
  const task=rows.find(r=>r.id===201);
  for(const storyId of [107,104,null,103]){
    task.storyId=storyId;
    assert.equal((await preview({...create,templateTaskId:201})).ok,false,String(storyId));
  }
  task.storyId=101;
  assert.equal((await preview({...create,templateTaskId:201})).ok,true);
  rows.push({...task,id:220,parentId:201});
  assert.equal((await preview({...create,templateTaskId:201})).ok,false);
});
