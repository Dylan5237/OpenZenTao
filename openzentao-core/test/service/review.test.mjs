import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {seed} from '../../dist/api/synthetic.js';
import {createDemo} from '../../dist/demo.js';
function app(t,edit=()=>{}){
  const rows=seed();edit(rows);
  const d=createDemo({rows});t.after(()=>d.close());
  const call=async(name,input)=> (await d.invoke(name,input,d.tokens.alice)).body;
  const plan=async change=>call('preview_operation',{idempotencyKey:randomUUID(),changes:[change]});
  return {d,plan,call};
}
test('澄清产品和项目两种编号，不能用一个产品编号替代项目 ACL',async t=>{
  const {call}=app(t);
  const result=await call('query_executions',{productId:1});
  assert.equal(result.data.items[0].projectId,10);
  assert.equal(result.gaps.includes('PROJECT_HIDDEN'),false);
});
test('单个团队授权无法扩张原生产品范围',async t=>{
  const {d,call}=app(t);
  d.config.users[0].grants.push({...d.config.users[0].grants[0],productId:9});
  assert.equal((await call('query_stories',{productId:9})).error.code,'NOT_VISIBLE');
});
test('跨产品可见的同名成员须按指定产品单独下钻',async t=>{
  const {call}=app(t);
  const detail=await call('get_detail',{kind:'member',id:1,productId:2});
  assert.equal(detail.data.productId,2);
  assert.equal((await call('get_detail',{kind:'member',id:1})).ok,false);
});
test('任务空状态或未核实状态，执行没有编辑权限和无效模板均不能写',async t=>{
  for(const status of ['','mystery']){
    const {plan}=app(t,rows=>{rows.find(r=>r.id===201).status=status});
    assert.equal((await plan({kind:'task.reschedule',reason:"合成排期依赖",taskId:201,deadline:'2030-03-05'})).ok,false);
  }
  const {plan}=app(t,rows=>{rows.find(r=>r.kind==='execution').allowed=['task.create']});
  assert.equal((await plan({kind:'task.relink',taskId:201,storyId:102})).ok,false);
  assert.equal((await plan({kind:'task.create',storyId:101,executionId:11,title:'样例',assignedTo:'alice',
    deadline:'2030-03-05',templateTaskId:203})).ok,false);
});
test('未解决或非修复结论的缺陷不归为已正式发布的修复',async t=>{
  for(const [status,resolution] of [['active','fixed'],['closed','duplicate'],['resolved','bydesign']]){
    const {call}=app(t,rows=>Object.assign(rows.find(r=>r.id===401),{status,resolution}));
    const b=(await call('get_detail',{kind:'bug',id:401})).data;
    assert.equal(b.officiallyReleased,false);
    assert.equal(b.accepted,null);
  }
});
