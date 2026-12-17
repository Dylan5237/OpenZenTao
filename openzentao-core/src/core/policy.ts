import type { Action, Change, Kind } from "./catalog.js";
import type { Context, Entity, Grant, Principal, Row, Snapshot } from "./model.js";
import { BztError, denied } from "./errors.js";

function grantAllows(grant:Grant, row:Row, account:string, action?:Action, executionId?:number): boolean {
  if (grant.productId !== row.productId || !grant.reads.includes(row.kind)) return false;
  if (action && (!grant.actions.includes(action) || !row.allowed.includes(action))) return false;
  if (grant.executionIds) {
    const scope=grant.executionIds;
    // An action aimed at a specific execution must be covered by the same grant's boundary.
    if (executionId!==undefined && !scope.includes(executionId)) return false;
    // A grant with an execution boundary never widens to unproven product-wide data.
    switch(row.kind) {
      case "product": if(action || !scope.length)return false;break;
      case "execution": if(!scope.includes(row.id))return false;break;
      case "task": if(!scope.includes(row.executionId))return false;break;
      case "story": case "member":
        if(executionId!==undefined && !row.executionIds?.includes(executionId))return false;
        if(!row.executionIds?.some(id=>scope.includes(id)))return false;
        break;
      default: return false;
    }
  }
  if (grant.mineOnly) {
    if (row.kind==="member") return row.account===account;
    if (row.kind==="product") return !action;
    if (!("openedBy" in row) || (row.assignedTo!==account && row.openedBy!==account)) return false;
  }
  return true;
}
export function allows(principal:Principal, row: Row, action?: Action, executionId?:number): boolean {
  return principal.grants.some(grant=>grantAllows(grant,row,principal.account,action,executionId));
}
// A product-level action may use any independently readable evidence in that product.
// A scoped action must share one execution with the recipient and every supporting row.
export function storyScope(principal:Principal, story:Entity<"story">, action:"story.assign"|"story.handoff",
                           member:Entity<"member">, feature?:Entity<"story">, review?:Entity<"task">):boolean {
  const evidence=[member,...(feature?[feature]:[]),...(review?[review]:[])];
  if(!evidence.every(r=>r.productId===story.productId && allows(principal,r)))return false;
  return principal.grants.some(grant=>{
    if(!grantAllows(grant,story,principal.account,action))return false;
    if(!grantAllows(grant,{...story,assignedTo:member.account},principal.account,action))return false;
    if(!grant.executionIds)return true;
    return grant.executionIds.some(id=>story.executionIds.includes(id) &&
      member.executionIds?.includes(id) && (!feature || feature.executionIds.includes(id)) &&
      (!review || review.executionId===id) && evidence.every(r=>allows(principal,r,undefined,id)));
  });
}
export function select<K extends Kind>(ctx:Context, kind:K): Entity<K>[] {
  if (ctx.snapshot.unavailable.includes(kind)) throw new BztError("SOURCE_UNAVAILABLE","所需数据源未经授权或不可用",403);
  if (!ctx.principal.grants.some(g=>g.reads.includes(kind))) denied();
  if (!ctx.snapshot.nativeProducts) denied();
  const visible=new Set(ctx.snapshot.nativeProducts);
  const selected=ctx.snapshot.rows.filter((r):r is Entity<K>=>r.kind===kind && visible.has(r.productId) && allows(ctx.principal,r));
  if (kind !== "task") return selected;
  // Preserve the parent's role even when its children fall outside the team grant.
  // Only the boolean is projected. Never attach child ids or counts.
  const parents = new Set<string>();
  for (const row of ctx.snapshot.rows) {
    if (row.kind === "task" && row.parentId !== null) parents.add(row.productId + ":" + row.parentId);
  }
  return parents.size ? selected.map(row => parents.has(row.productId + ":" + row.id)
    ? {...row, isParent:true} : row) : selected;
}
export function find<K extends Kind>(ctx:Context,kind:K,id:number,productId?:number): Entity<K> {
  const values=select(ctx,kind).filter(r=>r.id===id && (productId===undefined || r.productId===productId));
  if(values.length!==1) denied();
  return values[0]!;
}
function forbidden(message:string): never {
  throw new BztError("FORBIDDEN",message,403);
}
function sourceUnavailable(): never {
  throw new BztError("SOURCE_UNAVAILABLE","所需数据源未经授权或不可用",403);
}
export function requireAction(ctx:Context,row:Row,action:Action,executionId?:number) {
  if (ctx.principal.purpose!=="personal" || !allows(ctx.principal,row,action,executionId))
    forbidden("当前账号对该对象没有此操作权限");
}
function requireVisibleProduct(ctx:Context,productId:number,message:string): void {
  if (!ctx.snapshot.nativeProducts.includes(productId)) forbidden(message);
}
export function requireRead(ctx:Context,row:Row,executionId?:number): void {
  const message="当前账号对该对象没有读取权限";
  if (ctx.principal.purpose!=="personal") forbidden(message);
  requireVisibleProduct(ctx,row.productId,message);
  if (ctx.snapshot.unavailable.includes(row.kind)) sourceUnavailable();
  if (!allows(ctx.principal,row,undefined,executionId)) forbidden(message);
}
export type ResultScope = {kind:"task"|"story"; productId:number; executionId?:number; assignedTo:string};
export function requireResultScope(ctx:Context,result:ResultScope): void {
  const message="当前账号无法读取创建后的结果";
  if (ctx.principal.purpose!=="personal") forbidden(message);
  requireVisibleProduct(ctx,result.productId,message);
  if (ctx.snapshot.unavailable.includes(result.kind)) sourceUnavailable();
  if (result.kind==="task" && result.executionId===undefined) forbidden(message);
  const common={id:1,productId:result.productId,title:"",status:"",gaps:[],allowed:[],revision:"1",
    assignedTo:result.assignedTo,openedBy:ctx.principal.account};
  // A new row is owned by its creator. A draft story has no execution yet; a task always has one.
  const row:Row = result.kind==="story"
    ? {...common,kind:"story",type:"story",category:"feature",stage:null,
        planIds:[],executionIds:[],relatedIds:[]} satisfies Entity<"story">
    : {...common,kind:"task",storyId:null,executionId:result.executionId!,parentId:null,
        type:"",deadline:null,estimate:null} satisfies Entity<"task">;
  if (!allows(ctx.principal,row)) forbidden(message);
}

function uniqueRow(snapshot: Snapshot, kind: "task" | "story", id: number): Row | undefined {
  const matches = snapshot.rows.filter(row => row.kind === kind && row.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}
/** Resolve the target product from the trusted snapshot, never from a client path. */
export function changeProduct(snapshot: Snapshot, change: Change): number | undefined {
  switch (change.kind) {
    case "story.create": return change.productId;
    case "task.create": return uniqueRow(snapshot, "story", change.storyId)?.productId;
    case "task.reschedule": case "task.relink": case "task.assign":
      return uniqueRow(snapshot, "task", change.taskId)?.productId;
    case "story.edit": case "story.assign": case "story.handoff":
      return uniqueRow(snapshot, "story", change.storyId)?.productId;
  }
}
/** A formal write needs an explicit action grant for this account and target product. */
export function explicitActionGrant(principal: Principal, change: Change, snapshot: Snapshot): boolean {
  if (!principal || !snapshot || principal.purpose !== "personal" || snapshot.account !== principal.account) return false;
  const productId = changeProduct(snapshot, change);
  if (productId === undefined || !snapshot.nativeProducts.includes(productId)) return false;
  return principal.grants.some(grant => grant.productId === productId && grant.actions.includes(change.kind));
}
