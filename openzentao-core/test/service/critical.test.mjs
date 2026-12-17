import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createDemo} from '../../dist/demo.js';
import {seed} from '../../dist/api/synthetic.js';
import {randomUUID} from 'node:crypto';

const create={kind:'task.create',title:'最小研发任务',storyId:101,executionId:11,assignedTo:'alice',deadline:'2030-05-12'};
const time=()=>Date.UTC(2026,11,16);
function fixture(t,rows=seed()){
  const d=createDemo({clock:time,rows});t.after(()=>d.close());
  const call=async (name,input,account='alice')=>(await d.invoke(name,input,d.tokens[account])).body;
  const preview=(...changes)=>call('preview_operation',{changes,idempotencyKey:randomUUID()});
  const confirm=p=>call('confirm_operation',{opId:p.opId,previewAck:true,proof:d.sign(p.data,'alice')});
  return {d,call,preview,confirm};
}
test('关联研发需求是单建、模板、拆解、批次和改关联的同一条件',async t=>{
  const {d,preview}=fixture(t);
  for(const id of [undefined,0,103,104,105,107,108,999999]){
    const item={...create,storyId:id};
    for(const batch of [[item],[{...item,parentId:201}],[{...item,templateTaskId:201}],[create,item],
       [{kind:'task.relink',taskId:201,storyId:id}]]) {
      const result=await preview(...batch);
      assert.equal(result.ok,false,JSON.stringify(batch));
    }
  }
  assert.equal(d.gateway.calls,0);
});
test('未核实和歧义状态拒绝写入，不向未知执行、设计或用户需求放行',async t=>{
  for(const [kind,props] of [['story',{status:'draft'}],['story',{category:'unknown'}],['story',{type:'requirement'}],
    ['story',{allowed:[]}],['execution',{status:'unexpected'}],['execution',{allowed:[]}],['execution',{memberAccounts:[]}],
    ['execution',{storyIds:[]}],['story',{executionIds:[]}]]){
    const rows=seed();
    Object.assign(rows.find(r=>r.kind===kind),props);
    const {preview}=fixture(t,rows);
    assert.equal((await preview(create)).ok,false,kind+' '+JSON.stringify(props));
  }
});
test('时间、回执和真实发生的事实不能由自定义客户端代填',async t=>{
  const {preview,d}=fixture(t);
  for(const kind of ['task.start','task.finish','task.log','task.close','story.accept','story.close','bug.accept','task.delete'])
    assert.equal((await preview({kind})).error.code,'UNSUPPORTED');
  for(const forbidden of ['actor','permission','scope','approved','level','sql','parameters','method','url','actualStart','consumed','status'])
    assert.equal((await preview({...create,[forbidden]:'x'})).error.code,'INVALID_INPUT');
  assert.equal(d.gateway.calls,0);
});
test('首项成功、第二项失败时保留了逐项回执且允许只重试未执行项',async t=>{
  const {d,preview,confirm}=fixture(t);
  const real=d.gateway.write.bind(d.gateway);
  const second={...create,title:'第二项'};
  const third={...create,title:'第三项'};
  d.gateway.write=async (...args)=>args[1].title==='第二项'?{status:'failed',code:'NATIVE_REJECTED'}:real(...args);
  const p=await preview(create,second,third);
  const r=await confirm(p);
  assert.equal(r.data.status,'partial',JSON.stringify(r));
  assert.deepEqual(r.data.steps.map(s=>s.status),['confirmed','failed','not_executed']);
  assert.equal((await confirm(p)).data.status,'partial');
  assert.equal(d.gateway.calls,1);
  d.gateway.write=real;
  assert.equal((await confirm(await preview(second,third))).data.status,'confirmed');
  assert.equal(d.gateway.calls,3);
});
test('拿不到回执的实际写入保持未知，换键或双击都不会重建',async t=>{
  const {d,preview,confirm,call}=fixture(t);
  const real=d.gateway.write.bind(d.gateway);
  d.gateway.write=async (...args)=>{await real(...args);throw Error('timeout')};
  const p=await preview(create);
  assert.equal((await confirm(p)).data.status,'unknown');
  assert.equal((await confirm(p)).data.status,'unknown');
  assert.equal((await confirm(await preview(create))).error.code,'PENDING_RESULT');
  assert.equal(d.gateway.calls,1);
  const tasks=await call('query_tasks',{keyword:create.title});
  assert.equal(tasks.data.total,1);
});
test('回执有对象编号时，失败的读取只会转入重新核实',async t=>{
  const {d,preview,confirm,call}=fixture(t);
  const real=d.gateway.write.bind(d.gateway);
  const read=d.gateway.read.bind(d.gateway);
  let inject=false;
  d.gateway.write=async(...args)=>{const result=await real(...args);inject=true;return result;};
  d.gateway.read=async p=>{if(inject){inject=false;throw Error('read timeout')}return read(p)};
  const p=await preview(create);
  const result=await confirm(p);
  assert.ok(['unknown','confirmed'].includes(result.data.status));
  assert.equal((await call('get_operation',{opId:p.opId})).data.status,'confirmed');
  assert.equal(d.gateway.calls,1);
  const audit=d.store.db.prepare('select * from audit').all();
  assert.ok(!JSON.stringify(audit).includes(create.title));
  assert.ok(!JSON.stringify(audit).includes(d.tokens.alice));
});
