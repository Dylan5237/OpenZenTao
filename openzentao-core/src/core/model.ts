import { z } from "zod";
import { actions, objects, type Action, type Change, type Kind } from "./catalog.js";

const id = z.int().positive();
const short = z.string().max(200);
const ids = z.array(id);
const date = z.iso.date().nullable();
const person = z.string().regex(/^[a-zA-Z0-9_.@-]{1,60}$/);
const common = {id, productId:id, title: z.string().max(1024), status: short,
  gaps: z.array(z.string().regex(/^[A-Z0-9_]{1,64}$/)),
  // Only the trusted native adapter supplies allowed operations on this particular object.
  allowed: z.array(z.enum(actions)), revision: short.min(1)};
const actor = {assignedTo:person.nullable(), openedBy:person.nullable()};
const review = z.strictObject({version:id,result:z.enum(["pass","reject","pending","unverified"]),actionId:id.nullable()});
const deadlineEvent = z.strictObject({actionId:id,actor:person.nullable(),at:z.int().nonnegative(),
  from:date,to:date,reason:z.string().max(500).nullable()});
export type DeadlineEvent = z.infer<typeof deadlineEvent>;
export const rowSchema = z.discriminatedUnion("kind", [
  z.strictObject({...common, kind:z.literal("product")}),
  z.strictObject({...common, kind:z.literal("member"), account:person, executionIds:ids.optional()}),
  z.strictObject({...common, kind:z.literal("execution"), projectId:id,projectVisible:z.boolean().optional(), storyIds:ids, memberAccounts:z.array(person),
    begin:date, end:date}),
  z.strictObject({...common, ...actor, kind:z.literal("story"), storyVersion:id.nullable().optional(), type:z.enum(["story","requirement"]),
    category:z.enum(["feature","design","unknown"]), stage:short.nullable(), planIds:ids, executionIds:ids,
    relatedIds:ids, review:review.optional(), spec:z.string().max(65536).optional(), verify:z.string().max(65536).optional()}),
  z.strictObject({...common, ...actor, kind:z.literal("task"), storyVersion:id.nullable().optional(), storyId:id.nullable(), executionId:id, parentId:id.nullable(),
    type:short, deadline:date, estimate:z.number().nonnegative().nullable(), mode: short.optional(), isParent:z.boolean().optional(),
    closedReason:short.nullable().optional(),finishedBy:person.nullable().optional(),
    moduleId:id.nullable().optional(),projectId:id.nullable().optional(),
    team:z.array(z.strictObject({account:person,status:short,order:z.int().nonnegative()})).optional(),
    assignmentId:id.nullable().optional(),assignmentAt:z.int().positive().nullable().optional(),deadlineEvents:z.array(deadlineEvent).optional(),
    // Optional trusted link to a review round. Stock 22.6 has no such task evidence.
    reviewActionId:id.optional()}),
  z.strictObject({...common, kind:z.literal("plan"), begin:date, end:date, storyIds:ids}),
  z.strictObject({...common, ...actor, kind:z.literal("bug"), storyId:id.nullable(), taskId:id.nullable(),
    severity:z.int().nullable(), resolution:short.nullable(), resolvedBuildId:id.nullable(),
    verifiedFeedbackAccount:person.nullable().optional(),feedbackBy:z.string().max(100).nullable().optional(),resolvedBy:person.nullable().optional(),openedAt:z.int().nonnegative().nullable().optional()}),
  z.strictObject({...common, kind:z.literal("build"), bugIds:ids, projectId:id,projectVisible:z.boolean().optional()}),
  z.strictObject({...common, kind:z.literal("release"), buildIds:ids, bugIds:ids, date, projectId:id,projectVisible:z.boolean().optional()}),
]);
export type Row = z.infer<typeof rowSchema>;
export type Entity<K extends Kind> = Extract<Row,{kind:K}>;
export const identitySchema = z.strictObject({
  account: person, revision: short.min(1), visibility:short.min(1),
});
export type Identity = z.infer<typeof identitySchema>;
export const snapshotSchema = identitySchema.extend({
  nativeProducts:ids, rows:z.array(rowSchema), gaps: z.array(z.string().regex(/^[A-Z0-9_]{1,64}$/)), unavailable:z.array(z.enum(objects)),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Grant = {productId:number; executionIds?:number[]; reads:Kind[]; actions:Action[]; mineOnly?:boolean};
export type Principal = {
  account:string; sessionId:string; nativeToken:string; expiresAt:number;
  receiptGrants?:Grant[]; receiptEpoch?:string;
  grants:Grant[]; purpose:"personal"|"collector"|"recipient"|"admin";
};
export type Context = {principal:Principal; snapshot:Snapshot; asOfDay?:string};
export type NativeResult = {status:"accepted"|"failed"|"unknown"; id?:number; code?:string};
export interface Gateway {
  readonly mode: "synthetic" | "zentao-22.6" | "production";
  readonly verified: readonly Action[];
  read(principal:Principal): Promise<Snapshot>;
  check(principal:Principal): Promise<Identity>;
  write(principal:Principal, change:Change, before:Snapshot, key:string, dispatchDay?:string): Promise<NativeResult>;
  comment?(principal:Principal, taskId:number, reason:string, actionId:number, assertCurrent:()=>void):Promise<NativeResult>;
}
export type Output = {data:unknown; gaps?:string[]; opId?:string; assertDelivery?:()=>void};
