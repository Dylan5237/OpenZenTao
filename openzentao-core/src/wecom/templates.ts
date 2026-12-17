import type { EventKind } from "./settings.js";

// Only a verified recipient projection or the isolated test fixture populates these fields.
export interface NoticeFields {
  product?: string;
  module?: string;
  name?: string;
  deadline?: string;
  previousDeadline?: string | null;
  reason?: string | null;
  operator?: string | null;
  at?: number;
  featureId?: number;
  release?: string;
  items?: readonly {id:number; risk:"overdue"|"today"|"soon"; name?:string; deadline:string}[];
  omitLink?: boolean;
  missingHistory?: boolean;
  readOnly?: boolean;
  nativeOrigin?: string;
  operatorRestricted?: boolean;
}

const limit=2048;
const comment=(v:string)=>'<font color="comment">'+v+'</font>';
const info=(v:string)=>'<font color="info">'+v+'</font>';
const warning=(v:string)=>'<font color="warning">'+v+'</font>';
function field(value:string|null|undefined,budget=180):string {
  if(!value) return "";
  const raw=value.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu," ").trim();
  if(/(?:https?:|www\.|[a-z]+:\/\/|bearer\s|(?:token|password|secret|密码|密钥)\s*[:=])/iu.test(raw.normalize("NFKC")))return "";
  const safe=raw.replace(/[<>@*_~\x60\[\]()\\|&!#]/gu,c=>String.fromCharCode(c.charCodeAt(0)+0xfee0));
  if(Buffer.byteLength(safe)<=budget)return safe;
  let out="";
  for(const ch of safe){if(Buffer.byteLength(out+ch)>budget-3)break;out+=ch;}
  return out+"…";
}
const risks={
  task_due:["【即将到期】任务进度提醒","即将到期","请关注完成进度，必要时进入工作台调整计划。"],
  task_today:["【今日到期】任务提醒","今日到期","请及时完成，或进入工作台调整计划。"],
  task_overdue:["【已逾期】任务提醒","已逾期","请尽快处理，或进入工作台说明并调整计划。"]
} as const;

export function renderNotice(event:EventKind,id:number,f:NoticeFields,url?:string):string|null {
  const name=field(f.name,240),product=field(f.product),module=field(f.module);
  const task="> 任务：#"+id+(name?" "+name:"");
  const date=field(f.deadline,40)||"未知";
  const lines:string[]=[];
  const origin=f.readOnly?f.nativeOrigin:undefined;
  const native=(kind:"task"|"bug"|"story",key:number)=>{
    if(!Number.isSafeInteger(key) || key<=0)throw Error("原生条目编号不合法");
    return origin+"/index.php?m="+kind+"&f=view&"+kind+"ID="+key;
  };
  const bug=event==="bug_accepted" || event==="bug_release_check";
  const link=f.omitLink?"":origin?(event==="task_digest"?"":event==="design_handoff"?
    "\n[查看禅道设计需求]("+native("story",id)+")":bug?
    "\n[查看禅道 Bug]("+native("bug",id)+")":"\n[查看禅道任务]("+native("task",id)+")"):
    url?"\n[打开禅道工作台]("+url.replaceAll("(","%28").replaceAll(")","%29")+")":"";
  switch(event){
    case "bug_accepted":
    case "bug_release_check":{
      const accepted=event==="bug_accepted";
      lines.push(accepted?"**【Bug 已受理】"+(product||"反馈进度更新")+"**":
        "**【Bug 已发布】"+(product?product+" · ":"")+"请协助验收**");
      lines.push(name?"> 问题：#"+id+" "+name:"> 编号：Bug #"+id);
      if(module)lines.push("> 模块："+module);
      if(accepted)lines.push("> 状态："+info("已受理"),"您反馈的问题已确认为 BUG，已受理。",
        comment(f.omitLink?"如需了解进展，请通过原反馈渠道联系。":origin?"可在原生禅道查看处理进展。":"后续处理进展可在禅道工作台查看。"));
      else lines.push(...(f.omitLink?[]:["> 版本："+info(field(f.release)||"版本名称请到工作台查看")]),
        comment("请协助验收；如仍有问题请按原渠道反馈。"));
      break;
    }
    case "manager_rescheduled":
    case "task_rescheduled":{
      const at=f.at && Number.isFinite(f.at) && f.at>0 && f.at<253402271999000
        ? new Date(f.at+28800000).toISOString().slice(0,16).replace("T"," ") : "时间未知";
      const unknown=f.missingHistory?"历史证据缺失":"未知";
      const previous=f.previousDeadline===null?"未设置":field(f.previousDeadline,40)||unknown;
      const reason=f.reason===""?"未填写":field(f.reason,420)||(f.reason?"内容不展示":unknown);
      const operator=f.operatorRestricted?"无权查看":field(f.operator,100)||unknown;
      lines.push("**【任务改期】截止日期已调整**",task,
        "> 归属："+([product,module].filter(Boolean).join(" / ")||"未知"),
        "> 截止日："+previous+" → "+warning(date),
        "> 原因："+reason,
        comment("操作人："+operator+" · "+at));
      break;
    }
    case "task_due":case "task_today":case "task_overdue":{
      const [title,tag,hint]=risks[event];
      lines.push("**"+title+"**",task);
      if(product)lines.push("> 产品："+product);
      lines.push("> 截止日："+(event==="task_due"?info:warning)(date+"（"+tag+"）"),comment(f.readOnly?"可查看当前任务详情。如需调整计划，请前往原生禅道。":hint));
      break;
    }
    case "task_assigned":
      lines.push("**【新任务】你有新的任务指派**",task);
      if(product)lines.push("> 产品："+product);
      lines.push(comment(f.readOnly?"请核对任务详情及截止时间。":"请进入工作台查看并安排进度。"));
      break;
    case "task_digest":{
      if(!f.items)return null;
      const groups=[["overdue","已逾期"],["today","今日到期"],["soon","临期"]] as const;
      lines.push("**【任务日报】个人任务时效汇总**","> "+groups.map(([k,label])=>
        label+" "+f.items!.filter(i=>i.risk===k).length+" 项").join(" · "));
      const end=comment(f.readOnly?"仅统计本人可见、已确认产品归属的未完成任务。临期按未来 3 个工作日计算。":"请进入工作台查看全部任务。");
      outer:for(const [key,label] of groups)for(const item of f.items){
        if(item.risk!==key)continue;
        const number=origin && !f.omitLink?"[任务 #"+item.id+"]("+native("task",item.id)+")":"#"+item.id;
        const detail="> "+label+" · "+number+" "+field(item.name,72)+" · "+field(item.deadline,40);
        if(Buffer.byteLength([...lines,detail,end].join("\n")+link)>limit)break outer;
        lines.push(detail);
      }
      lines.push(end);
      break;
    }
    case "design_handoff":
      if(!Number.isSafeInteger(f.featureId)||!f.featureId||f.featureId<1)return null;
      lines.push("**【设计移交】请核对接收**","> 设计需求：#"+id+(name?" "+name:""),
        origin?"> [研发需求 #"+f.featureId+"]("+native("story",f.featureId)+")":"> 研发需求：#"+f.featureId,
        comment(origin?"请在禅道核对移交内容。":"请进入工作台核对移交内容。"));
      break;
    default:return null;
  }
  const content=lines.join("\n")+link;
  return Buffer.byteLength(content)<=limit?content:null;
}
