import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { BztError } from "../errors.ts";
import { toStoreError } from "./sqlite-support.ts";

// CR-020 使用反馈。只允许工作台的固定栏目和标签位置，不能传入业务标题、DOM 属性或网址。
const page = z.enum([
  "首页",
  "工作台",
  "我的日程",
  "我的企微提醒",
  "提需求",
  "提诉求",
  "起草需求",
  "需求详情",
  "任务详情与改期",
  "需求移交",
  "拆解任务",
  "极简提诉求",
  "需求流转",
  "拆解与排期",
  "发布与风险",
  "我的反馈",
  "设计进展",
  "团队评审",
  "研发任务",
  "研发接收",
  "测试进展",
  "产品计划",
  "项目进展",
  "运行概览",
  "人员与授权",
  "管理范围",
  "通知策略",
  "BUG 反馈",
  "通知记录",
]);
const tags = new Set(
  "html body main article header footer nav aside section div p span strong b small em i ul ol li a button label input select option textarea fieldset legend form table thead tbody tfoot tr th td h1 h2 h3 h4 h5 h6 dialog details summary dl dt dd time output progress code pre img blockquote hr kbd mark figure figcaption abbr u s sup sub br address hgroup menu meter bdi cite q".split(
    " ",
  ),
);
const size = z.number().int().positive().max(1000000);
const position = z.number().int().min(-1000000).max(1000000);
const target = z
  .strictObject({
    tag: z.string().max(16),
    selector: z.string().min(1).max(500),
    viewport: z.tuple([size, size]),
    rect: z.tuple([position, position, size, size]),
  })
  .refine(({ selector, tag }) => {
    const parts = selector.split(">");
    return (
      parts.at(-1)?.startsWith(tag + ":") &&
      parts.every((part) => {
        if (part === "html" || part === "body") return true;
        const name = /^([a-z0-9]+):nth-of-type\([1-9]\d{0,4}\)$/u.exec(
          part,
        )?.[1];
        return name !== undefined && tags.has(name);
      })
    );
  });
const fields = {
  id: z.string().regex(/^[a-f0-9]{32}$/u),
  page,
  message: z.string().trim().min(1).max(1000),
};
const submission = z.discriminatedUnion("kind", [
  z.strictObject({ ...fields, kind: z.literal("page") }),
  z.strictObject({ ...fields, kind: z.literal("element"), target }),
]);

export function parseWorkbenchFeedback(raw: unknown) {
  const parsed = submission.safeParse(raw);
  if (!parsed.success)
    throw new BztError(
      "INVALID_INPUT",
      "请重新选取页面位置，并填写 1 至 1000 字的反馈。",
    );
  return parsed.data;
}

export function recordWorkbenchFeedback(
  dataDir: string,
  actor: { instanceId: string; account: string; userId: number },
  now: number,
  feedback: z.infer<typeof submission>,
) {
  const { id, ...value } = feedback;
  const payload = JSON.stringify(value);
  const keys = [actor.instanceId, actor.account, actor.userId] as const;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(dataDir, "workbench-feedback.db"));
    db.exec(`
      CREATE TABLE IF NOT EXISTS feedback (
        instance_id TEXT NOT NULL, account TEXT NOT NULL, user_id INTEGER NOT NULL,
        request_id TEXT NOT NULL, ref TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(instance_id,account,user_id,request_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS feedback_recent ON feedback(instance_id,account,user_id,created_at);
      BEGIN IMMEDIATE;
    `);
    const where = "instance_id=? AND account=? AND user_id=?";
    const existing = db
      .prepare(
        "SELECT ref,payload FROM feedback WHERE " + where + " AND request_id=?",
      )
      .get(...keys, id);
    if (existing) {
      if (existing.payload !== payload)
        throw new BztError("INVALID_INPUT", "这次反馈的内容有变，请重新提交。");
      return { ok: true, ref: String(existing.ref) };
    }
    const count = db
      .prepare(
        "SELECT COUNT(*) AS total FROM feedback WHERE " +
          where +
          " AND created_at>?",
      )
      .get(...keys, now - 60000);
    if (Number(count?.total) >= 20)
      throw new BztError("RULE_VIOLATION", "提交较频繁，请稍后再试。");
    const ref = randomBytes(5).toString("hex").toUpperCase();
    db.prepare(
      "INSERT INTO feedback(instance_id,account,user_id,request_id,ref,created_at,payload) VALUES(?,?,?,?,?,?,?)",
    ).run(...keys, id, ref, now, payload);
    db.exec("COMMIT");
    return { ok: true, ref };
  } catch (error) {
    throw toStoreError("保存使用反馈", error);
  } finally {
    // 只在新意见成功落库时提交，其他分支关闭连接自动回滚。
    db?.close();
  }
}
