import test from "node:test";
import assert from "node:assert/strict";
import { createDemo } from "../../dist/demo.js";
import { seed } from "../../dist/api/synthetic.js";
import { BztError } from "../../dist/core/errors.js";

function scope(t){
  let now=Date.UTC(2026,11,16);
  const rows=seed();
  const d=createDemo({rows,clock:()=>now});
  t.after(d.close);
  const counts={check:0,read:0};
  for(const key of Object.keys(counts)){
    const fn=d.gateway[key].bind(d.gateway);
    d.gateway[key]=async p=>{counts[key]++;return fn(p)};
  }
  const page=async(input={},account="alice")=>(await d.invoke("query_stories",{productId:1,limit:1,...input},d.tokens[account])).body;
  return {d,rows,counts,page,advance:ms=>{now+=ms}};
}

test("同一分页凭据只复用投影行，每页始终重新核实实时授权和数据指纹",async t=>{
  const {page,counts,advance}=scope(t);
  const r=await page();
  const pageStamp=r.data.pageStamp;
  assert.equal((await page({page:2,pageStamp})).data.items[0].id,102);
  assert.equal((await page({page:3,pageStamp})).data.items[0].id,103);
  assert.deepEqual(counts,{read:1,check:3});
  advance(65000);
  assert.equal((await page({page:4,pageStamp})).data.items[0].id,104);
  assert.deepEqual(counts,{read:2,check:4});
});

test("凭据不跨账号、条件和日期，不允许将旧行回填新请求",async t=>{
  const {page,rows,advance}=scope(t);
  const pageStamp=(await page()).data.pageStamp;
  assert.equal((await page({page:2})).error.code,"PAGE_STAMP_REQUIRED");
  assert.equal((await page({page:2,limit:2,pageStamp})).error.code,"RESULT_CHANGED");
  assert.equal((await page({page:2,pageStamp},"bob")).error.code,"RESULT_CHANGED");
  assert.equal((await page({page:2,pageStamp,category:"feature"})).error.code,"RESULT_CHANGED");
  const row=rows.find(r=>r.id===102);
  row.title="Changed";row.revision="next";
  assert.equal((await page({page:2,pageStamp})).error.code,"RESULT_CHANGED");
  const fresh=(await page()).data.pageStamp;
  assert.equal((await page({page:2,pageStamp:fresh})).data.items[0].title,"Changed");
  advance(17*3600000);
  assert.equal((await page({page:2,pageStamp:fresh})).error.code,"RESULT_CHANGED");
});

test("后续页授权不明、撤权、临时故障均不交付旧行",async t=>{
  const {page,d}=scope(t);
  const pageStamp=(await page()).data.pageStamp;
  const original=d.gateway.check.bind(d.gateway);
  d.gateway.check=async()=>{throw new BztError("UPSTREAM_UNAVAILABLE","offline",503)};
  const failed=await page({page:2,pageStamp});
  assert.equal(failed.error.code,"UPSTREAM_UNAVAILABLE");assert.equal(failed.data,undefined);
  d.gateway.check=original;
  d.config.users[0].grants=[];
  const revoked=await page({page:2,pageStamp});
  assert.equal(revoked.ok,false);assert.equal(revoked.data,undefined);
});

test("命中续页缓存时，仅业务字段改变也必须丢弃旧行，无需人工改版本号",async t=>{
  const {page,rows,counts}=scope(t);
  const first=await page();
  const row=rows.find(r=>r.kind==="story" && r.id===102);
  row.assignedTo="bob";
  const next=await page({page:2,pageStamp:first.data.pageStamp});
  assert.deepEqual(counts,{read:1,check:2});
  assert.equal(next.error.code,"RESULT_CHANGED");
  assert.equal(next.data,undefined);
  const fresh=await page();
  assert.notEqual(fresh.data.pageStamp,first.data.pageStamp);
  assert.equal((await page({page:2,pageStamp:fresh.data.pageStamp})).data.items[0].assignedTo,"bob");
});
