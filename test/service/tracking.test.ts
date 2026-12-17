import { afterEach, expect, it, vi } from "vitest";
import {
  getMyWorkInputSchema,
  getMyWorkOutputSchema,
} from "../../src/contracts/tools/get_my_work.ts";
import { getTeamWorkOutputSchema } from "../../src/contracts/tools/get_team_work.ts";
import { queryStoriesOutputSchema } from "../../src/contracts/tools/query_stories.ts";
import {
  getStoryProgressInputSchema,
  getStoryProgressOutputSchema,
  legacyStoryProgress,
} from "../../src/contracts/tools/get_story_progress.ts";
import { scanWorkflowRisksOutputSchema } from "../../src/contracts/tools/scan_workflow_risks.ts";
import { teamConfigSchema } from "../../src/core/config.ts";
import { createPartitionedReadPool } from "../../src/core/http-policy.ts";
import { createZentaoReadClient } from "../../src/api/client.ts";
import { openLocalStore } from "../../src/core/store/index.ts";
import { buildIntakeSpec } from "../../src/domain/templates.ts";
import { createPortalSnapshots } from "../../src/services/portal-snapshots.ts";
import { TrackingService } from "../../src/services/tracking.ts";
import { mockReadClient } from "../contract/read-fixture.ts";
import { assertNoSensitiveData } from "../helpers/assert-no-sensitive-data.ts";

const baseUrl = "https://zentao.fixture.test/zentao/";
const clock = () => Date.UTC(2026, 10, 24, 4);
const config = teamConfigSchema.parse({
  products: { 29: { name: "示例产品", state: "runtime", projects: [8] } },
  teams: { dev: { name: "研发", lead: "dev", members: ["other"] } },
  roles: { RM: ["dev"] },
  moduleDefaults: { 29: { designLead: "design", devLead: "dev" } },
});
const users = ["dev", "other", "qa", "design"].map((account, index) => ({
  id: index + 1,
  account,
  realname: `同事${index + 1}`,
  role: account,
  dept: 0,
  deleted: false,
}));
const execution = {
  id: 7,
  project: 8,
  name: "【研发】2026年11月迭代",
  type: "sprint",
  status: "doing",
  begin: "2026-11-01",
  end: "2026-11-30",
};
const plan = {
  id: 22,
  product: 29,
  parent: 0,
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
  openedBy: "design",
  assignedTo: "dev",
  executions: [execution],
  keywords: "版本:V7.0.3",
  feedbackBy: "同事3",
  openedDate: "2026-11-24 10:00:00",
  spec: "<h3>背景与问题</h3><p>内部背景示例</p><h3>本次实现范围</h3><p>增加查询入口</p><h3>设计文档</h3><p>章节：2.1</p>",
  verify: "<p>可以搜索</p>",
  password: "discard-this-field",
};
const task = {
  id: 11,
  name: "【研发】查询",
  type: "devel",
  execution: 7,
  story: 31,
  product: 29,
  parent: 0,
  isParent: false,
  mode: "",
  status: "doing",
  assignedTo: "dev",
  estStarted: "2026-11-17",
  deadline: "2026-11-19",
  assignedDate: "2026-11-24 10:00:00",
  estimate: 1,
  consumed: 0,
  left: 1,
  storyTitle: "查询能力",
};
const draft = { ...story, id: 32, status: "draft", executions: [] };
const closed = { ...story, id: 33, status: "closed", executions: [] };
const req = {
  ...story,
  id: 41,
  type: "requirement",
  executions: [],
  linkStories: "",
};
const store = openLocalStore({
  dbPath: ":memory:",
  baseUrl,
  account: "dev",
  clock,
});
afterEach(() => {
  store.seenCursor.set("my_work", 0);
});

function setup({
  account = "dev",
  teamConfig = config,
  extraUsers = [],
  tasks = [task],
  stories = [story, draft, closed],
  assignedStories = stories,
  reviewStories = [],
  myContributions = [],
  failedExecution = false,
  requirements = [req],
  localStore = store,
  useCache = false,
  fresh = false,
  detailStatus = {},
  nativeLinks = [],
  relationStatus = 200,
  relationProduct,
  taskDetails = {},
  currentExecution = execution,
  productPlans = [plan],
  queryClock = clock,
  contributeStatus = 200,
  myWorkStatus = 200,
  myWorkTaskTruncated = false,
  extraExecutions = [],
  limitedQueue = false,
  bugs = [
    {
      id: 81,
      product: 29,
      story: 31,
      severity: 2,
      status: "active",
      title: "示例问题",
    },
  ],
}: {
  account?: string;
  teamConfig?: typeof config;
  extraUsers?: typeof users;
  tasks?: (typeof task & { closedReason?: string })[];
  stories?: (typeof story & {
    branch?: number;
    plan?: string;
    deleted?: boolean;
    assignedDate?: string;
    unverifiedRelations?: boolean;
  })[];
  failedExecution?: boolean;
  assignedStories?: (typeof story & { branch?: number })[];
  reviewStories?: (typeof story)[];
  myContributions?: (typeof story)[];
  requirements?: (typeof req)[];
  localStore?: typeof store;
  useCache?: boolean;
  fresh?: boolean;
  detailStatus?: Record<number, number>;
  nativeLinks?: number[];
  relationStatus?: number;
  relationProduct?: number;
  taskDetails?: Record<number, unknown>;
  currentExecution?: typeof execution;
  productPlans?: (typeof plan)[];
  queryClock?: typeof clock;
  contributeStatus?: number;
  myWorkStatus?: number;
  myWorkTaskTruncated?: boolean;
  extraExecutions?: (typeof execution)[];
  limitedQueue?: boolean;
  bugs?: unknown[];
} = {}) {
  const allUsers = [...users, ...extraUsers];
  const { client, fetch } = mockReadClient((url) => {
    const path = url.pathname.replace("/zentao", "");
    const id = Number(path.split("/").at(-1));
    if (path === "/api.php/v2/story/view") {
      const row = stories.find(
        (item) => item.id === Number(url.searchParams.get("storyID")),
      );
      return Response.json(
        {
          story: { ...row, product: relationProduct ?? row?.product },
          actions: row && "actions" in row ? row.actions : [],
          relations: {
            story: nativeLinks.map((link) => ({
              id: link,
              title: "不应回显的关联标题",
            })),
          },
        },
        { status: relationStatus },
      );
    }
    if (path.startsWith("/api.php/v1/stories/"))
      return Response.json(stories.find((row) => row.id === id) ?? {}, {
        status:
          detailStatus[id] ??
          (stories.some((row) => row.id === id) ? 200 : 404),
      });
    if (path.startsWith("/api.php/v1/tasks/"))
      return Response.json(taskDetails[id] ?? {}, {
        status: taskDetails[id] ? 200 : 404,
      });
    if (path === "/api.php/v1/executions/9/tasks")
      return Response.json({}, { status: 403 });
    if (path === "/api.php/v2/my/contribute" && contributeStatus !== 200)
      return Response.json({}, { status: contributeStatus });
    // 禅道“我的任务 · 指派给我”：只返回本人的任务。
    if (
      path === "/api.php/v2/my/work" &&
      url.searchParams.get("mode") === "task"
    ) {
      const mine = tasks.filter(({ assignedTo }) => assignedTo === account);
      return myWorkStatus === 200
        ? Response.json({
            tasks: myWorkTaskTruncated ? [] : mine,
            pager: { recTotal: mine.length },
            todoCount: {},
          })
        : Response.json({}, { status: myWorkStatus });
    }
    // 禅道“我的需求 · 指派给我”：只返回本人的需求。
    if (
      path === "/api.php/v2/my/work" &&
      url.searchParams.get("mode") === "story" &&
      url.searchParams.get("browseType") === "assignedTo"
    ) {
      const mine = assignedStories.filter(
        ({ assignedTo }) => assignedTo === account,
      );
      return Response.json({
        stories: mine,
        pager: { recTotal: mine.length },
        todoCount: {},
      });
    }
    const rows: Record<string, unknown> = {
      "/api.php/v1/user": {
        profile: allUsers.find((person) => person.account === account),
      },
      "/api.php/v2/users": { users: allUsers },
      "/api.php/v1/products": {
        products: [
          { id: 29, name: "示例产品", status: "normal", deleted: false },
        ],
      },
      "/api.php/v1/products/29/stories": { stories },
      "/api.php/v1/products/29": {
        id: 29,
        moduleOptionMenu: [{ id: 2, name: "/查询" }],
      },
      "/api.php/v1/products/29/bugs": { bugs },
      "/api.php/v1/products/29/plans": { plans: productPlans },
      "/api.php/v2/product/browse": { stories: requirements },
      "/api.php/v2/requirement/view": {
        story: requirements.find(
          (row) => row.id === Number(url.searchParams.get("storyID")),
        ),
      },
      "/api.php/v2/my/work": {
        stories: reviewStories,
        pager: { recTotal: reviewStories.length },
        todoCount: {},
      },
      "/api.php/v2/my/contribute": {
        stories: myContributions,
        pager: { recTotal: myContributions.length },
        todoCount: {},
      },
      "/api.php/v1/executions": {
        executions: failedExecution
          ? [
              currentExecution,
              ...extraExecutions,
              { ...currentExecution, id: 9 },
            ]
          : [currentExecution, ...extraExecutions],
      },
      ...Object.fromEntries(
        [currentExecution, ...extraExecutions].map(({ id }) => [
          `/api.php/v1/executions/${id}/tasks`,
          { tasks: tasks.filter(({ execution }) => execution === id) },
        ]),
      ),
    };
    return Response.json(rows[path] ?? {}, { status: rows[path] ? 200 : 404 });
  });
  return {
    service: new TrackingService({
      client: limitedQueue
        ? createZentaoReadClient({
            account,
            baseUrl,
            clock,
            token: "offline-contract-token",
            logSink: () => undefined,
            instanceHash: "isolated",
            readPool: createPartitionedReadPool({
              perInstanceLimit: 4,
              perUserLimit: 2,
              authReserve: 1,
              maxQueueSize: 16,
            }),
          })
        : client,
      fresh,
      clock: queryClock,
      config: teamConfig,
      baseUrl,
      store: {
        seenCursor: localStore.seenCursor,
        sourceLinks: localStore.sourceLinks,
        intake: localStore.intake,
        storyRoles: localStore.storyRoles,
        cache: useCache ? localStore.cache : undefined,
        storyIndex: localStore.storyIndex,
        storyEvidence: () => localStore.storyEvidence(),
      },
    }),
    fetch,
  };
}

it("CR-020 设计人员无本人任务时只并行补查相关执行，保留隐藏执行缺口", async () => {
  const extraExecutions = [8, 9, 10].map((id) => ({ ...execution, id }));
  const stories = [execution, ...extraExecutions].map((item, i) => ({
    ...story,
    id: 31 + i,
    executions: [item],
    ...(item.id === 10 && { openedBy: "other" }),
  }));
  const { service, fetch } = setup({
    fresh: true,
    account: "design",
    extraExecutions,
    stories,
    tasks: [],
    bugs: [],
    myContributions: stories.slice(0, 3),
  });
  const respond = fetch.getMockImplementation()!;
  const started: number[] = [];
  let beforeFirstFinished = 0;
  fetch.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (/\/executions\/\d+\/tasks$/u.test(path)) {
      started.push(Number(path.split("/").at(-2)));
      if (started.length === 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        beforeFirstFinished = started.length;
      }
    }
    return respond(input, init);
  });
  const full = await service.getMyWork(
    { groups: ["raised", "action"], markSeen: false },
    "2026-11",
  );
  expect(full.completeness).toBe("partial");
  expect(full.gaps).toContainEqual(
    expect.objectContaining({ source: "tasks:9" }),
  );
  expect(full.data.raised.map((row) => row.id).sort()).toEqual([31, 32, 33]);
  expect(started.sort((a, b) => a - b)).toEqual([7, 8, 9]);
  expect(beforeFirstFinished).toBe(3);
});

it.each([false, true])(
  "CR-020 大清单不挤满集中读取队列，保留末项和真实权限缺口（拒绝=%s）",
  async (denied) => {
    const extraExecutions = Array.from({ length: 35 }, (_, i) => ({
      ...execution,
      id: 500 + i,
    }));
    const stories = Array.from({ length: 58 }, (_, i) => ({
      ...story,
      id: i + 31,
      openedBy: "dev",
      executions: [
        i === 0 ? execution : extraExecutions[i % extraExecutions.length]!,
      ],
    }));
    const { service, fetch } = setup({
      fresh: true,
      limitedQueue: true,
      extraExecutions,
      stories,
      detailStatus: denied ? { 59: 403 } : {},
    });
    const full = await service.getMyWork(
      { homeView: "full", markSeen: false },
      "2026-11",
    );
    const calls = paths(fetch);
    expect(
      calls.filter((p) => /\/executions\/\d+\/tasks$/u.test(p)),
    ).toHaveLength(36);
    expect(calls.filter((p) => /\/stories\/\d+$/u.test(p))).toHaveLength(58);
    expect(full.completeness).toBe(denied ? "partial" : "complete");
    expect(full.data.raised.map(({ id }) => id).sort((a, b) => a - b)).toEqual(
      stories.map(({ id }) => id).filter((id) => !denied || id !== 59),
    );
    expect(full.data.action.overdue.map(({ id }) => id)).toEqual([11]);
    expect(full.gaps.length > 0).toBe(denied);
  },
);

function paths(fetch: ReturnType<typeof setup>["fetch"]) {
  return fetch.mock.calls.map(([input]) =>
    new URL(String(input)).pathname.replace("/zentao", ""),
  );
}

it("AC-20/21/22/25 按到期和就绪状态分组并推进已读游标", async () => {
  const { service } = setup({
    tasks: [
      task,
      { ...task, id: 12, deadline: "" },
      { ...task, id: 13, deadline: "2026-11-24" },
      { ...task, id: 14, deadline: "2026-11-25" },
    ],
  });
  const result = getMyWorkOutputSchema.parse(await service.getMyWork({}));
  expect(result.scope.asOf).toBe("2026-11-24T04:00:00.000Z");
  expect(result.completeness).toBe("complete");
  expect(result.data.action.overdue.map(({ id }) => id)).toEqual([11]);
  expect(result.data.action.unscheduled.map(({ id }) => id)).toEqual([12]);
  expect(result.data.action.dueToday.map(({ id }) => id)).toEqual([13]);
  expect(result.data.action.dueSoon.map(({ id }) => id)).toEqual([14]);
  expect(result.data.new.map(({ id }) => id)).toContain(11);
  expect(result.data.waiting_ready).toEqual([
    expect.objectContaining({
      id: 32,
      waitingFor: expect.objectContaining({ account: "design" }),
      riskCodes: ["R04"],
    }),
  ]);
  expect(result.data.action.toReceive).toEqual([]);
  expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(clock());
  expect((await service.getMyWork({})).data.new).toEqual([]);
  expect(getMyWorkInputSchema.safeParse({ extra: true }).success).toBe(false);
  assertNoSensitiveData(result, ["discard-this-field"]);
});

it("CR-007 工作台与需求查询使用同一选中月份，历史列表排除月外同类记录", async () => {
  const { service } = setup();
  const groups = ["action", "new"];
  const november = await service.getMyWork(
    { groups, markSeen: false },
    "2026-11",
  );
  const october = await service.getMyWork(
    { groups, markSeen: false },
    "2026-10",
  );
  expect(november.data.action.overdue).toMatchObject([{ id: 11 }]);
  expect(october.data.action.overdue).toEqual([]);
  expect(october.scope.filters).toMatchObject({ month: "2026-10" });
  expect(
    (await service.queryStories({ type: "requirement" }, "2026-11")).data.items,
  ).toMatchObject([{ id: 41 }]);
  expect(
    (await service.queryStories({ type: "requirement" }, "2026-10")).data.items,
  ).toEqual([]);
});

it("AC-23/24/26 团队只统计叶子和串行当前顺位，并报告执行读取失败", async () => {
  const { service } = setup({
    failedExecution: true,
    tasks: [
      { ...task, id: 10, isParent: true },
      { ...task, parent: 10, status: "done" },
      { ...task, id: 12, mode: "linear", assignedTo: "other" },
    ],
  });
  const result = getTeamWorkOutputSchema.parse(await service.getTeamWork({}));
  expect(result.completeness).toBe("partial");
  expect(result.gaps).toContainEqual(
    expect.objectContaining({ source: "tasks:9" }),
  );
  expect(result.data.totals).toEqual({ overdue: 1, dueSoon: 0, open: 1 });
  expect(result.data.parentRisks?.map(({ task }) => task.id)).toEqual([10]);
  expect(result.data.groups.map(({ key }) => key)).toEqual(["other"]);
  assertNoSensitiveData(result, ["discard-this-field"]);
});

it.each([
  ["draft", "准备中", "待当前处理人评估"],
  ["reviewing", "待审核", "核对范围与验收条件"],
])(
  "进度卡区分 %s 与实际阶段，不虚构下一步研发",
  async (status, label, next) => {
    const { service } = setup({
      stories: [{ ...story, status, executions: [] }],
      tasks: [],
    });
    const { data } = await service.getStoryProgress({
      storyId: 31,
      format: "card",
    });
    expect(data).toMatchObject({
      progress: { value: "未就绪" },
      card: expect.stringContaining("当前：" + label),
    });
    expect(data).toMatchObject({
      card: expect.stringContaining("下一步：" + next),
    });
  },
);

it("CR-023 未安排的阶段不在转发卡中冒充已确认的下一步", async () => {
  const { service } = setup({ tasks: [] });
  const result = await service.getStoryProgress({
    storyId: 31,
    format: "card",
  });
  expect(result.data).toMatchObject({
    card: expect.stringContaining("下一步：待确认"),
  });
});

it("AC-27/29 进度卡片与研发视图只展示各自所需内容，并用产品级问题判进展", async () => {
  const { service } = setup({
    tasks: [
      { ...task, status: "done" },
      { ...task, id: 12, name: "测试查询", status: "done" },
      {
        ...task,
        id: 13,
        name: "【验收】查询",
        status: "wait",
        deadline: "2026-11-26",
      },
    ],
  });
  const full = getStoryProgressOutputSchema.parse(
    await service.getStoryProgress({ storyId: 31, format: "card" }),
  );
  expect(full.data).toMatchObject({
    progress: { value: "测试中", level: "inferred" },
    related: { bugs: [{ id: 81 }] },
  });
  if (!("card" in full.data)) throw new Error("未返回进度卡片");
  expect(full.data.card).toEqual(expect.stringContaining("推测"));
  expect(full.data.card).toContain("预计 2026-11-26");
  expect(full.data.card).toContain(`数据时间：${full.scope.asOf}`);
  expect(full.data.card).toEqual(
    expect.stringContaining(
      "https://zentao.fixture.test/zentao/story-view-31.html",
    ),
  );
  expect(full.data.card).not.toMatch(/内部背景示例|禅道|Bug/u);
  const dev = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(dev.data).toEqual({
    scope: "增加查询入口",
    designRef: "章节：2.1",
    verify: "可以搜索",
    tasks: expect.any(Array),
    untrusted: true,
  });
  expect(
    getStoryProgressInputSchema.safeParse({
      storyId: 31,
      intakeId: "duplicate",
    }).success,
  ).toBe(false);
  assertNoSensitiveData([full, dev], ["discard-this-field", "内部背景示例"]);
});

it("AC-28 设计、评审完成但传递未完成时显示待传递", async () => {
  const { service } = setup({
    stories: [{ ...story, category: "design" }],
    tasks: [
      { ...task, name: "【设计】查询", status: "done" },
      { ...task, id: 12, name: "【评审】查询", status: "done" },
      { ...task, id: 13, name: "【传递】查询", status: "wait" },
    ],
  });
  expect((await service.getStoryProgress({ storyId: 31 })).data).toMatchObject({
    progress: { value: "待传递" },
  });
});

const handedDesign = {
  stories: [
    { ...story, category: "design" },
    { ...story, id: 92 },
    { ...story, id: 93, category: "design" },
  ],
  tasks: ["设计", "评审", "传递"].map((stage, index) => ({
    ...task,
    id: index + 11,
    name: "【" + stage + "】查询",
    status: "done",
  })),
};

it.each([true, false])(
  "CR-020 AC-28 换设备仍可跟进原生关联的研发需求，排除重复、自身和设计类，fresh=%s",
  async (fresh) => {
    const { service } = setup({
      ...handedDesign,
      fresh,
      nativeLinks: [31, 92, 93, 92],
    });
    const result = getStoryProgressOutputSchema.parse(
      await service.getStoryProgress({ storyId: 31 }),
    );
    expect(result).toMatchObject({
      completeness: "complete",
      data: { progress: { value: "已移交" }, related: { features: [92] } },
    });
    expect(JSON.stringify(result)).not.toContain("不应回显的关联标题");
  },
);

it.each([true, false])(
  "CR-020 AC-28 无权读取的下游编号既不披露，也不能作为移交依据，fresh=%s",
  async (fresh) => {
    const { service } = setup({
      ...handedDesign,
      fresh,
      nativeLinks: [95175, 95176],
      detailStatus: { 95175: 403 },
      stories: [...handedDesign.stories, { ...story, id: 95176, product: 98 }],
    });
    const result = await service.getStoryProgress({ storyId: 31 });
    expect(result).toMatchObject({
      completeness: "partial",
      data: { progress: { value: "无法判断" }, related: { features: [] } },
    });
    expect(JSON.stringify(result)).not.toMatch(/9517[56]|不应回显的关联标题/u);
  },
);

it.each([{ relationStatus: 403 }, { relationProduct: 44 }])(
  "CR-020 AC-28 原生关联未能核实时不误报待移交或 R07，%j",
  async (fault) => {
    const { service } = setup({ ...handedDesign, ...fault, nativeLinks: [92] });
    const result = await service.getStoryProgress({ storyId: 31 });
    expect(result).toMatchObject({
      completeness: "partial",
      data: { progress: { value: "无法判断" }, related: { features: [] } },
    });
    expect(JSON.stringify(result)).not.toContain("R07");
  },
);

it.each([true, false])(
  "CR-026 反馈者详情及卡片不能用职责外的关联编号证明移交，fresh=%s",
  async (fresh) => {
    const { service, fetch } = setup({
      ...handedDesign,
      fresh,
      account: "design",
      stories: [
        { ...story, category: "design", status: "closed" },
        {
          ...story,
          id: 95175,
          openedBy: "other",
          feedbackBy: "other",
          unverifiedRelations: true,
        },
        { ...story, id: 92 },
      ],
      nativeLinks: [95175, 92],
    });
    const result = await service.getStoryProgress(
      { storyId: 31, format: "card" },
      { raisedByMe: true },
    );
    expect(JSON.stringify(result)).not.toContain("95175");
    expect(
      paths(fetch).filter((path) => path.endsWith("/stories/92")),
    ).toHaveLength(1);
    expect(result).toMatchObject({
      completeness: "partial",
      data: {
        related: { features: [92] },
        progress: { value: "无法判断" },
        lifecycle: expect.arrayContaining([
          expect.objectContaining({ step: "handoff", state: "unverified" }),
          expect.objectContaining({ step: "close", state: "unverified" }),
        ]),
      },
    });
  },
);

it.each([
  [true, 0, "设计中"],
  [true, 1, "待评审"],
  [true, 2, "待传递"],
  [true, 3, "无法判断"],
  [false, 3, "已移交"],
] as const)(
  "CR-026 反馈者的清单、统计和我的工作共用关联可见范围，raisedByMe=%s 完成阶段=%i 进展=%s",
  async (raisedByMe, finished, value) => {
    const design = { ...story, category: "design" };
    const { service } = setup({
      tasks: handedDesign.tasks.map((item, i) => ({
        ...item,
        status: i < finished ? "done" : "wait",
      })),
      account: "design",
      fresh: true,
      stories: [
        design,
        {
          ...story,
          id: 95178,
          openedBy: "other",
          feedbackBy: "other",
          unverifiedRelations: finished === 3,
        },
      ],
      myContributions: [design],
      nativeLinks: [95178],
    });
    const list = await service.queryStories(
      { role: "raised", who: "design", product: "29", category: "design" },
      undefined,
      { raisedByMe },
    );
    const work = await service.getMyWork(
      { groups: ["raised"], markSeen: false },
      undefined,
      { raisedByMe },
    );
    const detail = await service.getStoryProgress(
      { storyId: 31, format: "card" },
      { raisedByMe },
    );
    expect(detail.data).toMatchObject({ progress: { value } });
    expect(list.data.countsByProgress).toEqual({ [value]: 1 });
    for (const items of [list.data.items, work.data.raised])
      expect(items).toMatchObject([{ id: 31, progress: { value } }]);
    if (raisedByMe) {
      for (const result of [list, work, detail]) {
        expect(result.completeness).toBe("partial");
        expect(result.gaps).toContainEqual(
          expect.objectContaining({ source: "related" }),
        );
        expect(JSON.stringify(result)).not.toContain("95178");
      }
    }
  },
);

it.each(["design", "feature"])(
  "CR-026 反馈者的关联用户需求不可读时保留缺口且不暴露其编号 %s",
  async (category) => {
    const localStore = openLocalStore({
      dbPath: ":memory:",
      baseUrl,
      account: "design",
      clock,
    });
    try {
      localStore.sourceLinks.upsert({
        origin: "local",
        verifiedAt: null,
        fromType: "requirement",
        fromId: "95177",
        toType: "story",
        toId: "31",
        relation: "links",
      });
      const { service } = setup({
        ...handedDesign,
        localStore,
        stories: [{ ...story, category }],
        myContributions: [{ ...story, category }],
        account: "design",
        fresh: false,
      });
      const visibility = { raisedByMe: true };
      for (const result of [
        await service.getStoryProgress({ storyId: 31 }, visibility),
        await service.queryStories(
          { product: "29", role: "raised", who: "design" },
          undefined,
          visibility,
        ),
        await service.getMyWork(
          { groups: ["raised"], markSeen: false },
          undefined,
          visibility,
        ),
      ]) {
        expect(result.completeness).toBe("partial");
        expect(result.gaps).toContainEqual(
          expect.objectContaining({ source: "requirement" }),
        );
        expect(JSON.stringify(result)).not.toContain("95177");
      }
    } finally {
      localStore.close();
    }
  },
);

it.each(["marker", "missing", "complete"])(
  "CR-026 部分关联已核实仍须检查整组移交与关闭证据 %s",
  async (mode) => {
    const { service } = setup({
      ...handedDesign,
      fresh: true,
      stories: [
        {
          ...story,
          category: "design",
          status: "closed",
          unverifiedRelations: mode === "marker",
        },
        { ...story, id: 92 },
      ],
      nativeLinks: mode === "missing" ? [92, 93] : [92],
      detailStatus: { 93: 403 },
    });
    const result = await service.getStoryProgress({ storyId: 31 });
    const state = mode === "complete" ? "done" : "unverified";
    expect(result).toMatchObject({
      completeness: mode === "complete" ? "complete" : "partial",
      data: {
        related: { features: [92] },
        progress: { value: mode === "complete" ? "已移交" : "无法判断" },
        lifecycle: expect.arrayContaining([
          expect.objectContaining({ step: "handoff", state }),
          expect.objectContaining({ step: "close", state }),
        ]),
      },
    });
  },
);

it("CR-018 移交和适用阶段拆齐不代表已开始", async () => {
  const tasks = ["研发", "测试", "验收"].map((name, i) => ({
    ...task,
    id: i + 11,
    name: "【" + name + "】查询",
    status: "wait",
  }));
  const result = await setup({
    account: "design",
    stories: [{ ...story, assignedDate: "2026-11-24 10:00:00" }],
    tasks,
  }).service.getMyWork({ groups: ["maintained"] });
  const basis = result.inferences.find(
    (row) => row.field === "story:31:followUp",
  )?.basis;
  expect(basis).toContain("已移交");
  expect(basis).toContain("已接收");
  expect(basis).toContain("研发待开始");
  expect(basis).not.toContain("进行中");
  expect(result.data.maintained[0]).toMatchObject({
    nextStage: "dev",
    nextDeadline: task.deadline,
    nextTimeState: "overdue",
  });
});

it("CR-018 阶段不明不判未建测试或已接收", async () => {
  const result = await setup({
    account: "design",
    stories: [story],
    tasks: [{ ...task, type: "misc", name: "查询" }],
    currentExecution: { ...execution, name: "迭代" },
  }).service.getMyWork({ groups: ["maintained"] });
  const basis = result.inferences.find(
    (row) => row.field === "story:31:followUp",
  )?.basis;
  expect(basis).toContain("核对需求详情");
  expect(basis).not.toMatch(/已接收|未建测试/u);
});

it("CR-018 仅作为待接收候选，未进入可见结果时不输出跟进信息", async () => {
  const result = await setup().service.getMyWork({ groups: ["action"] });
  expect(result.data.action.toReceive).toEqual([]);
  expect(result.inferences.some((row) => row.field.endsWith(":followUp"))).toBe(
    false,
  );
});

it("CR-018 快路径待接收使用原生产品名，不扫描产品需求", async () => {
  const { service, fetch } = setup({
    tasks: [],
    stories: [story],
    teamConfig: { ...config, products: {} },
  });
  const result = await service.getMyWork({ groups: ["action"] });
  expect(result.data.action.toReceive[0]?.product.name).toBe("示例产品");
  expect(paths(fetch)).not.toContain("/api.php/v1/products/29/stories");
});

it.each([
  ["missing", "待测试", "未建测试任务"],
  ["wait", "测试中", "测试任务已建，待开测"],
  ["doing", "测试中", "测试进行中"],
  ["pause", "测试中", "测试已暂停"],
  ["done", "测试中", "测试任务已完成"],
])(
  "CR-018 跟进按测试叶子区分 %s，保留原进展",
  async (status, progress, label) => {
    const tasks = [
      { ...task, status: "done" },
      ...(status === "missing"
        ? []
        : [{ ...task, id: 12, name: "【测试】查询", status }]),
    ];
    const result = getMyWorkOutputSchema.parse(
      await setup({
        account: "design",
        tasks,
        stories: [story],
      }).service.getMyWork({ groups: ["maintained"] }),
    );
    expect(result.data.maintained[0]?.progress.value).toBe(progress);
    expect(result.inferences).toContainEqual(
      expect.objectContaining({
        field: "story:31:followUp",
        basis: expect.stringContaining(label),
      }),
    );
  },
);

it("AC-30/31 有上游完成证据后才展示可开始的测试、验收及交付", async () => {
  const tasks = [
    { ...task, status: "done" },
    { ...task, id: 12, name: "【测试】查询", status: "wait", assignedTo: "qa" },
    {
      ...task,
      id: 13,
      name: "【验收】查询",
      status: "wait",
      assignedTo: "design",
    },
    {
      ...task,
      id: 14,
      name: "【交付】查询",
      status: "wait",
      assignedTo: "design",
    },
  ];
  expect(
    (
      await setup({ account: "qa", tasks }).service.getMyWork({
        groups: ["can_start"],
      })
    ).data.can_start.tests.map(({ id }) => id),
  ).toEqual([12]);
  const upcoming = tasks.map((row) =>
    row.id === 11 ? { ...row, status: "doing", deadline: "2026-11-25" } : row,
  );
  const next = await setup({
    account: "qa",
    tasks: upcoming,
  }).service.getMyWork({ groups: ["can_start"] });
  expect(next.data.can_start.upcomingTests.map(({ id }) => id)).toEqual([12]);
  expect(next.data.can_start.tests).toEqual([]);
  const done = tasks.map((row) =>
    row.id === 12 ? { ...row, status: "done" } : row,
  );
  const blocked = await setup({
    account: "design",
    tasks: done,
  }).service.getMyWork({ groups: ["can_start"] });
  expect(blocked.data.can_start.acceptDeliver).toEqual([]);
  expect(
    (
      await setup({
        account: "design",
        tasks: done,
        bugs: [],
      }).service.getMyWork({ groups: ["can_start"] })
    ).data.can_start.acceptDeliver.map(({ id }) => id),
  ).toEqual([13, 14]);
});

it("AC-32/33/34 查询按本地来源、状态、月份和版本过滤，条目去重后统计", async () => {
  const { service, fetch } = setup({
    stories: [story, story, draft, closed],
    requirements: [req, { ...req, id: 42, linkStories: "31" }],
  });
  expect(
    (
      await service.queryStories({ type: "requirement", unlinked: true })
    ).data.items.map(({ id }) => id),
  ).toEqual([41]);
  expect(
    fetch.mock.calls.filter(([input]) =>
      String(input).includes("/requirement/view"),
    ),
  ).toHaveLength(1);
  const closedResult = queryStoriesOutputSchema.parse(
    await service.queryStories({ status: ["closed"] }),
  );
  expect(closedResult.data.items.map(({ id }) => id)).toEqual([33]);
  const filtered = await service.queryStories({
    status: ["all"],
    feedbackBy: "qa",
    month: "本月",
    version: "V7.0.3",
    limit: 1,
  });
  expect(filtered.data.items.map(({ id }) => id)).toEqual([31]);
  expect(filtered.truncated).toBe(true);
  expect(
    Object.values(filtered.data.countsByProgress).reduce((a, b) => a + b, 0),
  ).toBe(3);
});

it("AC-32/33 使用 WP-17 的来源键查询反馈者、双向配对和派生关系", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock,
  });
  try {
    const origin = { origin: "local", verifiedAt: null } satisfies Pick<
      Parameters<typeof store.sourceLinks.upsert>[0],
      "origin" | "verifiedAt"
    >;
    localStore.intake.insert({
      intakeId: "intake-1",
      rawText: "原始诉求隐私内容",
      feedbackByText: "同事2",
      feedbackByAccount: "other",
      channel: null,
      createdBy: "design",
      createdAt: Date.UTC(2026, 10, 18, 4),
      backfilled: false,
      actualStartedAt: null,
    });
    localStore.sourceLinks.upsert({
      ...origin,
      fromType: "intake",
      fromId: "intake-1",
      toType: "story",
      toId: "31",
      relation: "source",
    });
    localStore.sourceLinks.upsert({
      ...origin,
      fromType: "requirement",
      fromId: "41",
      toType: "story",
      toId: "31",
      relation: "links",
    });
    localStore.sourceLinks.upsert({
      ...origin,
      fromType: "story",
      fromId: "31",
      toType: "story",
      toId: "32",
      relation: "pairs",
    });
    localStore.sourceLinks.upsert({
      ...origin,
      fromType: "story",
      fromId: "33",
      toType: "story",
      toId: "31",
      relation: "pairs",
    });
    localStore.sourceLinks.upsert({
      ...origin,
      fromType: "story",
      fromId: "31",
      toType: "story",
      toId: "34",
      relation: "derives",
    });
    const { service } = setup({ localStore });
    const input = {
      feedbackBy: "other",
      openedFrom: "2026-11-16",
      openedTo: "2026-11-22",
    };
    const query = await service.queryStories(input);
    expect(query.data.items.map(({ id }) => id)).toEqual([31]);
    expect(
      (await service.queryStories({ ...input, openedTo: "2026-11-17" })).data
        .items,
    ).toEqual([]);
    expect(
      (await service.queryStories({ type: "requirement", unlinked: true })).data
        .items,
    ).toEqual([]);
    const byIntake = await service.getStoryProgress({ intakeId: "intake-1" });
    const byRequirement = await service.getStoryProgress({ requirementId: 41 });
    expect(byIntake.completeness).toBe("complete");
    expect(byIntake.data).toEqual(byRequirement.data);
    expect(byIntake.data).toMatchObject({
      story: { id: 31, feedbackBy: "同事2" },
      related: { requirement: 41, pairs: [33, 32], derivesFrom: 34 },
    });
    assertNoSensitiveData(
      [query, byIntake, byRequirement],
      ["原始诉求隐私内容"],
    );
    localStore.sourceLinks.upsert({
      ...origin,
      fromType: "intake",
      fromId: "intake-1",
      toType: "story",
      toId: "32",
      relation: "source",
    });
    expect(
      (await service.getStoryProgress({ intakeId: "intake-1" })).data,
    ).toMatchObject({
      candidates: [{ id: 31 }, { id: 32 }],
    });
  } finally {
    localStore.close();
  }
});

it("CR-025 可见范围或关联不完整时保留任务和缺口，不误报分页中断", async () => {
  const { service, fetch } = setup({ fresh: true, myWorkStatus: 403 });
  const previous = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (input, init) => {
    if (new URL(String(input)).pathname.endsWith("/executions/7/tasks"))
      return Response.json({ tasks: [task], total: 1, scopeIncomplete: true });
    return previous(input, init);
  });
  const result = await service.getMyWork({ groups: ["new"], markSeen: false });
  expect(result.data.new.map((r) => r.id)).toContain(11);
  expect(result.gaps).toContainEqual({
    source: "tasks:7",
    reason: "部分任务的归属或父子关系无法核实。",
  });
});

it("AC-21/26 部分读取时保留新增游标，执行恢复后仍能看见新增任务", async () => {
  // my.work 无权限时回退到逐执行扫描；扫描不完整同样保留游标。
  const partial = await setup({
    failedExecution: true,
    myWorkStatus: 403,
  }).service.getMyWork({
    groups: ["new"],
  });
  expect(partial.completeness).toBe("partial");
  expect(partial.gaps).toContainEqual(
    expect.objectContaining({ source: "tasks:9" }),
  );
  expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(0);
  const complete = await setup().service.getMyWork({
    groups: ["new"],
    markSeen: false,
  });
  expect(complete.data.new.map(({ id }) => id)).toEqual([11]);
  expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(0);
});

it("B2 需求进展的规则命中遵守风险扫描的完整契约", async () => {
  const result = await setup().service.getStoryProgress({ storyId: 32 });
  if (!("risks" in result.data)) throw new Error("未返回需求风险");
  const hits = scanWorkflowRisksOutputSchema.shape.data.shape.hits.parse(
    result.data.risks,
  );
  expect(hits).toEqual([
    expect.objectContaining({
      rule: "R04",
      level: "recorded",
      severity: "medium",
      object: {
        id: 32,
        type: "story",
        title: "查询能力",
        untrusted: true,
        url: `${baseUrl}story-view-32.html`,
      },
      owner: { account: "dev", realname: "同事1" },
      reason: expect.stringContaining("需求尚未就绪"),
    }),
  ]);
});

it("B3 CR-025 核实所有未关闭需求的正文标签，兼容模式缓存失效后重新取数", async () => {
  const unrelated = Array.from({ length: 20 }, (_, index) => ({
    ...story,
    id: index + 100,
    openedBy: "other",
    assignedTo: "other",
    feedbackBy: "",
  }));
  const { service, fetch } = setup({
    useCache: true,
    stories: [
      story,
      draft,
      { ...closed, openedBy: "other", feedbackBy: "" },
      ...unrelated,
    ],
  });
  try {
    await service.getMyWork({});
    expect(
      paths(fetch).filter((path) => path.startsWith("/api.php/v1/stories/")),
    ).toEqual([
      "/api.php/v1/stories/31",
      "/api.php/v1/stories/32",
      ...unrelated.map(({ id }) => `/api.php/v1/stories/${id}`),
    ]);
    expect(store.cache.get("stories:29")).toBeDefined();
    expect(store.cache.get("story:31")).toBeDefined();
    fetch.mockClear();
    const cached = await service.getMyWork({});
    expect(cached.completeness).toBe("complete");
    expect(paths(fetch)).not.toContain("/api.php/v1/products/29/stories");
    expect(
      paths(fetch).some((path) => path.startsWith("/api.php/v1/stories/")),
    ).toBe(false);
    store.cache.delete("story:31");
    store.cache.delete("stories:29");
    fetch.mockClear();
    await service.getMyWork({});
    expect(paths(fetch)).toContain("/api.php/v1/stories/31");
    expect(paths(fetch)).toContain("/api.php/v1/products/29/stories");
  } finally {
    for (const key of [
      "stories:29",
      "story:31",
      "story:32",
      ...unrelated.map(({ id }) => `story:${id}`),
    ])
      store.cache.delete(key);
  }
});

it.each([200, 403])(
  "CR-022 排期只补本人任务的关联需求，指派入口状态 %i",
  async (myWorkStatus) => {
    const { service, fetch } = setup({ fresh: true, myWorkStatus });
    const result = await service.getMyWork(
      { homeView: "agenda", markSeen: false },
      "2026-11",
    );
    expect(result.data.action.overdue.map((t) => t.id)).toEqual([11]);
    expect(paths(fetch).some((p) => p.endsWith("/stories"))).toBe(false);
    expect(result.data.raised).toEqual([]);
  },
);
it.each([200, 403])(
  "AC-60c 本人任务先交付，完整工作重新核对，任务清单状态 %i",
  async (myWorkStatus) => {
    const { service, fetch } = setup({ fresh: true, myWorkStatus });
    const before = store.seenCursor.get("my_work")?.lastSeenAt;
    const first = await service.getMyWork(
      { homeView: "tasks", markSeen: false },
      "2026-11",
    );
    expect(first.scope.filters.homeView).toBe("tasks");
    expect(first.data.action.overdue.map(({ id }) => id)).toEqual([11]);
    expect(first.data.action.toReceive).toEqual([]);
    expect(first.hints?.join("")).toContain("仅");
    expect(paths(fetch).some((p) => p.includes("/stories"))).toBe(false);
    expect(
      fetch.mock.calls.some(
        ([url]) => new URL(String(url)).searchParams.get("mode") === "story",
      ),
    ).toBe(false);
    fetch.mockClear();
    const full = await service.getMyWork(
      { homeView: "full", markSeen: false },
      "2026-11",
    );
    expect(full.scope.filters.homeView).toBe("full");
    const details = paths(fetch).filter((p) =>
      p.startsWith("/api.php/v1/stories/"),
    );
    expect(details).toContain("/api.php/v1/stories/31");
    expect(new Set(details).size).toBe(details.length);
    expect(paths(fetch)).toContain("/api.php/v1/user");
    const reference = await setup({
      fresh: true,
      myWorkStatus,
    }).service.getMyWork({ markSeen: false }, "2026-11");
    expect(full.data).toEqual(reference.data);
    expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(before);
  },
);

it("AC-60c 本人任务为空时，首屏先核对评审与接收，完整页再查全部需求", async () => {
  const review = { ...story, id: 42, status: "reviewing", assignedTo: "other" };
  const { service, fetch } = setup({
    fresh: true,
    tasks: [],
    stories: [story, review],
    reviewStories: [review],
  });
  const first = await service.getMyWork(
    { homeView: "priorities", markSeen: false },
    "2026-11",
  );
  expect(first.scope.filters.homeView).toBe("priorities");
  expect(first.data.action.toReview.map(({ id }) => id)).toEqual([42]);
  expect(first.data.action.toReceive.map(({ id }) => id)).toEqual([31]);
  expect(paths(fetch)).not.toContain("/api.php/v1/products/29/stories");
  expect(paths(fetch)).not.toContain("/api.php/v2/my/contribute");
  expect(first.hints?.join("")).toContain("完整");
  expect(first.completeness).toBe("complete");
  const full = await service.getMyWork(
    { homeView: "full", markSeen: false },
    "2026-11",
  );
  expect(full.data.action).toEqual(first.data.action);
  expect(paths(fetch)).toContain("/api.php/v1/products/29/stories");
  expect(store.seenCursor.get("my_work")?.lastSeenAt ?? 0).toBe(0);
});

it("AC-60c 有可见任务时首屏不等待需求，仍可单独只查任务", async () => {
  const { service, fetch } = setup({ fresh: true });
  const first = await service.getMyWork({
    homeView: "priorities",
    markSeen: false,
  });
  const tasks = await service.getMyWork({ homeView: "tasks", markSeen: false });
  expect(first.data).toEqual(tasks.data);
  expect(first.data.action.overdue).toHaveLength(1);
  expect(paths(fetch).some((p) => p.includes("/stories"))).toBe(false);
});

it("AC-60c 首批评审按一屏核对，冲突、无权和超出首批均显式告知，完整页不截断", async () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({
    ...story,
    id: 100 + i,
    title: "待审样例" + i,
    status: "reviewing",
    assignedTo: i === 0 ? "dev" : "other",
  }));
  const { service, fetch } = setup({
    fresh: true,
    tasks: [],
    stories: rows,
    assignedStories: [{ ...rows[0]!, product: 30 }],
    reviewStories: rows,
    detailStatus: { 101: 403 },
  });
  const first = await service.getMyWork({
    homeView: "priorities",
    markSeen: false,
  });
  expect(first.completeness).toBe("partial");
  expect(first.gaps.some(({ reason }) => reason.includes("首批"))).toBe(true);
  expect(first.gaps.some(({ reason }) => reason.includes("归属"))).toBe(true);
  expect(JSON.stringify(first.data)).not.toMatch(/待审样例[01]/u);
  expect(paths(fetch)).not.toContain("/api.php/v1/stories/100");
  expect(
    paths(fetch).filter((p) => p.startsWith("/api.php/v1/stories/")).length,
  ).toBeLessThanOrEqual(6);
  expect(first.data.action.toReview.length).toBeGreaterThan(0);
  expect(first.data.action.toReview.some(({ id }) => id === 107)).toBe(false);
  const full = await service.getMyWork({ homeView: "full", markSeen: false });
  expect(full.data.action.toReview.map(({ id }) => id)).toEqual([
    102, 103, 104, 105, 106, 107,
  ]);
});

it.each(["reviewStories", "myContributions"])(
  "AC-60c 其他来源 %s 与产品清单相互冲突时不沿用同号记录",
  async (source) => {
    const { service, fetch } = setup({
      fresh: true,
      tasks: [],
      stories: [story],
      [source]: [{ ...story, product: 30 }],
    });
    const report = await service.getMyWork(
      { homeView: "full", markSeen: false },
      "2026-11",
    );
    expect(report.completeness).toBe("partial");
    expect(paths(fetch)).not.toContain("/api.php/v1/stories/31");
    expect(JSON.stringify(report.data)).not.toContain(story.title);
    const before = store.seenCursor.get("my_work")?.lastSeenAt;
    await service.getMyWork({ markSeen: true });
    expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(before);
  },
);

it.each([{ product: 30 }, { branch: 2 }])(
  "AC-60c 需求指派和产品清单归属冲突时不补读，不输出有冲突的需求 %o",
  async (conflict) => {
    const { service, fetch } = setup({
      fresh: true,
      tasks: [],
      stories: [{ ...story, branch: 1 }],
      assignedStories: [{ ...story, ...conflict }],
    });
    const report = await service.getMyWork(
      { homeView: "full", markSeen: false },
      "2026-11",
    );
    expect(report.completeness).toBe("partial");
    expect(paths(fetch)).not.toContain("/api.php/v1/stories/31");
    expect(JSON.stringify(report.data)).not.toContain(story.title);
    expect(
      report.gaps.some((g) => g.source === "myWork:assignedTo:story"),
    ).toBe(true);
  },
);

it.each([
  { homeView: "tasks" },
  { homeView: "priorities", markSeen: true },
  { homeView: "priorities", markSeen: false, groups: ["new"] },
  { homeView: "full", markSeen: true },
  { homeView: "tasks", markSeen: false, groups: ["raised"] },
])("AC-60c 不能混用个人首页范围与分组或推进已读 %o", async (input) => {
  const { service, fetch } = setup();
  await expect(service.getMyWork(input)).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("M2 只请求任务分组时读“指派给我”清单，不扫描全部执行与需求，结果与扫描一致", async () => {
  const input = { groups: ["action", "new"] as const, markSeen: false };
  const fast = setup();
  const fastResult = await fast.service.getMyWork(input);
  const scanned = setup({ myWorkStatus: 403 });
  const scanResult = await scanned.service.getMyWork(input);
  // 快路径不引入新的不完整：扫描完整时快路径同样完整。
  if (scanResult.completeness === "complete")
    expect(fastResult.completeness).toBe("complete");
  expect(fastResult.data.action).toEqual(scanResult.data.action);
  expect(fastResult.data.new).toEqual(scanResult.data.new);
  const heavy = (list: string[]) =>
    list.filter(
      (path) =>
        /^\/api\.php\/v1\/executions\/\d+\/tasks$/u.test(path) ||
        /^\/api\.php\/v1\/products\/\d+\/stories$/u.test(path),
    );
  // 快路径不扫描全部执行与需求；仅为候选需求读取证据。
  expect(
    paths(fast.fetch).filter((path) =>
      /^\/api\.php\/v1\/products\/\d+\/stories$/u.test(path),
    ),
  ).toEqual([]);
  expect(heavy(paths(fast.fetch)).length).toBeLessThan(
    heavy(paths(scanned.fetch)).length,
  );
});

it("M2 本人没有指派任务时，需求与测试分组不再逐执行扫描，结果与扫描一致", async () => {
  const input = {
    groups: [
      "maintained",
      "raised",
      "waiting_ready",
      "can_start",
      "new",
      "action",
    ] as const,
    markSeen: false,
  };
  const exec8 = { ...execution, id: 8 };
  const exec3 = { ...execution, id: 3 };
  const mine = { ...task, assignedTo: "other" };
  const linked = { ...mine, id: 12, execution: 8 };
  const unrelated = { ...mine, id: 13, execution: 3, story: 99 };
  const stories = [{ ...story, executions: [execution, exec8] }, draft, closed];
  const tasks = [mine, linked, unrelated];
  const fast = setup({
    stories,
    tasks,
    extraExecutions: [exec8, exec3],
  });
  const fastResult = getMyWorkOutputSchema.parse(
    await fast.service.getMyWork(input),
  );
  const scanned = setup({
    stories,
    tasks,
    extraExecutions: [exec8, exec3],
    myWorkStatus: 403,
  });
  const scanResult = getMyWorkOutputSchema.parse(
    await scanned.service.getMyWork(input),
  );
  expect(fastResult.data).toEqual(scanResult.data);
  // 需求列表仍需读取；只有候选需求关联的执行会补读任务。
  expect(paths(fast.fetch)).toContain("/api.php/v1/products/29/stories");
  expect(paths(fast.fetch)).toContain("/api.php/v1/executions/8/tasks");
  expect(paths(fast.fetch)).not.toContain("/api.php/v1/executions/3/tasks");
  expect(paths(scanned.fetch)).toContain("/api.php/v1/executions/3/tasks");
});

it("M2 需求与测试分组在本人有任务时仍逐执行扫描，探测不改变证据", async () => {
  const input = {
    groups: [
      "maintained",
      "raised",
      "waiting_ready",
      "can_start",
      "new",
      "action",
    ] as const,
    markSeen: false,
  };
  const fast = setup();
  const fastResult = getMyWorkOutputSchema.parse(
    await fast.service.getMyWork(input),
  );
  const scanned = setup({ myWorkStatus: 403 });
  const scanResult = getMyWorkOutputSchema.parse(
    await scanned.service.getMyWork(input),
  );
  expect(fastResult.data).toEqual(scanResult.data);
  expect(paths(fast.fetch)).toContain("/api.php/v1/executions/7/tasks");
});

it("M2 指派任务清单截断且首批为空时，用执行任务补齐混合分组", async () => {
  const input = {
    groups: ["action", "can_start"],
    markSeen: false,
  };
  const partial = setup({ myWorkTaskTruncated: true });
  const result = await partial.service.getMyWork(input);
  const scanned = await setup({ myWorkStatus: 403 }).service.getMyWork(input);

  expect(paths(partial.fetch)).toContain("/api.php/v1/executions/7/tasks");
  expect(result.completeness).toBe("complete");
  expect(result.data).toEqual(scanned.data);
});

it("O-11 freshTracking 实时读取需求列表和详情，不读写 cache_kv", async () => {
  const localStore = openLocalStore({
    baseUrl,
    account: "dev",
    clock,
    dbPath: ":memory:",
  });
  const { service: freshTracking, fetch } = setup({
    fresh: true,
    useCache: true,
    localStore,
  });
  const readCache = vi.spyOn(localStore.cache, "get");
  try {
    expect((await freshTracking.getMyWork({})).completeness).toBe("complete");
    expect(paths(fetch)).toEqual(
      expect.arrayContaining([
        "/api.php/v1/products/29/stories",
        "/api.php/v1/stories/31",
      ]),
    );
    expect(readCache).not.toHaveBeenCalled();
    expect(localStore.cache.get("stories:29")).toBeUndefined();
    expect(localStore.cache.get("story:31")).toBeUndefined();
    expect(localStore.cache.get("story:32")).toBeUndefined();
  } finally {
    localStore.close();
  }
});

it("O-11 需求读取权限拒绝后清理 story/stories 缓存，下一次重新取数", async () => {
  const { service } = setup({ useCache: true });
  await service.getMyWork({});
  expect(store.cache.get("stories:29")).toBeDefined();
  expect(store.cache.get("story:31")).toBeDefined();
  store.cache.delete("story:31");
  const denied = setup({ useCache: true, detailStatus: { 31: 403 } });
  const result = await denied.service.getMyWork({});
  expect(result.completeness).toBe("partial");
  expect(store.cache.get("story:31")).toBeUndefined();
  expect(store.cache.get("stories:29")).toBeUndefined();
});

it.each([
  ["story:31", "/api.php/v1/stories/31"],
  ["stories:29", "/api.php/v1/products/29/stories"],
])("O-11 撤权后在途 %s 不覆盖恢复读取的缓存", async (key, path) => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock,
  });
  const previous = setup({ localStore, useCache: true });
  const started = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const respond = previous.fetch.getMockImplementation()!;
  previous.fetch.mockImplementation(async (input, init) => {
    const response = await respond(input, init);
    if (new URL(String(input)).pathname === `/zentao${path}`) {
      started.resolve();
      await resumed.promise;
    }
    return response;
  });
  const read = (service: TrackingService) =>
    key === "story:31"
      ? service.getStoryProgress({ storyId: 31 })
      : service.queryStories({ product: "29" });
  const pending = read(previous.service);
  try {
    await started.promise;
    const revoked = setup({
      localStore,
      useCache: true,
      detailStatus: { 32: 403 },
    });
    await expect(
      revoked.service.getStoryProgress({ storyId: 32 }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const recovered = setup({
      localStore,
      useCache: true,
      stories: [{ ...story, title: "权限恢复后的现值" }],
    });
    expect((await read(recovered.service)).completeness).toBe("complete");
    const current = localStore.cache.get(key);
    expect(current).toContain("权限恢复后的现值");
    resumed.resolve();
    await pending;
    expect(localStore.cache.get(key)).toBe(current);
  } finally {
    resumed.resolve();
    await Promise.allSettled([pending]);
    localStore.close();
  }
});

it.each(["撤权清理", "关闭缓存后删除和标记"])(
  "O-11 %s失败后同一 cache 对象后续读取始终实时",
  async (failure) => {
    const localStore = openLocalStore({
      dbPath: ":memory:",
      baseUrl,
      account: "dev",
      clock,
    });
    try {
      await setup({ localStore, useCache: true }).service.getMyWork({});
      const snapshots = createPortalSnapshots(
        localStore.cache,
        clock,
        async () => [],
      );
      await snapshots.read(
        "DM",
        "get_story_progress",
        {},
        "default",
        async () => ({
          ok: true,
          completeness: "complete",
          data: "历史报表",
        }),
      );
      const stale = localStore.cache.get("story:31");
      expect(stale).toBeDefined();
      if (failure === "撤权清理") {
        localStore.cache.delete("story:32");
        const trim = vi
          .spyOn(localStore.cache, "trimPrefix")
          .mockImplementationOnce(() => {
            throw new Error("cache locked");
          });
        const revoked = setup({
          localStore,
          useCache: true,
          detailStatus: { 32: 403 },
        });
        await expect(
          revoked.service.getStoryProgress({ storyId: 32 }),
        ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
        expect(trim).toHaveBeenCalledWith("story:", 0);
        trim.mockRestore();
      } else {
        const remove = vi
          .spyOn(localStore.cache, "delete")
          .mockImplementationOnce(() => {
            throw new Error("cache locked");
          });
        const mark = vi
          .spyOn(localStore.cache, "set")
          .mockImplementationOnce(() => {
            throw new Error("cache locked");
          });
        const teamConfig = teamConfigSchema.parse({
          ...config,
          cache: { ...config.cache, taskMinutes: 0 },
        });
        await setup({
          localStore,
          useCache: true,
          teamConfig,
        }).service.getStoryProgress({ storyId: 31 });
        expect(mark).toHaveBeenCalledWith("story:31", "null", 1);
        remove.mockRestore();
        mark.mockRestore();
      }
      expect(localStore.cache.get("story:31")).toBe(stale);
      const get = vi.spyOn(localStore.cache, "get");
      const set = vi.spyOn(localStore.cache, "set");
      const denied = setup({
        localStore,
        useCache: true,
        detailStatus: { 31: 403 },
      });
      await expect(
        denied.service.getStoryProgress({ storyId: 31 }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      const recovered = setup({
        localStore,
        useCache: true,
        stories: [{ ...story, title: "实时需求" }],
      });
      expect(
        (await recovered.service.getStoryProgress({ storyId: 31 })).data,
      ).toMatchObject({ story: { title: "实时需求" } });
      const report = { ok: true, completeness: "complete", data: "实时需求" };
      await expect(
        snapshots.read(
          "DM",
          "get_story_progress",
          {},
          "default",
          async () => report,
        ),
      ).resolves.toBe(report);
      expect(get).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
    } finally {
      localStore.close();
    }
  },
);

it("O-11 关闭任务缓存时删除失败写入失效标记，恢复 TTL 后不命中旧值", async () => {
  const noCacheConfig = teamConfigSchema.parse({
    ...config,
    cache: { ...config.cache, taskMinutes: 0 },
  });
  const cachedStory = JSON.stringify({
    observedAt: clock(),
    value: {
      id: 31,
      type: "story",
      product: 29,
      title: "历史值",
      status: "active",
    },
  });
  const cachedPage = JSON.stringify({
    observedAt: clock(),
    value: { items: [JSON.parse(cachedStory).value], truncated: false },
  });
  store.cache.set("story:31", cachedStory, 60_000);
  store.cache.set("stories:29", cachedPage, 60_000);
  const remove = vi.spyOn(store.cache, "delete").mockImplementation(() => {
    throw new Error("cache locked");
  });
  try {
    await setup({
      useCache: true,
      teamConfig: noCacheConfig,
    }).service.getMyWork({});
  } finally {
    remove.mockRestore();
  }
  expect(store.cache.get("story:31")).not.toBe(cachedStory);
  expect(store.cache.get("stories:29")).not.toBe(cachedPage);
  const { service, fetch } = setup({ useCache: true });
  fetch.mockClear();
  await service.getMyWork({});
  expect(paths(fetch)).toContain("/api.php/v1/products/29/stories");
  expect(paths(fetch)).toContain("/api.php/v1/stories/31");
  store.cache.delete("story:31");
  store.cache.delete("stories:29");
});

it("O-11 关闭任务缓存时清理旧键，避免恢复 TTL 后命中历史值", async () => {
  const noCacheConfig = teamConfigSchema.parse({
    ...config,
    cache: { ...config.cache, taskMinutes: 0 },
  });
  const { service } = setup({ useCache: true, teamConfig: noCacheConfig });
  store.cache.set("story:31", "stale", 60_000);
  store.cache.set("stories:29", "stale", 60_000);
  try {
    await service.getMyWork({});
    expect(store.cache.get("story:31")).toBeUndefined();
    expect(store.cache.get("stories:29")).toBeUndefined();
  } finally {
    store.cache.delete("story:31");
    store.cache.delete("stories:29");
  }
});

it("B4 辅助需求 404 仍推进游标，显式 since 按北京时间和 ISO 时间查询", async () => {
  const { service } = setup({ detailStatus: { 32: 404 } });
  const first = await service.getMyWork({});
  expect(first.completeness).toBe("partial");
  expect(first.gaps).toContainEqual(
    expect.objectContaining({ source: "story:32" }),
  );
  expect(first.data.new.map(({ id }) => id)).toEqual([11]);
  expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(clock());
  expect((await service.getMyWork({})).data.new).toEqual([]);
  expect(
    (
      await service.getMyWork({
        groups: ["new"],
        since: "2026-11-24",
        markSeen: false,
      })
    ).data.new.map(({ id }) => id),
  ).toEqual([11]);
  expect(
    (
      await service.getMyWork({
        groups: ["new"],
        since: "2026-11-24T10:00:00+08:00",
        markSeen: false,
      })
    ).data.new,
  ).toEqual([]);
});

it("B4 贡献列表读取失败时保留游标，过期于新增窗口的列表快照不会掩盖新指派", async () => {
  const failed = await setup({ contributeStatus: 403 }).service.getMyWork({});
  expect(failed.gaps).toContainEqual(
    expect.objectContaining({ source: "my_contribute" }),
  );
  expect(store.seenCursor.get("my_work")?.lastSeenAt).toBe(0);
  let now = clock();
  const queryClock = () => now;
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock: queryClock,
  });
  try {
    await setup({ queryClock, localStore, useCache: true }).service.getMyWork({
      groups: ["new"],
    });
    now += 30_000;
    const { service, fetch } = setup({
      queryClock,
      localStore,
      useCache: true,
      stories: [{ ...story, assignedDate: "2026-11-24 12:00:15" }],
    });
    const result = await service.getMyWork({ groups: ["new"] });
    expect(result.data.new.map(({ id }) => id)).toEqual([31]);
    // 新指派来自“指派给我”的需求清单，每次都实时读取。
    expect(paths(fetch)).toContain("/api.php/v2/my/work");
    expect(localStore.seenCursor.get("my_work")?.lastSeenAt).toBe(now);
  } finally {
    localStore.close();
  }
});

it("AC-24 并行参与者状态来自详情，团队按需求、执行分组并区分今日和临期", async () => {
  const multi = {
    ...task,
    mode: "multi",
    deadline: "2026-11-25",
    password: "discard-team-field",
  };
  const { service, fetch } = setup({
    tasks: [multi, { ...task, id: 12, deadline: "2026-11-24" }],
    taskDetails: {
      11: {
        ...multi,
        team: [
          { account: "dev", status: "done" },
          { account: "other", status: "doing", realname: "错误的队内姓名" },
        ],
      },
    },
  });
  const due = await service.getTeamWork({
    team: "研发",
    view: "due_soon",
    groupBy: "story",
  });
  expect(due.data.groups).toMatchObject([
    {
      key: "31",
      label: "查询能力",
      count: 1,
      items: [{ id: 11, assignedTo: { account: "other", realname: "同事2" } }],
    },
  ]);
  expect(paths(fetch)).toContain("/api.php/v1/tasks/11");
  expect(paths(fetch)).not.toContain("/api.php/v1/stories/31");
  const open = await service.getTeamWork({
    team: "dev",
    view: "all_open",
    groupBy: "execution",
  });
  expect(open.data.groups).toMatchObject([
    {
      key: "7",
      count: 2,
      items: [{ id: 11 }, { id: 12, timeState: "due_today" }],
    },
  ]);
  assertNoSensitiveData([due, open], ["discard-team-field", "错误的队内姓名"]);
});

it("N4 查询产品工作纳入其他项目的执行，缺失产品归属时返回缺口", async () => {
  const { service } = setup({
    currentExecution: { ...execution, project: 81 },
    tasks: [task, { ...task, id: 12, story: 0, product: 0 }],
  });
  const result = await service.getTeamWork({ product: "示例产品" });
  expect(result.data.totals.overdue).toBe(1);
  expect(result.gaps).toContainEqual(
    expect.objectContaining({ source: "task:12:product" }),
  );
});

it("query_stories 可组合产品、模块、计划、关键字、人员、角色、业务进展和类型", async () => {
  const { service } = setup({
    stories: [
      { ...story, plan: "22" },
      { ...draft, category: "design", plan: "22" },
    ],
  });
  const input = {
    product: "示例产品",
    module: "查询",
    plan: "查询计划",
    keyword: "增加查询",
    who: "同事4",
    role: "maintainer",
    category: "feature",
    progress: ["研发中"],
  };
  expect(
    (await service.queryStories(input)).data.items.map(({ id }) => id),
  ).toEqual([31]);
  for (const change of [
    { keyword: "其他" },
    { role: "receiver" },
    { who: "同事2" },
    { category: "design" },
    { progress: ["待接收"] },
  ])
    expect(
      (await service.queryStories({ ...input, ...change })).data.items,
    ).toEqual([]);
});

it("query_stories 支持 page 与 limit 分页，并返回 total 和 hasMore", async () => {
  const rows = [31, 32, 33].map((id) => ({
    ...story,
    id,
    title: `需求 ${id}`,
  }));
  const { service } = setup({ stories: rows });
  const page1 = queryStoriesOutputSchema.parse(
    await service.queryStories({ product: "29", page: 1, limit: 2 }),
  );
  expect(page1.data.items.map((item) => item.id)).toEqual([31, 32]);
  expect(page1.data).toMatchObject({
    page: 1,
    pageSize: 2,
    total: 3,
    hasMore: true,
  });
  expect(page1.truncated).toBe(true);

  const page2 = queryStoriesOutputSchema.parse(
    await service.queryStories({ product: "29", page: 2, limit: 2 }),
  );
  expect(page2.data.items.map((item) => item.id)).toEqual([33]);
  expect(page2.data).toMatchObject({
    page: 2,
    pageSize: 2,
    total: 3,
    hasMore: false,
  });
  expect(page2.truncated).toBeUndefined();

  // P1-2：keyword 跨页匹配编号、模块或反馈方，重置后第 1 页即可命中原第 2 页记录
  const byId = queryStoriesOutputSchema.parse(
    await service.queryStories({
      product: "29",
      keyword: "#33",
      page: 1,
      limit: 2,
    }),
  );
  expect(byId.data.items.map((item) => item.id)).toEqual([33]);
  expect(byId.data).toMatchObject({ page: 1, total: 1, hasMore: false });
});

it("CR-025 query_stories maintainerTeam=design 按服务端配置与真实维护人筛选后再分页统计", async () => {
  const extraUsers = [
    "supervisor",
    "design_lead",
    "design_member",
    "outsider",
  ].map((account, index) => ({
    id: 60 + index,
    account,
    realname: `设计成员${index}`,
    role: "dev",
    dept: 0,
    deleted: false,
  }));
  const teamConfig = teamConfigSchema.parse({
    ...config,
    teams: {
      ...config.teams,
      design: {
        name: "设计",
        lead: "design_lead",
        members: ["design_member"],
      },
    },
  });
  const tagged = (
    id: number,
    maintainer: string,
    extra: { openedBy?: string; status?: string } = {},
  ) => ({
    ...story,
    id,
    title: `设计需求${id}`,
    executions: [],
    status: extra.status ?? "active",
    openedBy: extra.openedBy ?? "outsider",
    spec: `<p>需求说明</p><p>[bzt:v1 maintainer=${maintainer};receiver=dev]</p>`,
  });
  const stories = [
    tagged(601, "design_lead"),
    tagged(602, "design_member", { openedBy: "design_lead" }),
    tagged(603, "supervisor", { openedBy: "design_member" }),
    tagged(604, "outsider", { openedBy: "design_lead" }),
    tagged(605, "design_lead", { status: "closed" }),
    tagged(606, "outsider", { openedBy: "supervisor" }),
  ];
  const { service } = setup({
    account: "supervisor",
    teamConfig,
    extraUsers,
    stories,
    assignedStories: stories,
  });
  const resolve = (input: Record<string, unknown>) =>
    service.queryStories({
      type: "story",
      status: ["all"],
      maintainerTeam: "design",
      ...input,
    });
  const page1 = queryStoriesOutputSchema.parse(
    await resolve({ page: 1, limit: 2 }),
  );
  expect(page1.data.designTotals).toMatchObject({
    open: 3,
    delivery: 0,
    acceptance: 0,
    handoff: 0,
  });
  await expect(resolve({ who: "outsider" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(page1.data.items.map(({ id }) => id)).toEqual([601, 602]);
  expect(page1.data.items.map(({ maintainer }) => maintainer?.account)).toEqual(
    ["design_lead", "design_member"],
  );
  expect(page1.data).toMatchObject({
    page: 1,
    pageSize: 2,
    total: 4,
    hasMore: true,
  });
  expect(
    Object.values(page1.data.countsByProgress).reduce((a, b) => a + b, 0),
  ).toBe(4);
  const page2 = queryStoriesOutputSchema.parse(
    await resolve({ page: 2, limit: 2 }),
  );
  expect(page2.data.items.map(({ id }) => id)).toEqual([603, 605]);
  expect(page2.data).toMatchObject({
    page: 2,
    pageSize: 2,
    total: 4,
    hasMore: false,
  });
  const allIds = [...page1.data.items, ...page2.data.items].map(({ id }) => id);
  expect(new Set(allIds).size).toBe(allIds.length);
  expect(allIds).not.toContain(604);
  expect(allIds).not.toContain(606);
  expect(JSON.stringify([page1, page2])).not.toMatch(
    /outsider|设计需求60[46]/u,
  );
});

it("CR-025 query_stories maintainerTeam 无设计团队配置时只按本人维护人筛选", async () => {
  const extraUsers = [
    {
      id: 70,
      account: "supervisor",
      realname: "主管",
      role: "dev",
      dept: 0,
      deleted: false,
    },
    {
      id: 71,
      account: "other_design",
      realname: "其他设计",
      role: "dev",
      dept: 0,
      deleted: false,
    },
  ];
  const stories = [
    {
      ...story,
      id: 611,
      title: "本人维护",
      openedBy: "supervisor",
      spec: "[bzt:v1 maintainer=supervisor]",
    },
    {
      ...story,
      id: 612,
      title: "他人维护",
      openedBy: "other_design",
      spec: "[bzt:v1 maintainer=other_design]",
    },
  ];
  const { service } = setup({
    account: "supervisor",
    teamConfig: config,
    extraUsers,
    stories,
    assignedStories: stories,
  });
  const result = queryStoriesOutputSchema.parse(
    await service.queryStories({
      type: "story",
      status: ["all"],
      maintainerTeam: "design",
    }),
  );
  expect(result.data.items.map(({ id }) => id)).toEqual([611]);
  expect(result.data.total).toBe(1);
});

it("CR-025 同号需求和用户需求独立核实本地关联，每次读取只扫描一次关联表", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock,
  });
  try {
    const relation = {
      origin: "local",
      verifiedAt: null,
      fromType: "requirement",
      fromId: "41",
      toType: "story",
      toId: "31",
      relation: "links",
    } as const;
    localStore.sourceLinks.upsert({ ...relation, fromType: "story" });
    localStore.sourceLinks.upsert({ ...relation, toType: "task" });
    const one = vi.spyOn(localStore.sourceLinks, "listFrom");
    const bulk = vi.spyOn(localStore.sourceLinks, "listToType");
    const { service } = setup({
      fresh: true,
      localStore,
      stories: [story],
      requirements: [{ ...req, id: 41, linkStories: "" }],
    });
    const read = () =>
      service.queryStories({ type: "requirement", status: ["all"] });
    expect((await read()).data.items).toMatchObject([
      { id: 41, unlinked: true },
    ]);
    localStore.sourceLinks.upsert(relation);
    expect((await read()).data.items).toMatchObject([
      { id: 41, unlinked: false },
    ]);
    expect(one).not.toHaveBeenCalledWith("requirement", "41");
    expect(bulk).toHaveBeenCalledTimes(2);
  } finally {
    localStore.close();
  }
});

it("CR-025 query_stories 用户需求返回 unlinked 标记并与筛选结果一致", async () => {
  const unlinkedReq = { ...req, id: 41, title: "未关联诉求", linkStories: "" };
  const linkedReq = { ...req, id: 42, title: "已关联诉求", linkStories: "31" };
  const { service } = setup({
    stories: [story],
    requirements: [unlinkedReq, linkedReq],
  });
  const all = queryStoriesOutputSchema.parse(
    await service.queryStories({ type: "requirement", status: ["all"] }),
  );
  expect(all.data.items).toMatchObject([
    { id: 41, unlinked: true },
    { id: 42, unlinked: false },
  ]);
  expect(all.data.total).toBe(2);
  const onlyUnlinked = queryStoriesOutputSchema.parse(
    await service.queryStories({
      type: "requirement",
      unlinked: true,
      status: ["all"],
    }),
  );
  expect(onlyUnlinked.data.items).toMatchObject([{ id: 41, unlinked: true }]);
  expect(onlyUnlinked.data.total).toBe(1);
});

it("DS 用户需求权限边界：query_stories 与 get_story_progress(requirementId) 仅限指派给本人，不误伤 storyId", async () => {
  const mineReq = {
    ...story,
    id: 501,
    type: "requirement" as const,
    title: "指派给本人的用户需求",
    assignedTo: "dev",
    executions: [],
    linkStories: "31",
  };
  const otherReq = {
    ...story,
    id: 502,
    type: "requirement" as const,
    title: "指派给他人的用户需求",
    assignedTo: "bob",
    executions: [],
    linkStories: "31",
  };
  const { service } = setup({
    stories: [story],
    requirements: [mineReq, otherReq],
  });
  const list = queryStoriesOutputSchema.parse(
    await service.queryStories({
      product: "29",
      type: "requirement",
      role: "assigned",
      who: "dev",
    }),
  );
  expect(list.data.items.map((item) => item.id)).toEqual([501]);

  const ownDetail = await service.getStoryProgress(
    { requirementId: 501 },
    { requirementAssignedToMe: true },
  );
  expect(ownDetail.data).toMatchObject({ story: { id: 31 } });

  await expect(
    service.getStoryProgress(
      { requirementId: 502 },
      { requirementAssignedToMe: true },
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });

  // 不误限制研发需求 storyId 的正常查询
  const storyDetail = await service.getStoryProgress(
    { storyId: 31 },
    { requirementAssignedToMe: true },
  );
  expect(storyDetail.data).toMatchObject({ story: { id: 31 } });
});

it("DS 按 requirementId 查询在详情读取失败时即使存在历史 sourceLinks 也必须 fail-closed 拒绝", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock,
  });
  localStore.sourceLinks.upsert({
    origin: "local",
    verifiedAt: null,
    fromType: "requirement",
    fromId: "502",
    toType: "story",
    toId: "31",
    relation: "links",
  });
  const { service } = setup({
    stories: [story],
    requirements: [],
    localStore,
    detailStatus: { 502: 503 },
  });
  await expect(
    service.getStoryProgress(
      { requirementId: 502 },
      { requirementAssignedToMe: true },
    ),
  ).rejects.toMatchObject({ code: "ZENTAO_UNAVAILABLE" });
  // 非 DS 角色仍保留原有历史 sourceLinks 兜底口径
  const fallback = await service.getStoryProgress({ requirementId: 502 });
  expect(fallback.data).toMatchObject({ story: { id: 31 } });
  localStore.close();
});

it("query_stories role=created 仅按 openedBy 精确过滤，不混入仅 feedbackBy 匹配的需求，并支持 reviewing/closed 原生状态", async () => {
  const createdByDesign = {
    ...story,
    id: 601,
    openedBy: "design",
    feedbackBy: "other",
    status: "reviewing",
    executions: [],
  };
  const feedbackOnlyByDesign = {
    ...story,
    id: 602,
    openedBy: "pm",
    feedbackBy: "design",
    status: "reviewing",
    executions: [],
  };
  const closedByDesign = {
    ...story,
    id: 603,
    openedBy: "design",
    feedbackBy: "other",
    status: "closed",
    executions: [],
  };
  const { service } = setup({
    stories: [createdByDesign, feedbackOnlyByDesign, closedByDesign],
  });
  const reviewingCreated = queryStoriesOutputSchema.parse(
    await service.queryStories({
      product: "29",
      role: "created",
      who: "design",
      status: ["reviewing"],
    }),
  );
  expect(reviewingCreated.data.items.map((item) => item.id)).toEqual([601]);

  const closedCreated = queryStoriesOutputSchema.parse(
    await service.queryStories({
      product: "29",
      role: "created",
      who: "design",
      status: ["closed"],
    }),
  );
  expect(closedCreated.data.items.map((item) => item.id)).toEqual([603]);
});

it("M2 query_stories role=raised 保留仅由详情收件标签匹配的反馈", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock,
  });
  try {
    for (const intakeId of ["intake-raised", "intake-from-detail"]) {
      localStore.intake.insert({
        intakeId,
        rawText: `反馈 ${intakeId}`,
        feedbackByText: "同事4",
        feedbackByAccount: "design",
        channel: null,
        createdBy: "design",
        createdAt: Date.UTC(2026, 10, 18, 4),
        backfilled: false,
        actualStartedAt: null,
      });
    }
    localStore.sourceLinks.upsert({
      origin: "local",
      verifiedAt: null,
      fromType: "intake",
      fromId: "intake-raised",
      toType: "story",
      toId: "705",
      relation: "source",
    });
    const rows = [
      { ...story, id: 701, openedBy: "design", feedbackBy: "", executions: [] },
      {
        ...story,
        id: 702,
        openedBy: "other",
        feedbackBy: "design",
        executions: [],
      },
      {
        ...story,
        id: 703,
        openedBy: "other",
        feedbackBy: "",
        executions: [],
        spec: buildIntakeSpec(
          { scope: "范围" },
          {},
          { intake: "intake-from-detail" },
        ),
      },
      {
        ...story,
        id: 704,
        openedBy: "other",
        feedbackBy: "qa",
        executions: [],
      },
      { ...story, id: 705, openedBy: "other", feedbackBy: "", executions: [] },
    ];
    const { service, fetch } = setup({ stories: rows, localStore });
    const result = queryStoriesOutputSchema.parse(
      await service.queryStories({
        product: "29",
        role: "raised",
        who: "design",
        status: ["all"],
        limit: 100,
      }),
    );
    expect(result.data.items.map(({ id }) => id).sort()).toEqual([
      701, 702, 703, 705,
    ]);
    expect(paths(fetch)).toContain("/api.php/v1/stories/703");
  } finally {
    localStore.close();
  }
});

it("N5/N6 较长文档保留可用内容，缺范围提示 R05，卡片不预计过去日期", async () => {
  const designRef = "章节：2.1。".repeat(400);
  const verify = "可以搜索。".repeat(75);
  const { service } = setup({
    stories: [
      { ...story, spec: `<h3>设计文档</h3><p>${designRef}</p>`, verify },
    ],
  });
  const dev = getStoryProgressOutputSchema.parse(
    await service.getStoryProgress({ storyId: 31, view: "dev" }),
  );
  expect(dev.data).toMatchObject({
    designRef: `${designRef.slice(0, 1999)}…`,
    verify,
  });
  expect(dev.hints?.join(" ")).toContain("R05");
  const full = await service.getStoryProgress({ storyId: 31, format: "card" });
  expect(full.data).toMatchObject({ card: expect.stringContaining("记录") });
  expect(full.data).not.toMatchObject({
    card: expect.stringContaining("预计 2026-11-19"),
  });
});

it("N11 按编号读取需求保留错误码和重试语义", async () => {
  await expect(
    setup({ detailStatus: { 31: 404 } }).service.getStoryProgress({
      storyId: 31,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND", retryable: false });
  await expect(
    setup({
      stories: [{ ...story, deleted: true }],
      detailStatus: {},
    }).service.getStoryProgress({ storyId: 31 }),
  ).rejects.toMatchObject({ code: "NOT_FOUND", retryable: false });
  await expect(
    setup({ detailStatus: { 31: 503 } }).service.getStoryProgress({
      storyId: 31,
    }),
  ).rejects.toMatchObject({ code: "ZENTAO_UNAVAILABLE", retryable: true });
});

it("CR-025 当前版本正文不可读时，我维护的必须标出范围缺口和补查方式", async () => {
  const report = await setup({
    stories: [
      { ...story, status: "active", openedBy: "other", assignedTo: "dev" },
    ],
    detailStatus: { 31: 404 },
  }).service.getMyWork({ groups: ["maintained"] });
  expect(report.completeness).toBe("partial");
  expect(report.inferences).toContainEqual(
    expect.objectContaining({ field: "maintained" }),
  );
  expect(report.hints?.join(" ")).toContain('query_stories(role="maintainer")');
});
it("B-1 CR-025 仅正文标签指定维护人且已移交研发，首次读取就纳入我维护的", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "tag_dm",
    clock,
  });
  try {
    const taggedStory = {
      ...story,
      openedBy: "other",
      assignedTo: "dev",
      status: "active",
      feedbackBy: "",
      spec: "<p>需求说明</p><p>[bzt:v1 maintainer=tag_dm;receiver=dev]</p>",
    };
    const { service } = setup({
      account: "tag_dm",
      extraUsers: [
        {
          id: 5,
          account: "tag_dm",
          realname: "标签维护人",
          role: "po",
          dept: 0,
          deleted: false,
        },
      ],
      stories: [taggedStory],
      tasks: [],
      requirements: [],
      localStore,
    });
    const first = await service.getMyWork({ groups: ["maintained"] });
    expect(first.data.maintained.map(({ id }) => id)).toEqual([31]);
    expect(first.inferences.some(({ field }) => field === "maintained")).toBe(
      false,
    );
    expect(first.hints).toBeUndefined();

    const queried = await service.queryStories({ role: "maintainer" });
    expect(queried.data.items.map(({ id }) => id)).toEqual([31]);
    expect(localStore.storyRoles.get(31)).toMatchObject({
      maintainer: "tag_dm",
      receiver: "dev",
    });

    const second = await service.getMyWork({ groups: ["maintained"] });
    expect(second.data.maintained.map(({ id }) => id)).toEqual([31]);
    expect(second.inferences.some(({ field }) => field === "maintained")).toBe(
      false,
    );
    expect(second.hints).toBeUndefined();
  } finally {
    localStore.close();
  }
});

it("get_my_work 支持 raised 分组与 horizonDays=0 窗口，N4 进展卡片跳过已取消阶段", async () => {
  const { service: designService } = setup({
    account: "design",
    tasks: [{ ...task, id: 14, assignedTo: "design", deadline: "2026-11-25" }],
  });
  const mine = await designService.getMyWork({
    groups: ["action", "raised"],
    horizonDays: 0,
  });
  expect(mine.scope.filters).toMatchObject({ horizonDays: 0 });
  expect(mine.data.action.dueSoon).toEqual([]);
  expect(mine.data.raised.map(({ id }) => id)).toEqual([31, 32, 33]);

  const { service: cardService } = setup({
    tasks: [
      { ...task, id: 11, name: "【研发】查询", status: "done" },
      {
        ...task,
        id: 12,
        name: "【测试】查询",
        status: "cancel",
        closedReason: "cancel",
        deadline: "2026-11-28",
      },
      {
        ...task,
        id: 13,
        name: "【验收】查询",
        status: "wait",
        assignedTo: "design",
        deadline: "2026-11-29",
      },
    ],
  });
  const progress = await cardService.getStoryProgress({
    storyId: 31,
    format: "card",
  });
  expect(progress.data).toMatchObject({
    card: expect.stringContaining("下一步：产品验收（预计 2026-11-29）"),
  });
  expect(progress.data).not.toMatchObject({
    card: expect.stringContaining("下一步：功能测试"),
  });
});

it("requiredDetail 命中响应缓存或角色未变更时不重复写入 story_roles", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "tag_dm",
    clock,
  });
  const upsertSpy = vi.spyOn(localStore.storyRoles, "upsert");
  try {
    const taggedStory = {
      ...story,
      openedBy: "other",
      assignedTo: "dev",
      status: "active",
      feedbackBy: "",
      spec: "<p>需求说明</p><p>[bzt:v1 maintainer=tag_dm;receiver=dev]</p>",
    };
    const { service } = setup({
      account: "tag_dm",
      extraUsers: [
        {
          id: 5,
          account: "tag_dm",
          realname: "标签维护人",
          role: "po",
          dept: 0,
          deleted: false,
        },
      ],
      stories: [taggedStory],
      tasks: [],
      requirements: [],
      localStore,
      useCache: true,
    });

    const first = await service.queryStories({ role: "maintainer" });
    expect(first.data.items.map(({ id }) => id)).toEqual([31]);
    expect(upsertSpy).toHaveBeenCalledTimes(1);

    const second = await service.queryStories({ role: "maintainer" });
    expect(second.data.items.map(({ id }) => id)).toEqual([31]);
    expect(upsertSpy).toHaveBeenCalledTimes(1);

    taggedStory.spec =
      "<p>需求说明</p><p>[bzt:v1 maintainer=tag_dm;receiver=other]</p>";
    localStore.cache.delete("story:31");
    await service.getStoryProgress({ storyId: 31 });
    expect(upsertSpy).toHaveBeenCalledTimes(2);
    expect(localStore.storyRoles.get(31)).toMatchObject({
      maintainer: "tag_dm",
      receiver: "other",
    });
  } finally {
    upsertSpy.mockRestore();
    localStore.close();
  }
});

it("WP-38 单需求进度开启全局 P2 规则时仅运行已采证的 P1 规则", async () => {
  const teamConfig = teamConfigSchema.parse({
    ...config,
    rules: Object.fromEntries(
      Object.keys(config.rules).map((id) => [id, { enabled: true }]),
    ),
  });
  const active = { ...story, plan: "" };
  const { service } = setup({ stories: [active], teamConfig });
  const result = await service.getStoryProgress({ storyId: 31 });
  if (!("risks" in result.data)) throw new Error("未返回需求风险");
  expect(result.data.risks.some(({ rule }) => rule >= "R06")).toBe(false);
});

it("WP-38 新工作区的需求进度消费共享阶段要求和规则豁免", async () => {
  const withNotes = {
    ...story,
    spec: "",
    actions: [
      {
        id: 1,
        actor: story.openedBy,
        action: "commented",
        date: "2026-11-22 12:00:00",
        comment:
          '[bzt:meta v1 {"stageRequirements":{"acceptance":{"required":false}}}]',
      },
      {
        id: 2,
        actor: story.openedBy,
        action: "commented",
        date: "2026-11-23 12:00:00",
        comment: '[bzt:waiver v1 {"rule":"R05","reason":"历史需求例外"}]',
      },
    ],
  };
  const { service } = setup({ stories: [withNotes] });
  const result = await service.getStoryProgress({ storyId: story.id });
  expect(result.data).toMatchObject({
    stages: expect.arrayContaining([
      {
        stage: "acceptance",
        required: false,
        state: "waived",
        tasks: [],
        evidence: expect.any(Array),
      },
    ]),
    risks: expect.arrayContaining([
      expect.objectContaining({
        rule: "R05",
        waived: expect.objectContaining({ reason: "历史需求例外" }),
      }),
    ]),
  });
});

function guardedTracking(
  overrides: Record<string, unknown>,
  stories: (typeof story & { tasks?: Record<number, (typeof task)[]> })[] = [
    story,
  ],
) {
  const result = setup({ fresh: true, stories });
  const respond = result.fetch.getMockImplementation()!;
  result.fetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/zentao/api.php/v1/", "");
    const data =
      overrides[path + "?" + url.searchParams.get("page")] ?? overrides[path];
    return data ? Response.json(data) : respond(input, init);
  });
  return result;
}

it("CR-018 G2 仅交付经本人核实的关联需求，隐藏产品、已撤权配对和缺失对象均不回显", async () => {
  const localStore = openLocalStore({
    dbPath: ":memory:",
    baseUrl,
    account: "dev",
    clock,
  });
  try {
    for (const toId of ["32", "95172", "95173"]) {
      localStore.sourceLinks.upsert({
        origin: "local",
        verifiedAt: null,
        fromType: "story",
        fromId: "31",
        toType: "story",
        toId,
        relation: "pairs",
      });
    }
    const visible = {
      ...story,
      linkRequirements: "41,95174",
      fromStory: 95175,
    };
    const hidden = {
      ...story,
      id: 95172,
      product: 98,
      title: "不可见关联标题",
    };
    const { service } = setup({
      fresh: true,
      localStore,
      stories: [visible, draft, hidden],
      requirements: [req, { ...req, id: 95174, product: 98 }],
    });
    const single = vi.spyOn(localStore.sourceLinks, "listFrom");
    const result = await service.getStoryProgress({ storyId: 31 });
    expect(single).not.toHaveBeenCalledWith("story", "31");
    expect(result).toMatchObject({
      completeness: "partial",
      data: { related: { requirements: [41], pairs: [32] } },
    });
    expect(JSON.stringify(result)).not.toMatch(/9517[2345]|不可见关联标题/u);
  } finally {
    localStore.close();
  }
});

it("CR-018 G2 本人指派探测仅有归属冲突时，不能把待办判为完整空列表", async () => {
  const { service, fetch } = setup({ fresh: true });
  const respond = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (
      url.pathname.endsWith("/my/work") &&
      url.searchParams.get("mode") === "task"
    ) {
      return Response.json({
        tasks: [{ ...task, id: 97243, project: 9999 }],
        pager: { recTotal: 1 },
        todoCount: {},
      });
    }
    return respond(input, init);
  });
  const result = await service.getMyWork({
    groups: ["action", "can_start"],
    markSeen: false,
  });
  expect(paths(fetch)).toContain("/api.php/v1/executions/7/tasks");
  expect(result.data.action.overdue.map(({ id }) => id)).toContain(11);
  expect(result.completeness).toBe("partial");
  expect(JSON.stringify(result)).not.toMatch(/97243|9999/u);
});

it.each([{ original: [] }, { original: [execution] }])(
  "CR-018 G2 从本人可见的任务实际迭代补齐需求，原迭代 %j",
  async ({ original }) => {
    const actual = { ...execution, id: 81 };
    const linked = { ...task, execution: 81, project: 8 };
    const { service, fetch } = guardedTracking(
      {
        "stories/31": { ...story, executions: original, tasks: [task] },
        executions: { executions: [execution, actual] },
        "executions/7/tasks": { tasks: [] },
        "executions/81/tasks": { tasks: [linked] },
      },
      [{ ...story, tasks: { 81: [linked] } }],
    );
    const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
    expect(result).toMatchObject({
      completeness: "complete",
      data: { tasks: [{ id: 11 }] },
    });
    expect(paths(fetch).filter((p) => p.endsWith("/81/tasks"))).toHaveLength(1);
    expect(paths(fetch)).not.toContain("/api.php/v1/tasks/11");
    const ledger = await service.queryStories({ status: ["all"] });
    expect(ledger).toMatchObject({
      completeness: "complete",
      data: { items: [{ id: 31 }] },
    });
    expect(paths(fetch).filter((p) => p.endsWith("/81/tasks"))).toHaveLength(2);
  },
);

it("CR-018 G2 已在需求迭代找到任务时不补读 v2", async () => {
  const { service, fetch } = guardedTracking({
    "stories/31": { ...story, tasks: [task] },
  });
  const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(result.completeness).toBe("complete");
  expect(paths(fetch)).not.toContain("/api.php/v2/story/view");
});

it("CR-018 G2 任务所在项目不在配置范围时保留缺口，不查询该执行", async () => {
  const linked = { ...task, execution: 81, project: 9 };
  const { service, fetch } = guardedTracking(
    {
      "stories/31": { ...story, executions: [], tasks: [task] },
      executions: { executions: [{ ...execution, id: 81, project: 9 }] },
    },
    [{ ...story, tasks: { 81: [linked] } }],
  );
  const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(result.completeness).toBe("partial");
  expect(result.gaps).toContainEqual({
    source: "executions",
    reason: "部分关联迭代超出产品配置的项目范围。",
  });
  expect(paths(fetch)).not.toContain("/api.php/v1/executions/81/tasks");
});

it.each([{}, { project: 9 }, { deleted: true }])(
  "CR-018 G2 不凭任务迭代引用扩大范围 %j",
  async (change) => {
    const linked = { ...task, execution: 81, project: 8 };
    const { service, fetch } = guardedTracking(
      {
        "stories/31": { ...story, executions: [], tasks: [task] },
        executions: {
          executions: Object.keys(change).length
            ? [{ ...execution, id: 81, ...change }]
            : [],
        },
      },
      [{ ...story, tasks: { 81: [linked] } }],
    );
    const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
    expect(result).toMatchObject({
      completeness: "partial",
      data: { tasks: [] },
    });
    expect(paths(fetch)).not.toContain("/api.php/v1/executions/81/tasks");
    expect(paths(fetch)).not.toContain("/api.php/v1/tasks/11");
  },
);

it("CR-021 台账核实下一条后停止，不以局部统计代替总数", async () => {
  const stories = Array.from({ length: 27 }, (_, i) => ({
    ...story,
    id: 100 + i,
    executions: [],
  }));
  const { service, fetch } = setup({ fresh: true, stories, tasks: [] });
  const input = { status: ["all"], page: 2, limit: 3 };
  const page = await service.queryStories(
    { ...input, pageOnly: true },
    "2026-11",
  );
  expect(page.data.items.map((x) => x.id)).toEqual([103, 104, 105]);
  expect(page.data.hasMore).toBe(true);
  expect(page.data.total).toBeUndefined();
  expect(page.data.countsByProgress).toEqual({});
  expect(paths(fetch)).not.toContain("/api.php/v1/stories/126");
  const full = await service.queryStories(input, "2026-11");
  expect(page.data.items).toEqual(full.data.items);
  expect(full.data.total).toBe(27);
  const end = await service.queryStories(
    { ...input, page: 9, pageOnly: true },
    "2026-11",
  );
  expect(end.data).toMatchObject({ total: 27, hasMore: false });
});

it("CR-021 先按完整口径筛选再截取本页，未核实的迭代保留原因", async () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({
    ...story,
    id: 101 + i,
    title: i < 5 ? "跳过" : "应显示",
    executions: [{ ...execution, id: 911 }],
  }));
  const { service, fetch } = setup({ fresh: true, stories: rows, tasks: [] });
  const page = await service.queryStories(
    { keyword: "应显示", limit: 2, pageOnly: true },
    "2026-11",
  );
  expect(page.data.items.map((x) => x.id)).toEqual([106, 107]);
  expect(page.completeness).toBe("partial");
  expect(page.gaps).toContainEqual({
    source: "story:106:tasks",
    reason: "关联迭代未在本人可见清单中核实。",
  });
  expect(paths(fetch)).not.toContain("/api.php/v1/executions/911/tasks");
});
it("CR-018 G2 未证执行与任务索引不补读、不暴露，合法关闭执行跨页可用", async () => {
  const hidden = { ...execution, id: 98271, name: "不可见迭代" };
  const { service, fetch } = guardedTracking({
    "stories/31": {
      ...story,
      executions: [hidden, execution],
      tasks: [{ ...task, id: 98272 }],
    },
    "executions?1": {
      total: 201,
      executions: Array.from({ length: 200 }, (_, i) => ({
        ...execution,
        id: 100 + i,
      })),
    },
    "executions?2": {
      total: 201,
      executions: [{ ...execution, status: "closed" }],
    },
    "tasks/98272": { ...task, id: 98272, execution: hidden.id },
  });
  const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(paths(fetch)).not.toContain("/api.php/v1/executions/98271/tasks");
  expect(paths(fetch)).not.toContain("/api.php/v1/tasks/98272");
  expect(paths(fetch).filter((p) => p.endsWith("/executions"))).toHaveLength(2);
  expect(result).toMatchObject({
    completeness: "partial",
    data: { tasks: [{ id: 11 }] },
  });
  expect(JSON.stringify(result)).not.toMatch(/98271|98272|不可见迭代/u);
});

it("CR-018 G2 月份不从未证或项目错配的执行推断，清单只取一次", async () => {
  const { service, fetch } = guardedTracking(
    {
      "stories/31": {
        ...story,
        executions: [
          { ...execution, id: 98271 },
          { ...execution, project: 9 },
        ],
      },
    },
    [story, { ...story, id: 32 }, { ...story, id: 33 }],
  );
  const result = await service.queryStories({
    month: "2026-11",
    page: 2,
    limit: 1,
  });
  expect(JSON.stringify(result)).not.toContain("98271");
  expect(result).toMatchObject({
    completeness: "partial",
    data: { total: 2, items: [{ id: 33 }] },
  });
  expect(
    paths(fetch).filter((p) => p.endsWith("/executions/7/tasks")),
  ).toHaveLength(1);
  expect(paths(fetch).filter((p) => p.endsWith("/executions"))).toHaveLength(1);
});

it("CR-018 G2 拒绝异产品详情及错误项目、产品的任务", async () => {
  const wrong = guardedTracking({
    "stories/31": { ...story, product: 98, title: "异产品标题" },
  });
  const query = await wrong.service.queryStories({});
  expect(query.data.total).toBe(0);
  expect(JSON.stringify(query)).not.toContain("异产品标题");
  await expect(
    wrong.service.getStoryProgress({ storyId: 31 }),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(paths(wrong.fetch)).not.toContain("/api.php/v1/executions/7/tasks");
  const { service } = guardedTracking({
    "executions/7/tasks": {
      tasks: [
        task,
        { ...task, id: 98272, product: 98 },
        { ...task, id: 98273, project: 9 },
      ],
    },
  });
  const result = await service.getStoryProgress({
    storyId: 31,
    format: "card",
  });
  expect(result.completeness).toBe("partial");
  expect(JSON.stringify(result)).not.toMatch(/98272|98273/u);
});

it("CR-018 G2 未列执行的本人指派需求及独立任务仍可见", async () => {
  const { service, fetch } = setup({
    fresh: true,
    stories: [{ ...story, executions: [], assignedDate: task.assignedDate }],
    tasks: [{ ...task, story: 0 }],
  });
  const result = await service.getMyWork({ groups: ["new"], markSeen: false });
  expect(result.completeness).toBe("complete");
  expect(result.data.new.map(({ id }) => id)).toEqual(
    expect.arrayContaining([11, 31]),
  );
  expect(paths(fetch)).not.toContain("/api.php/v1/products/29/stories");
});

it.each([
  { ...execution, deleted: true },
  { ...execution, project: 9 },
])("CR-018 G2 已删除或异项目执行不作为任务授权", async (row) => {
  const { service, fetch } = guardedTracking({
    executions: { executions: [row] },
    "stories/31": { ...story, executions: [row] },
  });
  const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(result).toMatchObject({
    completeness: "partial",
    data: { tasks: [] },
  });
  expect(paths(fetch)).not.toContain("/api.php/v1/executions/7/tasks");
});

it("CR-018 G2 执行翻页异常时不凭需求引用回退读取", async () => {
  const { service, fetch } = guardedTracking({
    "executions?1": {
      total: 201,
      executions: Array.from({ length: 200 }, (_, i) => ({
        ...execution,
        id: 100 + i,
      })),
    },
    "executions?2": { executions: [{}] },
  });
  const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(result).toMatchObject({
    completeness: "partial",
    data: { tasks: [] },
  });
  expect(paths(fetch)).not.toContain("/api.php/v1/executions/7/tasks");
});

it("CR-018 G2 任务详情只补已证父任务，子项须归属同一父任务与执行", async () => {
  const parent = { ...task, isParent: true };
  const child = { ...task, id: 12, parent: task.id, story: 0 };
  const { service } = guardedTracking({
    "executions/7/tasks": { tasks: [parent] },
    "tasks/11": {
      ...parent,
      children: [
        child,
        { ...child, id: 98272, parent: 999 },
        { ...child, id: 98273, execution: 9 },
      ],
    },
  });
  const result = await service.getStoryProgress({ storyId: 31, view: "dev" });
  expect(result).toMatchObject({
    completeness: "partial",
    data: { tasks: [{ id: 11 }, { id: 12 }] },
  });
  expect(result.gaps).toContainEqual({
    source: "story:31:tasks",
    reason: "父子任务未能在同一需求和迭代下核实。",
  });
  expect(JSON.stringify(result)).not.toMatch(/98272|98273/u);
});

it("CR-018 G2 两个产品均可见时也不接受与列表不符的详情", async () => {
  const { service, fetch } = guardedTracking({
    products: {
      products: [29, 98].map((id) => ({
        id,
        name: "示例产品" + id,
        status: "normal",
        deleted: false,
      })),
    },
    "products/98/stories": { stories: [] },
    "stories/31": { ...story, product: 98, title: "异产品标题" },
  });
  const result = await service.queryStories({});
  expect(result).toMatchObject({ completeness: "partial", data: { total: 0 } });
  expect(JSON.stringify(result)).not.toContain("异产品标题");
  expect(paths(fetch)).not.toContain("/api.php/v1/executions/7/tasks");
});

it("CR-020 AC-60c 设计主管完整页按编号读取交接详情与执行任务，各取一次", async () => {
  const executions = Array.from({ length: 40 }, (_, i) => ({
    ...execution,
    id: 100 + i,
  }));
  const stories = Array.from({ length: 80 }, (_, i) => ({
    ...story,
    id: 200 + i,
    assignedTo: "design",
    executions: executions.slice(i % 40, (i % 40) + 1),
  }));
  const tasks = stories.map(({ id }, i) => ({
    ...task,
    id: 400 + i,
    story: id,
    execution: 100 + (i % 40),
    assignedTo: "design",
  }));
  const { service, fetch } = setup({
    fresh: true,
    account: "design",
    stories,
    tasks,
    extraExecutions: executions.slice(1),
    currentExecution: executions[0],
  });
  const result = await service.getMyWork(
    { homeView: "full", markSeen: false },
    "2026-11",
  );
  expect(result.data.maintained).toHaveLength(80);
  expect(result.data.action.overdue).toHaveLength(80);
  expect(result.gaps).toEqual([]);
  const requests = paths(fetch);
  expect(
    requests.filter((p) => p.startsWith("/api.php/v1/stories/")),
  ).toHaveLength(80);
  expect(requests.filter((p) => p.endsWith("/tasks"))).toHaveLength(40);
});

it("CR-020 完整页按同产品 L3 计划纳入月外需求，保留原顺序", async () => {
  const { service, fetch } = setup({
    fresh: true,
    account: "design",
    tasks: [],
    stories: ["22", "23", "23,22"].map((plan, i) => ({
      ...story,
      id: 200 + i,
      openedDate: "2026-10-01 12:00:00",
      plan,
    })),
    productPlans: [
      { ...plan, parent: 20 },
      { ...plan, id: 23, parent: 20, begin: "2026-10-01", end: "2026-10-31" },
    ],
  });
  const result = await service.getMyWork(
    { homeView: "full", markSeen: false },
    "2026-11",
  );
  expect(result.data.maintained.map(({ id }) => id)).toEqual([200, 202]);
  expect(paths(fetch).filter((p) => p.endsWith("/plans"))).toHaveLength(1);
  expect(result.gaps).toEqual([]);
});

it("CR-023 关联缺陷显示禅道指派，不从需求猜人，反馈者卡片不带缺陷处理人", async () => {
  const issue = {
    id: 81,
    product: 29,
    story: 31,
    severity: 2,
    status: "active",
    title: "示例问题",
  };
  const { service } = setup({
    bugs: [
      {
        ...issue,
        assignedTo: {
          account: "dev",
          email: "not-exposed",
          password: "not-exposed",
        },
      },
      { ...issue, id: 82 },
    ],
  });
  const result = getStoryProgressOutputSchema.parse(
    await service.getStoryProgress({ storyId: 31 }),
  );
  if (!("related" in result.data)) throw new Error("缺关联");
  expect(result.data.related.bugs[0]).toMatchObject({
    status: "active",
    assignedTo: { account: "dev", untrusted: true },
  });
  expect(result.data.related.bugs[1]?.assignedTo).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain("not-exposed");
  const own = setup({
    account: "design",
    bugs: [{ ...issue, assignedTo: "dev" }],
  });
  const limited = await own.service.getStoryProgress(
    { storyId: 31, format: "card" },
    { raisedByMe: true },
  );
  if (!("related" in limited.data)) throw new Error("缺关联");
  expect(limited.data.related.bugs[0]?.assignedTo).toBeUndefined();
});

it("CR-024 首批不提供总数，索引命中仍须重新验证详情", async () => {
  const stories = Array.from({ length: 20 }, (_, i) => ({
    ...story,
    id: 700 + i,
    executions: [],
    openedDate: "2026-11-02 11:00:00",
  }));
  const input = { firstBatch: true, pageOnly: true, status: ["all"], limit: 2 };
  const { service, fetch } = setup({
    fresh: true,
    stories,
    tasks: [],
    useCache: true,
  });
  const result = await service.queryStories(input, "2026-11");
  expect(result.truncated).toBe(true);
  expect(result.data.total).toBeUndefined();
  expect(result.data.hasMore).toBeUndefined();
  expect(result.data.items.map((x) => x.id)).toEqual([700, 701]);
  expect(paths(fetch)).not.toContain("/api.php/v1/stories/712");
  const denied = setup({
    fresh: true,
    stories,
    tasks: [],
    useCache: true,
    detailStatus: { 700: 403 },
  });
  const next = await denied.service.queryStories(input, "2026-11");
  expect(next.data.items.some((x) => x.id === 700)).toBe(false);
  expect(next.completeness).toBe("partial");
  await expect(
    service.queryStories({ ...input, page: 2 }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
});
it("CR-024 最近提出的首批只验证个人贡献，不扫描所有产品需求", async () => {
  const own = { ...story, openedBy: "dev", openedDate: "2026-11-02 11:00:00" };
  const { service, fetch } = setup({
    fresh: true,
    stories: [own],
    myContributions: [own],
  });
  const r = await service.getMyWork(
    { homeView: "recent", markSeen: false },
    "2026-11",
  );
  expect(r.data.raised.map((x) => x.id)).toEqual([31]);
  expect(r.truncated).toBe(true);
  expect(paths(fetch).some((x) => x.endsWith("/stories"))).toBe(false);
});

it("CR-025 本人没有配置主管团队时按配置缺失提示，不误作对象撤权", async () => {
  const { service } = setup({ account: "other" });
  await expect(service.getTeamWork({ view: "overdue" })).rejects.toMatchObject({
    code: "NOT_FOUND",
    details: { reasonCode: "no_managed_team" },
  });
});

it("CR-026 阶段不明的授权任务仍可核对，取消关闭单独标明并保留原状态", async () => {
  const { service } = setup({
    account: "design",
    stories: [story],
    bugs: [],
    currentExecution: { ...execution, name: "迭代" },
    tasks: [
      { ...task, id: 11, type: "misc", name: "待核实", status: "doing" },
      {
        ...task,
        id: 12,
        name: "【研发】关闭",
        status: "closed",
        closedReason: "cancel",
      },
    ],
  });
  const result = getStoryProgressOutputSchema.parse(
    await service.getStoryProgress({ storyId: 31 }),
  );
  const { data } = result;
  const legacy = legacyStoryProgress(result).data;
  if (!("stages" in legacy)) throw new Error("旧版缺少需求详情");
  expect(legacy).not.toHaveProperty("unclassifiedTasks");
  expect(legacy).not.toHaveProperty("lifecycle");
  const legacyTasks = legacy.stages.flatMap((stage) => stage.tasks);
  expect(legacyTasks).toMatchObject([{ id: 12, status: "closed" }]);
  expect(legacyTasks[0]).not.toHaveProperty("cancelled");
  if (!("stages" in data)) throw Error("未返回详情");
  expect(data.unclassifiedTasks).toMatchObject([
    { id: 11, name: "待核实", untrusted: true },
  ]);
  expect(data.stages.flatMap((s) => s.tasks)).toMatchObject([
    { id: 12, status: "closed", cancelled: true },
  ]);
  expect(data.lifecycle?.find((s) => s.step === "finish")).toMatchObject({
    state: "unverified",
    fact: expect.stringContaining("0/1"),
  });
});

it("CR-026 详情生命周期分别核对提报、移交、拆解、实际完工、验收与关闭", async () => {
  const { service } = setup({
    stories: [{ ...story, assignedDate: "2026-11-24 10:00:00" }],
    bugs: [],
    tasks: [
      {
        ...task,
        id: 10,
        name: "【研发】父任务",
        isParent: true,
        parent: 0,
        status: "done",
      },
      { ...task, id: 11, name: "【研发】查询", parent: 10, status: "done" },
      { ...task, id: 12, name: "【测试】查询", status: "done" },
      { ...task, id: 13, name: "【验收】查询", status: "done" },
    ],
  });
  const result = getStoryProgressOutputSchema.parse(
    await service.getStoryProgress({ storyId: 31 }),
  );
  const lifecycle =
    "lifecycle" in result.data ? result.data.lifecycle : undefined;
  if (!lifecycle) throw new Error("未返回生命周期核对");
  const byStep = Object.fromEntries(lifecycle.map((step) => [step.step, step]));
  expect(byStep.raised).toMatchObject({
    state: "done",
    fact: expect.stringContaining("提出人 design"),
  });
  expect(byStep.handoff).toMatchObject({
    state: "done",
    fact: expect.stringContaining("接收研发主管"),
  });
  expect(byStep.decompose).toMatchObject({
    state: "done",
    fact: expect.stringContaining("已建 3 项叶子任务"),
  });
  expect(byStep.finish).toMatchObject({
    state: "done",
    fact: "叶子任务完成 3/3",
  });
  expect(byStep.acceptance).toMatchObject({
    state: "unverified",
    fact: "验收任务已完成（1/1）",
    reason: expect.stringContaining("不能代替反馈人确认"),
  });
  expect(byStep.close).toMatchObject({ state: "pending" });
});

it("CR-026 已关闭但缺必需阶段证据时生命周期仍标待核实，不把关闭当验收", async () => {
  const { service } = setup({
    stories: [{ ...story, status: "closed" }],
    bugs: [],
    tasks: [{ ...task, id: 11, name: "【研发】查询", status: "done" }],
  });
  const result = await service.getStoryProgress({ storyId: 31 });
  const lifecycle =
    "lifecycle" in result.data ? result.data.lifecycle : undefined;
  if (!lifecycle) throw new Error("未返回生命周期核对");
  const byStep = Object.fromEntries(lifecycle.map((step) => [step.step, step]));
  expect(byStep.finish).toMatchObject({
    state: "pending",
    reason: expect.stringContaining("仍有必需阶段"),
    fact: "叶子任务完成 1/1",
  });
  expect(byStep.acceptance).toMatchObject({ state: "pending" });
  expect(byStep.close).toMatchObject({
    state: "unverified",
    fact: "已关闭（完成证据不足）",
    reason: "关闭时测试、验收阶段尚未完成",
  });
});

it.each(["doing", "done", "cancel"])(
  "CR-026 研发需求下未归入适用阶段的设计叶子 %s 与关闭证据一致",
  async (status) => {
    const { service } = setup({
      stories: [{ ...story, status: "closed" }],
      bugs: [],
      tasks: ["研发", "测试", "验收", "设计"].map((stage, index) => ({
        ...task,
        id: index + 11,
        name: "【" + stage + "】查询",
        status: index === 3 ? status : "done",
      })),
    });
    const { data } = await service.getStoryProgress({ storyId: 31 });
    if (!("lifecycle" in data)) throw Error("未返回生命周期");
    const state = status === "cancel" ? "done" : "unverified";
    expect(data.unclassifiedTasks).toMatchObject([{ id: 14, stage: "design" }]);
    expect(data.progress.value).toBe(
      status === "cancel" ? "已完成" : "已关闭·证据缺失",
    );
    for (const step of ["decompose", "finish", "close"])
      expect(data.lifecycle?.find((row) => row.step === step)?.state).toBe(
        state,
      );
  },
);

it("CR-026 任务列表被截断时生命周期标待核实", async () => {
  const { service, fetch } = setup({ bugs: [] });
  const previous = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (input, init) => {
    if (new URL(String(input)).pathname.endsWith("/executions/7/tasks"))
      return Response.json({
        tasks: [{ ...task, status: "done" }],
        total: 1,
        scopeIncomplete: true,
      });
    return previous(input, init);
  });
  const result = await service.getStoryProgress({ storyId: 31 });
  const lifecycle =
    "lifecycle" in result.data ? result.data.lifecycle : undefined;
  if (!lifecycle) throw new Error("未返回生命周期核对");
  const byStep = Object.fromEntries(lifecycle.map((step) => [step.step, step]));
  expect(byStep.finish).toMatchObject({
    state: "unverified",
    reason: "任务读取不完整，实际完工待核实",
  });
  expect(byStep.acceptance).toMatchObject({ state: "unverified" });
});
