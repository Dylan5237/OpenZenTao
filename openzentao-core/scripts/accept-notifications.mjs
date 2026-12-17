import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { getLab } from "./lab-context.mjs";
import { startLab } from "./lab-service.mjs";
import { loadRound2 } from "../ops/lab/round2-fixtures.mjs";
import { labUrl } from "../dist/api/native.js";
import { today } from "../dist/core/clock.js";

if(process.argv.length!==2)throw Error("No arguments allowed");
const {lab,channel,invoke,configure,alter,stop,store,dir,proof}=await startLab(true);
const {productId,executionId,planId}=lab.ids;
const evidence={runtime:"ZenTao OSS 22.6",mode:"isolated",wecom:"simulated",checks:[],
  fixtures:"insert-only synthetic data, not native write evidence",writes:"personal API, lab only"};
const check=label=>{evidence.checks.push(label);console.log("OK",label)};
const day=days=>today(Date.now()+days*86400000);
async function ok(name,input={},account="alice"){
  const r=await invoke(name,input,account);
  assert.ok(r.ok,name+" "+(r.error?.code??"no receipt"));return r;
}
const detail=async(kind,id,account)=>(await ok("get_detail",{kind,id,productId},account)).data;
const list=async account=>(await ok("list_notifications",{limit:100},account)).data.items;
const metrics=row=>[row.leafTaskCount,row.doneLeafTaskCount,row.openLeafTaskCount];
const measures=async()=>{
  const exec=await detail("execution",executionId),plan=await detail("plan",planId);
  const members=(await ok("query_members",{productId,limit:200})).data.items;
  const member=name=>members.find(m=>m.account===name);
  return [exec,plan,member("alice"),member("bob")].map(metrics);
};
const delta=(after,before)=>after.map((row,i)=>row.map((v,j)=>{assert.equal(typeof v,"number");return v-before[i][j]}));
const native=async (path,deadline)=>{
  const current=getLab();
  assert.equal(current.baseUrl,lab.baseUrl);
  assert.match(path,deadline?/^tasks\/[1-9]\d*$/:/^bugs\/[1-9]\d*$/);
  const response=await fetch(labUrl(current.baseUrl)+"/api.php/v1/"+path,{
    method:deadline?"PUT":"GET",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:{Token:current.accounts.alice.token,"Content-Type":"application/json"},
    ...(deadline?{body:JSON.stringify({deadline})}:{})});
  assert.equal(response.status,200);
  return response.json();
};
async function run(){
  configure(s=>{
    const [a,b]=s.recipients;
    a.events=["manager_rescheduled","task_rescheduled"];
    a.manages=[{kind:"product",productId}];delete a.feedback;
    b.events=["manager_rescheduled","bug_accepted","bug_release_check"];
    b.manages=[{kind:"execution",executionId},{kind:"people",accounts:["alice"]}];
    s.recipients.push({account:"external",externalId:"external.simulated",productIds:[productId],events:["bug_accepted"],
      feedback:{minimalOnly:true,verifiedAliases:["sample-a"],validUntil:Date.now()+86400000}});
    s.schedule={defaults:{quiet:null}};
  });
  const base=await channel.tick();
  assert.equal(base.sent,0);assert.deepEqual(base.gaps,[]);
  const before=await measures();
  const probe=loadRound2();
  const story=await detail("story",probe.storyId);
  assert.deepEqual(metrics(story),[1,1,0]);
  assert.ok(story.gaps.includes("TASK_CLOSE_REASON_UNKNOWN"));
  const tasks=(await ok("query_tasks",{productId,storyId:probe.storyId})).data.items;
  assert.equal(tasks.length,4);
  assert.deepEqual(tasks.map(t=>t.id).sort((a,b)=>a-b),probe.taskIds);
  const multi=await detail("task",probe.multiId),linear=await detail("task",probe.linearId);
  assert.deepEqual(multi.responsibleAccounts.sort(),["alice","bob"]);
  assert.deepEqual(linear.responsibleAccounts,["bob"]);
  assert.equal(multi.storyId,null);assert.equal(linear.storyId,null);
  evidence.progress={story:metrics(story),detailRows:tasks.length,deltaExecutionPlanAliceBob:delta(await measures(),before)};
  assert.deepEqual(evidence.progress.deltaExecutionPlanAliceBob,[[3,1,2],[1,1,0],[2,1,1],[2,0,2]]);
  check("effective leaves, canceled/closed reason gaps, parallel and sequential owners across 4 views");
  const raw=await native("bugs/"+probe.releasedBugId);
  evidence.feedbackApi=raw.feedbackBy==="sample-b,sample-a,sample-b"?"exact":"not_exposed";
  const result=await channel.tick();
  assert.ok(result.gaps.includes("FEEDBACK_MISSING"),JSON.stringify(result));
  const receipts=store.db.prepare("SELECT account,event_kind event,object_id id,status FROM wecom_messages WHERE object_kind='bug'").all();
  assert.equal(receipts.length,6,JSON.stringify(result));
  assert.ok(receipts.every(m=>m.status==="accepted" && m.account!=="alice" && m.id!==probe.missingBugId));
  assert.equal(receipts.filter(m=>m.account==="external").length,2);
  const feedback=await list("bob");
  const pub=feedback.find(r=>r.event==="bug_release_check");
  assert.equal(pub.objectId,probe.releasedBugId);
  assert.equal(feedback.filter(r=>r.event==="bug_accepted").length,3);
  assert.equal(feedback.filter(r=>r.event==="bug_release_check").length,1);
  const released=(await ok("open_link",{ref:pub.ref},"bob")).data;
  assert.ok(released.officiallyReleased && released.resolved && released.releaseIds.includes(probe.releaseId));
  assert.equal(released.resolvedBuildId,probe.buildId);
  assert.equal(released.acceptance,"unverified");assert.equal(released.accepted,null);
  assert.equal(released.feedbackBy,undefined);assert.equal(released.openedBy,"alice");
  assert.equal((await invoke("open_link",{ref:pub.ref})).ok,false);
  const unreleased=await detail("bug",probe.unreleasedBugId,"bob");
  assert.ok(unreleased.resolved && !unreleased.officiallyReleased && unreleased.gaps.includes("RELEASE_UNVERIFIED"));
  evidence.feedback={accepted:5,verifiedReleaseSimulation:1,unverifiedAcceptance:true,noCreatorFallback:true};
  check("native feedbackBy, two recipients including minimal, distinct opener, release and re-authentication");
  const created=await ok("preview_operation",{idempotencyKey:randomUUID(),changes:[{
    kind:"task.create",storyId:probe.storyId,executionId,title:"验收改期 "+randomUUID().slice(0,8),
    assignedTo:"alice",deadline:day(25),estimate:1}]});
  const step=(await ok("confirm_operation",proof(created))).data.steps[0];
  assert.equal(step.status,"confirmed");
  const id=step.id;
  for(const deadline of [day(15),day(30)]){
    const res=await native("tasks/"+id,deadline);
    assert.equal(Number(res.id),id);assert.equal(res.deadline,deadline);
  }
  const tick=await channel.tick();
  assert.equal(tick.accepted,4,JSON.stringify(tick));
  for(const account of ["alice","bob"]){
    const events=(await list(account)).filter(r=>r.objectId===id&&r.event==="manager_rescheduled");
    assert.deepEqual(events.map(e=>e.direction).sort(),["earlier","later"]);
    assert.ok(events.every(e=>e.reason==="未填写（禅道原生修改）"));
    assert.equal(new Set(events.map(m=>m.actionId)).size,2);
  }
  assert.equal((await channel.tick()).sent,0);
  check("two direct native PUTs between scans, four independently authorized manager receipts, no replay");
  const preview=await ok("preview_operation",{idempotencyKey:randomUUID(),changes:[{
    kind:"task.reschedule",taskId:id,deadline:day(21),reason:"依赖提前"}]});
  const approved=proof(preview);
  const moved=(await ok("confirm_operation",approved)).data.steps[0];
  assert.equal(moved.status,"confirmed");assert.equal(moved.commentStatus,"accepted");assert.ok(moved.actionId>0);
  assert.equal((await channel.tick()).accepted,2);
  const notices=(await list("bob")).filter(m=>m.actionId===moved.actionId);
  assert.equal(notices.length,1);assert.equal(notices[0].reason,"依赖提前");
  assert.equal((await list("alice")).filter(m=>m.objectId===id && m.deadline===day(21)).length,1);
  await ok("confirm_operation",approved);
  assert.equal((await channel.tick()).sent,0);
  assert.equal((await detail("task",id)).deadline,day(21));
  alter(users=>{users.splice(users.findIndex(u=>u.purpose==="recipient"&&u.account==="bob"),1)});
  for(const ref of [pub.ref,notices[0].ref])assert.equal((await invoke("open_link",{ref},"bob")).ok,false);
  assert.equal((await list("bob")).length,0);
  evidence.reschedule={nativeChanges:2,managerReceipts:4,coreChanges:1,coreSelf:1,coreManager:1,duplicateDeliveries:0};
  check("signed Core and native paths share action identity, no double send, reason and revocation checked");
}
try {await run();evidence.ok=true;}
finally{await stop();writeFileSync(dir+"/notification-evidence.json",JSON.stringify(evidence,null,2)+"\n");console.log("Evidence",dir);}
