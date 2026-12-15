import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  browser,
  login,
  useServerFixture,
  viewerPath,
} from "../helpers/server-fixture.ts";

const fixture = useServerFixture();
const endpoint = "/api/workbench-feedback";
const target = {
  tag: "button",
  selector: "html>body>main:nth-of-type(1)>button:nth-of-type(2)",
  viewport: [1366, 768],
  rect: [34, 89, 71, 25],
};
const page = {
  id: "ab".repeat(16),
  kind: "page",
  page: "首页",
  message: "  这条到期提醒可以直接查看任务吗  ",
};
const mark = { ...page, kind: "element", target };
const database = () => join(fixture.root(), "data", "workbench-feedback.db");
function rows() {
  const db = new DatabaseSync(database(), { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT instance_id, account, ref, payload FROM feedback ORDER BY rowid",
      )
      .all();
  } finally {
    db.close();
  }
}
function setup(
  instance: "instanceA" | "instanceB" = "instanceA",
  enabled = true,
) {
  return writeFile(
    fixture.teamPath(instance),
    JSON.stringify({
      roles: enabled
        ? { DS: ["alice"], DM: ["bob"] }
        : { RD: ["alice", "bob"] },
    }),
  );
}

it("正式只读门户允许设计成员提交元素和整页反馈，网络重试与重启沿用回执，日志不收集正文", async () => {
  await setup();
  const server = await fixture.start({ readOnly: true });
  const alice = browser(server);
  for (const ext of ["js", "css"])
    expect((await alice.send("/workbench-feedback." + ext)).status).toBe(200);
  expect((await login(alice)).body).toMatchObject({
    workbenchFeedback: true,
    readOnly: true,
  });
  const first = await alice.send(endpoint, mark);
  expect(first.status).toBe(200);
  expect(first.body).toEqual({
    ok: true,
    ref: expect.stringMatching(/^[A-F0-9]{10}$/u),
  });
  expect((await alice.send(endpoint, mark)).body).toEqual(first.body);
  expect((await alice.send(endpoint, page)).status).toBe(400);
  await fixture.close(server);
  const second = browser(await fixture.start({ readOnly: true }));
  await login(second);
  expect((await second.send(endpoint, mark)).body).toEqual(first.body);
  expect(
    (await second.send(endpoint, { ...page, id: "bb".repeat(16) })).status,
  ).toBe(200);
  expect(rows()).toHaveLength(2);
  expect(JSON.parse(String(rows()[0]?.payload))).toEqual({
    kind: "element",
    page: "首页",
    message: page.message.trim(),
    target,
  });
  expect(JSON.stringify(rows())).not.toContain(String(alice.csrf()));
  expect(fixture.logs.join(" ")).not.toContain(page.message.trim());
});

it("按实例和本人隔离编号，设计主管也可提交，员工不能读取他人的反馈", async () => {
  await Promise.all([setup(), setup("instanceB")]);
  const server = await fixture.start();
  for (const [instance, account] of [
    ["instanceA", "alice"],
    ["instanceA", "bob"],
    ["instanceB", "alice"],
  ] as const) {
    const client = browser(server);
    expect((await login(client, instance, account)).body).toMatchObject({
      workbenchFeedback: true,
    });
    expect((await client.send(endpoint, page)).status).toBe(200);
    expect((await client.send(endpoint)).status).toBe(405);
  }
  expect(rows().map((row) => [row.instance_id, row.account])).toEqual([
    ["instanceA", "alice"],
    ["instanceA", "bob"],
    ["instanceB", "alice"],
  ]);
  expect(new Set(rows().map((row) => row.ref)).size).toBe(3);
});

it("无会话、跨站、伪造 CSRF 或未获设计授权不能写反馈", async () => {
  const client = browser(await fixture.start());
  expect((await client.send(endpoint, page)).status).toBe(401);
  expect((await login(client)).body).not.toHaveProperty("workbenchFeedback");
  expect((await client.send(endpoint, page)).status).toBe(403);
  await setup();
  expect(
    (await client.send(endpoint, page, { "X-Bzt-Csrf": "wrong" })).status,
  ).toBe(403);
  expect(
    (await client.send(endpoint, page, { Origin: "https://outside.invalid" }))
      .status,
  ).toBe(403);
  expect(existsSync(database())).toBe(false);
});

it("拒收截图、账号、地址、业务文本定位、错误尺寸、空意见或超限留言", async () => {
  await setup();
  const client = browser(await fixture.start());
  await login(client);
  for (const body of [
    { ...mark, screenshot: "data:image/png,xyz" },
    { ...mark, account: "bob" },
    { ...mark, page: "https://private.invalid" },
    { ...mark, page: "客户机密需求" },
    { ...mark, kind: "page" },
    { ...page, kind: "element" },
    { ...mark, target: { ...target, text: "业务文本" } },
    { ...mark, target: { ...target, selector: "button#secret" } },
    {
      ...mark,
      target: {
        ...target,
        selector: "secret:nth-of-type(1)>button:nth-of-type(1)",
      },
    },
    { ...mark, target: { ...target, tag: "input" } },
    { ...mark, target: { ...target, viewport: [0, 1] } },
    { ...page, id: "bad" },
    { ...page, message: " " },
    { ...page, message: "字".repeat(1001) },
  ])
    expect((await client.send(endpoint, body)).status).toBe(400);
  expect(existsSync(database())).toBe(false);
});

it("提交期间撤销设计职责或禅道本人变更时拒绝保存", async () => {
  await setup();
  const client = browser(await fixture.start());
  await login(client);
  const pause = fixture.upstream().pauseNext(viewerPath);
  const pending = client.send(endpoint, mark);
  await Promise.race([
    pause.started,
    pending.then(() => {
      throw new Error("未在提交前复核本人");
    }),
  ]);
  await setup("instanceA", false);
  pause.release();
  expect((await pending).status).toBe(403);
  await setup();
  fixture.upstream().mismatchViewer();
  expect((await client.send(endpoint, page)).status).toBe(401);
  expect(existsSync(database())).toBe(false);
});

it("限制每人每分钟新增反馈数量，重试不占用名额，窗口后可继续使用", async () => {
  await setup();
  const client = browser(await fixture.start());
  await login(client);
  for (let i = 0; i < 20; i++)
    expect(
      (
        await client.send(endpoint, {
          ...page,
          id: i.toString(16).padStart(32, "0"),
        })
      ).status,
    ).toBe(200);
  expect((await client.send(endpoint, page)).status).toBe(400);
  expect(
    (await client.send(endpoint, { ...page, id: "0".repeat(32) })).status,
  ).toBe(200);
  fixture.advance(61000);
  expect((await client.send(endpoint, page)).status).toBe(200);
  expect(rows()).toHaveLength(21);
});

it("CR-021 标注仅可记录固定弹窗名，不接受动态业务标题", async () => {
  await setup();
  const alice = browser(await fixture.start({ readOnly: true }));
  await login(alice);
  expect(
    (await alice.send(endpoint, { ...mark, page: "需求详情 #118" })).status,
  ).toBe(400);
  expect(
    (await alice.send(endpoint, { ...mark, page: "起草需求" })).status,
  ).toBe(200);
  expect(JSON.parse(String(rows()[0]?.payload)).page).toBe("起草需求");
});
