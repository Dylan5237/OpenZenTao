import { z } from "zod";

export const eventKinds = [
  "task_due",
  "task_rescheduled",
  "design_handoff",
  "bug_release_check",
] as const;
export type EventKind = (typeof eventKinds)[number];
export const eventKindSchema = z.enum(eventKinds);

const account = z.string().regex(/^[a-zA-Z0-9_.@-]{1,60}$/);
const externalId = z.string().regex(/^[a-zA-Z0-9_.-][a-zA-Z0-9_.@-]{0,63}$/);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

const recipientSchema = z.strictObject({
  account,
  externalId,
  events: z.array(eventKindSchema).max(eventKinds.length),
  // Optional subscription scope. Omitted means every product currently visible under the
  // recipient's own grants; business product ids are never hardcoded in demo settings.
  productIds: z.array(z.int().positive()).min(1).max(1000).optional(),
  // Local (UTC+8) silent window; start inclusive, end exclusive. Held messages stay pending.
  quiet: z.strictObject({ from: hhmm, to: hhmm }).optional(),
});

export const settingsSchema = z.strictObject({
  version: z.literal(1),
  channel: z.enum(["disabled", "simulated"]),
  collector: account,
  recipients: z.array(recipientSchema).max(1000),
  limits: z.strictObject({
    dueWithinDays: z.int().min(0).max(366),
    messageTtlMs: z.int().min(1).max(365 * 86400000),
    linkTtlMs: z.int().min(1).max(365 * 86400000),
    maxAttempts: z.int().min(1).max(20),
    retryBaseMs: z.int().min(1).max(86400000),
    quota: z.strictObject({
      max: z.int().min(0).max(1000000),
      windowMs: z.int().min(1).max(365 * 86400000),
    }),
  }),
}).superRefine((value, ctx) => {
  const accounts = new Set<string>();
  const externals = new Set<string>();
  for (const [index, recipient] of value.recipients.entries()) {
    if (accounts.has(recipient.account)) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "account"], message: "收件账号重复" });
    }
    accounts.add(recipient.account);
    if (externals.has(recipient.externalId)) {
      ctx.addIssue({ code: "custom", path: ["recipients", index, "externalId"], message: "外部收件标识重复" });
    }
    externals.add(recipient.externalId);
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
});
export type Settings = z.infer<typeof settingsSchema>;
export type RecipientSettings = Settings["recipients"][number];

export function demoSettings(): Settings {
  return settingsSchema.parse({
    version: 1,
    channel: "simulated",
    collector: "alice",
    recipients: [
      { account: "alice", externalId: "alice.simulated", events: [...eventKinds] },
      { account: "bob", externalId: "bob.simulated", events: [...eventKinds] },
    ],
    limits: {
      dueWithinDays: 14,
      messageTtlMs: 7 * 86400000,
      linkTtlMs: 24 * 3600000,
      maxAttempts: 3,
      retryBaseMs: 60000,
      quota: { max: 20, windowMs: 86400000 },
    },
  });
}
