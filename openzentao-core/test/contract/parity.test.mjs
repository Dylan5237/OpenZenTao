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

test('三端共享同一个签名挑战、强制规则、查重提示和回执，不能凭客户端确认字段提交',{timeout:60000},async t=>{
  const demo=createDemo({clock:()=>Date.parse("2026-12-16T10:00:00+08:00")});
  const server=createHttpServer(demo.invoke);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();demo.close()});
  const url="http://127.0.0.1:"+server.address().port;
  const creds={OZT_URL:url,OZT_TOKEN:demo.tokens.alice};
  const http=async(name,args)=>(await fetch(url+"/v1/"+name,{
    headers:{authorization:"Bearer "+creds.OZT_TOKEN,"content-type":"application/json"},
    method:"POST",body:JSON.stringify(args)})).json();
  const cli=async(name,args)=>(await client("cli",[name,"-"],JSON.stringify(args),creds)).values[0];
  const mcp=async(name,args)=>{
    const requests=[
      {id:1,method:"initialize",params:{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"signed-parity",version:"1"}}},
      {method:"notifications/initialized"},
      {id:2,method:"tools/call",params:{name,arguments:args}},
    ];
    const p=await client("mcp",[],requests.map(r=>JSON.stringify({jsonrpc:"2.0",...r})).join("\n")+"\n",creds);
    return p.values.find(r=>r.id===2)?.result?.structuredContent;
  };
  const clients=[http,cli,mcp];
  const create={kind:"task.create",storyId:101,executionId:11,assignedTo:"alice",title:"跨端联调",deadline:"2030-03-01"};
  const request=(c,key="isolation-preview")=>({changes:[c],idempotencyKey:key});
  const {storyId,...unlinked}=create;
  for(const [c,code] of [[unlinked,"INVALID_INPUT"],[{kind:"task.finish",taskId:201},"UNSUPPORTED"],
    [{kind:"task.reschedule",taskId:201,deadline:"2030-04-01"},"INVALID_INPUT"],
    [{...create,storyId:104},"DESIGN_REJECTED"]]){
    const replies=await Promise.all(clients.map(run=>run("preview_operation",request(c))));
    assert.deepEqual(replies.map(r=>r.error?.code),[code,code,code]);
  }
  const story={kind:"story.create",productId:1,assignedTo:"alice",title:"补齐空列表反馈",spec:"对照",verify:"可查",category:"feature"};
  for(const run of clients){
    const r=await run("preview_operation",request(story,"isolated-duplicate-story"));
    assert.ok(r.data.targets[0].warnings.some(text=>text.includes("#101")));
  }
  for(const [i,run] of clients.entries()){
    const p=await run("preview_operation",request({...create,title:create.title+i},"cross-preview-"+i));
    assert.ok(p.ok && p.data.status==="preview");
    const opId=p.opId;
    const fake=await run("confirm_operation",{opId,previewAck:true,proof:"x".repeat(86)});
    assert.equal(fake.error.code,"CONFIRMATION_REQUIRED");
    assert.equal(demo.gateway.calls,i);
    const signed={opId,previewAck:true,proof:demo.sign(p.data,"alice")};
    const r=await run("confirm_operation",signed);
    assert.equal(r.data.status,"confirmed");
    const replay=await clients[(i+1)%3]("confirm_operation",signed);
    assert.deepEqual(replay.data,r.data);
    const status=await clients[(i+2)%3]("get_operation",{opId});
    assert.deepEqual(status.data,r.data);
    assert.equal(demo.gateway.calls,i+1);
  }
});
