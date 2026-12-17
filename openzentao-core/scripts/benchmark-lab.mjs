// Full client requests to the actual isolated 22.6 adapter. No fabricated page sizes or extrapolation.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync,readFileSync,writeFileSync } from "node:fs";
import { startLab } from "./lab-service.mjs";
import { getLab } from "./lab-context.mjs";
import { provision } from "../dist/config.js";
import { createHttpClient } from "../dist/adapters/client.js";
import { fetchAllMyOpenStories } from "../developer/skills/my-open-stories/query-my-open-stories.mjs";

const flags=new Set(process.argv.slice(2));
const quick=flags.delete("--quick"),simulate=flags.delete("--simulate"),portfolio=flags.delete("--portfolio");
assert.equal(flags.size,0,"only --quick, --simulate and --portfolio are supported");
const n=quick?2:20;
const round=v=>Math.round(10*v)/10;
function quantiles(values) {
  const v=[...values].sort((a,b)=>a-b);
  const q=x=>round(v[Math.ceil(v.length*x)-1]);
  return {p50:q(.5),p95:q(.95),max:round(v.at(-1))};
}
const productId=getLab().ids.productId;
const filters={query_stories:{openedByMe:true,openOnly:true},query_tasks:{},my_work:{},query_plans:{}};
const input=(name,page=1,pageStamp)=>({productId,...filters[name],page,pageStamp,limit:200});

async function cold(){
  const dir=mkdtempSync(".local/cold-");
  provision(dir,0,".local/lab/runtime.json",simulate?"simulated":"disabled");
  const file=JSON.parse(readFileSync(dir+"/clients/alice.json","utf8"));
  const start=performance.now();
  const proc=spawn(process.execPath,["dist/main.js","serve","--state",dir],{windowsHide:true,stdio:["ignore","pipe","pipe","ipc"]});
  const done=once(proc,"exit");
  proc.stderr.resume();
  try{
    const lines=createInterface({input:proc.stdout});
    const [line]=await once(lines,"line",{signal:AbortSignal.timeout(15000)});
    const {url,mode,channel}=JSON.parse(line);
    assert.equal(channel,simulate?"simulated":"disabled");
    assert.equal(mode,"zentao-22.6");
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok((await (await fetch(url+"/healthz",{redirect:"error",signal:AbortSignal.timeout(5000)})).json()).ok);
    const healthMs=performance.now()-start;
    const r=await createHttpClient({url,token:file.token}).invoke("query_stories",input("query_stories"));
    assert.ok(r.body.ok && r.body.data.items.length===200);
    return {healthMs:round(healthMs),first:round(performance.now()-start)};
  }finally{
    if(proc.connected)proc.disconnect();
    const [code]=await done;
    assert.equal(code,0,"cold service shutdown");
  }
}
async function sample(invoke,name,account){
  const start=performance.now();
  const ids=new Set(),gaps=new Set();
  let stamp,total,firstMs,pages=0,missing=0;
  // This fixture has two visible products. Read their names once, including
  // any empty product, and group a single cross-product stream on the client.
  const groups=new Map();
  if(portfolio){
    const products=await invoke("query_products",{page:1,limit:200},account);
    assert.ok(products.ok && !products.data.hasMore && products.data.total===2);
    for(const p of products.data.items)groups.set(p.id,{name:p.title,items:[]});
    assert.equal(groups.size,products.data.total);
    for(const code of products.gaps)gaps.add(code);
  }
  do{
    const args=input(name,++pages,stamp);
    if(portfolio)delete args.productId;
    const r=await invoke(name,args,account);
    if(!r.ok)throw Error(name+" "+r.error?.code);
    const {data}=r;
    if(!portfolio)firstMs??=performance.now()-start;
    total??=data.total;stamp??=data.pageStamp;
    assert.equal(data.pageStamp,stamp);
    assert.equal(data.total,total);
    assert.equal(data.page,pages);
    for(const code of r.gaps)gaps.add(code);
    for(const row of data.items){
      const key=[row.productId,row.kind,row.id].join("/");
      assert.ok(!ids.has(key),"duplicate row");
      ids.add(key);
      if(portfolio){
        assert.ok(groups.has(row.productId) && row.openedBy===account && !["closed","canceled"].includes(row.status));
        assert.ok(row.stage || row.gaps.includes("STAGE_UNKNOWN"));
        assert.ok(row.assignedTo || row.gaps.includes("ASSIGNED_TO_UNKNOWN"));
        groups.get(row.productId).items.push({id:row.id,stage:row.stage,assignedTo:row.assignedTo,gaps:row.gaps});
      }
      if(row.gaps.length)missing++;
    }
    if(portfolio)firstMs??=performance.now()-start;
    if(!data.hasMore)break;
    assert.ok(data.items.length>0 && pages<=Math.ceil(total/200));
  }while(true);
  assert.equal(ids.size,total,"incomplete client result");
  if(name==="query_tasks")assert.ok(total>=2400,"run fixtures.mjs scale first");
  const counts=[...groups.values()].map(g=>g.items.length);
  if(portfolio)assert.ok(total>=1200 && counts.reduce((a,b)=>a+b,0)===total);
  return {rows:total,pages,firstMs:round(firstMs),fullMs:round(performance.now()-start),gaps:[...gaps].sort(),rowsWithGaps:missing,
    ...(portfolio?{productRows:counts,productPages:1}:{})};
}
const coldData=[];
for(let i=0;i<(quick?1:5);i++)coldData.push(await cold());
const {invoke,gateway,stop,dir,env,url,channel}=await startLab(simulate);
const background={mode:simulate?"simulated":"disabled",rounds:0,errors:0,upstream:0};
let pending,stopped=false,timer;
if(channel){
  for(const method of ["read","check"]){
    const original=gateway[method].bind(gateway);
    gateway[method]=principal=>{
      if(principal.purpose!=="personal")background.upstream++;
      return original(principal);
    };
  }
  function scan(){
    pending=channel.tick().then(r=>{
      background.rounds++;
      if(!r.ok)background.errors++;
    },()=>background.errors++).finally(()=>{if(!stopped)timer=setTimeout(scan,5000)});
  }
  scan();
}
const personalCalls=()=>gateway.calls-background.upstream;
const report={background,mode:"isolated OSS 22.6",node:process.version,createdAt:new Date().toISOString(),quick,limit:200,
  cold:{samples:coldData.length,healthMs:quantiles(coldData.map(r=>r.healthMs)),firstPageMs:quantiles(coldData.map(r=>r.first)),raw:coldData},runs:[]};
const save=()=>writeFileSync(dir+"/performance.json",JSON.stringify(report,null,2)+"\n");
console.log("Evidence",dir+"/performance.json");
console.log("cold",JSON.stringify(report.cold));
async function measureQueries(){
  const cases=portfolio?[["query_stories",["alice"]]]:
    [...Object.keys(filters).map(k=>[k,["alice"]]),["query_tasks",["alice","bob"]]];
  for(const [name,actors] of cases){
    const raw=[];
    for(let i=0;i<n/actors.length;i++){
      const before=personalCalls();
      const samples=await Promise.all(actors.map(a=>sample(invoke,name,a)));
      const calls=personalCalls()-before;
      for(const s of samples)raw.push({...s,callsPerRequest:calls/actors.length});
    }
    const r={name:portfolio?"all_products_my_open_stories":name,samples:raw.length,concurrency:actors.length,rows:raw[0].rows,pages:raw[0].pages,
      firstMs:quantiles(raw.map(s=>s.firstMs)),fullMs:quantiles(raw.map(s=>s.fullMs)),gaps:[...new Set(raw.flatMap(s=>s.gaps))],
      rowsWithGaps:raw[0].rowsWithGaps,upstream:quantiles(raw.map(s=>s.callsPerRequest)),over6s:raw.filter(s=>s.fullMs>6000).length};
    assert.ok(raw.every(s=>s.rows===r.rows && s.pages===r.pages));
    console.log(JSON.stringify(r));report.runs.push({...r,raw});save();
  }
  if(portfolio)return;
  const raw=[];
  for(let i=0;i<n;i++){
    const before=personalCalls();
    const start=performance.now();
    const r=await fetchAllMyOpenStories({url,token:env("alice").OZT_TOKEN,productId});
    const fullMs=round(performance.now()-start);
    assert.ok(r.ok && r.items.length===r.total && r.total===report.runs[0].rows && r.restarts===0);
    assert.ok(r.items.every(row=>row.openedBy==="alice" && row.status!=="closed"));
    // This Skill returns once, after the last page. No intermediate result is shown.
    raw.push({rows:r.total,pages:r.pagesFetched,firstMs:fullMs,fullMs,gaps:r.gaps,
      rowsWithGaps:r.items.filter(row=>row.gaps.length).length,callsPerRequest:personalCalls()-before});
  }
  const run={name:"skill_my_open_stories",samples:n,concurrency:1,rows:raw[0].rows,pages:raw[0].pages,
    firstMs:quantiles(raw.map(s=>s.firstMs)),fullMs:quantiles(raw.map(s=>s.fullMs)),gaps:[...new Set(raw.flatMap(s=>s.gaps))],
    rowsWithGaps:raw[0].rowsWithGaps,upstream:quantiles(raw.map(s=>s.callsPerRequest)),over6s:raw.filter(s=>s.fullMs>6000).length};
  report.runs.push({...run,raw});console.log(JSON.stringify(run));
}
try{
  await measureQueries();
  report.complete=true;
}finally{
  stopped=true;clearTimeout(timer);await pending;
  await stop();save();
  console.log("Background",JSON.stringify(background));
}
