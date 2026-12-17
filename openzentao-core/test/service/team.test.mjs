import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {setMember,revoke} from "../../dist/enrollment.js";
import {openService} from "../../dist/services/runtime.js";
import {configSchema} from "../../dist/config.js";
import {keys} from "../../dist/core/trust.js";
import {createHttpServer,listenLoopback} from "../../dist/adapters/http.js";

const reads=["product","execution"];
const employee=i=>({account:"emp"+i,grants:[1+i%3,1+(i+1)%3].map(productId=>({
  productId,reads,executionIds:[productId*10+i%2],actions:[]
}))});
const settings=()=>({mode:"production",channel:"disabled",nativeUrl:"https://native.example.invalid",
  port:7819,users:[],access:{accounts:[],revoked:[],origin:"https://core.example.invalid",ttlSeconds:600,
    reads,readOnly:true,members:Array.from({length:20},(_,i)=>employee(i))}});
test("team roster requires individual keys and unambiguous identities",()=>{
  const c=settings(), [a,b]=c.access.members;
  c.access.readOnly=false;
  a.grants[0].actions=["task.assign"];
  assert.equal(configSchema.safeParse(c).success,false);
  a.publicKey=keys().publicKey;
  assert.ok(configSchema.safeParse(c).success);
  b.publicKey=a.publicKey;
  assert.equal(configSchema.safeParse(c).success,false);
  delete b.publicKey;
  b.account=a.account;
  assert.equal(configSchema.safeParse(c).success,false);
});

test("20 concurrent employees, overlapping products and projects, join, revoke, logout and restart",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"core-team-")), c=settings();
  const save=()=>writeFileSync(join(dir,"server.json"),JSON.stringify(c));
  save();
  const realFetch=globalThis.fetch;
  const rows=[1,2,3].flatMap(productId=>{
    const base={productId,title:"P"+productId,revision:"1",gaps:[],allowed:[],status:"normal"};
    return [{...base,id:productId,kind:"product"},...[0,1].map(i=>({...base,kind:"execution",
      id:productId*10+i,projectId:100+productId*10+i,projectVisible:true,storyIds:[],memberAccounts:[],begin:null,end:null}))];
  });
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    assert.equal(new URL(url).origin,c.nativeUrl);
    if(url.endsWith("/tokens"))return Response.json({token:"native-test-token-"+JSON.parse(opts.body).account});
    const account=opts.headers.Token.slice("native-test-token-".length);
    const id={account,revision:"acl",visibility:"v"};
    return Response.json(url.endsWith("check")?id:{...id,nativeProducts:[1,2,3],unavailable:[],gaps:[],rows});
  });
  const start=async()=>{
    const {app,sessions}=openService(dir);
    const server=createHttpServer(app.invoke,{sessions:sessions.invoke,origin:c.access.origin});
    const port=await listenLoopback(server);
    return {close(){server.closeAllConnections();server.close();app.close();},
      async call(path,token,input={}){
        const response=await realFetch("http://127.0.0.1:"+port+path,{method:"POST",headers:{
          "Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(input)});
        return response.json();
      }};
  };
  let host=await start();
  t.after(()=>{host.close();rmSync(dir,{recursive:true,force:true});});
  const login=account=>host.call("/session/login",null,{account,password:"fixture"});
  const tokens=await Promise.all(c.access.members.map(async m=>(await login(m.account)).data.token));
  assert.equal(new Set(tokens).size,20);
  const pages=await Promise.all(tokens.map(token=>host.call("/v1/query_executions",token,{limit:1})));
  await Promise.all(tokens.map(async(token,i)=>{
    const a=pages[i].data;
    assert.equal(a.total,2);
    const b=await host.call("/v1/query_executions",token,{limit:1,page:2,pageStamp:a.pageStamp});
    assert.deepEqual([a.items[0].id,b.data.items[0].id].sort(),employee(i).grants.flatMap(g=>g.executionIds).sort());
    const project=await host.call("/v1/query_executions",token,{projectId:a.items[0].projectId});
    assert.equal(project.data.total,1);
    const hidden=await host.call("/v1/query_executions",token,{projectId:a.items[0].projectId+(i%2?-1:1)});
    assert.equal(hidden.data.total,0);
    const products=await host.call("/v1/query_products",token);
    assert.deepEqual(products.data.items.map(x=>x.id).sort(),employee(i).grants.map(g=>g.productId).sort());
  }));
  assert.equal((await login("emp20")).ok,false);
  const input=join(dir,"member.json");
  writeFileSync(input,JSON.stringify(employee(20)));
  setMember(dir,input);
  revoke(dir,"emp0","personal");
  revoke(dir,"emp3","personal");
  writeFileSync(input,JSON.stringify(employee(3)));
  setMember(dir,input);
  assert.equal((await host.call("/v1/whoami",tokens[3])).ok,false);
  assert.ok((await login("emp3")).ok);
  assert.ok((await login("emp20")).ok);
  assert.equal((await host.call("/v1/whoami",tokens[0])).ok,false);
  assert.equal((await login("emp0")).ok,false);
  assert.ok((await host.call("/session/logout",tokens[1])).ok);
  assert.equal((await host.call("/v1/whoami",tokens[1])).ok,false);
  assert.ok((await host.call("/v1/whoami",tokens[2])).ok);
  host.close();host=await start();
  assert.equal((await host.call("/v1/whoami",tokens[2])).ok,false);
  assert.ok((await login("emp2")).ok);
  assert.equal((await login("emp0")).ok,false);
});
