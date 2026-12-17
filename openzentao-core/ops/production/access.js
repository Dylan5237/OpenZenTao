const el=id=>document.getElementById(id);
let token, page=1, stamp;
const notice=location.pathname==="/notify/";
const ref=notice?/^#ref=([A-Za-z0-9_-]{24,128})$/.exec(location.hash)?.[1]:undefined;
if(notice){
  history.replaceState(null,"",location.pathname);
  el("title").textContent="查看企微通知详情";
  el("explain").textContent=ref?"请用接收该消息的本人禅道账号登录，重新核对权限与当前业务记录。":"请从企微原消息打开有效链接。";
  el("login").hidden=!ref;
}
async function post(path,body,auth=token){
  const response=await fetch((notice?"/notify":"")+path,{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
    headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer "+auth}:{})},body:JSON.stringify(body)});
  const result=await response.json();
  if(!result.ok)throw new Error(result.error?.code??"UNAVAILABLE");
  return result;
}
function showLogin(){
  token=stamp=undefined;page=1;
  el("items").replaceChildren();
  el("login").hidden=false;
  el("logout").hidden=el("next").hidden=true;
  el("title").textContent=notice?"查看企微通知详情":"查看我的工作";
  el("explain").hidden=false;
}
async function query(){
  const original=token;
  el("next").disabled=true;
  el("status").textContent="正在核对本人权限和工作清单…";
  try{
    if(notice){
      if(!ref)throw Error("LINK_EXPIRED");
      const {data,completeness}=await post("/v1/open_link",{ref});
      if(token!==original)return;
      const daily=data.kind==="digest";
      el("title").textContent=daily?data.day+" · 个人任务日报":(data.kind==="task"?"任务":"Bug")+" #"+data.id;
      const line=document.createElement("li");
      line.textContent=daily?"已逾期 "+data.overdue+" 项，今日到期 "+data.today+" 项，临期 "+data.soon+" 项。":
        data.title+" · "+data.status+(data.deadline?" · 截止 "+data.deadline:"");
      el("items").replaceChildren(line);
      el("status").textContent="已按本人当前权限核对。"+(completeness==="partial"?"部分关联无法核实，请对照原生禅道。":"");
      return;
    }
    const result=await post("/v1/my_work",{openOnly:true,limit:20,page,pageStamp:stamp});
    if(token!==original)return;
    const data=result.data;
    el("title").textContent="我的工作 · "+data.total+" 项";
    el("items").replaceChildren(...data.items.map(item=>{
      const row=document.createElement("li");
      row.textContent=({story:"需求",task:"任务",bug:"Bug"})[item.kind]+" #"+item.id+"　"+item.title;
      const meta=document.createElement("small");
      meta.textContent="　"+item.status+(item.deadline?" · 截止 "+item.deadline:"");
      row.append(meta);
      return row;
    }));
    stamp=data.pageStamp;
    el("next").hidden=!data.hasMore;
    el("next").textContent="下一页";
    el("status").textContent="第 "+page+" 页"+(result.completeness==="partial"?" · 部分数据或关联无法核实，请对照原生禅道。":"");
  }catch(e){
    if(token!==original)return;
    el("items").replaceChildren();
    el("title").textContent="我的工作";
    if(["AUTH_CHANGED","UNAUTHORIZED"].includes(e.message)){showLogin();el("status").textContent="授权已变更或过期，请重新登录。";return;}
    if(notice){
      el("title").textContent="企微通知详情";
      el("status").textContent=e.message==="LINK_EXPIRED"?"链接已过期。":"消息、业务状态或授权已变化，未显示历史内容。请核对原生禅道。";
      return;
    }
    page=0;stamp=undefined;
    el("status").textContent="本次读取未完成，请重新查询。";
    el("next").hidden=false;
    el("next").textContent="从首页重查";
  }finally{el("next").disabled=false;}
}
el("login").onsubmit=async event=>{
  event.preventDefault();
  el("enter").disabled=true;
  el("status").textContent="正在核对禅道身份…";
  try{
    const pending=post("/session/login",{account:el("account").value.trim(),password:el("password").value});
    el("password").value="";
    const {data}=await pending;
    token=data.token;
    el("login").hidden=el("explain").hidden=true;
    el("logout").hidden=false;
    await query();
  }catch(e){el("status").textContent=e.message==="UNAUTHORIZED"?"未能核实本人账号和权限，请检查登录信息。":"登录期间数据发生变化或服务暂不可用，请稍后重试。";}
  finally{el("enter").disabled=false;}
};
el("next").onclick=()=>{page++;query();};
el("logout").onclick=async()=>{
  const pending=post("/session/logout",{});
  showLogin();el("account").value="";
  try{await pending;el("status").textContent="已退出。";}
  catch{el("status").textContent="已清除本页身份，服务端退出未确认。";}
};
