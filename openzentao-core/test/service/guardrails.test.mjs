import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createDemo} from '../../dist/demo.js';
import {seed} from '../../dist/api/synthetic.js';

function setup(t){
  const rows=seed(),d=createDemo({rows,clock:()=>Date.UTC(2026,11,16)});
  t.after(d.close);
  const call=async (name,input)=>(await d.invoke(name,input,d.tokens.alice)).body;
  const preview=(...changes)=>call('preview_operation',{idempotencyKey:randomUUID(),changes});
  const confirm=p=>call('confirm_operation',{opId:p.opId,proof:d.sign(p.data,'alice'),previewAck:true});
  return {d,rows,call,preview,confirm};
}

const create={kind:'task.create',title:'样例开发',deadline:'2027-05-10',assignedTo:'alice',storyId:101,executionId:11};
const reschedule={kind:'task.reschedule',reason:"合成排期依赖",taskId:201,deadline:'2027-05-10'};
test('模板的预计工时明确显示、写入和回读，不继承其他字段',async t=>{
  const {call,preview,confirm}=setup(t);
  const p=await preview({...create,templateTaskId:201});
  assert.ok(p.data.targets[0].impact.some(i=>i.includes('预计工时 4')));
  const result=await confirm(p);
  assert.equal(result.data.status,'confirmed');
  const item=(await call('get_detail',{kind:'task',id:result.data.steps[0].id})).data;
  assert.equal(item.estimate,4);
  assert.equal(item.deadline,create.deadline);
  assert.equal(item.status,'wait');
});

test('普通指派不能绕过设计需求移交，来源或事实有缺口时不能写',async t=>{
  const {preview,rows}=setup(t);
  for(const change of [
    {kind:'story.assign',storyId:104,assignedTo:'bob'},
    {kind:'story.assign',storyId:105,assignedTo:'bob'},
    {kind:'story.edit',storyId:105,title:'用户需求',spec:'描述',verify:'验收'},
    {kind:'task.assign',taskId:202,assignedTo:'alice'},
    {kind:'task.relink',taskId:202,storyId:101}
  ])assert.equal((await preview(change)).ok,false,change.kind);
  const story=rows.find(r=>r.id===101);
  delete story.spec;
  assert.equal((await preview({kind:'story.edit',storyId:101,title:'新标题',spec:'描述',verify:'验收'})).ok,false);
  story.status='unknown';
  assert.equal((await preview({kind:'story.assign',storyId:101,assignedTo:'alice'})).ok,false);
});
test('子任务不能改变为与父任务不同的需求，设计任务不能变为研发模板或父任务',async t=>{
  const {rows,preview}=setup(t);
  const parent=rows.find(r=>r.id===201);
  rows.push({...parent,id:210,parentId:201});
  assert.equal((await preview({kind:'task.relink',taskId:210,storyId:102})).ok,false);
  parent.type='design';
  assert.equal((await preview({...create,parentId:201})).ok,false);
  assert.equal((await preview({...create,templateTaskId:201})).ok,false);
});
test('确认期间上游未返回成功回执，不能凭自然碰巧一致的字段归因',async t=>{
  const {d,rows,preview,confirm,call}=setup(t);
  d.gateway.write=async()=>{rows.find(r=>r.id===201).deadline=reschedule.deadline;return {status:'unknown',id:201}};
  const p=await preview(reschedule),result=await confirm(p);
  assert.equal(result.data.status,'unknown');
  assert.equal((await call('get_operation',{opId:p.opId})).data.status,'unknown');
  assert.equal(d.store.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n,0);
});
test('同一个批次确认后次项条件变化，已完成和未执行原因都必须留证',async t=>{
  const {preview,confirm,d,rows}=setup(t);
  const original=d.gateway.write.bind(d.gateway);
  d.gateway.write=async(...args)=>{const r=await original(...args);rows.find(r=>r.id===201).revision='2';return r};
  const p=await preview(create,reschedule);
  const result=await confirm(p);
  assert.equal(result.data.status,'partial');
  assert.equal(result.data.steps[1].status,'not_executed');
  assert.equal(result.data.steps[1].code,'PLAN_STALE');
  assert.equal(d.gateway.calls,1);
});

test("模板继承的工时须遵守新建上限，显式合法工时可覆盖历史值",async t=>{
  const {preview,rows}=setup(t);
  rows.find(r=>r.id===201).estimate=10001;
  assert.equal((await preview({...create,templateTaskId:201})).error?.code,"TEMPLATE_INVALID");
  assert.ok((await preview({...create,templateTaskId:201,estimate:2})).ok);
});
