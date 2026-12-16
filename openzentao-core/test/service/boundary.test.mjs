import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDemo} from '../../dist/demo.js';
const create = {kind:'task.create',storyId:101,executionId:11,title:'核对空列表',assignedTo:'alice',deadline:'2030-03-12'};
function fixture(t) {
  let now = Date.UTC(2026, 11, 16);
  const d = createDemo({clock:()=>now});
  t.after(()=>d.close());
  const call = async (name, body, user='alice')=>(await d.invoke(name, body, d.tokens[user])).body;
  const preview = (changes=[create], key='sample-key-1') => call('preview_operation',{changes,idempotencyKey:key});
  return {d,call,preview,advance:ms=>{now+=ms}};
}
test('确认绑定个人、预览、授权版本和有效期',async t=>{
  const {d,call,preview,advance}=fixture(t);
  const p=await preview();
  assert.equal(p.ok,true,JSON.stringify(p));
  const args={opId:p.opId,previewAck:true,proof:d.sign(p.data,'alice')};
  assert.equal((await call('confirm_operation',{...args,actor:'alice'})).error.code,'INVALID_INPUT');
  assert.equal((await call('confirm_operation',{...args,proof:d.sign(p.data,'bob')})).error.code,'CONFIRMATION_REQUIRED');
  assert.equal((await call('confirm_operation',args,'bob')).ok,false);
  assert.equal((await call('get_operation',{opId:p.opId},'bob')).ok,false);
  assert.equal((await preview([{...create,title:'另一件事'}])).error.code,'IDEMPOTENCY_CONFLICT');
  advance(301000);
  assert.equal((await call('confirm_operation',args)).error.code,'PREVIEW_EXPIRED');
  assert.equal(d.gateway.calls,0);
});
test('提交并发和同键重试只创建一次，返回真实编号和当前详情',async t=>{
  const {d,call,preview}=fixture(t);
  const p=await preview();
  const args={opId:p.opId,previewAck:true,proof:d.sign(p.data,'alice')};
  await Promise.all(Array.from({length:6},()=>call('confirm_operation',args)));
  const r=await call('get_operation',{opId:p.opId});
  assert.equal(r.data.status,'confirmed',JSON.stringify(r));
  const detail=await call('get_detail',{kind:'task',id:r.data.steps[0].id});
  assert.equal(detail.data.title,create.title);
  assert.equal((await preview()).opId,p.opId);
  assert.equal(d.gateway.calls,1);
});
test('预览后撤权，旧请求不得交付、写入或重放',async t=>{
  const {d,call,preview}=fixture(t);
  const p=await preview();
  d.config.users[0].grants[0].actions=[];
  assert.equal((await call('confirm_operation',{opId:p.opId,previewAck:true,proof:d.sign(p.data,'alice')})).ok,false);
  assert.equal(d.gateway.calls,0);
  assert.equal((await call('get_operation',{opId:p.opId})).ok,false);
});
test('读取后权限撤销，禁止返回旧数据或接受伪造参数',async t=>{
  const {d,call}=fixture(t);
  const check=d.gateway.check.bind(d.gateway);
  d.gateway.check=async p=>{const v=await check(p);d.config.users[0].expiresAt=0;return v};
  assert.equal((await call('query_stories',{scope:'all'})).ok,false);
  const result=await call('query_stories',{});
  assert.equal(result.ok,false);
  assert.equal(result.data,undefined);
});
