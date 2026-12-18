import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createHttpServer, listenLoopback } from "./adapters/http.js";
import { provision } from "./config.js";
import { enroll, issueKey, revoke, setMember } from "./enrollment.js";
import { openService } from "./services/runtime.js";
import { manageNotifications } from "./wecom/admin.js";

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  state:{type:"string",default:".local/demo"}, port:{type:"string",default:"7819"},
  lab:{type:"string"},simulate:{type:"boolean",default:false},
  input:{type:"string"},out:{type:"string"},account:{type:"string"},purpose:{type:"string"},
}});
const dir=resolve(values.state);
async function start() {
  if(positionals.length!==1)throw new Error("命令无效");
  const command=positionals[0];
  if(command==="notify-check" || command==="notify-apply" || command==="notify-status"){
    const result=await manageNotifications(dir,command,values.input?resolve(values.input):undefined);
    console.log(JSON.stringify(result));
    if(!result || typeof result!=="object" || !("ok" in result) || !result.ok)process.exitCode=1;
    return;
  }
  if(command==="member-set" && values.input){
    setMember(dir,resolve(values.input));
    console.log("个人授权已替换，该员工需要重新登录。");
    return;
  }
  if(positionals[0]==="keygen" && values.out && values.account) {
    issueKey(values.account,resolve(values.out));
    console.log("本人确认密钥已生成。仅向受信管理员提供 public.json。");
    return;
  }
  if(positionals[0]==="enroll" && values.input) {
    await enroll(dir,resolve(values.input),values.out?resolve(values.out):undefined);
    console.log("原生身份和可见范围已复核，已更新该用途的授权。");
    return;
  }
  if(positionals[0]==="revoke" && values.account && values.purpose) {
    revoke(dir,values.account,values.purpose);
    console.log("已撤销该用途的 Core 授权。");
    return;
  }
  if(positionals[0]==="init") {
    provision(dir,Number(values.port),values.lab,values.simulate?"simulated":"disabled");
    console.log("隔离实例已初始化。clients 仅供相应本人使用，approvers 应单独保管。");
    return;
  }
  if(positionals[0]!=="serve")throw new Error("命令无效");
  const {conf,gateway,app,channel,sessions}=openService(dir);
  let stopped=false;
  let timer:NodeJS.Timeout|undefined;
  let running:Promise<void>=Promise.resolve();
  function scan() {
    if(!channel || stopped)return;
    running=channel.tick().then(result=>{
      if(conf.selfNotice)console.log(JSON.stringify({pilot:conf.selfNotice,...result}));
      else if(!result.ok)console.error(JSON.stringify({channel:result.status,gaps:result.gaps}));
    },()=>console.error("企微扫描失败，本轮不重放未知回执")).finally(()=>{
      if(!stopped)timer=setTimeout(scan,conf.selfNotice || conf.teamNotice || conf.personalNotice?60_000-Date.now()%60_000:5000);
    });
  }
  const server=createHttpServer(app.invoke,{sessions:sessions?.invoke,origin:conf.access?.origin});
  if(conf.selfNotice)server.on("request",(req,res)=>{
    if(req.method==="POST" && req.url==="/v1/open_link")
      res.once("finish",()=>console.log(JSON.stringify({noticeDetailStatus:res.statusCode})));
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  let port: number;
  try {
    port=await listenLoopback(server,conf.port);
  } catch {
    app.close();
    console.error("本机 HTTP 监听失败，请检查端口是否被占用或被 Fetch 禁用。可用端口 0 自动选择。");
    process.exitCode=1;
    return;
  }
  function stop() {
    if(stopped)return;
    stopped=true;clearTimeout(timer);
    server.close(()=>{void running.finally(()=>app.close());});
  }
  server.on("error",()=>{console.error("本机服务无法监听，请检查端口及配置");process.exitCode=1;stop();});
  process.once("SIGTERM",stop);
  process.once("SIGINT",stop);
  process.once("disconnect",stop);
  console.log(JSON.stringify({
    mode:gateway.mode,url:"http://127.0.0.1:"+port,channel:app.channel?.status()??"disabled",
  }));
  scan();
}
try {await start();}catch{console.error("命令失败，请核对命令、环境配置、原生身份、用途与私有目录权限。");process.exitCode=1;}
