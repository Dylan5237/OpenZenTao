// Employee launcher. A session belongs to one HTTPS origin and one OS user.
import { existsSync,readFileSync,writeFileSync,renameSync,mkdirSync,lstatSync,unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { runCli } from "./dist/adapters/cli.js";
import { startStdioMcp } from "./dist/adapters/mcp.js";

const dir=join(homedir(),".openzentao");
const file=join(dir,"session.dat");
const windows=process.platform==="win32";
function fail(message){throw new Error(message);}
function protect(data,operation){
  if(!windows)return data;
  const exe=join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const script="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
    "$inBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());"+
    "$outBytes=[Security.Cryptography.ProtectedData]::"+operation+"($inBytes,$null,'CurrentUser');"+
    "[Console]::Out.Write([Convert]::ToBase64String($outBytes))";
  const r=spawnSync(exe,["-NoProfile","-NonInteractive","-Command",script],
    {input:data.toString("base64"),windowsHide:true,encoding:"utf8"});
  if(r.status!==0)fail("无法访问本人 Windows 凭据保护服务。");
  return Buffer.from(r.stdout,"base64");
}
function save(session){
  mkdirSync(dir,{recursive:true,mode:0o700});
  const stat=lstatSync(dir);
  if(!stat.isDirectory() || (!windows && ((stat.mode&0o077)||stat.uid!==process.getuid())))fail("请保护个人目录权限。");
  const tmp=join(dir,randomUUID()+".tmp");
  writeFileSync(tmp,protect(Buffer.from(JSON.stringify(session)),"Protect"),{flag:"wx",mode:0o600});
  renameSync(tmp,file);
}
function load(url){
  const stat=lstatSync(file);
  if(!stat.isFile() || stat.size>16384 || (!windows && ((stat.mode&0o077)||stat.uid!==process.getuid())))fail("会话文件校验失败。");
  const session=JSON.parse(protect(readFileSync(file),"Unprotect").toString());
  if(session.url!==url || !Number.isSafeInteger(session.expiresAt) || !/^[A-Za-z0-9_-]{40,128}$/.test(session.token))fail("请先核对服务地址再登录。");
  return session;
}
async function prompt(){
  const input=process.stdin,output=process.stderr;
  if(!input.isTTY||!output.isTTY)fail("请在本人的交互式终端登录。");
  const rl=createInterface({input,output});
  const account=(await rl.question("禅道账号 ")).trim();
  rl.close();
  output.write("禅道密码（输入不回显） ");
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  try{
    const entered=await new Promise((resolve,reject)=>{
      let value="";
      function keyPress(ch,key){
        if(key?.name==="return"||key?.name==="enter"||key?.ctrl&&key.name==="c"){
          input.off("keypress",keyPress);
          if(key.ctrl)reject(new Error("已取消"));else resolve(value);
        }else if(key?.name==="backspace")value=Array.from(value).slice(0,-1).join("");
        else if(ch&&!key?.ctrl&&!key?.meta&&!/[\u0000-\u001f]/.test(ch))value+=ch;
      }
      input.on("keypress",keyPress);
    });
    return {account,password:entered};
  }finally{input.setRawMode(false);input.pause();output.write("\n");}
}
async function sessionRequest(url,path,body,token){
  const r=await fetch(url+"/session/"+path,{method:"POST",redirect:"error",signal:AbortSignal.timeout(32000),
    headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)});
  if(r.status===429)fail("请求频繁，请稍后登录。");
  const result=await r.json();
  if(!result.ok)fail(["UNAUTHORIZED","AUTH_CHANGED","RESULT_CHANGED","UPSTREAM_UNAVAILABLE","NOT_VISIBLE"].includes(result.error?.code)
    ?result.error.code:"接入失败");
  return result.data;
}
async function main(){
  const [command,...args]=process.argv.slice(2);
  const path=new URL("./service.json",import.meta.url);
  const service=existsSync(path)?JSON.parse(readFileSync(path,"utf8")):{url:process.env.OZT_URL};
  const url=service.url;
  if(typeof url!=="string" || new URL(url).origin!==url || !url.startsWith("https://"))fail("服务地址无效。");
  if(command==="login"){
    console.error("OpenZenTao 个人接入 "+url);
    let input;
    if(args.length===1 && args[0]==="--from-better"){
      const old=join(homedir(),".better-zentao","credentials.env");
      const stat=lstatSync(old);
      if(!stat.isFile()||stat.size>65536||(!windows && ((stat.mode&0o077)||stat.uid!==process.getuid())))fail("旧配置权限不匹配。");
      const legacy=parseEnv(readFileSync(old,"utf8"));
      if(!legacy.ZENTAO_BASE_URL || legacy.ZENTAO_BASE_URL.replace(/\/$/,"")!==service.previous ||
        !legacy.ZENTAO_ACCOUNT||!legacy.ZENTAO_PASSWORD)fail("旧配置与目标禅道不匹配，请在本人终端运行 login。");
      input={account:legacy.ZENTAO_ACCOUNT,password:legacy.ZENTAO_PASSWORD};
    }else if(args.length===0)input=await prompt();
    else fail("登录不接受命令行账号或密码。");
    const data=await sessionRequest(url,"login",input);
    if(data.account!==input.account || !Number.isSafeInteger(data.expiresAt) || !/^[A-Za-z0-9_-]{40,128}$/.test(data.token)||!(data.expiresAt>Date.now()))fail("身份不一致。");
    save({url,token:data.token,expiresAt:data.expiresAt});
    console.log("本人登录成功，有效至 "+new Date(data.expiresAt).toLocaleString()+"。运行 whoami 核对身份。");
    return;
  }
  if(!existsSync(file) && command==="logout"){console.log("本机当前没有会话。");return;}
  if(!existsSync(file))fail("UNAUTHORIZED");
  const session=load(url);
  if(command==="logout"){
    try{if(session.expiresAt>Date.now())await sessionRequest(url,"logout",{},session.token);}
    finally{unlinkSync(file);}
    console.log("已退出并移除本地会话。");return;
  }
  if(session.expiresAt<=Date.now())fail("UNAUTHORIZED");
  const env={OZT_URL:url,OZT_TOKEN:session.token};
  if(command==="mcp"){startStdioMcp({env});return;}
  if(command==="workbench"){
    const {createWorkbenchServer}=await import("./developer/workbench/server.mjs");
    const server=createWorkbenchServer({session});
    server.listen(0,"127.0.0.1",()=>console.log("个人工作台 http://127.0.0.1:"+server.address().port));
    return;
  }
  if(command==="stories"){
    const {fetchAllMyOpenStories}=await import("./developer/skills/my-open-stories/query-my-open-stories.mjs");
    const result=await fetchAllMyOpenStories({url,token:session.token,productId:Number(args[0]),limit:Number(args[1]??200)});
    console.log(JSON.stringify(result));
    if(!result.ok)process.exitCode=1;
    return;
  }
  process.exitCode=await runCli([command??"whoami",...args],{env});
}
main().catch(error=>{
  const reason=error.cause?.code??error.code??error.message;
  if(["请在本人的交互式终端登录。","请保护个人目录权限。","旧配置与目标禅道不匹配，请在本人终端运行 login。",
    "请先核对服务地址再登录。","服务地址无效。","登录不接受命令行账号或密码。","已取消","请求频繁，请稍后登录。"].includes(reason)){
    console.error(reason);process.exitCode=1;return;
  }
  const safe=/^[A-Z_0-9]{2,55}$/.test(reason)?reason:"CONNECTION_ERROR";
  console.error(safe+" · "+(process.argv[2]==="logout"?"退出状态未确认，请检查本人会话。":"请核对网络、公司证书和本人登录状态，必要时在终端重新运行 login。"));
  process.exitCode=1;
});
