import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  createZentaoReadClient,
  createScopedCollectorClient,
  preferDatabaseOverview,
  withDatabaseQuery,
  afterDatabaseCheck,
  verifyDatabaseQuery,
  withIsolatedDatabaseQuery,
  withNativeWriteChecks,
} from "../../src/api/client.ts";
import { teamConfigSchema } from "../../src/core/config.ts";
import { openLocalStore } from "../../src/core/store/index.ts";
import { ManagementService } from "../../src/services/management.ts";
import { DirectoryService } from "../../src/services/directory.ts";
import { TrackingService } from "../../src/services/tracking.ts";
import { RiskService } from "../../src/services/risk.ts";
import { listProducts } from "../../src/api/product.ts";
import { listExecutionTasks, getTaskDetail } from "../../src/api/task.ts";
import { listPlanStories, listProductPlans } from "../../src/api/plan.ts";
import { listMyWork } from "../../src/api/my.ts";
import { listProductReleases } from "../../src/api/release.ts";
import { listProductRequirements } from "../../src/api/requirement.ts";
import {
  getTaskExecutionTeam,
  getTaskProjectProducts,
} from "../../src/api/task-write.ts";
import { listProductBugs, listProjectBugs } from "../../src/api/bug.ts";
import { listReleases } from "../../src/api/release.ts";
import { listProductStories } from "../../src/api/story.ts";
import {
  listExecutions,
  listExecutionsIncludingClosed,
  listProjects,
} from "../../src/api/execution.ts";
import { getStoryDetail, getStoryDetailV2 } from "../../src/api/story.ts";
import { getCurrentUser } from "../../src/api/org.ts";

vi.unmock("../../src/api/internal/database-query.ts");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const product = { id: 29, name: "合成产品", status: "normal", deleted: false };
function setup(change?: (part: string, data: Record<string, unknown>) => void) {
  const calls: string[] = [];
  const requests: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(String(input));
      const part = url.searchParams.get("part") ?? url.pathname;
      calls.push(part);
      requests.push(url);
      if (url.pathname === "/api.php/v1/user")
        return Response.json({
          profile: {
            id: 1,
            account: "reader",
            realname: "员工",
            role: "dev",
            dept: 0,
          },
        });
      if (
        url.pathname !== "/api.php/v2/my/bztquery" &&
        url.pathname !== "/api.php/v2/my/bztcollect"
      )
        return Response.json({}, { status: 404 });
      const payload: Record<string, unknown> = {
        products: [product],
        projects: [{ id: 8, name: "项目", status: "doing" }],
      };
      const data: Record<string, unknown> = {
        version: 1,
        account: "reader",
        viewer: 1,
        part,
        revision: "a".repeat(64),
        complete: true,
        payload,
      };
      change?.(part, data);
      return Response.json(data, { status: Number(data.httpStatus ?? 200) });
    }),
  );
  const client = createZentaoReadClient({
    baseUrl: "https://fixture.example/",
    account: "reader",
    token: "test-opaque",
    clock: Date.now,
    logSink: () => {},
  });
  return { calls, client, requests };
}
it("CR-025 AC-26 同一查询的多页和同组并发读取仅取一次，返回前复核授权，下一次重新读取", async () => {
  const { calls, client } = setup();
  const query = () =>
    withDatabaseQuery(() =>
      Promise.all([listProducts(client), listProjects(client)]),
    );
  const [products, projects] = await query();
  expect(products.items.map((p) => p.id)).toEqual([29]);
  expect(projects.items.map((p) => p.id)).toEqual([8]);
  expect(calls).toEqual(["catalog", "check"]);
  await query();
  expect(calls).toEqual(["catalog", "check", "catalog", "check"]);
});
it.each(["revision", "viewer", "account", "part", "complete"])(
  "CR-025 最后复核 %s 变化不交付",
  async (key) => {
    const { client } = setup((p, d) => {
      if (p === "check")
        d[key] =
          key === "viewer" ? 2 : key === "complete" ? false : "b".repeat(64);
    });
    await expect(
      withDatabaseQuery(() => listProducts(client)),
    ).rejects.toThrow();
  },
);
it("CR-025 数据库投影不全时不能改走逐条 API 或把缺失判为空集", async () => {
  const { client, calls } = setup((_, d) => {
    d.payload = {};
  });
  await expect(withDatabaseQuery(() => listProducts(client))).rejects.toThrow();
  expect(calls).not.toContain("/api.php/v1/products");
  await expect(
    withDatabaseQuery(() => getStoryDetail(client, 15)),
  ).rejects.toThrow();
  expect(calls).not.toContain("/api.php/v1/stories/15");
});
it("CR-025 本机写前核验仅在执行范围内直接读回原生对象，不能改变后续业务查询", async () => {
  const { client, calls } = setup(seed);
  await expect(
    withNativeWriteChecks(() => getStoryDetail(client, 15)),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(calls).toEqual(["/api.php/v1/stories/15"]);
  await withDatabaseQuery(() => listProducts(client));
  expect(calls.slice(1)).toEqual(["catalog", "check"]);
});
it("CR-025 身份读取保留原生会话校验", async () => {
  const { client, calls } = setup();
  expect((await getCurrentUser(client)).account).toBe("reader");
  expect(calls).toEqual(["/api.php/v1/user"]);
});

const story = {
  id: 15,
  product: 29,
  type: "story",
  title: "合成需求",
  status: "active",
  version: 1,
};
const execution = {
  id: 81,
  project: 8,
  name: "迭代",
  type: "sprint",
  status: "doing",
  begin: null,
  end: null,
};
const task = {
  id: 70,
  project: 8,
  execution: 81,
  story: 15,
  parent: 0,
  isParent: 0,
  name: "工作项",
  type: "devel",
  mode: "",
  status: "doing",
  estimate: 4,
  consumed: 2,
  left: 2,
  deadline: null,
  estStarted: null,
  deleted: false,
};
function seed(part: string, d: Record<string, unknown>) {
  const groups: Record<string, unknown> = {
    catalog: {
      products: [product],
      executions: [execution],
      productScopes: [{ id: 29 }],
      taskScopes: [{ id: 81 }],
      teamScopes: [{ id: 81 }],
      projectScopes: [{ id: 8 }],
      incomplete: [],
    },
    stories: { stories: [story], types: [{ type: "story" }] },
    details: {
      details: [
        {
          id: 15,
          type: "story",
          product: 29,
          version: 1,
          unverifiedExecutions: true,
          executions: [],
          tasks: [],
          actions: [],
          bugs: [],
          relations: [],
        },
      ],
    },
    tasks: { tasks: [task], incomplete: [{ execution: 81 }] },
    taskDetails: {
      details: [{ id: 70, execution: 81, story: 15, actions: [], team: [] }],
    },
    mine: {
      incomplete: [],
      task_assignedTo: [task],
      unverifiedTasks: [{ incomplete: true }],
      counts: [{ task: 1 }],
    },
    releases: {
      incomplete: [],
      releases: [
        { id: 1, name: "发布", product: 29, build: { id: 15 } },
        { id: 1, name: "发布", product: 29, build: { id: 16 } },
      ],
    },
    plans: {
      plans: [{ id: 23, product: 29, deleted: false }],
      links: [{ plan: 23, story: 15 }],
    },
  };
  d.payload = groups[part] ?? {};
}
it("CR-025 无法核实部分执行时保留已授权的兄弟任务与缺口", async () => {
  const { client } = setup(seed);
  const result = await withDatabaseQuery(() => listExecutionTasks(client, 81));
  expect(result.truncated).toBe(true);
  expect(result).toMatchObject({ scopeIncomplete: true });
  expect(result.items.map((r) => r.id)).toEqual([70]);
  const mine = await withDatabaseQuery(() =>
    listMyWork(client, { mode: "task", browseType: "assignedTo" }),
  );
  expect(mine.items.map((r) => r.id)).toEqual([70]);
  expect(mine.truncated).toBe(true);
  expect(
    await withDatabaseQuery(() => getStoryDetail(client, 15)),
  ).toMatchObject({ id: 15, unverifiedExecutions: true });
});
it("CR-025 未获用户需求权限不交付空列表，执行范围和计划关系独立核对", async () => {
  const { client } = setup(seed);
  await expect(
    withDatabaseQuery(() => listProductRequirements(client, 29)),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  await expect(
    withDatabaseQuery(() => listExecutionTasks(client, 82)),
  ).rejects.toThrow();
  expect(
    (
      await withDatabaseQuery(() =>
        listPlanStories(client, { id: 23, product: 29 }),
      )
    ).items[0]?.id,
  ).toBe(15);
});
it("CR-025 不交付明细批次间已迁移执行或更换需求的任务", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "taskDetails")
      d.payload = { details: [{ id: 70, execution: 82, story: 15 }] };
  });
  await expect(
    withDatabaseQuery(() => getTaskDetail(client, 70)),
  ).rejects.toThrow();
});
it("CR-025 构建展开行不能代替发布总数，单个发布应带齐构建", async () => {
  const { client } = setup(seed);
  const releases = await withDatabaseQuery(() =>
    listProductReleases(client, 29, { pageSize: 1 }),
  );
  expect(releases.truncated).toBe(false);
  expect(releases.items).toMatchObject([{ id: 1, buildIds: [15, 16] }]);
});
it("CR-025 原生登录成功也不能使非法编号、未知字段或迟到结果绕过核实", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "tasks")
      d.payload = {
        tasks: [{ ...task, password: "forbidden", users: ["ignored"] }],
        incomplete: [],
      };
  });
  const result = await withDatabaseQuery(() => listExecutionTasks(client, 81));
  expect(JSON.stringify(result)).not.toMatch(/forbidden|ignored/u);
  await expect(
    withDatabaseQuery(() => getStoryDetail(client, -1)),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  let authorized = true;
  await expect(
    withDatabaseQuery(async () => {
      await getTaskDetail(client, 70, { isAuthorized: () => authorized });
      authorized = false;
    }),
  ).rejects.toMatchObject({ code: "AUTH_FAILED" });
});

it("CR-025 发送前独立复核不复用扫描批次，先复核再提交且无需重复末尾请求", async () => {
  const { client, calls } = setup();
  await withDatabaseQuery(async () => {
    await listProducts(client);
    await withIsolatedDatabaseQuery(() => listProducts(client));
    await listProducts(client);
    await verifyDatabaseQuery();
  });
  expect(calls).toEqual(["catalog", "catalog", "check", "check"]);
});
it("CR-025 同轮任一读取范围被撤销都不允许提交结果", async () => {
  const { client } = setup(seed);
  let allowed = true;
  await expect(
    withDatabaseQuery(async () => {
      await getTaskDetail(client, 70, { isAuthorized: () => allowed });
      await listProducts(client);
      allowed = false;
    }),
  ).rejects.toMatchObject({ code: "AUTH_FAILED" });
});

it("CR-025 复核发现同一请求中范围改变，聚合层即使捕获对象错误也不能交付前一批数据", async () => {
  const { client } = setup((part, d) => {
    if (part === "tasks") d.httpStatus = 409;
    else seed(part, d);
  });
  await expect(
    withDatabaseQuery(async () => {
      const products = await listProducts(client);
      await listExecutionTasks(client, 81).catch(() => undefined);
      return products;
    }),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
});
it("CR-025 投影批次入内存前按分组深层剥离非契约字段，嵌套标量不可夹带对象", async () => {
  const { databasePayload } = await import("../../src/core/dto/database.ts");
  const payload = databasePayload.taskDetails.parse({
    details: [
      {
        id: 1,
        users: {},
        actions: [
          {
            id: 1,
            password: "forbidden",
            history: [{ field: "deadline", raw: "forbidden" }],
          },
        ],
        team: [{ account: "reader", email: "forbidden" }],
      },
    ],
    users: [{ hash: "forbidden" }],
  });
  expect(payload).toEqual({
    details: [
      {
        id: 1,
        actions: [{ id: 1, history: [{ field: "deadline" }] }],
        team: [{ account: "reader" }],
      },
    ],
  });
  expect(
    databasePayload.tasks.safeParse({
      tasks: [{ id: 1, name: { password: "forbidden" } }],
    }).success,
  ).toBe(false);
  expect(databasePayload.check.parse({ users: ["ignored"] })).toEqual({});
});

it("CR-025 撤权后拒绝把角色和检索提示写回本地索引", async () => {
  const save = vi.fn();
  const { client } = setup((part, data) => {
    if (part === "check") data.revision = "b".repeat(64);
  });
  await expect(
    withDatabaseQuery(async () => {
      await listProducts(client);
      afterDatabaseCheck(save);
    }),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(save).not.toHaveBeenCalled();
  const current = setup().client;
  await withDatabaseQuery(async () => {
    await listProducts(current);
    afterDatabaseCheck(save);
    expect(save).not.toHaveBeenCalled();
  });
  expect(save).toHaveBeenCalledOnce();
});

it("CR-025 产品、项目与迭代列表权限独立于具体功能授权，已知编号读仍复核范围", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "catalog")
      d.payload = {
        products: null,
        projects: null,
        executions: null,
        productScopes: [{ id: 29 }],
        taskScopes: [{ id: 81 }],
        teamScopes: [{ id: 81 }],
        teams: [{ execution: 81, account: "reader" }],
        projectBindings: [
          {
            id: 8,
            multiple: true,
            deleted: false,
            status: "doing",
            products: [29],
          },
        ],
      };
  });
  await expect(listProducts(client)).rejects.toMatchObject({
    code: "PERMISSION_DENIED",
  });
  await expect(listExecutions(client)).rejects.toMatchObject({
    code: "PERMISSION_DENIED",
  });
  await expect(listProjects(client)).rejects.toMatchObject({
    code: "PERMISSION_DENIED",
  });
  expect((await listProductStories(client, 29)).items.map((r) => r.id)).toEqual(
    [15],
  );
  expect((await listExecutionTasks(client, 81)).items.map((r) => r.id)).toEqual(
    [70],
  );
  expect(await getTaskExecutionTeam(client, 81)).toEqual(["reader"]);
  expect(await getTaskProjectProducts(client, 8)).toEqual([29]);
  await expect(getTaskExecutionTeam(client, 82)).rejects.toThrow();
  await expect(listProductStories(client, 30)).rejects.toThrow();
});
it("CR-025 重置项目功能权限后拒绝迭代团队和列表，不能凭目录行越过单项限制", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "catalog")
      d.payload = {
        products: [product],
        executions: [execution],
        taskScopes: [],
        teamScopes: [],
        teams: [],
      };
  });
  await expect(getTaskExecutionTeam(client, 81)).rejects.toThrow();
  await expect(listExecutionTasks(client, 81)).rejects.toThrow();
});
it("CR-025 执行 v2 默认只含未完结，v1 核对已关闭执行，不能截断关联", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "catalog")
      d.payload = {
        executions: [
          execution,
          { ...execution, status: "closed", id: 82 },
          { ...execution, status: "done", id: 83 },
        ],
        incomplete: [],
      };
  });
  expect((await listExecutions(client)).items.map((r) => r.id)).toEqual([81]);
  expect(
    (await listExecutionsIncludingClosed(client)).items.map((r) => r.id),
  ).toEqual([81, 82, 83]);
});
it("CR-025 原生用户需求缺省全量，显式筛选未关闭，保留已关闭与可见祖先链", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "stories")
      d.payload = {
        stories: [
          { ...story, type: "requirement" },
          {
            ...story,
            id: 9,
            parent: [3, 4],
            type: "requirement",
            status: "closed",
          },
        ],
        types: [{ type: "requirement" }],
      };
  });
  expect(
    (await listProductRequirements(client, 29)).items.map((r) => r.id),
  ).toEqual([15, 9]);
  expect(
    (await listProductRequirements(client, 29, "unclosed")).items.map(
      (r) => r.id,
    ),
  ).toEqual([15]);
  expect(
    (await listProductRequirements(client, 29, "all")).items[1],
  ).toMatchObject({ id: 9, parentIds: [3, 4] });
});
it("CR-025 受限构建影响发布和 Bug 证据，不能把已读取的分页误认为全量", async () => {
  const { client } = setup((p, d) => {
    seed(p, d);
    if (p === "releases")
      Object.assign(d.payload as object, { incomplete: [{ product: 29 }] });
    if (p === "bugs")
      d.payload = {
        bugs: [],
        projectBugs: [],
        incomplete: [{ product: 29 }],
        projectIncomplete: [{ project: 8 }],
      };
    if (p === "mine")
      d.payload = {
        counts: [{ bug: 0, story: 0 }],
        incomplete: [{ key: "bug_assignedTo" }],
        bug_assignedTo: [],
        story_assignedTo: [],
      };
  });
  for (const r of await withDatabaseQuery(() =>
    Promise.all([
      listReleases(client, 29),
      listProductReleases(client, 29, { pageSize: 1 }),
      listProductBugs(client, 29),
      listProjectBugs(client, 8),
      listMyWork(client, { mode: "bug", browseType: "assignedTo" }),
    ]),
  ))
    expect(r.truncated).toBe(true);
  expect(
    (await listMyWork(client, { mode: "story", browseType: "assignedTo" }))
      .truncated,
  ).toBe(false);
});

it("CR-025 采集按纳管项目和产品取交集，不借用个人权限，复核带相同范围", async () => {
  const { client, requests } = setup(seed);
  const collector = createScopedCollectorClient(client, {
    projects: [8],
    products: [29, 30],
  });
  await withDatabaseQuery(async () => {
    await listExecutions(collector);
    await listExecutionTasks(collector, 81);
    await getTaskDetail(collector, 70);
    await expect(listProductStories(collector, 29)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await listProducts(client);
  });
  const limited = requests.filter((url) =>
    url.pathname.endsWith("/bztcollect"),
  );
  expect(limited.map((u) => u.searchParams.get("part")).sort()).toEqual([
    "catalog",
    "check",
    "taskDetails",
    "tasks",
  ]);
  expect(
    limited.every(
      (u) =>
        u.searchParams.get("products") === "29.30" &&
        u.searchParams.get("projects") === "8",
    ),
  ).toBe(true);
  expect(
    requests
      .filter((url) => url.pathname.endsWith("/bztquery"))
      .map((u) => u.searchParams.get("part")),
  ).toEqual(["catalog", "check"]);
});

it("CR-025 v1 时间与原生时区一致，v2 计划和个人条目保留团队时区语义", async () => {
  const local = "2026-12-31 18:00:00",
    iso = "2026-12-31T18:00:00Z";
  const { client } = setup((part, d) => {
    seed(part, d);
    const data = d.payload as Record<string, unknown>;
    const times = { openedDate: local, utc: { openedDate: iso } };
    if (part === "stories") data.stories = [{ ...story, ...times }];
    if (part === "tasks") data.tasks = [{ ...task, ...times }];
    if (part === "mine")
      data.task_assignedTo = [{ ...task, openedDate: local }];
    if (part === "catalog") data.executions = [{ ...execution, delay: 11 }];
  });
  const [stories, tasks, personal, executions] = await withDatabaseQuery(() =>
    Promise.all([
      listProductStories(client, 29),
      listExecutionTasks(client, 81),
      listMyWork(client, { mode: "task", browseType: "assignedTo" }),
      listExecutions(client),
    ]),
  );
  for (const list of [stories, tasks])
    expect(list.items[0]?.openedDate).toBe(Date.parse(iso));
  expect(personal.items[0]).toMatchObject({
    openedDate: Date.parse("2026-12-31T10:00:00Z"),
  });
  expect(executions.items[0]?.delay).toBe(11);
});

it("CR-025 子计划内有未授权关联时保留计划树、标明缺口，超过 100 个根计划仍可访问", async () => {
  const { client } = setup((part, d) => {
    seed(part, d);
    if (part === "plans")
      d.payload = {
        plans: Array.from({ length: 202 }, (_, i) => ({
          id: i + 1,
          product: 29,
          parent: i % 2 === 0 ? 0 : i,
          title: "合成计划",
          status: "wait",
          begin: null,
          end: null,
          deleted: false,
          incomplete: i === 201,
        })),
        links: [],
      };
  });
  const result = await withDatabaseQuery(() => listProductPlans(client, 29));
  expect(result.items).toHaveLength(101);
  expect(result.items[100]?.children[0]?.id).toBe(202);
  expect(result.truncated).toBe(true);
});

it("CR-025 列表和个人任务不能丢失用于判断阶段的任务说明", async () => {
  const { client } = setup((part, d) => {
    seed(part, d);
    const payload = d.payload as Record<string, unknown>;
    if (part === "tasks" || part === "mine")
      payload[part === "mine" ? "task_assignedTo" : "tasks"] = [
        { ...task, desc: "阶段标记" },
      ];
  });
  const result = await withDatabaseQuery(() =>
    Promise.all([
      listExecutionTasks(client, 81),
      listMyWork(client, { mode: "task", browseType: "assignedTo" }),
    ]),
  );
  for (const list of result)
    expect(list.items[0]).toMatchObject({ desc: "阶段标记" });
});

it.each(["", "-empty"])(
  "CR-025 两个入口的脱敏数据集可通过实际投影 %s",
  async (suffix) => {
    const fixture = (name: string) => {
      const data = JSON.parse(
        readFileSync(
          new URL(
            `../fixtures/zentao-22.6/database/${name}${suffix}.json`,
            import.meta.url,
          ),
          "utf8",
        ),
      ) as { endpoint: string; status: number; body: Record<string, unknown> };
      expect(data).toMatchObject({ endpoint: name, status: 200 });
      return data.body;
    };
    const catalog = fixture("database-catalog");
    const tasks = fixture("database-collector");
    const { client } = setup((part, d) => {
      seed(part, d);
      if (part === "catalog") Object.assign(d.payload as object, catalog);
      if (part === "tasks") d.payload = tasks;
    });
    const collector = createScopedCollectorClient(client, {
      products: [29],
      projects: [8],
    });
    const [visible, assigned] = await withDatabaseQuery(async () => {
      await listExecutions(collector);
      return Promise.all([
        listProducts(client),
        listExecutionTasks(collector, 81),
      ]);
    });
    expect(visible.items.map((v) => v.id)).toEqual(suffix ? [] : [29]);
    expect(assigned.items.map((v) => v.id)).toEqual(suffix ? [] : [70]);
  },
);

function grouped(part: string, d: Record<string, unknown>) {
  const names =
    part === "overview"
      ? ["catalog", "directory", "stories", "plans", "details"]
      : part === "progress"
        ? ["tasks", "bugs"]
        : undefined;
  if (!names) return seed(part, d);
  const data: Record<string, unknown> = {};
  for (const name of names) {
    const sub: Record<string, unknown> = {};
    seed(name, sub);
    data[name] = sub.payload;
  }
  if (part === "overview")
    data.plans = {
      plans: [
        {
          id: 23,
          product: 29,
          parent: 0,
          title: "计划",
          status: "wait",
          begin: "2026-12-01",
          end: "2026-12-31",
          deleted: false,
        },
      ],
      links: [],
    };
  if (part === "progress") {
    data.tasks = {
      tasks: [
        { ...task, team: [{ account: "worker", status: "doing" }] },
        { ...task, id: 71, parent: 70, team: [] },
      ],
      incomplete: [],
    };
    data.bugs = null;
  }
  d.payload = data;
}
it("CR-025 完整台账只取两个同会话批次，父子核对不拉全部操作历史，按需获取操作仍有证据", async () => {
  const { client, calls } = setup(grouped);
  await withDatabaseQuery(async () => {
    preferDatabaseOverview();
    await Promise.all([
      listProducts(client),
      listProductStories(client, 29),
      listProductPlans(client, 29),
    ]);
    const family = await getTaskDetail(client, 70, { familyOnly: true });
    expect(family.team.map((r) => r.account)).toEqual(["worker"]);
    expect(family.children.map((r) => r.id)).toEqual([71]);
    expect(family.actionsPresent).toBe(false);
    expect(calls).toEqual(["overview", "progress"]);
    expect((await getTaskDetail(client, 70)).actionsPresent).toBe(true);
  });
  expect(calls).toEqual(["overview", "progress", "taskDetails", "check"]);
});
it("CR-025 合批后单项无权不隐去其他结果，缺键和修订变更仍不能交付", async () => {
  let testCase = 0;
  const { client, calls } = setup((part, d) => {
    grouped(part, d);
    const payload = d.payload as Record<string, unknown>;
    if (part === "overview") {
      if (testCase === 0) payload.plans = null;
      if (testCase === 1) delete payload.stories;
    }
    if (testCase === 2 && part === "progress") d.revision = "b".repeat(64);
  });
  await withDatabaseQuery(async () => {
    preferDatabaseOverview();
    expect((await listProducts(client)).items).toHaveLength(1);
    await expect(listProductPlans(client, 29)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  });
  expect(calls).toEqual(["overview", "check"]);
  testCase = 1;
  await expect(
    withDatabaseQuery(async () => {
      preferDatabaseOverview();
      return listProducts(client);
    }),
  ).rejects.toMatchObject({ code: "ZENTAO_SCHEMA_MISMATCH" });
  testCase = 2;
  await expect(
    withDatabaseQuery(async () => {
      preferDatabaseOverview();
      await listProducts(client);
      await listExecutionTasks(client, 81).catch(() => {});
    }),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
});

it("CR-025 当前页之外的可见父任务补名称，详情及同页任务不附加前缀", async () => {
  const { client } = setup((part, d) => {
    seed(part, d);
    if (part === "tasks")
      (d.payload as Record<string, unknown>).tasks = [
        {
          ...task,
          name: "child",
          executionName: "子任务",
          parent: 71,
          status: "wait",
        },
        { ...task, name: "父任务", id: 71, isParent: true, status: "done" },
      ];
  });
  await withDatabaseQuery(async () => {
    expect(
      (await listExecutionTasks(client, 81, "wait")).items[0]?.name,
    ).toEqual("父任务 / 子任务");
    expect((await listExecutionTasks(client, 81)).items[0]?.name).toEqual(
      "子任务",
    );
    expect((await getTaskDetail(client, 70)).name).toEqual("child");
  });
});

it("CR-025 执行列表按变更前状态筛选、按当前成员显示指派，详情保持原生指派", async () => {
  const { client } = setup((part, d) => {
    seed(part, d);
    if (part === "tasks")
      (d.payload as Record<string, unknown>).tasks = [
        {
          ...task,
          mode: "multi",
          assignedTo: "original",
          executionAssignedTo: "reader",
          filterStatus: "wait",
          status: "changed",
        },
        {
          ...task,
          id: 71,
          mode: "multi",
          assignedTo: "other",
          executionAssignedTo: null,
          filterStatus: "done",
          status: "changed",
        },
      ];
  });
  await withDatabaseQuery(async () => {
    expect((await listExecutionTasks(client, 81, "wait")).items).toMatchObject([
      { id: 70, status: "changed", assignedTo: "reader" },
    ]);
    expect(
      (await listExecutionTasks(client, 81, "undone")).items.map((i) => i.id),
    ).toEqual([70]);
    expect((await listExecutionTasks(client, 81)).items[1]).toMatchObject({
      assignedTo: null,
    });
    expect(await getTaskDetail(client, 70)).toMatchObject({
      id: 70,
      assignedTo: "original",
      status: "changed",
    });
  });
});

it("CR-025 任务的 v1 单账号仅替换已核实字段，个人工作保留原值", async () => {
  const { client } = setup((part, d) => {
    seed(part, d);
    const t = {
      ...task,
      assignedTo: "closed",
      openedBy: ",dev",
      finishedBy: "dev,po",
      v1Accounts: {
        assignedTo: null,
        openedBy: "dev",
        finishedBy: null,
        execution: 723,
        story: 91,
      },
    };
    const data = d.payload as Record<string, unknown>;
    if (part === "tasks") data.tasks = [t];
    if (part === "mine") data.task_assignedTo = [t];
    if (part === "details")
      data.details = [
        {
          ...(data.details as object[])[0],
          tasks: [{ ...t, v1Accounts: { assignedTo: null, id: 651 } }],
        },
      ];
  });
  await withDatabaseQuery(async () => {
    const expected = {
      id: 70,
      execution: 81,
      story: 15,
      assignedTo: null,
      openedBy: "dev",
      finishedBy: null,
    };
    expect((await listExecutionTasks(client, 81)).items[0]).toMatchObject(
      expected,
    );
    expect(await getTaskDetail(client, 70)).toMatchObject(expected);
    expect((await getStoryDetail(client, 15)).tasks?.[0]).toMatchObject({
      id: 70,
      assignedTo: null,
    });
    expect(
      (await listMyWork(client, { mode: "task", browseType: "assignedTo" }))
        .items[0],
    ).toMatchObject({ assignedTo: "closed" });
  });
});

it("CR-025 v1 需求使用原生用户字段映射，v2 与个人工作保留本身的账号口径", async () => {
  const { client } = setup((part, d) => {
    seed(part, d);
    if (part === "stories")
      d.payload = {
        types: [{ type: "story" }],
        stories: [
          {
            ...story,
            assignedTo: "closed",
            reviewedBy: ",worker",
            v1Accounts: {
              id: 999,
              product: 199,
              assignedTo: null,
              reviewedBy: "worker",
              extra: "hidden",
            },
          },
        ],
      };
  });
  await withDatabaseQuery(async () => {
    const list = await listProductStories(client, 29);
    expect(list.items[0]).toMatchObject({
      id: 15,
      product: 29,
      assignedTo: null,
      reviewedBy: "worker",
    });
    expect(await getStoryDetail(client, 15)).toMatchObject({
      id: 15,
      product: 29,
      assignedTo: null,
      reviewedBy: "worker",
    });
    const raw = await getStoryDetailV2(client, 15);
    expect(raw.story).toMatchObject({
      id: 15,
      product: 29,
      assignedTo: "closed",
      reviewedBy: ",worker",
    });
  });
});

it("CR-025 全量台账并行发起两组查询，即使尚未消费第二组也不能在范围变更后返回", async () => {
  const { client, calls } = setup((p, d) => {
    grouped(p, d);
    if (p === "progress") d.revision = "d".repeat(64);
  });
  await expect(
    withDatabaseQuery(async () => {
      preferDatabaseOverview(true);
      return listProducts(client);
    }),
  ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(calls.sort()).toEqual(["overview", "progress"]);
});

it("CR-025 进展计算与完整操作历史、项目 Bug 查询不能串用裁剪后的集合", async () => {
  const { client, calls } = setup((part, d) => {
    grouped(part, d);
    const actions = ["activated", "commented", "assigned"].map((action, i) => ({
      id: i + 1,
      action,
      actor: "reader",
      comment: "记录",
      date: null,
    }));
    const payload = {
      details: [
        {
          ...story,
          actions: part === "overview" ? actions.slice(0, 2) : actions,
          executions: [],
          bugs: [],
          tasks: [],
          relations: [],
        },
      ],
    };
    if (part === "overview")
      Object.assign(d.payload as Record<string, unknown>, { details: payload });
    if (part === "details") d.payload = payload;
    if (part === "progress")
      Object.assign(d.payload as Record<string, unknown>, {
        bugs: { bugs: [], incomplete: [{ product: 29 }] },
      });
    if (part === "bugs")
      d.payload = {
        bugs: [],
        projectBugs: [],
        incomplete: [],
        projectIncomplete: [],
        details: [],
      };
  });
  await withDatabaseQuery(async () => {
    preferDatabaseOverview();
    const evidence = await getStoryDetail(client, 15, { evidenceOnly: true });
    expect(evidence.actions?.map((x) => x.action)).toEqual([
      "activated",
      "commented",
    ]);
    expect((await listProductBugs(client, 29)).truncated).toBe(true);
    expect(calls).toEqual(["overview", "progress"]);
    expect(
      (await getStoryDetailV2(client, 15)).actions.map((x) => x.action),
    ).toEqual(["activated", "commented", "assigned"]);
    expect((await listProjectBugs(client, 8)).truncated).toBe(false);
    expect(
      (await getStoryDetail(client, 15, { evidenceOnly: true })).actions,
    ).toEqual(evidence.actions);
  });
  expect(calls).toEqual(["overview", "progress", "details", "bugs", "check"]);
});

it.each(["月度排期", "计划进展", "本人风险", "反馈工作台"])(
  "CR-025 %s 复用同批授权需求证据，完整保留缺口",
  async (view) => {
    const { client, calls } = setup((part, d) => {
      grouped(part, d);
      if (part === "overview") {
        Object.assign(d.payload as Record<string, unknown>, {
          directory: {
            users: [
              {
                id: 1,
                account: "reader",
                realname: "员工",
                role: "dev",
                dept: 0,
                deleted: false,
              },
            ],
            departments: [],
          },
        });
      }
    });
    const clock = () => Date.UTC(2026, 11, 15),
      baseUrl = "http://127.0.0.1:2929/";
    const store = openLocalStore({
      baseUrl,
      account: "reader",
      clock,
      dbPath: ":memory:",
    });
    const config = teamConfigSchema.parse({
      products: { 29: { name: "合成产品", state: "runtime", projects: [8] } },
      teams: { dev: { name: "研发", lead: "reader", members: ["worker"] } },
      roles: { RM: ["reader"] },
      moduleDefaults: { 29: { designLead: "reader", devLead: "worker" } },
    });
    const common = { client, config, clock, baseUrl, store, fresh: true };
    const directory = new DirectoryService(common);
    const service = new ManagementService({ ...common, directory });
    try {
      const month = "2026-12";
      const result = await withDatabaseQuery(async () => {
        if (view === "月度排期") return service.getMonthlyDevQueue({ month });
        if (view === "本人风险")
          return new RiskService(common).scanWorkflowRisks({
            scope: { mine: true },
            rules: ["R04"],
          });
        if (view === "反馈工作台")
          return new TrackingService(common).getMyWork(
            { groups: ["raised"], markSeen: false },
            month,
          );
        return service.getPlanProgress({ view: "plan", month, product: "29" });
      });
      expect(result.ok).toBe(true);
      expect(calls.filter((p) => p === "overview")).toHaveLength(1);
      expect(
        calls.filter((p) =>
          [
            "stories",
            "details",
            "plans",
            "catalog",
            "directory",
            "bugs",
            "tasks",
            "taskDetails",
          ].includes(p),
        ),
      ).toEqual([]);
      expect(calls.at(-1)).toBe("check");
    } finally {
      store.close();
    }
  },
);

it.each(["revision", "account", "viewer", "part", "refused", "nativeChange"])(
  "CR-025 只有已核实同一身份的快照指纹不一致报告查询冲突 · %s",
  async (key) => {
    const { projectServerError } =
      await import("../../src/services/server-runtime.ts");
    const save = vi.fn();
    const { client, calls } = setup((part, d) => {
      if (part !== "check") return;
      if (key === "refused") d.httpStatus = 403;
      else if (key === "nativeChange") d.httpStatus = 409;
      else {
        d.revision = "b".repeat(64);
        if (key !== "revision") d[key] = key === "viewer" ? 7 : "other";
      }
    });
    const error = await withDatabaseQuery(async () => {
      const value = await listProducts(client);
      afterDatabaseCheck(save);
      return value;
    }).then(
      () => {
        throw Error("unverified delivery");
      },
      (reason: unknown) => reason,
    );
    const { statusCode, body } = projectServerError(error, {}, true);
    expect(body.ok).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(calls).toEqual(["catalog", "check"]);
    expect(statusCode).toBe(key === "revision" ? 409 : 403);
    // 通知管理与个人预览经常规 HTTP 错误投影，同一指纹冲突不能误报为员工无权。
    expect(projectServerError(error).statusCode).toBe(
      key === "revision" ? 409 : 403,
    );
    expect(body.code).toBe("PERMISSION_DENIED");
    expect(body.message.includes("数据或权限")).toBe(key === "revision");
    expect(JSON.stringify(body)).not.toMatch(/reader|合成产品|[ab]{64}/u);
  },
);

import { createHash } from "node:crypto";
import { syncMyActivity } from "../../src/services/portal-activity.ts";

function activityFixture() {
  let now = 100;
  const store = openLocalStore({
    baseUrl: "https://fixture.example",
    account: "reader",
    clock: () => now,
    dbPath: ":memory:",
  });
  const row = (id: number, product = 29, design = false) => ({
    product,
    id,
    design,
    stamp: "b".repeat(64),
  });
  const state = {
    hints: [row(1, 29, true), row(2), row(513, 30)],
    marker: "a".repeat(64),
    conflict: false,
    corrupt: false,
    allowed: true,
    onCheck: () => {},
  };
  const { client, calls, requests } = setup((kind, envelope) => {
    if (kind === "activity") {
      const manifest = new Map<number, string[]>();
      for (const h of state.hints) {
        const n = Math.ceil(h.id / 512);
        const bucket = manifest.get(n) ?? [];
        bucket.push([h.id, h.product, Number(h.design), h.stamp].join(":"));
        manifest.set(n, bucket);
      }
      envelope.payload = {
        activity: [{ digest: state.marker }],
        blocks: [...manifest].map(([block, lines]) => ({
          block,
          digest: createHash("sha256").update(lines.join("|")).digest("hex"),
        })),
      };
    } else if (kind === "hints") {
      const blocks = requests
        .at(-1)
        ?.searchParams.get("blocks")
        ?.split(".")
        .map(Number);
      const hints = state.hints.filter((h) =>
        blocks?.includes(Math.ceil(h.id / 512)),
      );
      envelope.payload = { hints: state.corrupt ? hints.slice(1) : hints };
    } else if (kind === "check") {
      if (state.conflict) envelope.revision = "f".repeat(64);
      state.onCheck();
    } else throw new Error("后台探测不得拉取业务列表");
  });
  const sync = () =>
    syncMyActivity(client, store.storyIndex, 1, () => {
      if (!state.allowed) throw new Error("权限已撤销");
    });
  return {
    state,
    store,
    sync,
    calls,
    requests,
    row,
    expire: () => {
      now += 86400001;
    },
  };
}

it("CR-026 后台首轮、无变更、跨段迁移、整段删除和过期重建只拉变化提示", async () => {
  const { state, store, sync, calls, requests, row, expire } =
    activityFixture();
  try {
    const marker = await sync();
    expect(calls.splice(0)).toEqual(["activity", "hints", "check"]);
    expect(requests[1]?.searchParams.get("blocks")).toBe("1.2");
    expect([...store.storyIndex.candidates(29, "design")]).toEqual([1]);
    expect(await sync()).toEqual(marker);
    expect(calls.splice(0)).toEqual(["activity", "check"]);
    state.hints = [row(2, 30, true), row(3), row(513, 30)];
    expect(await sync()).not.toEqual(marker);
    expect(requests.at(-2)?.searchParams.get("blocks")).toBe("1");
    expect([...store.storyIndex.candidates(29)]).toEqual([3]);
    expect([...store.storyIndex.candidates(30, "design")]).toEqual([2]);
    state.hints = [row(513, 30)];
    calls.length = 0;
    await sync();
    expect(calls.splice(0)).toEqual(["activity", "check"]);
    expect(store.storyIndex.candidates(29).size).toBe(0);
    expect([...store.storyIndex.candidates(30)]).toEqual([513]);
    expire();
    await sync();
    expect(calls).toEqual(["activity", "hints", "check"]);
    expect([...store.storyIndex.candidates(30)]).toEqual([513]);
  } finally {
    store.close();
  }
});
it("CR-026 数据变动、遗漏行与权限撤销均不得提交半批提示，恢复后重新获取", async () => {
  const { state, store, sync, calls, row } = activityFixture();
  try {
    await sync();
    state.hints = [row(4)];
    state.conflict = true;
    await expect(sync()).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    state.conflict = false;
    state.corrupt = true;
    await expect(sync()).rejects.toMatchObject({
      code: "ZENTAO_SCHEMA_MISMATCH",
    });
    state.corrupt = false;
    state.onCheck = () => {
      state.allowed = false;
    };
    await expect(sync()).rejects.toThrow("权限已撤销");
    expect([...store.storyIndex.candidates(29)].sort()).toEqual([1, 2]);
    expect([...store.storyIndex.candidates(30)]).toEqual([513]);
    state.onCheck = () => {};
    state.allowed = true;
    calls.length = 0;
    await sync();
    expect(calls).toEqual(["activity", "hints", "check"]);
    expect([...store.storyIndex.candidates(29)]).toEqual([4]);
    expect(store.storyIndex.candidates(30).size).toBe(0);
  } finally {
    store.close();
  }
});
it("CR-026 索引不可用只返回变化摘要，不阻断前台或拉取逐条数据", async () => {
  const { state, store, sync, calls } = activityFixture();
  try {
    store.storyIndex.close();
    const first = await sync();
    state.marker = "c".repeat(64);
    expect(await sync()).not.toEqual(first);
    expect(calls).toEqual(["activity", "check", "activity", "check"]);
  } finally {
    store.close();
  }
});

it("CR-026 迟到的增量同步不覆盖先提交的索引，下一轮恢复一致", async () => {
  const { state, store, sync, row } = activityFixture();
  try {
    await sync();
    state.hints = [row(4)];
    state.onCheck = () => {
      const version = store.storyIndex.checkpoint()!.version;
      store.storyIndex.applyChanges(
        version,
        new Map([[1, { digest: "e".repeat(64), rows: [row(8)] }]]),
      );
    };
    await sync();
    expect([...store.storyIndex.candidates(29)]).toEqual([8]);
    expect([...store.storyIndex.candidates(30)]).toEqual([513]);
    state.onCheck = () => {};
    await sync();
    expect([...store.storyIndex.candidates(29)]).toEqual([4]);
    expect(store.storyIndex.candidates(30).size).toBe(0);
  } finally {
    store.close();
  }
});
