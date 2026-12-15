import { expect, it } from "vitest";
import { listProductBugs } from "../../src/api/bug.ts";
import {
  createWorkCalendar,
  parseZentaoDateTime,
} from "../../src/core/calendar.ts";
import { teamConfigSchema } from "../../src/core/config.ts";
import { bugDtoFor } from "../../src/core/dto/bug.ts";
import {
  evaluateRules,
  type RuleContext,
  type RuleId,
} from "../../src/rules/index.ts";
import { ManagementService } from "../../src/services/management.ts";
import { mockReadClient } from "../contract/read-fixture.ts";

const baseUrl = "https://zentao.fixture.test/zentao/";
const clock = () =>
  parseZentaoDateTime("2026-11-26 12:00:00", "Asia/Shanghai") ?? 0;
const context: RuleContext = {
  today: "2026-11-26",
  timezone: "Asia/Shanghai",
  calendar: createWorkCalendar({}),
};

function onlyRule(id: RuleId) {
  return new Set<RuleId>(
    Array.from(
      { length: 14 },
      (_, index) => ("R" + String(index + 1).padStart(2, "0")) as RuleId,
    ).filter((candidate) => candidate !== id),
  );
}

const ruleBug = {
  id: 81,
  status: "active",
  severity: 2,
  deleted: false,
  story: null,
  execution: null,
  openedDate: null,
  closedDate: null,
} as const;

it("Bug DTO 保留未核实的关联标记，缺失时不伪造标记", () => {
  const dto = bugDtoFor("Asia/Shanghai");
  expect(
    dto.parse({
      id: 81,
      product: 29,
      title: "质量问题",
      status: "active",
      severity: 2,
      story: 0,
      task: 0,
      unverifiedStory: true,
      unverifiedTask: true,
    }),
  ).toMatchObject({
    story: null,
    task: null,
    unverifiedStory: true,
    unverifiedTask: true,
  });
  expect(
    dto.parse({
      id: 82,
      product: 29,
      title: "质量问题",
      status: "active",
      severity: 2,
      story: 0,
      task: 0,
    }),
  ).toMatchObject({ story: null, task: null });
  expect(
    dto.parse({
      id: 82,
      product: 29,
      title: "质量问题",
      status: "active",
      severity: 2,
      story: 0,
      task: 0,
    }),
  ).not.toHaveProperty("unverifiedStory");
});

it("R12 不把未核实的关联需求报成未关联，真实未关联仍提示", () => {
  const evaluate = (bugs: Parameters<typeof evaluateRules>[0]["bugs"]) =>
    evaluateRules({ bugs }, { ...context, disabledRules: onlyRule("R12") })
      .hits;
  expect(evaluate([{ ...ruleBug, unverifiedStory: true }])).toEqual([]);
  expect(
    evaluate([{ ...ruleBug, unverifiedStory: true, unverifiedTask: true }]),
  ).toEqual([]);
  expect(evaluate([{ ...ruleBug }])).toMatchObject([
    { ruleId: "R12", evidence: ["Bug 未关联需求"] },
  ]);
  expect(
    evaluate([
      {
        ...ruleBug,
        unverifiedStory: true,
        openedDuringTest: true,
      },
    ]),
  ).toMatchObject([{ evidence: ["测试期间创建的 Bug 未关联执行"] }]);
});

it("产品 Bug 列表在存在未核实关联时报告缺口", async () => {
  const { client } = mockReadClient(() =>
    Response.json({
      bugs: [
        {
          id: 81,
          product: 29,
          title: "质量问题",
          status: "active",
          severity: 2,
          story: 0,
          task: 0,
          unverifiedStory: true,
        },
      ],
      total: 1,
    }),
  );
  const result = await listProductBugs(client, 29);
  expect(result.items[0]).toMatchObject({
    id: 81,
    story: null,
    unverifiedStory: true,
  });
  expect(result.truncated).toBe(true);
});

it("发布门禁不把未核实需求的 Bug 列入未关联清单，其他统计保持不变", async () => {
  const teamConfig = teamConfigSchema.parse({
    products: { 29: { name: "产品甲", state: "runtime", projects: [8] } },
    teams: { dev: { name: "研发团队", lead: "dev", members: [] } },
    roles: { PM: ["pm"] },
    rules: { R06: { enabled: true }, R13: { enabled: true } },
    releaseCalendar: [
      { product: 29, version: "V7.0.3", date: "2026-11-30", owner: "pm" },
    ],
  });
  const execution = {
    id: 7,
    project: 8,
    name: "【产品甲】【研发】2026年11月迭代",
    type: "sprint",
    status: "doing",
    begin: "2026-11-01",
    end: "2026-11-30",
  };
  const plan = {
    id: 22,
    product: 29,
    parent: 21,
    title: "查询计划",
    status: "wait",
    begin: "2026-11-01",
    end: "2026-11-30",
    deleted: false,
  };
  const story = {
    id: 31,
    type: "story",
    category: "feature",
    product: 29,
    module: 2,
    title: "查询能力",
    status: "active",
    openedBy: "pm",
    assignedTo: "dev",
    assignedDate: "2026-11-20 10:00:00",
    plan: "22",
    executions: [execution],
    keywords: "版本:V7.0.3",
    spec: "<p>正文私有示例</p>",
  };
  const testTask = {
    id: 11,
    name: "【测试】查询",
    type: "devel",
    execution: 7,
    story: 31,
    parent: 0,
    isParent: false,
    mode: "",
    status: "wait",
    assignedTo: "dev",
    estStarted: "2026-11-24",
    deadline: "2026-12-01",
    openedDate: "2026-11-23 10:00:00",
    estimate: 2,
    consumed: 1,
    left: 1,
  };
  const bugBase = {
    product: 29,
    status: "active",
    title: "质量问题",
  };
  const bugs = [
    { ...bugBase, id: 81, story: 31, severity: 2 },
    { ...bugBase, id: 82, story: 0, severity: 2, unverifiedStory: true },
    { ...bugBase, id: 83, story: 0, severity: 2 },
    { ...bugBase, id: 84, story: 0, severity: 3 },
  ];
  const { client } = mockReadClient((url) => {
    const path = url.pathname.replace("/zentao", "");
    if (path === "/api.php/v2/story/view")
      return Response.json({ story, actions: [] });
    if (path.startsWith("/api.php/v1/stories/")) return Response.json(story);
    const rows: Record<string, unknown> = {
      "/api.php/v1/products": {
        products: [
          { id: 29, name: "产品甲", status: "normal", deleted: false },
        ],
      },
      "/api.php/v1/user": {
        profile: {
          id: 1,
          account: "dev",
          realname: "研发",
          role: "dev",
          dept: 0,
        },
      },
      "/api.php/v2/users": {
        users: [
          {
            id: 1,
            account: "dev",
            realname: "研发",
            role: "dev",
            dept: 0,
            deleted: false,
          },
        ],
      },
      "/api.php/v1/executions": { executions: [execution] },
      "/api.php/v1/products/29/plans": { plans: [plan] },
      "/api.php/v2/productplan/view": {
        plan,
        planStories: [story],
        modulePairs: [],
      },
      "/api.php/v1/products/29/stories": { stories: [story] },
      "/api.php/v1/products/29/bugs": { bugs },
      "/api.php/v1/executions/7/tasks": { tasks: [testTask] },
    };
    return Response.json(rows[path] ?? {}, {
      status: rows[path] ? 200 : 404,
    });
  });
  const service = new ManagementService({
    client,
    config: teamConfig,
    clock,
    baseUrl,
  });
  const output = await service.getPlanProgress({
    view: "release",
    product: "29",
    version: "V7.0.3",
  });
  expect(output.data).toMatchObject({
    openSeriousBugs: [{ id: 81 }],
    unlinkedSeriousBugs: [{ id: 83 }],
    unlinkedBugIds: [83, 84],
  });
});
