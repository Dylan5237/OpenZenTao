import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDemo } from '../../dist/demo.js';
import { seed } from '../../dist/api/synthetic.js';
const create={kind:'task.create',storyId:101,executionId:11,title:'回执复核',assignedTo:'alice',deadline:'2030-03-20'};
const move={kind:'task.reschedule',reason:"合成排期依赖",taskId:201,deadline:'2030-03-05'};
const handoff={kind:'story.handoff',storyId:104,featureId:101,assignedTo:'bob'};
function fixture(t){
  const rows=seed(), d=createDemo({rows,clock:()=>Date.UTC(2026,11,16)});
  t.after(()=>d.close());
  const call=async (name,input)=>(await d.invoke(name,input,d.tokens.alice)).body;
  const preview=(changes=[create],key=randomUUID())=>call('preview_operation',{idempotencyKey:key,changes});
  const confirm=p=>call('confirm_operation',{opId:p.opId,proof:d.sign(p.data,'alice'),previewAck:true});
  const get=p=>call('get_operation',{opId:p.opId});
  const count=table=>Number(d.store.db.prepare('select count(*) as n from '+table).get().n);
  return {d,rows,call,preview,confirm,get,count};
}
test('原生产品范围与单条记录必须同时授权',async t=>{
  const {d,call,preview}=fixture(t);
  const read=d.gateway.read.bind(d.gateway);
  for(const nativeProducts of [[2],[],undefined]){
    d.gateway.read=async p=>({...await read(p),nativeProducts});
    for(const result of [await call('get_detail',{kind:'story',id:101}),await preview()])assert.equal(result.ok,false);
  }
});
test('撤去预览引用的执行或评审任务，同键和编号都不能取回历史预览',async t=>{
  for(const [change,id] of [[move,11],[handoff,203]]){
    const {preview,rows,get}=fixture(t);
    const key=randomUUID(),p=await preview([change],key);
    assert.equal(p.ok,true,JSON.stringify(p));
    rows.splice(rows.findIndex(r=>r.id===id),1);
    assert.equal((await get(p)).ok,false);
    assert.equal((await preview([change],key)).ok,false);
  }
});
test('确认审计事务回滚后不能报告已确认且没有事件',async t=>{
  const {d,preview,confirm,get,count}=fixture(t);
  const p=await preview(),audit=d.store.audit.bind(d.store);
  d.store.audit=(...a)=>{if(a[4]==='confirmed')throw Error('injected');return audit(...a)};
  const result=await confirm(p);
  assert.notEqual(result.data?.status,'confirmed');
  assert.equal(count('outbox'),0);assert.equal(count('pending'),1);
  d.store.audit=audit;
  assert.equal((await get(p)).data.status,'confirmed');
  assert.equal(count('outbox'),1);assert.equal(count('pending'),0);
});
test('迟到的未决查证不能覆盖已经提交的确认结果',async t=>{
  const {d,preview,confirm,get,count}=fixture(t);
  const read=d.gateway.read.bind(d.gateway),check=d.gateway.check.bind(d.gateway);
  let wrong=true;
  d.gateway.read=async p=>{const s=await read(p);if(wrong)for(const row of s.rows)if(row.title===create.title)row.title='暂未同步';return s};
  const p=await preview();assert.equal((await confirm(p)).data.status,'unknown');
  let unblock,signal;const pause=new Promise(r=>unblock=r),started=new Promise(r=>signal=r);
  d.gateway.check=async p=>{signal();await pause;return check(p)};
  const delayed=get(p);await started;d.gateway.check=check;wrong=false;
  assert.equal((await get(p)).data.status,'confirmed');
  unblock();await delayed;
  const saved=d.store.db.prepare('select status from operations where id=?').get(p.opId);
  assert.equal(saved.status,'confirmed');assert.equal(count('pending'),0);assert.equal(count('outbox'),1);
});
test('新建操作不能用已存在编号、其他人提交的同名记录或不明回执补证',async t=>{
  for (const status of ['unknown','accepted']) {
    const {d,preview,confirm,get,count}=fixture(t);
    d.gateway.write=async()=>({status,id:201});
    const p=await preview([{...create,title:'实现提示',deadline:'2030-03-01'}]);
    assert.notEqual((await confirm(p)).data.status,'confirmed');
    assert.notEqual((await get(p)).data.status,'confirmed');assert.equal(count('outbox'),0);
  }
});
test('设计移交不得引用其他产品的评审',async t=>{
  const {rows,preview}=fixture(t);
  rows.find(r=>r.id===203).productId=2;
  assert.equal((await preview([handoff])).ok,false);
});
test('产品授权分别核实成员，不凭执行成员列表跨产品指派',async t=>{
  const {d,call,preview}=fixture(t);
  const g=d.config.users[0].grants[0];g.reads=g.reads.filter(k=>k!=='member');
  const executions=await call('query_executions',{productId:1});
  assert.deepEqual(executions.data.items[0].memberAccounts,[]);
  assert.equal((await preview([{...create,assignedTo:'bob'}])).ok,false);
});
test('同账号续期后只凭当前有效权限查证未决结果，不能重放旧预览',async t=>{
  const {d,preview,confirm,get}=fixture(t);
  d.gateway.write=async()=>({status:'unknown'});
  const p=await preview(),unconfirmed=await preview([move]);
  assert.equal((await confirm(p)).data.status,'unknown');
  d.config.users[0].epoch++;
  const receipt=await get(p);assert.equal(receipt.data.status,'unknown');
  assert.equal(receipt.data.targets,undefined);assert.equal(receipt.data.changes,undefined);
  assert.equal((await get(unconfirmed)).ok,false);
  assert.equal((await confirm(p)).ok,false);
  d.config.users[0].grants=[];
  assert.equal((await get(p)).ok,false);
});
