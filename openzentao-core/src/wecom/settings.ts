import { z } from "zod";
import { eventKinds, eventKindSchema } from "../core/result.js";
import { scheduleSchema, scopeSchema } from "./schedule.js";

export { eventKinds, eventKindSchema };
export type EventKind = (typeof eventKinds)[number];

const account = z.string().regex(/^[a-zA-Z0-9_.@-]{1,60}$/);
const externalId = z.string().regex(/^[a-zA-Z0-9_.-][a-zA-Z0-9_.@-]{0,63}$/);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

const alias=z.string().trim().min(1).max(100).regex(/^[^,，;；、|\u0000-\u001f<>]+$/u);
const recipientSchema = z.strictObject({
  account,
  externalId,
  events: z.array(eventKindSchema).max(eventKinds.length),
  // Optional subscription scope. Omitted means every product currently visible under the
  // recipient's own grants; business product ids are never hardcoded in demo settings.
  productIds: z.array(z.int().positive()).min(1).max(1000).optional(),
  manages:z.array(scopeSchema).max(200).optional(),
  // Explicit operator-approved aliases. No automatic account/name fallback.
  feedback:z.strictObject({verifiedAliases:z.array(alias).min(1).max(100),
    minimalOnly:z.boolean().optional(),validUntil:z.int().positive()}).optional(),
  // Local (UTC+8) silent window; start inclusive, end exclusive. Held messages stay pending.
  quiet: z.strictObject({ from: hhmm, to: hhmm }).optional(),
});

const baseSettingsSchema = z.strictObject({
  version: z.literal(1),
  channel: z.enum(["disabled", "simulated","wecom"]),
  app:z.strictObject({corpId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),agentId:z.int().positive().max(2147483647),
    workbenchUrl:z.url({protocol:/^https$/}).max(512)}).optional(),
  collector: account,
  approvedReleases:z.array(z.strictObject({
    productId:z.int().positive(),buildId:z.int().positive(),releaseId:z.int().positive()
  })).max(1000).optional(),
  // Public-facing labels explicitly reviewed by the operator. Raw titles never leave the service.
  feedbackProducts: z.array(z.strictObject({productId:z.int().positive(),
    issues:z.array(z.strictObject({id:z.int().positive(),title:z.string().trim().min(1).max(120),
      module:z.string().trim().min(1).max(60).optional()})).max(1000)
      .refine(rows=>new Set(rows.map(r=>r.id)).size===rows.length,"对外问题编号重复").optional(),
    name:z.string().trim()
    .min(1).max(48).regex(/^[\p{L}\p{N} _（）()-]+$/u)})).max(1000).optional(),
  taskModules:z.array(z.strictObject({productId:z.int().positive(),moduleId:z.int().positive(),
    name:z.string().trim().min(1).max(60)})).max(1000)
    .refine(rows=>new Set(rows.map(r=>r.productId+":"+r.moduleId)).size===rows.length,"任务模块标签重复").optional(),
  schedule:scheduleSchema.optional(),
  recipients: z.array(recipientSchema).max(1000),
  limits: z.strictObject({
    // Accepted for first candidate state compatibility. schedule.soonWorkdays is authoritative.
    dueWithinDays: z.int().min(0).max(366).optional(),
    messageTtlMs: z.int().min(1).max(365 * 86400000),
    linkTtlMs: z.int().min(1).max(365 * 86400000),
    maxAttempts: z.int().min(1).max(20),
    retryBaseMs: z.int().min(1).max(86400000),
    quota: z.strictObject({
      max: z.union([z.int().min(0).max(1000000),z.literal("unlimited")]),
      lifetimeMax: z.int().positive().optional(),
      windowMs: z.int().min(1).max(365 * 86400000),
    }),
  }),
});

function validateSettings(value: z.output<typeof baseSettingsSchema>, ctx: z.RefinementCtx, selfService = false) {
  if(value.limits.quota.max==="unlimited" && (value.channel!=="wecom" || value.limits.quota.lifetimeMax!==undefined))
    ctx.addIssue({code:"custom",message:"不限额只允许单独批准的正式演示"});
  if(value.channel==="wecom" && (!value.app || (!selfService && !value.recipients.length)))
    ctx.addIssue({code:"custom",message:"自建应用必须明确配置和限定收件人"});
  const accounts = new Set<string>();
  const products=new Set(value.feedbackProducts?.map(item=>item.productId));
  if(products.size!==(value.feedbackProducts?.length??0))
    ctx.addIssue({code:"custom",message:"反馈产品标签重复"});
  const externals = new Set<string>();
  for (const [index, recipient] of value.recipients.entries()) {
    const issue=(message:string)=>ctx.addIssue({code:"custom",path:["recipients",index],message});
    if(value.channel==="wecom" && !recipient.productIds)issue("试点须指定产品");
    if(value.channel==="wecom" && recipient.events.includes("bug_accepted") &&
       recipient.productIds?.some(p=>!products.has(p)))issue("受理通知须核准各产品的对外名称");
    if(value.channel==="wecom" && !value.approvedReleases?.length && recipient.events.includes("bug_release_check"))issue("真实发布通知尚未启用");
    if(recipient.feedback?.minimalOnly && (!recipient.productIds ||
        recipient.events.some(e=>e!=="bug_accepted" && e!=="bug_release_check")))issue("最小接收授权仅限指定产品的本人反馈");
    if(recipient.feedback && new Set(recipient.feedback.verifiedAliases).size!==recipient.feedback.verifiedAliases.length)
      issue("反馈别名重复");
    if (accounts.has(recipient.account)) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "account"], message: "收件账号重复" });
    }
    accounts.add(recipient.account);
    if (externals.has(recipient.externalId.toLowerCase())) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "externalId"], message: "外部收件标识重复" });
    }
    externals.add(recipient.externalId.toLowerCase());
    if (new Set(recipient.events).size !== recipient.events.length) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "events"], message: "订阅事件重复" });
    }
    if (recipient.productIds && new Set(recipient.productIds).size !== recipient.productIds.length) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "productIds"], message: "订阅产品范围重复" });
    }
    if (recipient.quiet && recipient.quiet.from === recipient.quiet.to) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "quiet"], message: "静默时段不能为空或全天" });
    }
  }
}

export const settingsSchema = baseSettingsSchema.superRefine((value, ctx) => validateSettings(value, ctx));
export const selfServiceSettingsSchema = baseSettingsSchema.extend({ collector: account.default("self-service") })
  .superRefine((value, ctx) => validateSettings(value, ctx, true));
export type Settings = z.infer<typeof settingsSchema>;
export type RecipientSettings = Settings["recipients"][number];

export function demoSettings(): Settings {
  return settingsSchema.parse({
    version: 1,
    channel: "simulated",
    collector: "alice",
    recipients: [
      { account: "alice", externalId: "alice.simulated", events: [...eventKinds],productIds:[1,2],
        feedback:{verifiedAliases:["sample-a"],validUntil:Date.UTC(2032,0,1)} },
      { account: "bob", externalId: "bob.simulated", events: [...eventKinds],productIds:[1],
        feedback:{verifiedAliases:["sample-b"],validUntil:Date.UTC(2032,0,1)},manages:[{kind:"product",productId:1}] },
    ],
    limits: {
      messageTtlMs: 7 * 86400000,
      linkTtlMs: 24 * 3600000,
      maxAttempts: 3,
      retryBaseMs: 60000,
      quota: { max: 20, windowMs: 86400000 },
    },
  });
}
