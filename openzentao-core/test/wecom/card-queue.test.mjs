import { activatedWorld } from "./_helper.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {createWorld,demoSettings} from "./_helper.mjs";
import {simulatedApp,WecomAppTransport} from "../../dist/wecom/app-transport.js";

const now=Date.UTC(2026,11,16,2);
test("从实际改期回读到应用卡片，只带授权引用，重新鉴权后打开当前任务",async t=>{
  const cards=[];
  const transport=new WecomAppTransport({agentId:3,workbenchUrl:"https://workspace.example.invalid/",
    allowlist:[{account:"alice",recipient:"alice.simulated"}]},
    async body=>{cards.push(body);return {errcode:0,msgid:"sensitive-channel-id"}},()=>now);
  const settings=demoSettings();
  settings.recipients=[{account:"alice",externalId:"alice.simulated",events:["task_rescheduled"]}];
  const world=createWorld({settings,transport,now});t.after(()=>world.close());
  await world.reschedule(201,"2026-12-20");
  assert.equal((await world.wecom.tick()).accepted,1);
  assert.equal(cards.length,1);
  const [card]=cards;
  assert.equal(card.touser,"alice.simulated");
  assert.equal(card.msgtype,"markdown");
  const url=card.markdown.content.match(/\[打开禅道工作台\]\(([^)]+)\)/)[1];
  assert.match(url,/^https:\/\/workspace\.example\.invalid\/#ref=[a-zA-Z0-9_-]{24,128}$/);
  assert.match(card.markdown.content,/【任务改期】[\s\S]*截止日：.*→ <font color="warning">2026-12-20<\/font>/);
  const ref=url.split("#ref=")[1];
  const list=await world.call("list_notifications",{});
  assert.equal(list.data.items[0].ref,ref);
  assert.match(list.data.items[0].receipt.receiptId,/^wxapp-[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(list).includes("sensitive-channel-id"));
  assert.equal((await world.call("open_link",{ref},"bob")).error.code,"NOT_VISIBLE");
  assert.equal((await world.call("open_link",{ref})).data.deadline,"2026-12-20");
  assert.equal((await world.wecom.tick()).sent,0);
  settings.recipients[0].events=[];
  assert.equal((await world.call("open_link",{ref})).ok,false);
});
test("运行时模拟通道使用单人应用卡片并明确标示模拟回执，无网络请求",async t=>{
  const settings=demoSettings();
  t.mock.method(globalThis,"fetch",async()=>{throw Error("forbidden")});
  const world=await activatedWorld({settings,now,transport:simulatedApp(()=>settings,()=>now)});
  t.after(()=>world.close());
  await world.reschedule(201,"2026-12-18");
  await world.handoff(104,101,"bob");
  await world.wecom.tick();
  const messages=[];
  for(const actor of ["alice","bob"]){
    const r=await world.call("list_notifications",{},actor);
    messages.push(...r.data.items);
  }
  assert.deepEqual([...new Set(messages.map(m=>m.event))].sort(),
    ["bug_release_check","design_handoff","task_due","task_rescheduled"]);
  for(const m of messages)assert.match(m.receipt.receiptId,/^sim-card-[a-f0-9]{64}$/);
  assert.equal(globalThis.fetch.mock.callCount(),0);
});
