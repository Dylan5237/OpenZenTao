import { z } from "zod";
import { resultSchemas } from "./result.js";
import type { Tool } from "./transport.js";

const id = z.int().min(1).max(2147483647);
const account = z.string().regex(/^[a-zA-Z0-9_.@-]{1,60}$/);
const title = z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f<>]*$/u);
const page = {pageStamp:z.string().regex(/^[a-f0-9]{64}$/).optional(),page: z.int().min(1).max(1000000).optional(), limit: z.int().min(1).max(200).optional()};
const product = {productId: id.optional()};
const filter = {...page, ...product, ids: z.array(id).min(1).max(100).optional(),
  keyword: z.string().trim().min(1).max(80).optional()};
const state = {...filter, status: z.string().min(1).max(40).optional(), openOnly: z.boolean().optional()};
export const maxEstimate = 10000;
const task = {storyId: id, executionId: id, title, assignedTo: account, deadline: z.iso.date(),
  parentId: id.optional(), templateTaskId: id.optional(), estimate: z.number().positive().max(maxEstimate).optional()};
const detailText = z.string().trim().min(1).max(4000).regex(/^[^<>\u0000]*$/u);
export const changeSchema = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal("task.create"), ...task}),
  z.strictObject({kind: z.literal("task.reschedule"), taskId: id, deadline: z.iso.date(),
    reason: z.string().trim().min(1).max(300).regex(/^[^\u0000-\u001f<>]*$/u)}),
  z.strictObject({kind: z.literal("task.relink"), taskId: id, storyId: id}),
  z.strictObject({kind: z.literal("task.assign"), taskId: id, assignedTo: account}),
  z.strictObject({kind: z.literal("story.create"), productId: id, title, spec: detailText,
    verify: detailText, assignedTo: account, category: z.enum(["feature","design"])}),
  z.strictObject({kind: z.literal("story.edit"), storyId: id, title, spec: detailText, verify: detailText}),
  z.strictObject({kind: z.literal("story.assign"), storyId: id, assignedTo: account}),
  z.strictObject({kind: z.literal("story.handoff"), storyId: id, featureId: id, assignedTo: account}),
]);
export type Change = z.infer<typeof changeSchema>;
export type Action = Change["kind"];
export const actions = changeSchema.options.map(option => option.shape.kind.value);
export const objects = ["product","member","execution","story","task","plan","bug","release","build"] as const;
export type Kind = typeof objects[number];
const operationId = z.uuid();
export const schemas = {
  whoami: z.strictObject({}),
  capabilities: z.strictObject({}),
  query_products: z.strictObject({...page, ids: filter.ids, keyword: filter.keyword}),
  query_members: z.strictObject({...filter, productId: id}),
  query_executions: z.strictObject({...state, projectId:id.optional(), storyId: id.optional()}),
  query_stories: z.strictObject({...state, openedByMe: z.boolean().optional(), assignedToMe: z.boolean().optional(),
    type: z.enum(["story","requirement"]).optional(), category: z.enum(["feature","design"]).optional(),
    executionId: id.optional(), planId: id.optional(), relatedTo: id.optional()}),
  query_tasks: z.strictObject({...state, executionId: id.optional(), storyId: id.optional(),
    parentId: id.optional(), assignedToMe: z.boolean().optional(), assignedTo: account.optional(),
    dueFrom: z.iso.date().optional(), dueTo: z.iso.date().optional()}),
  query_plans: z.strictObject(state),
  query_bugs: z.strictObject({...state, storyId: id.optional(), taskId: id.optional(), assignedToMe: z.boolean().optional()}),
  query_releases: z.strictObject({...state, bugId: id.optional(), buildId: id.optional()}),
  query_builds: z.strictObject({...state, bugId: id.optional()}),
  my_work: z.strictObject({...state, kind: z.enum(["story","task","bug"]).optional()}),
  get_detail: z.strictObject({kind: z.enum(objects), id, productId:id.optional()}),
  preview_operation: z.strictObject({idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,96}$/),
    changes: z.array(changeSchema).min(1).max(20)}),
  confirm_operation: z.strictObject({opId: operationId, previewAck: z.literal(true), proof: z.string().min(24).max(256)}),
  get_operation: z.strictObject({opId: operationId}),
  list_notifications: z.strictObject({page:page.page,limit:page.limit}),
  open_link: z.strictObject({ref: z.string().regex(/^[A-Za-z0-9_-]{24,128}$/)}),
};
export type Method = keyof typeof schemas;
export type Input<M extends Method> = z.infer<(typeof schemas)[M]>;
const descriptions: Record<Method,string> = {
  whoami:"查看当前原生账号和个人授权有效期", capabilities:"查看当前入口、动作限制、确认要求和企微状态",
  query_products:"列出当前有权访问的产品", query_members:"按产品列出可见成员",
  query_executions:"按产品、可见项目和需求查询执行", query_stories:"按产品、本人提出、未关闭、计划或关联查询需求，保留原生环节和责任人缺口",
  query_tasks:"按需求、成员、执行、父任务或截止区间查询任务", query_plans:"查询计划和叶子任务进度",
  query_bugs:"查询 Bug、处理状态和正式发布证据", query_releases:"查询发布与构建证据",
  query_builds:"查询构建及修复关联", my_work:"查询当前指派给本人的需求、任务与 Bug",
  get_detail:"按类型和编号重新读取详情", preview_operation:"预览变更、影响与提醒。必须本人另行确认",
  confirm_operation:"执行已经本人独立确认的操作，禁止更改参数", get_operation:"按操作编号核对回执与未决项",
  list_notifications:"只读分页查看本人获准接收的通知，按 event 和结构化字段处理，渠道受理不代表送达", open_link:"按本人通知 ref 重新核验接收和业务权限，返回当前详情或个人任务汇总，禁止解析消息正文代替授权",
};
const samples:Partial<{[M in Method]:Input<M>}>={
  whoami:{},capabilities:{},query_products:{},query_members:{productId:1},
  query_executions:{productId:1,storyId:101},
  query_stories:{productId:1,openedByMe:true,openOnly:true,page:1,limit:200},
  query_tasks:{productId:1,assignedToMe:true,openOnly:true,limit:200},
  my_work:{productId:1,openOnly:true},query_plans:{productId:1},query_bugs:{productId:1},
  query_releases:{productId:1,buildId:501},query_builds:{productId:1,bugId:401},
  get_detail:{kind:"story",id:101,productId:1},list_notifications:{page:1,limit:50},
  preview_operation:{idempotencyKey:"isolated-demo-001",changes:[{kind:"task.create",storyId:101,
    executionId:11,title:"核对空列表提示",assignedTo:"alice",deadline:"2030-03-20",estimate:3}]},
};
function inputSchema(name:Method) {
  const example=samples[name];
  const schema={...z.toJSONSchema(schemas[name],{io:"input"}),
    ...(example?{examples:[schemas[name].parse(example)]}:{})};
  if(!("pageStamp" in schemas[name].shape))return schema;
  return {...schema,if:{required:["page"],properties:{page:{minimum:2}}},then:{required:["pageStamp"]}};
}
export const tools: Tool[] = (Object.keys(schemas) as Method[]).map(name=>({
  name, description: descriptions[name], inputSchema: inputSchema(name),
  dataSchema: z.toJSONSchema(resultSchemas[name]),
  access: name==="preview_operation" ? "preview" : name==="confirm_operation" ? "confirm" : "read",
}));
export const unsupported: Record<string,string> = {
  "task.start": "实际开始时间须由本人明确提供，未核实写入与回读",
  "task.finish": "完成事实与剩余工时须由本人确认，未核实写入与回读",
  "task.log": "实际工时须由本人逐笔确认，未核实工时归属",
  "task.close": "须核实完成或取消事实和本人关闭意愿",
  "story.accept": "须由验收人给出验收结论",
  "story.close": "须核实全部阶段、严重 Bug 和关闭意愿",
  "bug.accept": "须由反馈人给出验收结论，发布或消息回执不能替代",
  "task.delete": "不开放破坏性操作",
};
