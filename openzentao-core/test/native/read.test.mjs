import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {ZenTao,labUrl} from '../../dist/api/native.js';
import {seed} from '../../dist/api/synthetic.js';
import {issue} from '../../dist/demo.js';
import {Authority,secret} from '../../dist/core/trust.js';

async function fixture(t){
  const now=Date.UTC(2026,11,16);
  const cred=issue('alice',secret(),[1,2],now+60000);
  const identity={account:'alice',revision:'policy',visibility:'rows'};
  const snapshot={...identity,rows:seed(),nativeProducts:[1,2],gaps:[],unavailable:[]};
  const requests=[];
  const state={identity,snapshot,status:200,raw:undefined};
  const server=createServer((req,res)=>{
    requests.push({path:req.url,token:req.headers.token===cred.user.nativeToken,method:req.method});
    const data=req.url.endsWith('part=snapshot')?state.snapshot:state.identity;
    res.writeHead(state.status,{'Content-Type':'application/json',...(state.status===302?{location:'/forbidden'}:{})});
    res.end(state.raw??JSON.stringify(data));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const gateway=new ZenTao('http://127.0.0.1:'+server.address().port+'/zentao/',()=>now);
  const auth=new Authority(()=>({users:[cred.user]}),gateway,()=>now);
  const p=auth.bind(cred.token).principal;
  return {state,requests,auth,p,gateway};
}

test('固定读取路径使用个人授权，收到快照后再核对权限和可见性',async t=>{
  const {state,requests,auth,p,gateway}=await fixture(t);
  const ctx=await auth.load(p);await auth.recheck(ctx);
  assert.equal(ctx.snapshot.rows.length,seed().length);
  assert.deepEqual(requests,['snapshot','check'].map(part=>({path:'/zentao/api.php/v2/my/oztcore?part='+part,method:'GET',token:true})));
  state.identity={...state.identity,visibility:'reassigned'};
  await assert.rejects(auth.recheck(ctx),{code:'AUTH_CHANGED'});
  state.identity={...state.identity,revision:'another-policy'};
  await assert.rejects(auth.recheck(ctx),{code:'AUTH_CHANGED'});
  state.snapshot.account='bob';
  await assert.rejects(auth.load(p),{code:'AUTH_CHANGED'});
  assert.equal(gateway.calls,5);
});

test('原生读接口区分无权限、会话过期、截断、协议不符和上游失败，不跟随跳转',async t=>{
  const {state,gateway,p,requests}=await fixture(t);
  for(const [status,raw,code] of [
    [401,'','UNAUTHORIZED'],[403,'','AUTH_CHANGED'],[409,'','AUTH_CHANGED'],[302,'','UPSTREAM_UNAVAILABLE'],
    [500,'','UPSTREAM_UNAVAILABLE'],[200,'bad-json','UPSTREAM_UNAVAILABLE'],[200,'{}','NATIVE_SCHEMA'],
    [503,'{"gaps":["row_budget_or_warning"]}','TRUNCATED'],[503,'{"gaps":["response_budget"]}','TRUNCATED'],
    [503,'{"gaps":["read_unavailable"]}','UPSTREAM_UNAVAILABLE'],
    [503,'{"gaps":["read_snapshot_changed"]}','RESULT_CHANGED'],
  ]){
    state.status=status;state.raw=raw;
    const count=requests.length;
    await assert.rejects(gateway.read(p),{code});
    assert.equal(requests.length,count+1);
    assert.equal(requests.at(-1).path,'/zentao/api.php/v2/my/oztcore?part=snapshot');
  }
  state.status=200;state.raw='{}';
  await assert.rejects(gateway.check(p),{code:'UPSTREAM_UNAVAILABLE'});
});

test('未核实的原生动作与非隔离地址预先拒绝',async t=>{
  const {gateway,p,state,requests}=await fixture(t);
  for(const address of ['https://example.test','http://localhost:80','http://127.0.0.1:3000/zentao?q=1','http://127.0.0.1:3000/#x'])assert.throws(()=>labUrl(address));
  assert.deepEqual(await gateway.write(p,{kind:'task.finish'},state.snapshot,'probe'),{status:'failed',code:'UNSUPPORTED'});
  assert.equal(requests.length,0);
});

test('原生旧投影省略改期历史时标记证据缺口，区别于明确的空历史',async t=>{
  const {state,gateway,p}=await fixture(t);
  const [legacy,complete]=state.snapshot.rows.filter(row=>row.kind==="task");
  delete legacy.deadlineEvents;
  complete.deadlineEvents=[];
  const rows=(await gateway.read(p)).rows.filter(row=>row.kind==="task");
  assert.ok(rows[0].gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE"));
  assert.ok(!rows[1].gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE"));
});
