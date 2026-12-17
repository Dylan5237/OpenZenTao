import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configSchema } from "../../dist/config.js";
import { ZenTao } from "../../dist/api/native.js";
import { openService } from "../../dist/services/runtime.js";
import { createHttpServer, listenLoopback } from "../../dist/adapters/http.js";
import { Sessions } from "../../dist/services/sessions.js";

const access={readOnly:true,accounts:["employee"],revoked:[],ttlSeconds:60,
  origin:"https://core.example.invalid",reads:["product"],productIds:[1]};
const conf={mode:"production",nativeUrl:"https://native.example.invalid",port:7819,channel:"disabled",users:[],access};
const nativeToken="native-session-only";
const login={account:"employee",password:"fake-credential"};
const identity={account:login.account,revision:"acl",visibility:"object"};
function snapshot(){
  return {...identity,nativeProducts:[1,2],gaps:[],unavailable:[],rows:[1,2].map(id=>({
    kind:"product",id,productId:id,title:"Product "+id,allowed:[],gaps:[],revision:"r",status:"normal"}))};
}
test("正式模式拒绝实验地址、混合身份、空策略、写入及通知",async()=>{
  assert.equal(configSchema.safeParse(conf).success,true);
  for(const change of [{mode:"synthetic"},{mode:"zentao-22.6"},{users:[{}]},{access:undefined},
      {access:{...access,readOnly:false}},{channel:"simulated"},{channel:"wecom"},
      ...["http://127.0.0.1:3000","http://native.example.invalid","https://localhost","https://user@native.example.invalid",
        "https://native.example.invalid/?redirect","https://native.example.invalid/path"].map(nativeUrl=>({nativeUrl}))])
    assert.equal(configSchema.safeParse({...conf,...change}).success,false);
  const gateway=new ZenTao(conf.nativeUrl,Date.now,"production");
  assert.deepEqual(gateway.verified,[]);
  assert.equal((await gateway.write({},{kind:"story.edit"})).code,"UNSUPPORTED");
  assert.equal((await gateway.comment({})).code,"UNSUPPORTED");
  assert.equal(gateway.calls,0);
  assert.throws(()=>new ZenTao(conf.nativeUrl));
});

test("本人接入复核原生账号、过期、撤权、重登和退出",async()=>{
  let now=1000,policy=access,checks=0;
  const source={login:async()=>nativeToken,read:async()=>snapshot(),check:async()=>{checks++;return identity;}};
  const sessions=new Sessions(()=>policy,source,()=>now);
  const start=async(input=login)=>(await sessions.invoke("login",input,"")).body;
  assert.equal((await start({...login,account:"another"})).ok,false);
  assert.equal(checks,0);
  assert.equal((await start({...login,grants:[]})).ok,false);
  const a=await start();
  assert.ok(a.ok);
  assert.deepEqual(sessions.access().users[0].grants,[{productId:1,reads:["product"],actions:[]}]);
  now=a.data.expiresAt;
  assert.deepEqual(sessions.access().users,[]);
  const b=await start();
  assert.notEqual(a.data.token,b.data.token);
  policy={...access,revoked:["employee"]};
  assert.deepEqual(sessions.access().users,[]);
  assert.equal((await start()).ok,false);
  policy=access;
  source.check=async()=>({...identity,account:"other"});
  assert.equal((await start()).error.code,"AUTH_CHANGED");
  source.check=async()=>identity;
  const c=await start();
  assert.equal((await sessions.invoke("logout",{},c.data.token)).status,200);
  assert.deepEqual(sessions.access().users,[]);
});

test("正式 HTTP 只接受可信同源或非浏览器请求，实时复核并禁止操作回执触发写入",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"ozt-production-"));
  const config=join(dir,"server.json");
  writeFileSync(config,JSON.stringify(conf));
  const {app,gateway,sessions}=openService(dir);
  let current=identity,readCount=0,checkCount=0;
  gateway.login=async()=>nativeToken;
  gateway.read=async()=>{readCount++;return {...snapshot(),...current};};
  gateway.check=async()=>{checkCount++;return current;};
  const server=createHttpServer(app.invoke,{sessions:sessions.invoke,origin:access.origin});
  const port=await listenLoopback(server);
  t.after(()=>{server.closeAllConnections();server.close();app.close();rmSync(dir,{recursive:true,force:true});});
  const call=async(path,body={},token,headers={})=>{
    const r=await fetch("http://127.0.0.1:"+port+path,{method:"POST",headers:{"Content-Type":"application/json",
      ...(token?{Authorization:"Bearer "+token}:{}),...headers},body:JSON.stringify(body)});
    return r.json();
  };
  for(const origin of ["https://untrusted.invalid","null",access.origin])
    assert.equal((await call("/session/login",login,null,{Origin:origin})).error.code,"CROSS_SITE_FORBIDDEN");
  const start=await call("/session/login",login,null,{Origin:access.origin,"Sec-Fetch-Site":"same-origin"});
  assert.ok(start.ok);
  const {token}=start.data;
  assert.ok(!JSON.stringify(start).includes(nativeToken));
  assert.equal((await call("/v1/whoami",{},token)).data.mode,"production");
  assert.equal((await call("/v1/query_products",{},token)).data.total,1);
  assert.equal(readCount,1);
  assert.equal(checkCount,3);
  current={...identity,visibility:"changed"};
  assert.equal((await call("/v1/query_products",{},token)).data.total,1);
  assert.equal(readCount,2);
  for(const method of ["get_operation","preview_operation","confirm_operation"])
    assert.equal((await call("/v1/"+method,{},token)).error.code,"READ_ONLY");
  assert.equal((await call("/session/logout",{},token)).ok,true);
  assert.equal((await call("/v1/whoami",{},token)).error.code,"UNAUTHORIZED");
  const second=(await call("/session/login",login)).data.token;
  writeFileSync(config,JSON.stringify({...conf,access:{...access,revoked:[login.account]}}));
  assert.equal((await call("/v1/query_products",{},second)).error.code,"UNAUTHORIZED");
  assert.ok(!readFileSync(config,"utf8").includes(nativeToken));
});
