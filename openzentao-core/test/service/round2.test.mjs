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
  task.reviewActionId=granted.actionId;
  task.type="design"; task.title="【评审】仅改名";
  assert.equal((await preview(handoff)).ok,false);
  task.type="review";task.title="核验记录";
  const valid=await preview(handoff);
  assert.equal(valid.ok,true);
  story.review={...granted,result:"reject"};
  assert.equal((await confirm(valid)).error?.code,"REVIEW_UNVERIFIED");
  story.review={...granted,actionId:9};
  task.reviewActionId=9;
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

test("查重超过十项时可按其余编号下钻，换号或改动末项标题需重新预览", async t => {
  const {rows, preview, confirm, d, call} = setup(t);
  const story = rows.find(r => r.id === 101);
  const candidate = {...submit, title: "测试查重边界"};
  for (let i = 0; i < 11; i++) rows.push({...story, title: candidate.title + i, id: 700 + i});
  const p = await preview(candidate);
  const last = rows.at(-1);
  last.id = 811;
  assert.equal((await confirm(p)).error?.code, "PLAN_STALE");
  const another = await preview(candidate);
  const check = another.data.targets[0].before.duplicateCheck;
  assert.equal(check.total, 11);
  assert.equal(check.matches.length, 10);
  assert.deepEqual(check.moreIds, [811]);
  const details = await call("query_stories", {productId: 1, ids: check.moreIds});
  assert.equal(details.data.items[0].title, last.title);
  last.title += "（重命名）";
  assert.equal((await confirm(another)).error?.code, "PLAN_STALE");
  assert.equal(d.gateway.calls, 0);
});

test("正式提需查重披露来源缺口，确认材料包含待提交正文与验收标准", async t => {
  const {preview, confirm, d} = setup(t);
  const read = d.gateway.read.bind(d.gateway);
  d.gateway.read = async p => ({...await read(p), gaps: ["STORY_SCOPE_INCOMPLETE"]});
  const content = {...submit, title:"范围测试新条目"};
  const p = await preview(content);
  assert.deepEqual(p.data.changes[0], content);
  assert.notEqual((await preview({...content, verify:"另一标准"})).data.digest, p.data.digest);
  assert.notEqual((await preview({...content, spec:"另一正文"})).data.digest, p.data.digest);
  assert.equal(p.data.targets[0].before.duplicateCheck.total, 0);
  assert.match(p.data.targets[0].warnings.join(" "), /STORY_SCOPE_INCOMPLETE/);
  d.gateway.read = read;
  assert.equal((await confirm(p)).error?.code, "PLAN_STALE");
  assert.equal(d.gateway.calls, 0);
});

test("同版本的二次评审不能沿用上一轮的评审任务", async t => {
  const {rows, preview, confirm, d} = setup(t);
  const story = rows.find(r => r.id === 104), task = rows.find(r => r.id === 203);
  const former = await preview(handoff);
  assert.equal(former.ok, true);
  story.review.actionId++;
  assert.equal((await preview(handoff)).error?.code, "REVIEW_NOT_COMPLETED");
  task.reviewActionId = story.review.actionId;
  assert.equal((await confirm(former)).error?.code, "PLAN_STALE");
  assert.equal((await preview(handoff)).ok, true);
  delete task.reviewActionId;
  assert.equal((await preview(handoff)).error?.code, "REVIEW_NOT_COMPLETED");
  assert.equal(d.gateway.calls, 0);
});

test("受限列表不把已知存在子任务的旧父记录当作单人叶子，个人改期与模板均拒绝", async t => {
  const {rows, call, d, preview} = setup(t);
  const row = rows.find(r => r.id === 201);
  delete row.isParent;
  rows.push({...row, id: 270, title:"另一项", assignedTo:"bob", openedBy:"bob", parentId:201});
  const grant = d.config.users[0].grants[0];
  const restricted = {...grant, reads:["task"], mineOnly:true};
  grant.reads = grant.reads.filter(kind => kind !== "task");
  d.config.users[0].grants.push(restricted);
  const detail = await call("get_detail", {kind:"task", id:201});
  assert.equal(detail.data.isParent, true);
  assert.equal((await preview(move)).error?.code, "TASK_MULTI");
  assert.equal((await preview({...create, templateTaskId:201})).error?.code, "TEMPLATE_INVALID");
  assert.equal(d.gateway.calls, 0);
});

test("只核验本人身份时不读取全部业务行，仍核实原生身份、撤权和在途过期", async t => {
  for (const state of ["ok", "changed", "expired", "revoked"]) {
    const {d, call, advance} = setup(t);
    const me = d.config.users[0];
    const read = d.gateway.read.bind(d.gateway), check = d.gateway.check.bind(d.gateway);
    let loads=0, checks=0;
    d.gateway.read = async p => { loads++; return read(p); };
    d.gateway.check = async p => {
      checks++;
      const identity = await check(p);
      if (state === "changed") identity.account = "bob";
      if (state === "expired") advance(me.expiresAt - Date.parse("2026-12-16T23:59:55+08:00") + 1);
      if (state === "revoked") me.epoch++;
      return identity;
    };
    const result = await call("whoami", {});
    assert.equal(result.ok, state === "ok", state);
    assert.equal(result.data?.account, state === "ok" ? "alice" : undefined);
    assert.equal(loads, 0);
    assert.equal(checks, 1);
  }
});
