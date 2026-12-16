import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDemo } from "../../dist/demo.js";
import { seed } from "../../dist/api/synthetic.js";

const create={kind:"task.create",storyId:101,executionId:11,assignedTo:"alice",title:"测试日期与授权",deadline:"2030-02-01"};
const move={kind:"task.reschedule",taskId:201,deadline:"2030-03-04",reason:"复核依赖"};
const handoff={kind:"story.handoff",storyId:104,featureId:101,assignedTo:"bob"};
const submit={kind:"story.create",productId:1,title:"补齐空列表反馈",spec:"演示问题",verify:"结果可核实",assignedTo:"alice",category:"feature"};
function setup(t) {
  let now=Date.parse("2026-12-16T23:59:55+08:00");
  const rows=seed(), d=createDemo({rows,clock:()=>now});
  t.after(d.close);
  const call=async (name,input)=>(await d.invoke(name,input,d.tokens.alice)).body;
  const preview=(...changes)=>call("preview_operation",{changes,idempotencyKey:randomUUID()});
  const confirm=p=>call("confirm_operation",{opId:p.opId,proof:d.sign(p.data,"alice"),previewAck:true});
  const get=p=>call("get_operation",{opId:p.opId});
  const count=table=>d.store.db.prepare("SELECT COUNT(*) n FROM "+table).get().n;
  return {d,rows,call,preview,confirm,get,count,advance:ms=>now+=ms};
}
test("只能在实际目标执行匹配授权，不能借另一项执行的需求动作",async t=>{
  const {d,rows,preview}=setup(t);
  const exec=rows.find(r=>r.kind==="execution");
  rows.push({...exec,id:12});
  for (const row of rows) if(row.executionIds?.includes(11))row.executionIds.push(12);
  const grants=d.config.users[0].grants;
  const all=grants[0];
  grants.splice(0,grants.length,{...all,executionIds:[11]}, {...all,reads:["execution","member","task"],executionIds:[12]});
  const fr={...create,executionId:12};
  assert.equal((await preview(fr)).error?.code,"FORBIDDEN");
  rows.find(r=>r.id===201).executionId=12;
  assert.equal((await preview({kind:"task.relink",taskId:201,storyId:102})).error?.code,"FORBIDDEN");
  grants.push({...all,reads:["story"],executionIds:[12]});
  assert.equal((await preview(fr)).ok,true);
  assert.equal(d.gateway.calls,0);
});
test("新建前确定结果可读，不能用另一产品的读取权限拼接",async t=>{
  for(const [change,kind] of [[create,"task"],[submit,"story"]]){
    const {d,preview,call}=setup(t);
    const grant=d.config.users[0].grants[0];
    d.config.users[0].grants[1].actions=[];
    grant.reads=grant.reads.filter(r=>r!==kind);
    assert.equal((await preview(change)).error?.code,"FORBIDDEN");
    const caps=await call("capabilities",{});
    assert.equal(caps.data.actions.find(a=>a.kind===change.kind).access,"restricted");
    grant.reads.push(kind);
    const read=d.gateway.read.bind(d.gateway);
    d.gateway.read=async p=>({...await read(p),unavailable:[kind]});
    assert.equal((await preview(change)).error?.code,"SOURCE_UNAVAILABLE");
    assert.equal(d.gateway.calls,0);
  }
});
test("权限版本在写回读中变化，再恢复原状也不能回填成功或补发事件",async t=>{
  const {d,preview,confirm,get,count}=setup(t);
  const p=await preview(create);
  const read=d.gateway.read.bind(d.gateway);
  d.gateway.read=async u=>{const s=await read(u);if(d.gateway.calls)s.revision="revoked";return s};
  assert.equal((await confirm(p)).error?.code,"AUTH_CHANGED");
  d.gateway.read=read;
  const r=await get(p);
  assert.equal(r.data?.status,"unknown");
  assert.ok(r.gaps.includes("AUTH_CHANGED"));
  assert.equal(count("outbox"),0);
  assert.equal(d.gateway.calls,1);
});
test("新建受理仅有编号但首轮未见结果时不泄露编号，恢复可见后只回读一次",async t=>{
  const {d,preview,confirm,get,count}=setup(t);
  const read=d.gateway.read.bind(d.gateway);
  d.gateway.read=async u=>{const s=await read(u);s.rows=s.rows.filter(r=>r.title!==create.title);return s};
  const p=await preview(create);
  const first=await confirm(p);
  assert.equal(first.data?.status,"unknown");
  assert.equal(first.data.steps[0].id,undefined);
  assert.equal(count("outbox"),0);
  d.gateway.read=read;
  assert.equal((await get(p)).data.status,"confirmed");
  assert.equal((await confirm(p)).data.status,"confirmed");
  assert.equal(count("outbox"),1);
  assert.equal(d.gateway.calls,1);
});
test("未知创建的模板预计工时和显式相同工时只能派发一次",async t=>{
  const {d,preview,confirm}=setup(t);
  let n=0;d.gateway.write=async()=>{n++;return {status:"unknown"}};
  assert.equal((await confirm(await preview({...create,templateTaskId:201}))).data.status,"unknown");
  assert.equal((await confirm(await preview({...create,estimate:4}))).error?.code,"PENDING_RESULT");
  assert.equal(n,1);
  await confirm(await preview({...create,estimate:5}));
  assert.equal(n,2);
});
test("同一任务两次不同改期并发，服务内不会派发两个基于同一旧日期的 PUT",async t=>{
  const {d,preview,confirm}=setup(t);
  const first=await preview(move), second=await preview({...move,deadline:"2030-03-06"});
  const write=d.gateway.write.bind(d.gateway);
  let enter,release,n=0;
  const started=new Promise(r=>enter=r), wait=new Promise(r=>release=r);
  d.gateway.write=async(...args)=>{n++;if(n===1){enter();await wait;}return write(...args)};
  const running=confirm(first);
  await started;
  try {
    const racing=await confirm(second);
    assert.equal(racing.error?.code,"PENDING_RESULT");
    assert.equal(n,1);
  } finally {release();await running;}
  assert.equal((await confirm(second)).error?.code,"PLAN_STALE");
});
test("最后一次核验跨越上海午夜时，不得把不同的预计开始日期发给上游",async t=>{
  const {d,preview,confirm,advance}=setup(t);
  const p=await preview(create);
  const check=d.gateway.check.bind(d.gateway);
  d.gateway.check=async principal=>{const v=await check(principal);advance(7000);return v};
  const result=await confirm(p);
  assert.equal(d.gateway.calls,0);
  assert.equal(result.data?.steps[0].code,"PLAN_STALE");
});
test("正式草稿查重含已关闭候选且在确认前重查，不带出他产品标题",async t=>{
  const {rows,preview,confirm,d}=setup(t);
  rows.find(r=>r.id===103).title=" 补齐 空列表反馈";
  rows.find(r=>r.id===108).title=submit.title;
  const p=await preview(submit);
  const warnings=p.data.targets[0].warnings.join(" ");
  assert.match(warnings,/#101/);assert.match(warnings,/#103/);assert.doesNotMatch(warnings,/#108/);
  rows.find(r=>r.id===103).title="不同标题";
  assert.equal((await confirm(p)).error?.code,"PLAN_STALE");
  assert.equal(d.gateway.calls,0);
});
test("评审任务完成、标题改成评审、退回和旧版本不能单独作为通过结论",async t=>{
  const {rows,preview,confirm}=setup(t);
  const story=rows.find(r=>r.id===104), task=rows.find(r=>r.id===203);
  const granted={version:1,actionId:8,result:"pass"};
  for (const review of [undefined,{...granted,result:"pending"},{...granted,result:"reject"},{...granted,actionId:null},{...granted,version:2}]){
    story.review=review;
    assert.equal((await preview(handoff)).error?.code,"REVIEW_UNVERIFIED");
  }
  story.review=granted;
  task.type="design"; task.title="【评审】仅改名";
  assert.equal((await preview(handoff)).ok,false);
  task.type="review";task.title="核验记录";
  const valid=await preview(handoff);
  assert.equal(valid.ok,true);
  story.review={...granted,result:"reject"};
  assert.equal((await confirm(valid)).error?.code,"REVIEW_UNVERIFIED");
  story.review={...granted,actionId:9};
  assert.equal((await confirm(valid)).error?.code,"PLAN_STALE");
});
test("改期必须披露原因，备注失败和未知独立保留，重放不重发",async t=>{
  for(const status of ["accepted","unknown","failed"]){
    const {d,preview,confirm,get}=setup(t);
    const {reason,...empty}=move;
    assert.equal((await preview(empty)).error?.code,"INVALID_INPUT");
    const p=await preview(move);
    let calls=0;
    d.gateway.comment=async (u,id,text,actionId,check)=>{
      check();calls++;
      assert.equal(id,201);assert.equal(text,reason);assert.ok(actionId>0);
      assert.equal(d.gateway.calls,1);
      return {status,...(status==="accepted"?{id:10001}:{})};
    };
    const result=await confirm(p);
    assert.equal(result.data.status,"confirmed");
    assert.equal(result.data.steps[0].commentStatus,status);
    assert.ok(result.data.steps[0].actionId>0);
    assert.equal((await get(p)).data.steps[0].commentStatus,status);
    await confirm(p);
    assert.equal(calls,1);assert.equal(d.gateway.calls,1);
  }
});
