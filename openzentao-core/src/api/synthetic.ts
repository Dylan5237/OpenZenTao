import { digest } from "../core/trust.js";
import { clock, type Clock } from "../core/clock.js";
import type { Store } from "../core/store.js";
import { actions, type Change } from "../core/catalog.js";
import { snapshotSchema, type Gateway, type Identity, type NativeResult, type Principal, type Row, type Snapshot } from "../core/model.js";
import {changed} from "../core/trust.js";

export function seed():Row[] {
  const common={productId:1,status:"active",gaps:[],allowed:actions,revision:"1"};
  const actor={assignedTo:"bob",openedBy:"alice"};
  const story={...common,...actor,kind:"story",storyVersion:1,type:"story",category:"feature",stage:"developing",
    executionIds:[11],relatedIds:[],planIds:[301],spec:"合成验收范围",verify:"可独立核对"} as const;
  const task={...common,...actor,kind:"task",executionId:11,storyId:101,parentId:null,type:"devel",deadline:"2030-03-01",
    status:"wait",estimate:4,mode:"single"} as const;
  const rows=[
    {...common,kind:"product",id:1,title:"协作演示"},
    {...common,kind:"product",id:2,productId:2,title:"个人验证"},
    ...["alice","bob"].map((account,i)=>({...common,kind:"member",id:i+1,executionIds:[11],title:"样例成员 "+(i+1),account})),
    {...common,kind:"member",id:1,productId:2,title:"样例成员 1",account:"alice"},
    {...common,kind:"execution",id:11,title:"联调迭代",projectId:10,projectVisible:true,status:"doing",storyIds:[101,102,103,104,105,106],
      memberAccounts:["alice","bob"],begin:"2025-01-01",end:"2031-12-31"},
    {...story,id:101,title:"补齐空列表反馈",relatedIds:[104]},
    {...story,id:102,title:"查询责任人缺失",assignedTo:null,stage:null,gaps:["STAGE_UNKNOWN","ASSIGNED_TO_UNKNOWN"]},
    {...story,id:103,title:"历史关闭记录",status:"closed"},
    {...story,id:104,title:"交接界面设计",openedBy:"bob",assignedTo:"alice",category:"design",stage:"designed",relatedIds:[101],
      review:{version:1,actionId:1,result:"pass"}},
    {...story,id:105,title:"用户需求",openedBy:"bob",type:"requirement",category:"unknown"},
    {...story,id:106,title:"协作成员提出",openedBy:"bob",assignedTo:"alice"},
    {...story,id:107,title:"待关联执行",executionIds:[],openedBy:"bob"},
    {...story,id:108,productId:2,title:"私有产品需求",assignedTo:"alice",executionIds:[],planIds:[]},
    {...task,id:201,title:"实现提示",assignedTo:"alice"},
    {...task,id:202,title:"独立历史任务",storyId:null,gaps:["STORY_UNLINKED"]},
    {...task,id:203,title:"【评审】设计核对",storyId:104,storyVersion:1,reviewActionId:1,type:"review",status:"done"},
    {...common,kind:"plan",id:301,title:"首轮交付",begin:"2025-01-01",end:"2031-12-31",storyIds:[101,102,103,104,105,106,107]},
    ...[401,402].map(id=>({...common,...actor,kind:"bug",id,title:"合成缺陷 "+id,status:"resolved",severity:2,
      resolution:"fixed",resolvedBuildId:id===401?501:null,storyId:101,taskId:201})),
    {...common,kind:"build",id:501,title:"候选构建",bugIds:[401],projectId:10,projectVisible:true},
    {...common,kind:"release",id:601,status:"normal",title:"合成正式发布",buildIds:[501],bugIds:[401],date:"2026-10-01",projectId:10,projectVisible:true},
  ];
  return snapshotSchema.parse({account:"alice",revision:"1",visibility:"1",nativeProducts:[1,2],rows,unavailable:[],gaps:[]}).rows;
}

/** Offline only. The server always chooses this explicitly. There is no fallback from ZenTao. */
export class Synthetic implements Gateway {
  readonly mode="synthetic";
  readonly verified=actions;
  calls=0;
  private readonly identities = new Map<string,string>();
  constructor(private store:Store,users:{nativeToken:string;account:string}[],private data:Row[]=seed(),private time:Clock=clock) {
    for(const u of users)this.identities.set(u.nativeToken,u.account);
    store.db.exec("CREATE TABLE IF NOT EXISTS demo_state (id INTEGER PRIMARY KEY, content TEXT NOT NULL)");
    const state=store.db.prepare("SELECT content FROM demo_state WHERE id=1").get();
    if(state) this.data=JSON.parse(String(state.content)) as Row[];
  }
  private rows(p:Principal) {
    if(this.identities.get(p.nativeToken)!==p.account) changed();
    return this.data.filter(r=>p.account==="alice" || r.productId===1);
  }
  private identity(p:Principal,rows:Row[]):Identity {
    return {account:p.account,revision:digest([p.account,p.nativeToken]),visibility:digest(rows)};
  }
  async check(p:Principal) {return this.identity(p,this.rows(p));}
  async read(p:Principal):Promise<Snapshot> {
    const rows=this.rows(p);
    return {...this.identity(p,rows),nativeProducts:rows.filter(r=>r.kind==="product").map(r=>r.id),rows:structuredClone(rows),gaps:[],unavailable:[]};
  }
  private save() {
    this.store.db.prepare("INSERT OR REPLACE INTO demo_state(id,content) VALUES(1,?)").run(JSON.stringify(this.data));
  }
  private nextAction() {
    let last=0;
    for(const r of this.data)if(r.kind==="task"){
      last=Math.max(last,r.assignmentId??0);
      for(const e of r.deadlineEvents??[])last=Math.max(last,e.actionId);
    }
    return last+1;
  }
  async comment(p:Principal,taskId:number,reason:string,actionId:number,assertCurrent:()=>void):Promise<NativeResult> {
    assertCurrent();
    const task=this.rows(p).find(t=>t.kind==="task" && t.id===taskId);
    const event=task?.kind==="task" && task.deadlineEvents?.find(e=>e.actionId===actionId && e.actor===p.account);
    if(!event || event.reason || p.purpose!=="personal")return {status:"failed"};
    event.reason=reason;
    this.save();
    return {status:"accepted"};
  }
  async write(p:Principal,c:Change,before:Snapshot,_key:string):Promise<NativeResult> {
    const rows=this.rows(p);
    if(this.identity(p,rows).visibility!==before.visibility) return {status:"failed",code:"PLAN_STALE"};
    this.calls++;
    const common={allowed:actions,gaps:[],revision:"1",openedBy:p.account};
    const next=(kind:string)=>this.data.reduce((m,r)=>r.kind===kind?Math.max(m,r.id):m,0)+1;
    let row:Row|undefined;
    if(c.kind==="task.create") {
      const story=rows.find(r=>r.kind==="story"&&r.id===c.storyId);
      const template=rows.find(r=>r.kind==="task"&&r.id===c.templateTaskId);
      if(!story)return {status:"failed"};
      row={...common,productId:story.productId,kind:"task",title:c.title,id:next("task"),status:"wait",type:"devel",
        assignedTo:c.assignedTo,deadline:c.deadline,executionId:c.executionId,storyId:c.storyId,
        parentId:c.parentId??null,estimate:c.estimate??(template?.kind==="task"?template.estimate:null)??0,mode:"single"};
      row.assignmentId=this.nextAction();
      this.data.push(row);
    } else if(c.kind==="story.create") {
      row={...common,id:next("story"),kind:"story",storyVersion:1,category:c.category,type:"story",productId:c.productId,title:c.title,
        assignedTo:c.assignedTo,status:"draft",stage:"wait",spec:c.spec,verify:c.verify,executionIds:[],relatedIds:[],planIds:[]};
      this.data.push(row);
    } else if("taskId" in c) {
      row=rows.find(r=>r.kind==="task"&&r.id===c.taskId);
      if(row?.kind!=="task")return {status:"failed"};
      if(c.kind==="task.reschedule"){
        (row.deadlineEvents??=[]).push({actionId:this.nextAction(),actor:p.account,at:this.time(),
          from:row.deadline,to:c.deadline,reason:null});
        row.deadline=c.deadline;
      }
      else if(c.kind==="task.assign"){row.assignedTo=c.assignedTo;row.assignmentId=this.nextAction();}
      else row.storyId=c.storyId;
      row.revision=String(Number(row.revision)+1);
    } else {
      row=rows.find(r=>r.kind==="story"&&r.id===c.storyId);
      if(row?.kind!=="story")return {status:"failed"};
      if(c.kind==="story.edit") {
        row.title=c.title;row.spec=c.spec;row.verify=c.verify;
        if(row.storyVersion)row.storyVersion++;
      }
      else row.assignedTo=c.assignedTo;
      row.revision=String(Number(row.revision)+1);
    }
    this.save();
    return {status:"accepted",id:row.id};
  }
}
