import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDemo } from '../../dist/demo.js';
import { seed } from '../../dist/api/synthetic.js';

function sample(t){
  const rows=seed();
  const execution=rows.find(r=>r.kind==='execution');
  rows.push({...execution,productId:2,memberAccounts:['alice'],storyIds:[108]});
  rows.find(r=>r.id===108).executionIds=[11];
  rows.push({...rows.find(r=>r.id===201),id:222,productId:2,storyId:108});
  const d=createDemo({rows,clock:()=>Date.UTC(2026,11,16)});
  t.after(d.close);
  const call=async(name,input={})=>(await d.invoke(name,input,d.tokens.alice)).body;
  const preview=change=>call('preview_operation',{idempotencyKey:randomUUID(),changes:[change]});
  const grants=d.config.users[0].grants;
  return {d,rows,grants,call,preview};
}
const task={kind:'task.create',storyId:101,executionId:11,title:'受控新任务',deadline:'2027-05-01',assignedTo:'alice'};

test('同一执行在两个产品中分别计算进度、关联、筛选和写入',async t=>{
  const {call,preview}=sample(t);
  const e=await call('query_executions',{ids:[11]});
  assert.deepEqual(e.data.items.map(r=>[r.productId,r.leafTaskCount]),[[1,3],[2,1]]);
  for(const [kind,expected] of [['stories',[108]],['tasks',[222]]]){
    const result=await call('query_'+kind,{productId:2,executionId:11});
    assert.deepEqual(result.data.items.map(r=>r.id),expected);
  }
  assert.equal((await call('query_stories',{executionId:11})).data.total,7);
  assert.equal((await preview(task)).ok,true);
  assert.equal((await preview({...task,storyId:108})).ok,true);
});

test('A 产品中的执行可见不代表 B 也可见，关联投影和筛选都不能穿透',async t=>{
  const {call,grants}=sample(t);
  grants[1].reads=grants[1].reads.filter(k=>k!=='execution');
  const story=await call('get_detail',{kind:'story',id:108});
  assert.deepEqual(story.data.executionIds,[]);
  assert.ok(story.gaps.includes('EXECUTION_IDS_HIDDEN'));
  assert.equal((await call('get_detail',{kind:'task',id:222})).data.executionId,null);
  for(const k of ['stories','tasks']){
    assert.equal((await call('query_'+k,{productId:2,executionId:11})).ok,false);
    assert.ok((await call('query_'+k,{executionId:11})).data.items.every(r=>r.productId===1));
  }
});

test('仅授权一个执行时，不提供其他成员、需求和无法证明属于该执行的对象',async t=>{
  const {call,grants,rows,preview}=sample(t);
  grants.length=1;grants[0].executionIds=[11];
  rows.find(r=>r.kind==='member'&&r.account==='bob').executionIds=[12];
  assert.deepEqual((await call('query_members',{productId:1})).data.items.map(r=>r.account),['alice']);
  assert.equal((await call('get_detail',{id:107,kind:'story'})).ok,false);
  assert.equal((await call('get_detail',{id:301,kind:'plan'})).ok,false);
  assert.equal((await preview({...task,assignedTo:'bob'})).ok,false);
  assert.equal((await preview(task)).ok,true);
});

test('未来发布日期不能证明已经发布',async t=>{
  const {rows,call}=sample(t);
  rows.find(r=>r.id===601).date='2026-12-17';
  const r=await call('get_detail',{kind:'bug',id:401});
  assert.equal(r.data.officiallyReleased,false);
  assert.ok(r.gaps.includes('RELEASE_UNVERIFIED'));
});

test('分页绑定查询内容、身份及数据，变化后拒绝拼接旧页',async t=>{
  const {rows,call,d}=sample(t);
  const {pageStamp}= (await call('query_stories',{productId:1,limit:1})).data;
  const next={productId:1,page:2,limit:1,pageStamp};
  assert.equal((await call('query_stories',next)).ok,true);
  assert.equal((await call('query_stories',{...next,openOnly:true})).error.code,'RESULT_CHANGED');
  assert.equal((await d.invoke('query_stories',next,d.tokens.bob)).body.error.code,'RESULT_CHANGED');
  rows.find(r=>r.id===101).revision='2';
  assert.equal((await call('query_stories',next)).error.code,'RESULT_CHANGED');
});

test('对无权限的原生动作和缺失的原生读取源给出受限能力',async t=>{
  const {call,rows,d}=sample(t);
  for(const row of rows) row.allowed=row.allowed.filter(k=>k!=='story.assign');
  const read=d.gateway.read.bind(d.gateway);
  d.gateway.read=async p=>({...await read(p),unavailable:['plan']});
  const caps=(await call('capabilities')).data;
  assert.equal(caps.actions.find(r=>r.kind==='story.assign').access,'restricted');
  assert.equal(caps.tools.find(r=>r.name==='query_plans').access,'restricted');
  assert.equal(caps.tools.find(r=>r.name==='list_notifications').access,'restricted');
});
