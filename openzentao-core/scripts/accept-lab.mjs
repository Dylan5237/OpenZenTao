import assert from "node:assert/strict";
import { execFileSync,spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { today } from "../dist/core/clock.js";
import { startLab } from "./lab-service.mjs";
import { verifyReason } from "../ops/lab/round2-fixtures.mjs";

if(process.argv.length!==2)throw Error("No arguments allowed");
const scenario=JSON.parse(execFileSync(process.execPath,["ops/lab/fixtures.mjs","scenario"],{encoding:"utf8",windowsHide:true}));
const {lab,env,invoke,proof,alter,configure,stop,channel,dir,store,gateway}=await startLab(true);
const {productId,privateProductId,storyId,closedStoryId,requirementId,unlinkedStoryId,executionId,taskId}=lab.ids;
const {featureStoryIds:[feature,second],designStoryId:design,releasedBugId,unreleasedFixedBugId}=scenario.ids;
const sample=randomUUID().slice(0,10);
const evidence={runtime:"ZenTao OSS 22.6",source:"isolated",channel:"simulated",sample,actions:[],checks:[]};
const check=label=>{evidence.checks.push(label);console.log("OK",label)};
const day=days=>today(Date.now()+days*86400000);
const request=(changes,key=randomUUID())=>({idempotencyKey:key,changes});
async function valid(name,input={},account="alice"){
  const r=await invoke(name,input,account);
  assert.ok(r.ok,name+" "+(r.error?.code??"no receipt")+" "+r.opId);
  return r;
}
async function no(name,input,account="alice",code){
  const r=await invoke(name,input,account);
  assert.equal(r.ok,false,"unexpected success "+name);
  if(code)assert.equal(r.error?.code,code);
  return r.error?.code;
}
const detail=async(kind,id,account)=>(await valid("get_detail",{kind,id,productId},account)).data;
async function commit(changes,repeat=false){
  const input=request(changes);
  const p=await valid("preview_operation",input);
  assert.equal(p.data.status,"preview");
  assert.deepEqual(p.data.changes,changes);
  const signed=proof(p);
  const r=await valid("confirm_operation",signed);
  evidence.actions.push({steps:r.data.steps,status:r.data.status});
  if(r.data.status!=="confirmed")throw Error("incomplete "+JSON.stringify(r.data.steps)+" "+p.opId);
  if(repeat){
    const also=await valid("confirm_operation",signed);
    assert.deepEqual(also.data.steps,r.data.steps);
    const replay=await valid("preview_operation",input);
    assert.equal(replay.opId,p.opId);
    await no("preview_operation",{...input,changes:[{...changes[0],title:"other"}]},"alice","IDEMPOTENCY_CONFLICT");
  }
  assert.deepEqual((await valid("get_operation",{opId:p.opId})).data.steps,r.data.steps);
  return r.data.steps.map(s=>s.id);
}
async function subprocess(bin,args,input,account="alice"){
  const proc=spawn(process.execPath,["dist/adapters/"+bin+".js",...args],{
    env:{...env(account),SystemRoot:process.env.SystemRoot,PATH:process.env.PATH},windowsHide:true,stdio:["pipe","pipe","pipe"],timeout:60000});
  const closed=once(proc,"close");
  let out="";
  proc.stdout.setEncoding("utf8").on("data",s=>out+=s);
  proc.stderr.resume();proc.stdin.end(input);
  const [code]=await closed;
  if(code!==0)throw Error("client failed "+bin);
  return out.trim().split("\n").map(line=>JSON.parse(line));
}
const cli=async(name,input)=>(await subprocess("cli",[name,"-"],JSON.stringify(input)))[0];
async function mcp(name,input){
  const batch=[{id:1,method:"initialize",params:{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"isolation",version:"1"}}},
    {method:"notifications/initialized"},{id:2,method:"tools/call",params:{name,arguments:input}}];
  const values=await subprocess("mcp",[],batch.map(m=>JSON.stringify({jsonrpc:"2.0",...m})).join("\n")+"\n");
  const r=values.find(v=>v.id===2)?.result?.structuredContent;
  assert.ok(r?.ok,name+" MCP failed");return r;
}
async function run(){
  configure(s=>{
    s.schedule={defaults:{quiet:null,alertSoon:true}};
    for(const r of s.recipients)r.events=["task_due","task_rescheduled","design_handoff","manager_rescheduled","bug_release_check"];
  });
  assert.equal((await channel.tick()).sent,0,"activation does not replay historical changes");
  const alice=await valid("whoami");
  assert.equal(alice.data.mode,"zentao-22.6");
  const bob=await valid("capabilities",{},"bob");
  assert.equal(bob.data.actions.find(a=>a.kind==="story.create")?.access,"restricted");
  assert.equal((await valid("query_products")).data.items.length,2);
  assert.equal((await valid("query_products",{},"bob")).data.items.length,1);
  await no("get_detail",{kind:"product",id:privateProductId},"bob","NOT_VISIBLE");
  // Deliberately widen a disposable local grant. The native ACL still excludes the private product.
  alter(users=>{const b=users.find(u=>u.purpose==="personal"&&u.account==="bob");b.grants.push({...b.grants[0],productId:privateProductId})});
  await no("query_stories",{productId:privateProductId},"bob","NOT_VISIBLE");
  check("account and native product ACL differences");
  const input={productId,openedByMe:true,openOnly:true,limit:2};
  const q=await valid("query_stories",input);
  assert.ok(q.data.items.every(r=>r.openedBy==="alice" && r.status!=="closed"));
  assert.ok(q.data.hasMore);
  const principal={account:"alice",nativeToken:lab.accounts.alice.token};
  const snapshot=await gateway.read(principal);
  const live=await gateway.check(principal);
  assert.ok(snapshot.revision===live.revision && snapshot.visibility===live.visibility);
  for(const v of [await cli("query_stories",input),await mcp("query_stories",input)]){
    assert.deepEqual(v.data,q.data);assert.deepEqual(v.gaps,q.gaps);
  }
  for(const name of ["my_work","query_members","query_executions","query_plans","query_builds","query_releases","query_bugs","query_tasks"]){
    const r=await valid(name,{productId,limit:10});
    assert.ok(r.data.total>0,name+" empty");
  }
  check("personal query HTTP CLI MCP parity and domain lists");
  const create={kind:"task.create",storyId,executionId,title:"Isolated task "+sample,assignedTo:"alice",deadline:day(45),estimate:3};
  const story={kind:"story.create",productId,title:"Isolated story "+sample,spec:"Synthetic feature",verify:"Synthetic result",assignedTo:"alice",category:"feature"};
  for(const id of [undefined,unlinkedStoryId,requirementId,design,closedStoryId]){
    const bad={...create,storyId:id};
    await no("preview_operation",request([bad]));
    await no("preview_operation",request([create,{...bad,templateTaskId:taskId}]));
    await no("preview_operation",request([{...bad,parentId:taskId}]));
    await no("preview_operation",request([{kind:"task.relink",taskId,storyId:id}]));
  }
  await no("preview_operation",request([story]),"bob","FORBIDDEN");
  await no("preview_operation",request([{kind:"story.assign",storyId:design,assignedTo:"bob"}]));
  await no("preview_operation",request([{kind:"task.finish",taskId}]),"alice","UNSUPPORTED");
  await no("query_stories",{...input,account:"alice"},"alice","INVALID_INPUT");
  const p=await valid("preview_operation",request([create]));
  await no("confirm_operation",{opId:p.opId,previewAck:true,proof:"A".repeat(86)},"alice","CONFIRMATION_REQUIRED");
  await no("confirm_operation",proof(p),"bob");
  alter(users=>{users.find(u=>u.account==="alice"&&u.purpose==="personal").epoch++});
  await no("confirm_operation",proof(p),"alice","AUTH_CHANGED");
  assert.equal((await valid("query_tasks",{keyword:sample})).data.total,0);
  check("unlinked, user requirement, design, closed, wrong actor, forged confirmation and revoked request refused");
  // Capture this page after rotating the personal authorization. Only the native
  // data below will change, without changing the Core session or query filters.
  const stablePage=await valid("query_stories",input);
  assert.ok(stablePage.data.hasMore && stablePage.data.pageStamp!==q.data.pageStamp);
  const [created]=await commit([create],true);
  const changed=await gateway.check(principal);
  assert.ok(changed.revision===live.revision && changed.visibility!==live.visibility);
  const reads=gateway.read,checks=gateway.check,observed={reads:0,checks:0};
  gateway.read=(...args)=>{observed.reads++;return reads.apply(gateway,args)};
  gateway.check=(...args)=>{observed.checks++;return checks.apply(gateway,args)};
  try{
    const rejected=await invoke("query_stories",{...input,page:2,pageStamp:stablePage.data.pageStamp});
    assert.equal(rejected.error?.code,"RESULT_CHANGED");
    assert.equal(rejected.data,undefined);
    assert.deepEqual(observed,{reads:0,checks:1});
    evidence.cachedContinuation={...observed,code:rejected.error.code,returnedRows:0};
  } finally {gateway.read=reads;gateway.check=checks;}
  check("same-session cached continuation refused after data change with exactly one live check");
  check("live scope and snapshot agree, native task creation invalidates earlier object digest");
  assert.equal((await detail("task",created)).storyId,storyId);
  assert.equal((await valid("query_tasks",{keyword:sample})).data.total,1);
  await no("query_stories",{...input,page:2,pageStamp:q.data.pageStamp},"alice","RESULT_CHANGED");
  // Preview from a terminal, approve with an isolated private key, then obtain the receipt over MCP.
  const move={kind:"task.reschedule",reason:"合成排期依赖",taskId:created,deadline:day(2)};
  const planned=await cli("preview_operation",request([move]));
  const moved=await valid("confirm_operation",proof(planned));
  assert.equal(moved.data.status,"confirmed");
  evidence.actions.push({steps:moved.data.steps,status:moved.data.status});
  const step=moved.data.steps[0];
  assert.ok(step.actionId,"no reliable native deadline action attribution");
  assert.equal(step.commentStatus,"accepted");
  assert.ok(verifyReason(created,step.actionId,move.reason));
  check("native deadline and separate actor comment action linked by exact deadline action ID");
  assert.deepEqual((await mcp("get_operation",{opId:planned.opId})).data.steps,moved.data.steps);
  assert.equal((await detail("task",created)).deadline,move.deadline);
  check("native create, repeated click, readback, reschedule and cross-client receipt");
  const [parent]=await commit([{...create,title:"Parent "+sample,storyId:feature}]);
  const [child]=await commit([{...create,title:"Child "+sample,storyId:feature,parentId:parent,deadline:day(40)}]);
  assert.equal((await detail("task",child)).parentId,parent);
  const {estimate,...fromTemplate}=create;
  const [copy]=await commit([{...fromTemplate,title:"Template "+sample,templateTaskId:created}]);
  assert.equal((await detail("task",copy)).estimate,estimate);
  await commit([{kind:"task.relink",taskId:copy,storyId:second},{kind:"task.assign",taskId:child,assignedTo:"bob"}]);
  assert.equal((await detail("task",copy)).storyId,second);
  assert.equal((await detail("task",child)).assignedTo,"bob");
  check("native child, template, batch relink and assignment");
  // Both steps are valid at preview. The first transfer removes the previous
  // owner's right to reschedule this task. No second dispatch is allowed.
  const partial=await valid("preview_operation",request([
    {kind:"task.assign",taskId:copy,assignedTo:"bob"},
    {kind:"task.reschedule",reason:"合成排期依赖",taskId:copy,deadline:day(5)}
  ]));
  const signedPartial=proof(partial);
  const write=gateway.write.bind(gateway);
  let dispatches=0;
  gateway.write=(...args)=>{dispatches++;return write(...args)};
  const receipt=await valid("confirm_operation",signedPartial);
  assert.equal(receipt.data.status,"partial");
  assert.deepEqual(receipt.data.steps.map(s=>s.status),["confirmed","not_executed"]);
  assert.equal(receipt.data.steps[1].code,"NOT_TASK_OWNER");
  assert.ok(receipt.gaps.includes("PARTIAL_WRITE"));
  assert.deepEqual((await valid("confirm_operation",signedPartial)).data.steps,receipt.data.steps);
  gateway.write=write;
  assert.equal(dispatches,1);
  const current=await detail("task",copy);
  assert.equal(current.assignedTo,"bob");
  assert.equal(current.deadline,create.deadline);
  evidence.partial={steps:receipt.data.steps,status:receipt.data.status,dispatches,replayedWithoutWrite:true};
  check("native partial batch preserves assignment, refuses old owner reschedule and does not repeat");
  const [submitted]=await commit([story]);
  assert.equal((await detail("story",submitted)).status,"draft");
  const edit={kind:"story.edit",storyId:submitted,title:"Revised "+sample,spec:"Revised scope",verify:"Revised outcome"};
  await commit([edit]);await commit([{kind:"story.assign",storyId:submitted,assignedTo:"bob"}]);
  const updated=await detail("story",submitted);
  assert.equal(updated.assignedTo,"bob");assert.equal(updated.spec,edit.spec);
  const owner=(await detail("story",design)).assignedTo;
  const next=owner==="alice"?"bob":"alice";
  if((await detail("story",feature)).assignedTo!==next)
    await commit([{kind:"story.assign",storyId:feature,assignedTo:next}]);
  await no("preview_operation",request([{kind:"story.handoff",storyId:design,featureId:feature,assignedTo:next}]),"alice","UNSUPPORTED");
  assert.equal((await detail("story",design)).assignedTo,owner);
  check("personal native story draft, change and assign; finished design task with title hint cannot authorize handoff");
  for(const [id,expected] of [[releasedBugId,true],[unreleasedFixedBugId,false]]){
    const bug=await detail("bug",id);
    assert.equal(bug.officiallyReleased,expected);
    assert.equal(bug.acceptance,"unverified");
    if(expected){
      const byBug={productId,bugId:id,limit:200};
      const builds=(await valid("query_builds",byBug)).data.items;
      const releases=(await valid("query_releases",byBug)).data.items;
      assert.ok(builds.some(b=>b.id===bug.resolvedBuildId));
      assert.ok(bug.releaseIds.length && bug.releaseIds.every(key=>releases.some(r=>r.id===key)));
    }else assert.ok(bug.gaps.includes("RELEASE_UNVERIFIED"));
  }
  check("resolved bug and verified release drill-down vs missing publication evidence");
  const first=await channel.tick();
  assert.equal(first.ok,true,"tick "+JSON.stringify(first.gaps));
  const list=async account=>(await valid("list_notifications",{limit:200},account)).data.items;
  const messages=await list("alice");
  const notice=messages.find(m=>m.event==="task_rescheduled"&&m.objectId===created);
  assert.ok(notice?.status==="accepted");
  assert.equal(notice.deadline,move.deadline);
  assert.match(notice.receipt.receiptId,/^sim-card-[a-f0-9]{64}$/);
  assert.ok(messages.some(m=>m.event==="task_due"&&m.objectId===created && m.deadline===move.deadline));
  assert.ok(messages.filter(m=>m.kind!=="task").every(m=>m.deadline===null));
  assert.ok(!messages.some(m=>m.event==="bug_release_check"));
  const managed=await list("bob");
  const route=managed.filter(m=>m.event==="manager_rescheduled" && m.actionId===step.actionId);
  assert.equal(route.length,1);
  assert.equal(route[0].reason,move.reason);
  assert.equal(route[0].direction,"earlier");
  assert.ok(!managed.some(m=>m.event==="design_handoff"&&m.objectId===design));
  const link={ref:notice.ref};
  assert.equal((await valid("open_link",link)).data.deadline,move.deadline);
  assert.equal((await valid("open_link",link)).data.id,created);
  await no("open_link",link,"bob","NOT_VISIBLE");
  const replay=await channel.tick();
  assert.equal(replay.sent,0);
  alter(users=>{users.find(u=>u.purpose==="recipient"&&u.account==="alice").grants=[]});
  await no("open_link",link);
  evidence.channelEvidence={events:[...new Set([...messages,...managed].map(m=>m.event))].sort(),card:"offline-textcard",accepted:first.accepted,replayed:replay.sent,delivered:"unverified"};
  evidence.audit=store.db.prepare("SELECT COUNT(*) entries FROM audit").get().entries;
  check("simulated due, self receipt, manager route, historical bug exclusion, no unverified handoff, reopen, replay and revocation");
}
try {
  await run();evidence.ok=true;
}finally{
  await stop();
  writeFileSync(dir+"/evidence.json",JSON.stringify(evidence,null,2)+"\n");
  console.log("Evidence",dir+"/evidence.json");
}
