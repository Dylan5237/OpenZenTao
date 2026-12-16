import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createDemo } from '../../dist/demo.js';
import { createHttpServer } from '../../dist/adapters/http.js';

async function client(bin, args, contents, creds) {
  const proc=spawn(process.execPath,['dist/adapters/'+bin+'.js',...args],{
    env:{...process.env,...creds},windowsHide:true,stdio:'pipe'});
  let data='';
  proc.stdout.on('data',b=>{data+=b});
  proc.stdin.end(contents);
  const [code]=await once(proc,'close');
  return {code,values:data.trim().split('\n').map(s=>JSON.parse(s))};
}
test('分别启动 HTTP、CLI、MCP 进程核对本人查询、拒绝和缺口',{timeout:30000}, async t=>{
  const demo=createDemo();
  const server=createHttpServer(demo.invoke);
  t.after(()=>{server.close();demo.close()});
  do {
    server.listen(0,'127.0.0.1');await once(server,'listening');
    if(server.address().port>10000 || ![5060,5061,6000,6566,6665,6666,6667,6668,6669,6697,10080].includes(server.address().port))break;
    server.close();await once(server,'close');
  }while(true);
  const url='http://127.0.0.1:'+server.address().port;
  const creds={OZT_URL:url,OZT_TOKEN:demo.tokens.alice};
  const input={productId:1,openedByMe:true,openOnly:true};
  const headers={authorization:'Bearer '+creds.OZT_TOKEN,'content-type':'application/json'};
  const req=async input=>(await fetch(url+'/v1/query_stories',{headers,method:'POST',body:JSON.stringify(input)})).json();
  const canonical=await req(input);
  assert.ok(canonical.ok,JSON.stringify(canonical));
  const cli=await client('cli',['query_stories','-'],JSON.stringify(input),creds);
  assert.equal(cli.code,0);
  const bad={...input,account:'bob'};
  const messages=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'parity',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list'},
    ...[input,bad].map((args,i)=>({id:3+i,method:'tools/call',params:{name:'query_stories',arguments:args}})),
  ];
  const mcp=await client('mcp',[],messages.map(m=>JSON.stringify({jsonrpc:'2.0',...m})).join('\n')+'\n',creds);
  assert.equal(mcp.code,0);
  const result=id=>mcp.values.find(m=>m.id===id)?.result;
  assert.ok(result(2)?.tools?.some(t=>t.name==='query_stories'));
  for(const body of [cli.values[0],result(3)?.structuredContent]){
    assert.deepEqual(body.data,canonical.data);
    assert.deepEqual(body.gaps,canonical.gaps);
    assert.equal(body.completeness,'partial');assert.ok(body.opId);
  }
  const reject=await client('cli',['query_stories'],JSON.stringify(bad),creds);
  assert.equal(reject.code,1);
  for(const body of [reject.values[0],result(4).structuredContent,await req(bad)])assert.equal(body.error.code,'INVALID_INPUT');
});
