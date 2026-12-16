import type { Action, Kind } from "./catalog.js";
import type { Context, Entity, Grant, Principal, Row } from "./model.js";
import { BztError, denied } from "./errors.js";

function grantAllows(grant:Grant, row:Row, account:string, action?:Action): boolean {
  if (grant.productId !== row.productId || !grant.reads.includes(row.kind)) return false;
  if (action && (!grant.actions.includes(action) || !row.allowed.includes(action))) return false;
  if (grant.executionIds) {
    const scope=grant.executionIds;
    // A grant with an execution boundary never widens to unproven product-wide data.
    switch(row.kind) {
      case "product": if(action || !scope.length)return false;break;
      case "execution": if(!scope.includes(row.id))return false;break;
      case "task": if(!scope.includes(row.executionId))return false;break;
      case "story": case "member": if(!row.executionIds?.some(id=>scope.includes(id)))return false;break;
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
export function allows(principal:Principal, row: Row, action?: Action): boolean {
  return principal.grants.some(grant=>grantAllows(grant,row,principal.account,action));
}
export function select<K extends Kind>(ctx:Context, kind:K): Entity<K>[] {
  if (ctx.snapshot.unavailable.includes(kind)) throw new BztError("SOURCE_UNAVAILABLE","所需数据源未经授权或不可用",403);
  if (!ctx.principal.grants.some(g=>g.reads.includes(kind))) denied();
  if (!ctx.snapshot.nativeProducts) denied();
  const visible=new Set(ctx.snapshot.nativeProducts);
  return ctx.snapshot.rows.filter((r):r is Entity<K>=>r.kind===kind && visible.has(r.productId) && allows(ctx.principal,r));
}
export function find<K extends Kind>(ctx:Context,kind:K,id:number,productId?:number): Entity<K> {
  const values=select(ctx,kind).filter(r=>r.id===id && (productId===undefined || r.productId===productId));
  if(values.length!==1) denied();
  return values[0]!;
}
export function requireAction(ctx:Context,row:Row,action:Action) {
  if (ctx.principal.purpose!=="personal" || !allows(ctx.principal,row,action))
    throw new BztError("FORBIDDEN","当前账号对该对象没有此操作权限",403);
}
