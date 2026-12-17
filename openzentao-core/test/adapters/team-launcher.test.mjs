import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {runLauncher} from "../../developer/access/openzentao.mjs";

test("employee launcher uses server capability state and discards a revoked session",async t=>{
  const sessionDir=mkdtempSync(join(tmpdir(),"team-launcher-"));
  t.after(()=>rmSync(sessionDir,{recursive:true,force:true}));
  const url="https://core.example.invalid",account="alice",token="x".repeat(43);
  let output="",revoked=false,access="restricted";
  const options={sessionDir,service:{url},writeOut:s=>output+=s,writeErr:()=>{},protect:buf=>buf,
    prompt:async()=>({account,password:"fixture"}),
    fetchImpl:async(target,init)=>{
      assert.equal(new URL(target).origin,url);
      if(target.endsWith("/login"))return Response.json({ok:true,data:{account,token,expiresAt:Date.now()+60000}});
      assert.equal(init.headers.Authorization,"Bearer "+token);
      if(revoked)return Response.json({ok:false,error:{code:"UNAUTHORIZED"}},{status:401});
      return Response.json({ok:true,data:target.endsWith("/whoami")?{account,mode:"production"}:{actions:[{access}]}});
    }};
  assert.equal(await runLauncher(["login"],options),0);
  for(access of ["restricted","confirmation_required"]){
    output="";
    assert.equal(await runLauncher(["status","--json"],options),0);
    assert.equal(JSON.parse(output).readOnly,access==="restricted");
    assert.ok(!output.includes(token));
  }
  revoked=true;
  assert.notEqual(await runLauncher(["status","--json"],options),0);
  assert.equal(existsSync(join(sessionDir,"session.dat")),false);
});