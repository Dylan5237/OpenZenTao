import test from "node:test";
import assert from "node:assert/strict";
import { renderNotice } from "../../dist/wecom/templates.js";
import { buildAppPayload } from "../../dist/wecom/app-transport.js";
import { eventKinds } from "../../dist/core/result.js";
import { settingsSchema,demoSettings } from "../../dist/wecom/settings.js";

const fields={name:"【测试】导出表格",product:"协作演示",module:"报表中心",deadline:"2030-04-11",
  previousDeadline:"2030-04-08",reason:"等待联调窗口",operator:"demo",at:Date.parse("2030-04-07T10:00:00+08:00"),
  featureId:101,release:"演示版本",items:[]};
const link="https://workbench.example.invalid/#ref="+"x".repeat(32);
test("历史受理样式和改期样式逐行比对",()=>{
  assert.equal(renderNotice("bug_accepted",401,fields),[
    "**【Bug 已受理】协作演示**","> 问题：#401 【测试】导出表格","> 模块：报表中心",
    '> 状态：<font color="info">已受理</font>',"您反馈的问题已确认为 BUG，已受理。",
    '<font color="comment">后续处理进展可在禅道工作台查看。</font>'
  ].join("\n"));
  for(const event of ["manager_rescheduled","task_rescheduled"])
    assert.equal(renderNotice(event,201,fields),[
      "**【任务改期】截止日期已调整**","> 任务：#201 【测试】导出表格","> 归属：协作演示 / 报表中心",
      '> 截止日：2030-04-08 → <font color="warning">2030-04-11</font>',"> 原因：等待联调窗口",
      '<font color="comment">操作人：demo · 2030-04-07 10:00</font>'
    ].join("\n"));
});
test("十个事件使用引用块和固定提示，受控深链，不透传正文或可执行标记",()=>{
  for(const event of eventKinds){
    const kind=event.startsWith("bug")?"bug":event==="task_digest"?"digest":event==="design_handoff"?"story":"task";
    const payload=buildAppPayload(link.split("#")[0],3,"demo","x".repeat(32),event,
      {event,target:{kind,id:kind==="digest"?0:101},body:"私密正文",title:"内部标题",
       approvedProduct:"协作演示",template:{...fields,name:"<>\n[恶意](https://evil.invalid)",reason:"<@all>\n**点击**"}});
    assert.equal(payload.msgtype,"markdown");
    const md=payload.markdown.content;
    assert.match(md,/^\*\*【.+】.*\*\*\n> /);
    assert.match(md,/<font color="comment">/);
    assert.ok(md.endsWith("("+link+")"));
    assert.doesNotMatch(md,/evil|@all|私密正文|内部标题|\*\*点击/);
    assert.ok(Buffer.byteLength(md)<=2048);
  }
});
test("纯企微授权不会收到受控文案或链接，核准文案不能有重复编号",()=>{
  const message={event:"bug_accepted",target:{kind:"bug",id:401},minimalOnly:true,approvedProduct:"协作演示",template:fields};
  const md=buildAppPayload("https://example.invalid/",1,"demo","x".repeat(32),message.event,message).markdown.content;
  assert.match(md,/> 编号：Bug #401/);
  assert.doesNotMatch(md,/导出表格|报表中心|#ref|https|工作台/);
  const release={...message,event:"bug_release_check"};
  assert.doesNotMatch(buildAppPayload("https://example.invalid/",1,"demo","x".repeat(32),release.event,release)
    .markdown.content,/工作台|版本名称|#ref|https|演示版本/);
  const cfg=demoSettings(),issue={id:401,title:"对外样例"};
  cfg.feedbackProducts=[{productId:1,name:"协作演示",issues:[issue,issue]}];
  assert.equal(settingsSchema.safeParse(cfg).success,false);
});
test("长汇总保持总数、排序、完整字符和受控链接",()=>{
  const items=Array.from({length:200},(_,i)=>({id:i+1,risk:i?"overdue":"soon",name:"需求🔎".repeat(40),deadline:"2030-04-08"}));
  const text=renderNotice("task_digest",0,{items},link);
  assert.match(text,/已逾期 199 项 · 今日到期 0 项 · 临期 1 项\n> 已逾期 · #2/);
  assert.ok(Buffer.byteLength(text)<=2048 && text.endsWith("("+link+")") && !text.includes("�"));
});

test("改期只把明确的空值展示为空，区分缺证、不可见和未知",()=>{
  for(const event of ["manager_rescheduled","task_rescheduled"]){
    const empty=renderNotice(event,201,{previousDeadline:null,reason:"",operatorRestricted:true,operator:"private"});
    assert.match(empty,/未设置 →/);
    assert.match(empty,/原因：未填写/);
    assert.match(empty,/操作人：无权查看/);
    assert.doesNotMatch(empty,/private/);
    for(const missingHistory of [true,false]){
      const md=renderNotice(event,201,{missingHistory,reason:null,operator:null});
      assert.doesNotMatch(md,/未设置|未填写|未记录/);
      assert.match(md,missingHistory?/历史证据缺失 →/:/未知 →/);
    }
    assert.match(renderNotice(event,201,{reason:"https://example.invalid"}),/原因：内容不展示/);
  }
});
