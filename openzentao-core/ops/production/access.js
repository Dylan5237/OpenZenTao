const el=id=>document.getElementById(id);
let token, page=1, stamp;
async function post(path,body,auth=token){
  const response=await fetch(path,{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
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
  el("title").textContent="查看我的工作";
  el("explain").hidden=false;
}
async function query(){
  const original=token;
  el("next").disabled=true;
  el("status").textContent="正在核对本人权限和工作清单…";
  try{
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
