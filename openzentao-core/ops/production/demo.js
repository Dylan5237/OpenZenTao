const el=id=>document.getElementById(id);
const ref=/^#ref=([A-Za-z0-9_-]{32})$/.exec(location.hash)?.[1];
history.replaceState(null,"",location.pathname);
const events={task_assigned:"新任务指派",task_rescheduled:"任务改期",task_today:"今日到期",
  task_overdue:"首次逾期",bug_accepted:"Bug 已受理",task_digest:"个人任务日报"};
const statuses={wait:"未开始",doing:"进行中",active:"待处理",done:"已完成",resolved:"已解决",closed:"已关闭"};
function fact(label,value){
  const row=document.createElement("div"),term=document.createElement("dt"),detail=document.createElement("dd");
  term.textContent=label;detail.textContent=value;
  row.append(term,detail);el("facts").append(row);
}
async function display(){
  el("retry").hidden=true;
  if(!ref){
    el("event").textContent="需要原消息";
    el("title").textContent="请从企微通知重新打开";
    el("time").textContent="刷新或复制当前页面地址不会保留通知链接。";
    return;
  }
  el("event").textContent="正在核对通知";
  try{
    const response=await fetch("./demo/card",{method:"POST",cache:"no-store",credentials:"omit",
      redirect:"error",referrerPolicy:"same-origin",headers:{Authorization:"Bearer "+ref}});
    if(!response.ok)throw Error("unavailable");
    const {data}=await response.json();
    el("event").textContent=events[data.event];
    el("time").textContent="通知时间　"+new Date(data.at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
    el("facts").replaceChildren();
    if(data.kind==="digest"){
      el("title").textContent=data.day+" 工作安排";
      fact("已逾期",data.overdue+" 项");fact("今天到期",data.today+" 项");fact("未来 3 个工作日内到期",data.soon+" 项");
    }else{
      el("title").textContent=data.title;
      fact(data.kind==="task"?"任务编号":"Bug 编号","#"+data.id);
      fact("当前状态",statuses[data.status]??data.status);
      if(data.previous)fact("原截止日期",data.previous);
      if(data.kind==="task")fact("当前截止日期",data.deadline??"暂无法核实");
    }
  }catch{
    el("event").textContent="暂时无法查看";
    el("title").textContent="未能核实这条通知";
    el("time").textContent="请检查公司网络。链接过期、授权失效或任务状态变化时，内容会停止展示。";
    el("retry").hidden=false;
  }
}
el("retry").onclick=display;
display();
