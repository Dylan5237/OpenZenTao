import {test} from "node:test";
import assert from "node:assert/strict";
import {listenLoopback} from "../../dist/adapters/http.js";
import {createServer} from "node:http";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {resolve, join, dirname} from "node:path";
import {configSchema,loadConfig,provision} from "../../dist/config.js";
import {issueKey,enroll,revoke} from "../../dist/enrollment.js";
import {issue} from "../../dist/demo.js";
import {seed} from "../../dist/api/synthetic.js";
import {hash,secret} from "../../dist/core/trust.js";
import {openService} from "../../dist/services/runtime.js";

function temporary(t){
  const parent=resolve(".local");
  mkdirSync(parent,{recursive:true});
  const dir=mkdtempSync(join(parent,"authority-"));
  const cleanup=[];
  t.after(()=>{
    for(const close of cleanup)close();
    assert.equal(dirname(realpathSync(dir)),realpathSync(parent));
    rmSync(dir,{recursive:true,force:true});
  });
  return {dir,cleanup};
}
const read=file=>JSON.parse(readFileSync(file,"utf8"));

test("配置不接受私钥、换行不同的同一公钥、同一个原生令牌冒用两个账号",()=>{
  const a=issue("a",secret(),[1],Date.now()+60000);
  const b=issue("b",secret(),[1],Date.now()+60000);
  const config={users:[a.user,b.user],mode:"synthetic",port:0,channel:"disabled"};
  assert.ok(configSchema.safeParse(config).success);
  for(const fields of [{publicKey:a.user.publicKey.replaceAll("\n","\r\n")},
    {publicKey:b.privateKey},{nativeToken:a.user.nativeToken},{publicKey:"x".repeat(128)}]){
    assert.equal(configSchema.safeParse({...config,users:[a.user,{...b.user,...fields}]}).success,false);
  }
});

test("个人私钥在本地生成，不覆盖已有密钥，合成实例不能接入真实身份",async t=>{
  const {dir,cleanup}=temporary(t),keydir=join(dir,"signer");
  provision(dir,0);
  issueKey("alice",keydir);
  assert.throws(()=>issueKey("alice",keydir));
  const key=read(join(keydir,"approver.json"));
  const pair=read(join(keydir,"public.json"));
  assert.ok(key.privateKey && !pair.privateKey && pair.publicKey);
  await assert.rejects(enroll(dir,join(keydir,"public.json")));
  const token=read(join(dir,"clients/alice.json")).token;
  const runtime=openService(dir);cleanup.push(()=>runtime.app.close());
  assert.equal((await runtime.app.invoke("whoami",{},token)).body.ok,true);
  assert.throws(()=>revoke(dir,"alice","admin"));
  revoke(dir,"alice","personal");
  const result=await runtime.app.invoke("whoami",{},token);
  assert.equal(result.body.error.code,"UNAUTHORIZED");
});

test("受信任的身份文件必须与原生账户匹配，轮换和撤销不需要重启",async t=>{
  const {dir,cleanup}=temporary(t);
  const token="A".repeat(32);
  const identity={account:"alice",revision:"acl",visibility:"visible"};
  const s=createServer((req,res)=>{
    assert.equal(req.headers.token,token);
    const data=req.url.endsWith("part=check")?identity:
      {...identity,nativeProducts:[1],rows:seed().filter(r=>r.productId===1),gaps:[],unavailable:[]};
    res.end(JSON.stringify(data));
  });
  await listenLoopback(s);
  cleanup.push(()=>{s.closeAllConnections();s.close()});
  provision(dir,0);
  const conf=loadConfig(dir);
  writeFileSync(join(dir,"server.json"),JSON.stringify({...conf,mode:"zentao-22.6",nativeUrl:"http://127.0.0.1:"+s.address().port}));
  const runtime=openService(dir);cleanup.push(()=>runtime.app.close());
  const spec=join(dir,"enroll.json");
  const keydir=join(dir,"signer");
  issueKey("alice",keydir);
  const readOnly={productId:1,reads:["story"],actions:[]};
  const input={...read(join(keydir,"public.json")),purpose:"personal",expiresAt:Date.now()+60000,
    nativeToken:token,grants:[readOnly]};
  const write=async (obj,out)=>{writeFileSync(spec,JSON.stringify(obj));await enroll(dir,spec,out)};
  const path=join(dir,"client.json");
  for(const data of [
    {account:"guest"},{purpose:"admin"},{actor:"a"},{epoch:2},{purpose:"collector"},
    {grants:[{...readOnly,productId:2}]},{grants:[{...readOnly,executionIds:[17]}]},{expiresAt:0}
  ])await assert.rejects(write({...input,...data},path));
  assert.ok(!existsSync(path));
  await write(input,path);
  const first=read(path).token;
  assert.ok(loadConfig(dir).users.some(u=>u.tokenHash===hash(first)));
  assert.ok(!readFileSync(join(dir,"server.json"),"utf8").includes(first));
  const who=async value=>(await runtime.app.invoke("whoami",{},value)).body;
  assert.ok((await who(first)).ok);
  await assert.rejects(write(input,path));
  assert.ok((await who(first)).ok);
  const second=join(dir,"second.json");
  await write(input,second);
  assert.equal((await who(first)).error.code,"UNAUTHORIZED");
  assert.ok((await who(read(second).token)).ok);
  const {publicKey,...collector}={...input,purpose:"collector"};
  await assert.rejects(write(collector));
  revoke(dir,"alice","personal");
  assert.equal((await who(read(second).token)).error.code,"UNAUTHORIZED");
  await assert.rejects(write({...collector,grants:[{...readOnly,actions:["story.assign"]}]}));
  await write(collector);
  assert.equal(runtime.auth.internal("alice","collector").principal.purpose,"collector");
  revoke(dir,"alice","collector");
  assert.throws(()=>runtime.auth.internal("alice","collector"));
});
