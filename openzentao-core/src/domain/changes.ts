import { maxEstimate, type Action, type Change, type Kind } from "../core/catalog.js";
import { BztError } from "../core/errors.js";
import { digest } from "../core/signature.js";
import { find, requireAction, requireRead, requireResultScope, select, storyScope } from "../core/policy.js";
import type { Context, Entity } from "../core/model.js";
import {
  currentReviews, isClosedStatus, isTaskUnfinished, isUsableExecution, norm,
  visibleRowsOrNull,
} from "./util.js";

export type PlanResult = {
  productId: number;
  target: { kind: Kind; id: number };
  before: Record<string,unknown> & {
    template?: {id:number;estimate:number|null};
    design?: {storyVersion?:number|null;reviewActionId?:number|null};
    task?: {deadline?:string|null; latestActionId?:number};
    reviewTasks?: {id:number;revision:string}[];
  };
  impact: string[];
  warnings: string[];
};

function invalid(code: string, message: string): never {
  throw new BztError(code, message, 409);
}

function isoDayDiff(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function checkDeadline(
  deadline: string,
  today: string,
  execution: Entity<"execution">,
  warnings: string[],
): void {
  if (deadline < today) invalid("INVALID_DEADLINE", "截止日期早于今天");
  if (execution.begin !== null && deadline < execution.begin) {
    invalid("DEADLINE_OUTSIDE_EXECUTION", "截止日期早于执行开始日期");
  }
  if (execution.end !== null && deadline > execution.end) {
    invalid("DEADLINE_OUTSIDE_EXECUTION", "截止日期晚于执行结束日期");
  }
  if (deadline === today) {
    warnings.push("截止日期为今天");
  } else {
    const days = isoDayDiff(today, deadline);
    if (days > 0 && days <= 3) warnings.push(`截止日期临近（剩余 ${days} 天）`);
  }
}

function getUsableExecution(ctx: Context, executionId: number, productId:number): Entity<"execution"> {
  const execution = find(ctx, "execution", executionId, productId);
  if (!isUsableExecution(execution.status)) {
    invalid("EXECUTION_UNAVAILABLE", "执行已关闭或不可用");
  }
  return execution;
}

const SINGLE_TASK_MODES = new Set(["single", "personal", "单人", "普通"]);

function requireEditableTask(ctx: Context, task: Entity<"task">, action: Action): string {
  requireAction(ctx, task, action, task.executionId);
  if(!["devel","development"].includes(task.type) || task.storyId===null || task.gaps.includes("PARENT_HIDDEN"))
    invalid("TASK_CLASS_UNVERIFIED","独立、设计或关联不明的历史任务只读");
  const original=find(ctx,"story",task.storyId,task.productId);
  requireRead(ctx,original,task.executionId);
  if(original.type!=="story" || original.category!=="feature")
    invalid("TASK_CLASS_UNVERIFIED","原关联不是可核实的研发需求");
  const mode = task.mode;
  if (task.isParent || (mode !== undefined && !SINGLE_TASK_MODES.has(norm(mode)))) {
    invalid("TASK_MULTI", "仅支持单人任务编辑");
  }
  if (task.assignedTo === null) invalid("TASK_NOT_EDITABLE", "任务缺少当前唯一责任人");
  if (!isTaskUnfinished(task.status)) invalid("TASK_NOT_EDITABLE", "任务已完成或已关闭");
  return task.assignedTo;
}

function requireExecutionMember(execution: Entity<"execution">, account: string): void {
  if (!execution.memberAccounts.includes(account)) {
    invalid("NOT_MEMBER", "负责人不是执行成员");
  }
}

function requireVisibleProductMember(ctx: Context, productId: number, account: string, executionId?:number) {
  const members = select(ctx, "member");
  const member = members.find(m=>m.productId===productId && m.account===account);
  if (!member) {
    invalid("INVALID_ASSIGNEE", "负责人不是当前产品可见成员");
  }
  requireRead(ctx,member,executionId);
  return member;
}

function productSnap(row: Entity<"product">): Record<string, unknown> {
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    revision: row.revision,
  };
}

function storySnap(row: Entity<"story">): Record<string, unknown> {
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    revision: row.revision,
    type: row.type,
    category: row.category,
    stage: row.stage,
    assignedTo: row.assignedTo,
  };
}

function executionSnap(row: Entity<"execution">): Record<string, unknown> {
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    revision: row.revision,
    begin: row.begin,
    end: row.end,
  };
}

function taskSummary(row: Entity<"task">, extra: Record<string, unknown> = {}) {
  return {
    kind: row.kind,
    id: row.id,
    productId: row.productId,
    title: row.title,
    status: row.status,
    revision: row.revision,
    assignedTo: row.assignedTo,
    type: row.type,
    deadline: row.deadline,
    estimate: row.estimate,
    ...(row.isParent !== undefined ? { isParent: row.isParent } : {}),
    ...(row.mode !== undefined ? { mode: row.mode } : {}),
    ...extra,
  };
}

function requireFeatureTarget(
  story: Entity<"story">,
  execution: Entity<"execution">,
  productId: number,
): void {
  if (story.productId !== productId || execution.productId !== productId) {
    invalid("PRODUCT_MISMATCH", "任务、需求与执行产品不一致");
  }
  if (norm(story.status) !== "active") invalid("STORY_NOT_ACTIVE", "目标需求未激活");
  if (story.type !== "story") invalid("TYPE_REJECTED", "目标不是需求类型");
  if (story.category === "design") invalid("DESIGN_REJECTED", "设计类需求不允许任务关联");
  if (story.category !== "feature") invalid("CATEGORY_REJECTED", "目标不是功能类需求");
  if (!story.executionIds.includes(execution.id) || !execution.storyIds.includes(story.id)) {
    invalid("NO_EXECUTION_LINK", "需求与执行未双向关联");
  }
}

export function plan(ctx: Context, change: Change, today: string): PlanResult {
  switch (change.kind) {
    case "task.create": {
      const story = find(ctx, "story", change.storyId);
      requireAction(ctx, story, "task.create", change.executionId);
      const execution = getUsableExecution(ctx, change.executionId, story.productId);
      requireAction(ctx, execution, "task.create");
      requireFeatureTarget(story, execution, story.productId);
      requireExecutionMember(execution, change.assignedTo);
      requireVisibleProductMember(ctx, execution.productId, change.assignedTo, execution.id);
      requireResultScope(ctx,{kind:"task",productId:story.productId,executionId:execution.id,assignedTo:change.assignedTo});
      const warnings: string[] = [];
      let parent: Entity<"task"> | null = null;
      if (change.parentId !== undefined) {
        parent = find(ctx, "task", change.parentId);
        if (!["devel","development"].includes(parent.type) || parent.storyId !== story.id || parent.executionId !== execution.id
            || parent.productId !== story.productId || !isTaskUnfinished(parent.status)) {
          invalid("PARENT_INVALID", "父任务不可用于该需求与执行");
        }
      }
      let template: Entity<"task"> | null = null;
      if (change.templateTaskId !== undefined) {
        template = find(ctx, "task", change.templateTaskId);
        if (template.productId !== story.productId || !["devel","development"].includes(template.type) ||
            template.storyId === null || template.gaps.includes("PARENT_HIDDEN") || template.isParent ||
            (template.mode !== undefined && !SINGLE_TASK_MODES.has(norm(template.mode)))) {
          invalid("TEMPLATE_INVALID", "模板必须是同产品的单项研发任务");
        }
        const source = find(ctx,"story",template.storyId,template.productId);
        requireFeatureTarget(source,getUsableExecution(ctx,template.executionId,template.productId),template.productId);
        if (change.estimate === undefined && (template.estimate ?? 0) > maxEstimate)
          invalid("TEMPLATE_INVALID","来源预计工时超过新建上限，请明确填写合法预计工时");
      }
      checkDeadline(change.deadline, today, execution, warnings);
      if (parent !== null && parent.deadline !== null && change.deadline > parent.deadline) {
        warnings.push("截止日期晚于父任务截止日期");
      }
      const before: PlanResult["before"] = {
        story: storySnap(story),
        execution: executionSnap(execution),
      };
      if (parent !== null) before.parent = taskSummary(parent);
      if (template !== null) before.template = taskSummary(template);
      const impact: string[] = [
        `在需求 #${story.id} 下创建任务「${change.title}」，执行 #${execution.id}，负责人 ${change.assignedTo}，截止 ${change.deadline}`,
      ];
      if (parent !== null) impact.push(`作为父任务 #${parent.id} 的子任务`);
      if (template !== null) impact.push(`使用模板任务 #${template.id}`);
      impact.push(`预计开始 ${today}，预计工时 ${change.estimate ?? template?.estimate ?? 0}，研发任务，优先级 3`);
      return {
        productId: story.productId,
        target: { kind: "story", id: story.id },
        before,
        impact,
        warnings,
      };
    }
    case "task.reschedule": {
      const task = find(ctx, "task", change.taskId);
      const assignee = requireEditableTask(ctx, task, "task.reschedule");
      if (!change.reason?.trim()) invalid("INVALID_INPUT", "请填写改期原因");
      if (assignee !== ctx.principal.account) {
        invalid("NOT_TASK_OWNER", "只能改期本人负责的任务");
      }
      const execution = getUsableExecution(ctx, task.executionId, task.productId);
      if (task.productId !== execution.productId) {
        invalid("PRODUCT_MISMATCH", "任务与执行不属于同一产品");
      }
      const warnings: string[] = [];
      checkDeadline(change.deadline, today, execution, warnings);
      if (task.deadline === change.deadline) invalid("NO_CHANGE", "截止日期未变化");
      if (task.deadline !== null) {
        const diff = isoDayDiff(task.deadline, change.deadline);
        if (diff > 0) warnings.push(`截止日期延后 ${diff} 天`);
        else if (diff < 0) warnings.push(`截止日期提前 ${-diff} 天`);
      }
      const before = {
        task: {...taskSummary(task, { executionId: task.executionId }),
          ...(!task.gaps.includes("TASK_DEADLINE_HISTORY_INCOMPLETE")
            ? {latestActionId:task.deadlineEvents?.reduce((n,e)=>Math.max(n,e.actionId),0)??0} : {})},
        execution: executionSnap(execution),
      };
      const impact = [
        `将任务 #${task.id} 截止日期由 ${task.deadline ?? "未设置"} 调整为 ${change.deadline}`,
        `改期原因「${change.reason}」，生效后另行写入原生备注，通知与备注失败不回滚日期`,
      ];
      return {
        productId: task.productId,
        target: { kind: "task", id: task.id },
        before,
        impact,
        warnings,
      };
    }
    case "task.relink": {
      const task = find(ctx, "task", change.taskId);
      const assignee = requireEditableTask(ctx, task, "task.relink");
      const story = find(ctx, "story", change.storyId);
      requireAction(ctx, story, "task.relink", task.executionId);
      const execution = getUsableExecution(ctx, task.executionId, task.productId);
      requireAction(ctx, execution, "task.relink");
      requireFeatureTarget(story, execution, task.productId);
      if(task.parentId!==null){
        const parent=find(ctx,"task",task.parentId,task.productId);
        if(parent.storyId!==story.id || parent.executionId!==execution.id)
          invalid("PARENT_INVALID","子任务关联必须与父任务相同");
      }
      requireExecutionMember(execution, assignee);
      requireVisibleProductMember(ctx, execution.productId, assignee, execution.id);
      const warnings: string[] = [];
      if (task.storyId === story.id) invalid("NO_CHANGE", "需求关联未变化");
      const oldStoryVisible = task.storyId !== null
        && (visibleRowsOrNull(ctx, "story")?.some((r) => r.id === task.storyId) ?? false);
      const before = {
        task: taskSummary(task, {
          executionId: task.executionId,
          previousStoryId: oldStoryVisible ? task.storyId : null,
        }),
        story: storySnap(story),
        execution: executionSnap(execution),
      };
      const impact = [`将任务 #${task.id} 重新关联到需求 #${story.id}「${story.title}」`];
      return {
        productId: task.productId,
        target: { kind: "task", id: task.id },
        before,
        impact,
        warnings,
      };
    }
    case "task.assign": {
      const task = find(ctx, "task", change.taskId);
      requireEditableTask(ctx, task, "task.assign");
      const execution = getUsableExecution(ctx, task.executionId, task.productId);
      if (task.productId !== execution.productId) {
        invalid("PRODUCT_MISMATCH", "任务与执行不属于同一产品");
      }
      requireExecutionMember(execution, change.assignedTo);
      requireVisibleProductMember(ctx, execution.productId, change.assignedTo, execution.id);
      const warnings: string[] = [];
      if (task.assignedTo === change.assignedTo) invalid("NO_CHANGE", "责任人未变化");
      requireRead(ctx,{...task,assignedTo:change.assignedTo},execution.id);
      requireAction(ctx,{...task,assignedTo:change.assignedTo},"task.assign",execution.id);
      const before = {
        task: taskSummary(task, { executionId: task.executionId }),
        execution: executionSnap(execution),
      };
      const impact = [`将任务 #${task.id} 负责人由 ${task.assignedTo ?? "未指派"} 调整为 ${change.assignedTo}`];
      return {
        productId: task.productId,
        target: { kind: "task", id: task.id },
        before,
        impact,
        warnings,
      };
    }
    case "story.create": {
      const product = find(ctx, "product", change.productId);
      requireAction(ctx, product, "story.create");
      if (!["active","normal"].includes(norm(product.status))) invalid("PRODUCT_CLOSED", "产品已关闭或状态未核实");
      requireVisibleProductMember(ctx, product.id, change.assignedTo);
      requireResultScope(ctx,{kind:"story",productId:product.id,assignedTo:change.assignedTo});
      const normalize=(value:string)=>value.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]/gu,"");
      const title=normalize(change.title);
      // Same-product visible candidates, including closed records. No invented similarity score.
      const candidates=select(ctx,"story").filter(s=>{
        if(s.productId!==product.id)return false;
        const key=normalize(s.title);
        return !!key && !!title && (key.includes(title)||title.includes(key));
      }).sort((a,b)=>a.id-b.id);
      const summaries=candidates.map(({id,title,status})=>({id,title,status}));
      const matches=summaries.slice(0,10);
      const moreIds=summaries.slice(10).map(s=>s.id);
      const gaps=[...new Set(ctx.snapshot.gaps)].sort();
      const before = { product: productSnap(product), duplicateCheck:{
        scope:"visible", total:candidates.length, matches, moreIds, gaps, digest:digest(summaries),
      }};
      const warnings=["查重仅覆盖当前可见的同产品需求（含已关闭），按规范化标题相同或互相包含筛选"];
      if(gaps.length)warnings.push("来源存在缺口，不能确认查重完整性（"+gaps.join("、")+"）");
      if(!title)warnings.push("标题规范化后为空，无法判断重复项");
      if(candidates.length)warnings.push("疑似重复 "+candidates.length+" 项，请核对后决定是否继续提需"+(moreIds.length?"（显示前 10 项，其余按 moreIds 分批查询）":""),
        ...matches.map(m=>"#"+m.id+" ["+m.status+"] "+m.title));
      const kindLabel = change.category === "design" ? "设计" : "功能";
      const impact = [
        `在产品 #${product.id} 下创建${kindLabel}需求草稿「${change.title}」，负责人 ${change.assignedTo}，优先级 3`,
      ];
      return {
        productId: product.id,
        target: { kind: "product", id: product.id },
        before,
        impact,
        warnings,
      };
    }
    case "story.edit": {
      const story = find(ctx, "story", change.storyId);
      requireAction(ctx, story, "story.edit");
      if (isClosedStatus(story.status)) invalid("STORY_CLOSED", "需求已关闭");
      if(story.type!=="story" || story.category==="unknown" || !["draft","active"].includes(story.status)
         || story.spec===undefined || story.verify===undefined)
        invalid("STORY_UNVERIFIED","仅可编辑状态、分类和原文均已核实的研发需求");
      const changed: string[] = [];
      if (story.title !== change.title) changed.push("标题");
      if ((story.spec ?? "") !== change.spec) changed.push("描述");
      if ((story.verify ?? "") !== change.verify) changed.push("验收标准");
      const warnings: string[] = [];
      if (changed.length === 0) invalid("NO_CHANGE", "需求内容未变化");
      const before = {
        story: {
          ...storySnap(story),
          spec: story.spec ?? null,
          verify: story.verify ?? null,
        },
      };
      const impact = [`修改需求 #${story.id} 的${changed.join("、")}`];
      return {
        productId: story.productId,
        target: { kind: "story", id: story.id },
        before,
        impact,
        warnings,
      };
    }
    case "story.assign": {
      const story = find(ctx, "story", change.storyId);
      requireAction(ctx, story, "story.assign");
      if(story.category==="design")invalid("HANDOFF_REQUIRED","设计类移交必须验证评审结论、关联与接收人");
      if(story.type!=="story" || story.category!=="feature" || !["draft","active","closed"].includes(story.status))
        invalid("STORY_UNVERIFIED","普通指派仅支持已核实的功能类研发需求");
      if (isClosedStatus(story.status)) invalid("STORY_CLOSED", "需求已关闭");
      const receiver=requireVisibleProductMember(ctx, story.productId, change.assignedTo);
      if(!storyScope(ctx.principal,story,"story.assign",receiver))
        throw new BztError("FORBIDDEN","接收人与需求指派权限没有共同范围",403);
      requireAction(ctx,{...story,assignedTo:change.assignedTo},"story.assign");
      const warnings: string[] = [];
      if (story.assignedTo === change.assignedTo) invalid("NO_CHANGE", "责任人未变化");
      const before = { story: storySnap(story) };
      const impact = [`将需求 #${story.id} 负责人由 ${story.assignedTo ?? "未指派"} 调整为 ${change.assignedTo}`];
      return {
        productId: story.productId,
        target: { kind: "story", id: story.id },
        before,
        impact,
        warnings,
      };
    }
    case "story.handoff": {
      const design = find(ctx, "story", change.storyId);
      requireAction(ctx, design, "story.handoff");
      if (design.type !== "story") invalid("TYPE_REJECTED", "设计需求类型不是 story");
      if (design.category !== "design") invalid("NOT_DESIGN", "仅设计类需求可移交");
      if (isClosedStatus(design.status)) invalid("STORY_CLOSED", "设计需求已关闭");
      if (norm(design.status) !== "active") invalid("STORY_NOT_ACTIVE", "设计需求未激活");
      const feature = find(ctx, "story", change.featureId);
      if (feature.productId !== design.productId) {
        invalid("PRODUCT_MISMATCH", "设计与功能需求不属于同一产品");
      }
      if (feature.type !== "story") invalid("FEATURE_TYPE", "目标不是需求类型");
      if (feature.category !== "feature") invalid("FEATURE_CATEGORY", "目标不是功能类需求");
      if (norm(feature.status) !== "active") invalid("FEATURE_NOT_ACTIVE", "目标功能需求未激活");
      if (!design.relatedIds.includes(feature.id) || !feature.relatedIds.includes(design.id)) {
        invalid("UNVERIFIED_LINK", "设计与功能需求未双向核实关联");
      }
      const receiver=requireVisibleProductMember(ctx, design.productId, change.assignedTo);
      requireAction(ctx,{...design,assignedTo:change.assignedTo},"story.handoff");
      if (!design.storyVersion || design.review?.version!==design.storyVersion || design.review.result!=="pass" || !design.review.actionId)
        invalid("REVIEW_UNVERIFIED","缺少当前版本明确通过的评审结论，任务完成或标题不能作为通过依据");
      const reviews = currentReviews(ctx,design);
      const reviewTasks = reviews.filter(t=>storyScope(ctx.principal,design,"story.handoff",receiver,feature,t))
        .sort((a,b)=>a.id-b.id);
      if(reviews.length && !reviewTasks.length)
        throw new BztError("FORBIDDEN","评审、需求和接收人超出移交权限范围",403);
      if (reviewTasks.length === 0) {
        invalid("REVIEW_NOT_COMPLETED", "设计需求当前版本、当前轮次缺少可核实的已完成评审任务");
      }
      if (feature.assignedTo === null || feature.assignedTo !== change.assignedTo) {
        invalid("INVALID_ASSIGNEE", "只能指派给功能需求现有接收人");
      }
      if (design.assignedTo === change.assignedTo) {
        invalid("HANDOFF_NO_CHANGE", "设计需求已由该接收人负责，不能以未变化的负责人移交");
      }
      const warnings: string[] = [];
      const visibleStoryIds = new Set((visibleRowsOrNull(ctx, "story") ?? []).map((r) => r.id));
      const designBefore = {
        ...storySnap(design),
        storyVersion: design.storyVersion,
        reviewActionId: design.review.actionId,
        relatedIds: design.relatedIds.filter((id) => visibleStoryIds.has(id)),
      };
      const featureBefore = {
        ...storySnap(feature),
        relatedIds: feature.relatedIds.filter((id) => visibleStoryIds.has(id)),
      };
      const before = {
        design: designBefore,
        feature: featureBefore,
        reviewTasks: reviewTasks.map((t) => ({
          kind: t.kind,
          id: t.id,
          productId: t.productId,
          title: t.title,
          status: t.status,
          type: t.type,
          revision: t.revision,
          assignedTo: t.assignedTo,
        })),
      };
      const impact = [
        `将设计需求 #${design.id}「${design.title}」移交给功能需求 #${feature.id}「${feature.title}」的现有接收人 ${change.assignedTo}，已评审任务 ${reviewTasks.map((t) => `#${t.id}`).join("、")}`,
      ];
      return {
        productId: design.productId,
        target: { kind: "story", id: design.id },
        before,
        impact,
        warnings,
      };
    }
  }
}

function safeRows<K extends Kind>(ctx: Context, kind: K): Entity<K>[] {
  try {
    return select(ctx, kind);
  } catch {
    return [];
  }
}

export function verify(ctx: Context, change: Change, id: number, approved?: PlanResult): boolean {
  switch (change.kind) {
    case "task.create": {
      const task = safeRows(ctx, "task").find((r) => r.id === id);
      if (task === undefined) return false;
      if (task.openedBy !== ctx.principal.account || task.storyId !== change.storyId || task.executionId !== change.executionId
          || task.title !== change.title || task.assignedTo !== change.assignedTo
          || task.deadline !== change.deadline) {
        return false;
      }
      if (task.parentId !== (change.parentId ?? null)) return false;
      if (!["devel","development"].includes(task.type) || task.status!=="wait")return false;
      // The signed preview owns the inherited value. A later template edit is not evidence.
      const template=approved?.before.template;
      if(change.templateTaskId!==undefined && template?.id!==change.templateTaskId)return false;
      return task.estimate === (change.estimate??template?.estimate??0);
    }
    case "task.reschedule": {
      if (id !== change.taskId) return false;
      const task = safeRows(ctx, "task").find((r) => r.id === change.taskId);
      return task !== undefined && task.deadline === change.deadline;
    }
    case "task.relink": {
      if (id !== change.taskId) return false;
      const task = safeRows(ctx, "task").find((r) => r.id === change.taskId);
      return task !== undefined && task.storyId === change.storyId;
    }
    case "task.assign": {
      if (id !== change.taskId) return false;
      const task = safeRows(ctx, "task").find((r) => r.id === change.taskId);
      return task !== undefined && task.assignedTo === change.assignedTo;
    }
    case "story.create": {
      const story = safeRows(ctx, "story").find((r) => r.id === id);
      if (story === undefined) return false;
      return story.type==="story" && story.status==="draft" && story.openedBy === ctx.principal.account && story.productId === change.productId
        && story.title === change.title
        && story.spec === change.spec
        && story.verify === change.verify
        && story.assignedTo === change.assignedTo
        && story.category === change.category;
    }
    case "story.edit": {
      if (id !== change.storyId) return false;
      const story = safeRows(ctx, "story").find((r) => r.id === change.storyId);
      if (story === undefined) return false;
      return story.title === change.title
        && story.spec === change.spec
        && story.verify === change.verify;
    }
    case "story.assign": {
      if (id !== change.storyId) return false;
      const story = safeRows(ctx, "story").find((r) => r.id === change.storyId);
      return story !== undefined && story.assignedTo === change.assignedTo;
    }
    case "story.handoff": {
      if (id !== change.storyId) return false;
      const stories = safeRows(ctx, "story");
      const design = stories.find((r) => r.id === change.storyId);
      const feature = stories.find((r) => r.id === change.featureId);
      if (design === undefined || feature === undefined) return false;
      if (design.type !== "story" || norm(design.status) !== "active") return false;
      if (design.category !== "design") return false;
      if (feature.category !== "feature" || feature.type !== "story") return false;
      if (norm(feature.status) !== "active") return false;
      if (design.productId !== feature.productId) return false;
      if (!design.relatedIds.includes(feature.id) || !feature.relatedIds.includes(design.id)) return false;
      if (design.assignedTo === null || design.assignedTo !== change.assignedTo) return false;
      if (feature.assignedTo === null || feature.assignedTo !== change.assignedTo) return false;
      if (approved && (approved.before.design?.storyVersion !== design.storyVersion ||
        approved.before.design?.reviewActionId!==design.review?.actionId)) return false;
      return currentReviews(ctx,design).some(t => !approved ||
        approved.before.reviewTasks?.some(r=>r.id===t.id && r.revision===t.revision));
    }
  }
}
