import { z } from "zod";

const id=z.int().positive();
const ids=z.array(id);
const text=z.string();
const day=z.iso.date().nullable();
const actor={openedBy:text.nullable(),assignedTo:text.nullable()};
const gaps=z.array(text);
const common={id,productId:id,title:text,status:text,gaps};
const counts={leafTaskCount:z.int().nonnegative().nullable(),doneLeafTaskCount:z.int().nonnegative().nullable(),
  openLeafTaskCount:z.int().nonnegative().nullable()};
const product=z.strictObject({...common,kind:z.literal("product")});
const member=z.strictObject({...common,kind:z.literal("member"),account:text,...counts});
const execution=z.strictObject({...common,kind:z.literal("execution"),projectId:id.nullable(),storyIds:ids,
  memberAccounts:z.array(text),begin:day,end:day,...counts});
const story=z.strictObject({...common,...actor,kind:z.literal("story"),type:z.enum(["story","requirement"]),
  category:z.enum(["design","feature","unknown"]),stage:text.nullable(),planIds:ids,executionIds:ids,
  relatedIds:ids,spec:text.optional(),verify:text.optional(),...counts,reviewResult:z.enum(["pass","reject","pending","unverified"])});
const task=z.strictObject({...common,...actor,kind:z.literal("task"),storyId:id.nullable(),executionId:id.nullable(),
  parentId:id.nullable(),type:text,deadline:day,estimate:z.number().nullable(),mode:text.optional(),isParent:z.boolean().optional(),
  closedReason:text.nullable(),responsibleAccounts:z.array(text)});
const plan=z.strictObject({...common,kind:z.literal("plan"),begin:day,end:day,storyIds:ids,...counts});
const bug=z.strictObject({...common,...actor,kind:z.literal("bug"),storyId:id.nullable(),taskId:id.nullable(),
  severity:z.int().nullable(),resolution:text.nullable(),resolvedBuildId:id.nullable(),resolved:z.boolean(),resolvedBy:text.nullable(),
  accepted:z.null(),acceptance:z.literal("unverified"),officiallyReleased:z.boolean(),releaseVerified:z.boolean(),releaseIds:ids});
const build=z.strictObject({...common,kind:z.literal("build"),projectId:id.nullable(),bugIds:ids});
const release=z.strictObject({...common,kind:z.literal("release"),date:day,projectId:id.nullable(),buildIds:ids,bugIds:ids});
const detail=z.discriminatedUnion("kind",[product,member,execution,story,task,plan,bug,build,release]);
const list=(item:z.ZodType)=>z.strictObject({items:z.array(item),page:id,limit:id,total:z.int().nonnegative(),
  hasMore:z.boolean()});
const page=(item:z.ZodType)=>list(item).extend({pageStamp:text.regex(/^[a-f0-9]{64}$/)});
export const eventKinds = ["task_due","task_rescheduled","design_handoff","bug_release_check",
  "bug_accepted","task_digest","task_today","task_overdue","task_assigned","manager_rescheduled"] as const;
export const eventKindSchema = z.enum(eventKinds);
const notice=z.strictObject({
  ref:text,kind:z.enum(["task","story","bug","digest"]),objectId:id.nullable(),event:eventKindSchema,deadline:day,
  previousDeadline:day.optional(),actionId:id.optional(),direction:z.enum(["earlier","later"]).optional(),reason:text.optional(),
  status:z.enum(["pending","retry","accepted","failed","unknown"]),productId:id.nullable(),title:text,body:text,
  createdAt:z.int(),expiresAt:z.int(),linkExpiresAt:z.int(),
  receipt:z.strictObject({status:z.enum(["accepted","failed","unknown"]),code:text.nullable(),
    receiptId:text.nullable(),at:z.int().nullable()}).nullable(),
});
const operation=z.strictObject({
  opId:z.uuid(),account:text,expiresAt:z.int(),digest:text,
  status:z.enum(["preview","executing","confirmed","partial","unknown","failed","not_executed"]),
  steps:z.array(z.strictObject({kind:text,status:text,id:id.optional(),code:text.optional(),
    actionId:id.optional(),commentStatus:z.enum(["accepted","failed","unknown","not_sent"]).optional()})),
  changes:z.array(z.looseObject({kind:text})).optional(),binding:text.optional(),recovery:text.optional(),
  targets:z.array(z.strictObject({productId:id,target:z.strictObject({kind:text,id}),before:z.unknown(),
    impact:z.array(text),warnings:z.array(text)})).optional(),
});
export const resultSchemas={
  whoami:z.strictObject({account:text,expiresAt:z.int(),mode:text}),
  capabilities:z.looseObject({version:text,mode:text,channel:text,tools:z.array(z.looseObject({name:text,access:text})),
    actions:z.array(z.looseObject({kind:text,access:text})),unsupported:z.record(text,text),confirmation:text}),
  query_products:page(product),query_members:page(member),query_executions:page(execution),
  query_stories:page(story),query_tasks:page(task),query_plans:page(plan),query_bugs:page(bug),
  query_builds:page(build),query_releases:page(release),my_work:page(z.discriminatedUnion("kind",[story,task,bug])),
  get_detail:detail,open_link:z.union([detail,z.strictObject({kind:z.literal("digest"),day:z.iso.date(),
    overdue:z.int().nonnegative(),today:z.int().nonnegative(),soon:z.int().nonnegative()})]),list_notifications:list(notice),
  preview_operation:operation,get_operation:operation,confirm_operation:operation,
};
