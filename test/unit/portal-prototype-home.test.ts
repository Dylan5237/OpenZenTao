import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The packaged portal is a native browser module.
import { renderWorkbench } from "../../web/workbench-page.js";
// @ts-expect-error The packaged portal is a native browser module.
import { digestSummary } from "../../web/neon-today.js";
// @ts-expect-error The packaged portal is a native browser module.
import { renderPersonalHome, renderAgenda } from "../../web/personal-home.js";

class ElementStub {
  readonly children: ElementStub[] = [];
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  private content = "";
  parent?: ElementStub;
  disabled = false;
  hidden = false;
  className = "";
  value = "";
  style = {
    setProperty: (name: string, value: string) =>
      this.attributes.set(name, value),
  };
  ownerDocument = { createElement: (tag: string) => new ElementStub(tag) };

  constructor(readonly tag: string) {}

  get isConnected(): boolean {
    return this.parent ? this.parent.isConnected : true;
  }

  get textContent(): string {
    return (
      this.content + this.children.map((child) => child.textContent).join("")
    );
  }

  set textContent(text: string) {
    this.content = text;
    this.children.length = 0;
  }

  set innerHTML(_: string) {
    throw new Error("必须以文本节点渲染禅道数据。");
  }

  append(...children: ElementStub[]) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }

  replaceChildren(...children: ElementStub[]) {
    for (const child of this.children) delete child.parent;
    this.textContent = "";
    this.append(...children);
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  addEventListener(event: string, listener: (event: unknown) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }

  submit() {
    const list = this.listeners.get("submit");
    if (!list?.length) throw new Error("缺少提交入口");
    for (const listener of list)
      Reflect.apply(listener, this, [{ preventDefault() {} }]);
  }

  click() {
    const list = this.listeners.get("click");
    if (!list?.length) throw new Error("缺少点击入口");
    for (const listener of list)
      Reflect.apply(listener, this, [
        { preventDefault() {}, stopPropagation() {} },
      ]);
  }

  edit(value: string) {
    this.value = value;
    for (const event of ["input", "change"])
      for (const listener of this.listeners.get(event) ?? [])
        Reflect.apply(listener, this, [{ target: this }]);
  }

  keydown(key: string) {
    for (const listener of this.listeners.get("keydown") ?? [])
      Reflect.apply(listener, this, [{ key, preventDefault() {} }]);
  }

  descendants(match: (node: ElementStub) => boolean): ElementStub[] {
    return this.children.flatMap((child) => [
      ...(match(child) ? [child] : []),
      ...child.descendants(match),
    ]);
  }
}

const person = { account: "operator", realname: "本人" };
const story = {
  id: 37,
  title: "<b>权限筛选</b>",
  url: "https://zentao.example/story/37",
  category: "feature",
  status: "active",
  product: { id: 9, name: "工作台" },
  module: { id: 12, path: "权限管理" },
  maintainer: { account: "designer", realname: "状态维护人" },
  currentOwner: person,
  receiver: person,
  feedbackBy: "业务同事",
  progress: { value: "待测试", level: "inferred" },
};
const task = {
  id: 11,
  name: "校验部门筛选",
  url: "https://zentao.example/task/11",
  deadline: "2026-11-26",
  estStarted: "2026-11-24",
  timeState: "due_today",
  story: { id: story.id, title: story.title },
  isParent: false,
};

function data(value: unknown, extra = {}) {
  return {
    ok: true,
    data: value,
    scope: {
      asOf: "2026-11-26T05:20:00.000Z",
      filters: { month: "2026-11" },
    },
    completeness: "complete",
    gaps: [],
    inferences: [],
    ...extra,
  };
}

function page(
  id: string,
  label: string,
  actions: string[],
  responses: Record<string, unknown>,
  options: {
    mode?: "meridian" | "hybrid" | "zentao";
    readOnly?: boolean;
    designMaintainers?: { account: string; realname?: string; lead: boolean }[];
    displayName?: string;
    dashboardLabel?: string;
    releaseCalendar?: { product: number; version: string; date: string }[];
  } = {},
) {
  const root = new ElementStub("div");
  const ctx = {
    role: { id, label, actions },
    account: person.account,
    mode: "meridian",
    ...options,
    setMode: vi.fn(),
    call: vi.fn<(tool: string, input: unknown) => Promise<unknown>>(
      async (tool) => {
        if (!actions.includes(tool)) throw new Error("调用了无权访问的工具");
        const response = responses[tool];
        if (response instanceof Error) throw response;
        return response;
      },
    ),
    current: vi.fn(() => true),
    navigate: vi.fn(),
    openTool: vi.fn(),
    openStory: vi.fn(),
  };
  return { root, ctx };
}

function find(root: ElementStub, tag: string, label?: string) {
  const node = root.descendants(
    (entry) => entry.tag === tag && (!label || entry.textContent === label),
  )[0];
  if (!node) throw new Error(`找不到 ${tag} ${label ?? ""}`);
  return node;
}

function metric(root: ElementStub, label: string) {
  const node = root.descendants(
    (entry) =>
      /(?:^|\s)kpi-card(?:\s|$)/u.test(entry.className) &&
      entry.children.some((child) => child.textContent === label),
  )[0];
  if (!node) throw new Error(`找不到指标 ${label}`);
  return node.descendants((entry) => entry.className.includes("kpi-num"))[0]
    ?.textContent;
}

function shows(root: ElementStub, ...labels: string[]) {
  for (const label of labels) expect(root.textContent).toContain(label);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("M2 集中模式个人待办", () => {
  it("FB-001 首页先给可定位的紧急任务、需求、交接、工作入口概览，按需展开", async () => {
    const root = new ElementStub("div");
    const openRoleTool = vi.fn();
    const navigate = vi.fn();
    const target = {
      ...story,
      id: 116,
      category: "design",
      progress: { value: "待移交" },
    };
    const call = vi.fn(async () =>
      data({
        action: { overdue: [{ ...task, timeState: "overdue" }] },
        maintained: [
          target,
          ...Array.from({ length: 7 }, (_, i) => ({ ...story, id: 220 + i })),
        ],
      }),
    );
    await renderPersonalHome(root, {
      account: person.account,
      role: { id: "DS" },
      serverMode: true,
      call,
      openRoleTool,
      navigate,
      navigation: [
        {
          tool: "create_story",
          label: "提需求",
          kind: "write",
          roleId: "DS",
          roleLabel: "设计人员",
        },
      ],
    });
    const overview = root.descendants((n) => n.className === "ph-overview")[0]!;
    expect(overview).toBeDefined();
    shows(
      overview,
      "个人待办",
      "逾期",
      "我的需求",
      "8 条",
      "设计交接",
      "待移交",
      "工作入口",
    );
    shows(overview, "#11 校验部门筛选", "#116 <b>权限筛选</b>", "提需求");
    expect(overview.descendants((n) => n.tag === "b")).toHaveLength(0);
    const links = overview.descendants((n) => n.tag === "button");
    expect(links.map((n) => n.attributes.get("aria-controls"))).toEqual([
      "ph-tasks",
      "ph-stories",
      "ph-handoff",
      "ph-tools",
    ]);
    for (const link of links)
      expect(
        root.descendants(
          (n) =>
            n.attributes.get("id") === link.attributes.get("aria-controls"),
        ),
      ).toHaveLength(1);
    find(root, "button", "提需求").click();
    expect(navigate).toHaveBeenCalledWith("intake");
    expect(openRoleTool).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
      homeView: "full",
      markSeen: false,
    });
  });
  it("FB-006 产品受限时不自动读取本人全量数据，仅给出获准操作", async () => {
    const root = new ElementStub("div");
    const call = vi.fn();
    const openRoleTool = vi.fn();
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "DM", products: [29], actions: ["query_stories"] },
      navigation: [
        {
          tool: "query_stories",
          label: "需求查询",
          kind: "read",
          roleId: "DM",
          roleLabel: "设计主管",
        },
      ],
      call,
      openRoleTool,
    });
    expect(call).not.toHaveBeenCalled();
    expect(root.textContent).not.toMatch(/暂无待办|无权|读取失败|设计交接/u);
    find(root, "button", "需求查询").click();
    expect(openRoleTool).toHaveBeenCalledWith("DM", "query_stories");
  });
  it("CR-020 详情发现 Agent 移交、改派或本人任务改期才要求补读首页", async () => {
    const root = new ElementStub("div");
    const source = {
      ...story,
      category: "design",
      progress: { value: "待移交", level: "recorded" },
    };
    const ctx = {
      serverMode: true,
      role: { id: "DS" },
      account: person.account,
      navigation: [],
      onSync: vi.fn(),
      call: async () =>
        data({ raised: [source], action: { dueToday: [task] } }),
    };
    await renderPersonalHome(root, ctx);
    const check = ctx.onSync.mock.calls[0]![1] as (
      id: number,
      detail: unknown,
    ) => boolean;
    const detail = {
      story: source,
      progress: source.progress,
      stages: [{ tasks: [task] }],
    };
    expect(check(37, data(detail))).toBe(false);
    for (const update of [
      { maintainer: person },
      { receiver: story.maintainer },
      { nextStage: "acceptance" },
    ])
      expect(
        check(37, data({ ...detail, story: { ...source, ...update } })),
      ).toBe(true);
    expect(check(37, data({ ...detail, progress: { value: "已移交" } }))).toBe(
      true,
    );
    expect(
      check(
        37,
        data({
          ...detail,
          story: { ...source, currentOwner: story.maintainer },
        }),
      ),
    ).toBe(true);
    expect(
      check(
        37,
        data({
          ...detail,
          stages: [{ tasks: [{ ...task, deadline: "2026-11-28" }] }],
        }),
      ),
    ).toBe(true);
    expect(check(37, data(detail, { completeness: "partial" }))).toBe(true);
    expect(check(37, undefined)).toBe(true);
  });

  it("CR-020 直接搜索 Agent 新建的研发需求后重取本人待办，其他人的无关详情不触发", async () => {
    const ctx = {
      serverMode: true,
      role: { id: "DS" },
      account: person.account,
      navigation: [],
      onSync: vi.fn(),
      call: async () => data({ raised: [{ ...story, category: "design" }] }),
    };
    await renderPersonalHome(new ElementStub("div"), ctx);
    const check = ctx.onSync.mock.calls[0]![1] as (
      id: number,
      detail: unknown,
    ) => boolean;
    const feature = {
      ...story,
      id: 202,
      currentOwner: story.maintainer,
      receiver: story.maintainer,
    };
    const changed = (detail: object) =>
      check(202, data({ story: feature, stages: [], ...detail }));
    expect(changed({ related: { derivesFrom: 37 } })).toBe(true);
    expect(changed({ story: { ...feature, maintainer: person } })).toBe(true);
    expect(changed({ story: { ...feature, currentOwner: person } })).toBe(true);
    expect(changed({ people: { raisedBy: person.account } })).toBe(true);
    expect(
      changed({ stages: [{ tasks: [{ ...task, assignedTo: person }] }] }),
    ).toBe(true);
    expect(changed({ related: { derivesFrom: 55 } })).toBe(false);
    expect(changed({})).toBe(false);
  });

  it.each(["DS", "DM"])(
    "CR-020 %s 首屏按已核实的交接、等待与跟进展示，避免重复计数",
    async (id) => {
      const root = new ElementStub("div");
      const openStory = vi.fn();
      const transfer = {
        ...story,
        category: "design",
        title: "待移交的方案",
        progress: { value: "待移交", level: "recorded" },
      };
      const follow = {
        ...story,
        id: 38,
        title: "同事在跟进",
        currentOwner: { account: "qa", realname: "测试同事" },
        nextStage: "test",
        nextTimeState: "overdue",
        nextDeadline: "2026-11-25",
      };
      const waiting = {
        ...story,
        id: 39,
        title: "等补充材料",
        waitingFor: story.maintainer,
        status: "draft",
      };
      const call = vi.fn(async () =>
        data(
          {
            new: [transfer, follow],
            raised: [
              transfer,
              follow,
              waiting,
              { ...follow, id: 40, title: "已关闭事项", status: "closed" },
              {
                ...transfer,
                id: 41,
                title: "他人负责的交接",
                currentOwner: follow.currentOwner,
              },
              {
                ...story,
                id: 42,
                title: "等研发接收",
                currentOwner: follow.currentOwner,
                progress: { value: "待接收", level: "recorded" },
              },
            ],
            maintained: [transfer, follow],
            waiting_ready: [waiting],
          },
          {
            inferences: [
              {
                field: "story:38:followUp",
                level: "recorded",
                basis: "测试任务已建，待开测",
              },
            ],
          },
        ),
      );
      await renderPersonalHome(root, {
        serverMode: true,
        readOnly: true,
        role: { id },
        account: person.account,
        navigation: [],
        call,
        openStory,
      });
      const side = root.descendants((n) => n.className === "ph-side-stack")[0]!;
      shows(
        side,
        "设计交接",
        "待移交的方案",
        "等补充材料",
        "等待 状态维护人",
        "我在跟进",
        "同事在跟进",
        "当前处理人 测试同事",
        "测试任务已建，待开测",
        "已逾期",
        "2026-11-25",
      );
      expect(side.textContent).not.toMatch(/已关闭事项|确认移交|测试中/u);
      expect(side.textContent.match(/同事在跟进/gu)).toHaveLength(1);
      expect(side.textContent.match(/待移交的方案/gu)).toHaveLength(1);
      const [mine, theirs] = side.descendants(
        (n) => n.className === "ph-collaboration",
      );
      expect(mine!.textContent).not.toContain("他人负责的交接");
      expect(theirs!.textContent).toContain("他人负责的交接");
      expect(theirs!.textContent).toMatch(
        /同事在跟进.*等研发接收.*他人负责的交接/su,
      );
      expect(theirs!.textContent).not.toContain("准备移交研发");
      find(side, "button", transfer.title).click();
      expect(openStory).toHaveBeenCalledWith(37);
      expect(call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
        homeView: "full",
        markSeen: false,
      });
    },
  );

  it("CR-020 首页明确提示正文维护人覆盖范围，只提供本职责已授权的核对入口", async () => {
    const root = new ElementStub("div");
    const openRoleTool = vi.fn();
    const ctx = {
      serverMode: true,
      role: { id: "DS" },
      account: person.account,
      openRoleTool,
      call: async (_tool: string, input: { homeView: string }) => {
        expect(input).toEqual({ homeView: "full", markSeen: false });
        return data(
          {},
          {
            hints: ["所选月有 12 条未关闭需求尚未核对正文角色标签。"],
            inferences: [
              {
                field: "maintained",
                level: "inferred",
                basis: "未核实正文标签",
              },
            ],
          },
        );
      },
    };
    await renderPersonalHome(root, {
      ...ctx,
      navigation: [
        {
          tool: "query_stories",
          kind: "read",
          roleId: "DS",
          label: "需求查询",
        },
      ],
    });
    expect(root.textContent).toContain("12 条未关闭需求尚未核对正文角色标签");
    expect(root.textContent).not.toContain("当前没有需要你处理的事项");
    expect(root.textContent).toContain("还有需求待核对维护人");
    find(root, "button", "核对我维护的需求").click();
    expect(openRoleTool).toHaveBeenCalledWith("DS", "query_stories", {
      role: "maintainer",
    });
    await renderPersonalHome(root, {
      ...ctx,
      navigation: [
        {
          tool: "query_stories",
          kind: "read",
          roleId: "FB",
          label: "需求查询",
        },
      ],
    });
    expect(root.textContent).not.toContain("核对我维护的需求");
    await renderPersonalHome(root, {
      ...ctx,
      navigation: [],
      call: async () => data({}),
    });
    expect(root.textContent).not.toContain("正文角色标签");
  });

  it("CR-020 设计跟进仅使用本轮结果，不把部分数据或无证据阶段说成已移交", async () => {
    const root = new ElementStub("div");
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "DS" },
      account: person.account,
      navigation: [],
      call: async (_tool: string, input: { homeView: string }) => {
        expect(input).toEqual({ homeView: "full", markSeen: false });
        return data(
          {
            raised: [
              {
                ...story,
                category: "design",
                progress: { value: "无法判断", level: "inferred" },
              },
            ],
          },
          {
            completeness: "partial",
            gaps: [{ source: "story", reason: "无法核实原生关联" }],
          },
        );
      },
    });
    expect(root.textContent).not.toMatch(/已撤权|已移交|待移交|确认移交/u);
    shows(root, "无法核实原生关联", "仅显示已核实的事项");
  });

  it.each(["替换", "撤权", "部分"])(
    "CR-025 集中首页一次完整读取，%s后不残留旧内容",
    async (outcome) => {
      const root = new ElementStub("div");
      let reload: (() => Promise<void>) | undefined;
      let reads = 0;
      const call = vi.fn<(tool: string, input: unknown) => Promise<unknown>>(
        async () => {
          if (++reads === 1) return data({ action: { dueToday: [task] } });
          if (outcome === "撤权") throw new Error("没有权限");
          return data(
            outcome === "部分" ? { raised: [story] } : { maintained: [story] },
            outcome === "部分"
              ? {
                  completeness: "partial",
                  gaps: [{ source: "me", reason: "未能核对来源" }],
                }
              : {},
          );
        },
      );
      await renderPersonalHome(root, {
        serverMode: true,
        navigation: [],
        call,
        onSync: (fn: () => Promise<void>) => {
          reload = fn;
        },
      });
      shows(root, task.name);
      expect(call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
        homeView: "full",
        markSeen: false,
      });
      expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
      expect(root.children[0]?.attributes.get("data-home-complete")).toBe(
        "true",
      );
      expect(reload).toBeTypeOf("function");
      await reload!();
      expect(root.textContent).not.toContain(task.name);
      expect(call.mock.calls.map(([, input]) => input)).toEqual([
        { homeView: "full", markSeen: false },
        { homeView: "full", markSeen: false },
      ]);
      if (outcome === "撤权") {
        expect(
          root.children[0]?.attributes.get("data-home-ready"),
        ).toBeUndefined();
        expect(root.textContent).toContain("已清除");
      } else {
        expect(root.textContent).toContain(story.title);
        expect(root.children[0]?.attributes.get("data-home-ready")).toBe(
          "true",
        );
        expect(root.children[0]?.attributes.get("data-home-complete")).toBe(
          "true",
        );
        if (outcome === "部分")
          expect(root.textContent).toContain("未能核对来源");
      }
    },
  );

  it("设计主管可在跟进区看到自己维护的逾期未指派需求并辨认协调人", async () => {
    const root = new ElementStub("div");
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "DM" },
      navigation: [],
      account: "designer",
      call: async () =>
        data({
          maintained: [
            {
              ...story,
              id: 105,
              title: "快捷搜索开关",
              currentOwner: undefined,
              nextTimeState: "overdue",
              receiver: { account: "rm", realname: "周林" },
            },
          ],
        }),
    });
    const home = root.descendants((n) => n.className === "neon-dashboard")[0]!;
    shows(home, "快捷搜索开关", "待指派", "周林");
  });

  it.each(["DS", "PM"])(
    "AC-60c %s 完整读取完成前不把加载占位计为可行动结果，完成后可打开待评审需求",
    async (id) => {
      const root = new ElementStub("div");
      const openStory = vi.fn();
      const gate = Promise.withResolvers<void>();
      const call = vi.fn(async (_tool: string, input: { homeView: string }) => {
        expect(input).toEqual({ homeView: "full", markSeen: false });
        await gate.promise;
        return data({ action: { toReview: [story] } });
      });
      const pending = renderPersonalHome(root, {
        serverMode: true,
        role: { id },
        navigation: [],
        openStory,
        call,
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(
        root.children[0]?.attributes.get("data-home-ready"),
      ).toBeUndefined();
      expect(
        root.children[0]?.attributes.get("data-home-complete"),
      ).toBeUndefined();
      expect(root.textContent).not.toContain(story.title);
      gate.resolve();
      await pending;
      shows(root, story.title, "待评审");
      expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
      expect(root.children[0]?.attributes.get("data-home-complete")).toBe(
        "true",
      );
      find(root, "button", story.title).click();
      expect(openStory).toHaveBeenCalledWith(story.id);
      expect(call).toHaveBeenCalledTimes(1);
    },
  );

  it("AC-60c 加载占位不计就绪，完整读取返回后才标记就绪", async () => {
    const root = new ElementStub("div");
    const pending = Promise.withResolvers<unknown>();
    const call = vi.fn(() => pending.promise);
    const rendering = renderPersonalHome(root, {
      serverMode: true,
      navigation: [],
      call,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(root.children[0]?.attributes.get("data-home-ready")).toBeUndefined();
    expect(
      root.children[0]?.attributes.get("data-home-complete"),
    ).toBeUndefined();
    pending.resolve(data({ action: { toReview: [story] } }));
    await rendering;
    expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
    expect(root.children[0]?.attributes.get("data-home-complete")).toBe("true");
    expect(root.textContent).toContain(story.title);
    expect(call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
      homeView: "full",
      markSeen: false,
    });
  });

  it("CR-025 集中首页只完整读取一次，不使用近期候选预读", async () => {
    const root = new ElementStub("div");
    const openStory = vi.fn();
    const readRecent = vi.fn(async () =>
      data({ raised: [{ ...story, id: 99, title: "近期候选" }] }),
    );
    const call = vi.fn(async () => data({}));
    await renderPersonalHome(root, {
      serverMode: true,
      navigation: [],
      call,
      readRecent,
      openStory,
    });
    expect(call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
      homeView: "full",
      markSeen: false,
    });
    expect(readRecent).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain("近期候选");
    expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
    expect(root.children[0]?.attributes.get("data-home-complete")).toBe("true");
  });

  it("AC-60c 集中首页完整读取失败显示错态，不把旧内容或占位计为就绪", async () => {
    const root = new ElementStub("div");
    const call = vi.fn(async () => {
      throw new Error("没有权限");
    });
    await renderPersonalHome(root, {
      serverMode: true,
      navigation: [],
      call,
    });
    expect(root.children[0]?.attributes.get("data-home-ready")).toBeUndefined();
    expect(
      root.children[0]?.attributes.get("data-home-complete"),
    ).toBeUndefined();
    shows(root, "没有权限", "已清除");
    find(root, "button", "重试任务");
  });

  it("AC-60c 反馈职责只读本人提出，省去无意义的任务区和第二次读取", async () => {
    const root = new ElementStub("div");
    const call = vi.fn(async () => data({ raised: [story] }));
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "FB" },
      navigation: [],
      call,
    });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("get_my_work", {
      groups: ["raised"],
      markSeen: false,
    });
    expect(root.textContent).toContain(story.title);
    expect(root.textContent).not.toContain("待接收与评审");
    expect(root.children[0]?.attributes.get("data-home-complete")).toBe("true");
  });

  it("CR-025 反馈职责集中首页撤权后清屏并移除就绪，不残留已读需求", async () => {
    const root = new ElementStub("div");
    let reload: (() => Promise<void>) | undefined;
    const call = vi.fn();
    call
      .mockResolvedValueOnce(data({ raised: [story] }))
      .mockRejectedValueOnce(new Error("没有权限"));
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "FB" },
      navigation: [],
      call,
      onSync: (fn: () => Promise<void>) => {
        reload = fn;
      },
    });
    expect(root.textContent).toContain(story.title);
    expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
    expect(root.children[0]?.attributes.get("data-home-complete")).toBe("true");
    expect(reload).toBeTypeOf("function");
    await reload!();
    expect(call).toHaveBeenCalledTimes(2);
    expect(root.children[0]?.attributes.get("data-home-ready")).toBeUndefined();
    expect(
      root.children[0]?.attributes.get("data-home-complete"),
    ).toBeUndefined();
    expect(root.textContent).not.toContain(story.title);
    shows(root, "没有权限", "已清除");
  });

  it("CR-018 同一任务只展示一次，同时保留时间与开测证据，可就地筛选和展开余下需求", async () => {
    const root = new ElementStub("div");
    const check = {
      ...task,
      name: "验证移动排期",
      status: "wait",
      timeState: "due_today",
    };
    const rows = Array.from({ length: 9 }, (_, i) => ({
      ...story,
      id: 200 + i,
      title: "跟进项" + i,
    }));
    const call = vi.fn(async () =>
      data({
        action: { dueToday: [check], toReview: [rows[0]] },
        can_start: { tests: [check] },
        raised: rows,
      }),
    );
    await renderPersonalHome(root, {
      call,
      current: () => true,
      navigation: [],
      openStory: vi.fn(),
    });
    const matches = () =>
      root.descendants(
        (n) => n.tag === "li" && n.textContent.includes("验证移动排期"),
      );
    expect(matches()).toHaveLength(1);
    shows(matches()[0]!, "可开测", "今日到期", "核对提测范围");
    expect(
      root.descendants(
        (n) => n.tag === "button" && n.textContent === "跟进项0",
      ),
    ).toHaveLength(1);
    expect(root.textContent).not.toContain("按服务端");
    find(root, "button", "测试与验收 (1)").click();
    expect(matches()).toHaveLength(1);
    find(root, "button", "展开其余 4 条需求").click();
    shows(root, "跟进项8");
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("聚合全部有效职责，按优先级排序、明确任务-需求关系并去重工作入口", async () => {
    const root = new ElementStub("div");
    const overdueTask = {
      ...task,
      id: 10,
      name: "修复紧急权限越权",
      deadline: "2026-11-24",
      timeState: "overdue",
      overdueDays: 2,
      stage: "dev",
      stageLevel: "confirmed",
      execution: { id: 3, name: "11月迭代" },
      story: { id: 37, title: "<b>权限筛选</b>" },
    };
    const newTaskSameIdAsStory = {
      ...task,
      id: 53,
      name: "新分配同号任务",
      deadline: "2026-11-27",
      timeState: "due_soon",
      story: undefined,
    };
    const ctx = {
      displayName: "演示用户",
      navigation: [
        {
          tool: "get_my_work",
          label: "我的工作",
          kind: "read",
          roleId: "FB",
          roleLabel: "业务反馈者",
          shared: true,
        },
        {
          tool: "get_my_work",
          label: "我的工作",
          kind: "read",
          roleId: "RD",
          roleLabel: "研发人员",
          shared: true,
        },
        {
          tool: "query_stories",
          label: "需求查询",
          kind: "read",
          roleId: "FB",
          roleLabel: "业务反馈者",
          shared: true,
        },
        {
          tool: "query_stories",
          label: "需求查询",
          kind: "read",
          roleId: "RD",
          roleLabel: "研发人员",
          shared: true,
        },
        {
          tool: "get_plan_progress",
          label: "计划与交付",
          kind: "read",
          roleId: "PM",
          roleLabel: "产品管理",
          shared: false,
        },
      ],
      call: vi.fn(async () =>
        data({
          new: [
            newTaskSameIdAsStory,
            { ...story, id: 53, title: "新提出需求" },
          ],
          action: {
            overdue: [overdueTask],
            dueToday: [task],
            dueSoon: [],
            unscheduled: [],
            toReceive: [],
            toReview: [{ ...story, id: 54, title: "待评审需求" }],
          },
          waiting_ready: [],
          maintained: [story],
          raised: [{ ...story, id: 55, title: "我提出的需求" }],
          can_start: {
            tests: [{ ...task, id: 77, name: "可开测任务" }],
            upcomingTests: [],
            acceptDeliver: [],
          },
          parentRisks: [
            {
              task: {
                id: 61,
                name: "后端父任务阻塞",
                url: "https://zentao.example/task/61",
                story: { id: 37, title: "<b>权限筛选</b>" },
                isParent: true,
              },
              allChildrenFinished: false,
              reason: "子任务逾期",
            },
          ],
        }),
      ),
      openRoleTool: vi.fn(),
      openStory: vi.fn(),
      openDeadlineAdjust: vi.fn(),
    };
    await renderPersonalHome(root, ctx);
    expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
    expect(root.children[0]?.attributes.get("data-home-complete")).toBe("true");

    shows(
      root,
      "个人待办",
      "已逾期 2 天",
      "修复紧急权限越权",
      "新分配同号任务",
      "新提出需求",
      "待评审需求",
      "我提出的需求",
      "后端父任务阻塞",
      "子任务逾期",
      "可开测任务",
      "调整截止日期",
      "所属需求",
      "#37 <b>权限筛选</b>",
      "未关联需求",
      // #10、#11 和只在可开测清单出现的 #77 均属于 #37。
      "关联我的 3 项任务",
    );

    // 不应暴露技术标识符或重复能力标题
    expect(root.textContent).not.toContain("get_my_work");
    expect(root.textContent).not.toContain("query_stories");
    expect(root.textContent).not.toContain("需求查询（业务反馈者）");
    expect(root.textContent).not.toContain("需求查询（研发人员）");
    expect(
      root.descendants(
        (node) => node.tag === "strong" && node.textContent === "需求查询",
      ),
    ).toHaveLength(1);

    // 验证逾期排在今日到期与新分配任务之前
    const rows = root.descendants((node) =>
      node.className.includes("ph-task-row"),
    );
    expect(rows[0]?.textContent).toContain("修复紧急权限越权");
    expect(rows[1]?.textContent).toContain("校验部门筛选");
    expect(rows[2]?.textContent).toContain("可开测任务");
    expect(rows[3]?.textContent).toContain("新分配同号任务");

    // 切换按所属需求分组
    find(root, "button", "按所属需求").click();
    shows(root, "未关联需求的任务", "查看需求");

    // 点击关联需求打开详情
    find(root, "button", "#37 <b>权限筛选</b>").click();
    expect(ctx.openStory).toHaveBeenCalledWith(37);

    // 多职责共享入口按钮按各自角色独立调用
    const rdQueryBtn = root.descendants(
      (node) =>
        node.tag === "button" &&
        node.attributes.get("aria-label") === "需求查询（研发人员）",
    )[0];
    rdQueryBtn?.click();
    expect(ctx.openRoleTool).toHaveBeenCalledWith("RD", "query_stories");

    find(root, "button", "计划与交付").click();
    expect(ctx.openRoleTool).toHaveBeenCalledWith("PM", "get_plan_progress");

    // 改期入口
    const row53 = root.descendants(
      (node) =>
        node.tag === "li" && node.textContent.includes("新分配同号任务"),
    )[0];
    const adjust = row53?.descendants(
      (node) => node.tag === "button" && node.textContent === "调整截止日期",
    )[0];
    adjust?.click();
    expect(ctx.openDeadlineAdjust).toHaveBeenCalledWith(53);
  });

  it("CR-018 交接、个人任务和跟进区分已建与已开始，缺证据不冒认", async () => {
    const root = new ElementStub("div");
    const call = vi.fn(async () =>
      data(
        {
          action: {
            toReceive: [{ ...story, id: 60 }],
            dueToday: [{ ...task, status: "wait", stage: "dev" }],
          },
          maintained: [
            { ...story, progress: { value: "测试中" }, nextStage: "test" },
          ],
          raised: [{ ...story, id: 39, progress: { value: "无法判断" } }],
        },
        {
          inferences: [
            {
              field: "story:37:followUp",
              level: "recorded",
              basis: "测试任务已建，待开测",
            },
            {
              field: "story:99:followUp",
              level: "recorded",
              basis: "其他需求证据",
            },
          ],
        },
      ),
    );
    await renderPersonalHome(root, {
      call,
      current: () => true,
      navigation: [],
    });
    shows(
      root,
      "拆解即接收",
      "核对前置条件",
      "测试任务已建，待开测",
      "下一步：功能测试",
      "核对需求详情",
    );
    expect(root.textContent).not.toContain("其他需求证据");
    expect(root.textContent).not.toContain("下一步：test");
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("两屏渐进加载：首屏就绪即可交互，第二屏未完不闪 0", async () => {
    const root = new ElementStub("div");
    let resolveStage2!: (value: unknown) => void;
    const stage2Promise = new Promise((resolve) => {
      resolveStage2 = resolve;
    });
    const ctx = {
      displayName: "渐进用户",
      navigation: [],
      call: vi.fn((_tool, input: { groups: string[] }) => {
        if (input.groups.includes("maintained")) return stage2Promise;
        return Promise.resolve(
          data({
            new: [],
            action: {
              overdue: [],
              dueToday: [{ ...task, story: { id: story.id, title: "" } }],
              dueSoon: [],
              unscheduled: [],
              toReceive: [],
              toReview: [],
            },
            waiting_ready: [],
            maintained: [],
            raised: [],
            can_start: { tests: [], upcomingTests: [], acceptDeliver: [] },
            parentRisks: [],
          }),
        );
      }),
    };

    const pending = renderPersonalHome(root, ctx);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.children[0]?.attributes.get("data-home-ready")).toBe("true");
    expect(
      root.children[0]?.attributes.get("data-home-complete"),
    ).toBeUndefined();
    shows(root, "校验部门筛选", "正在读取需求…", "正在补充未就绪需求…");

    resolveStage2(
      data({
        new: [],
        action: {
          overdue: [],
          dueToday: [],
          dueSoon: [],
          unscheduled: [],
          toReceive: [],
          toReview: [],
        },
        waiting_ready: [],
        maintained: [story],
        raised: [],
        can_start: { tests: [], upcomingTests: [], acceptDeliver: [] },
        parentRisks: [],
      }),
    );
    await pending;
    expect(root.children[0]?.attributes.get("data-home-complete")).toBe("true");
    shows(root, "<b>权限筛选</b>");
    const taskRow = root.descendants((node) =>
      node.className.includes("ph-task-row"),
    )[0];
    expect(taskRow?.textContent).toContain("#37 <b>权限筛选</b>");
    find(root, "button", "按所属需求").click();
    expect(
      root.descendants((node) => node.className === "ph-story-group-head")[0]
        ?.textContent,
    ).toContain("<b>权限筛选</b>");
    expect(root.textContent).not.toContain("正在读取需求…");
  });

  it("部分数据展示缺口并支持阶段 2 独立重试而不丢失首屏任务", async () => {
    const root = new ElementStub("div");
    let failSecond = true;
    const ctx = {
      displayName: "部分数据用户",
      navigation: [],
      call: vi.fn(async (_tool, input: { groups: string[] }) => {
        if (input.groups.includes("maintained")) {
          if (failSecond) throw new Error("需求读取超时");
          return data(
            {
              new: [],
              action: {
                overdue: [],
                dueToday: [],
                dueSoon: [],
                unscheduled: [],
                toReceive: [],
                toReview: [],
              },
              waiting_ready: [],
              maintained: [story],
              raised: [],
              can_start: { tests: [], upcomingTests: [], acceptDeliver: [] },
              parentRisks: [],
            },
            { completeness: "partial", gaps: [{ source: "testing" }] },
          );
        }
        return data(
          {
            new: [],
            action: {
              overdue: [],
              dueToday: [task],
              dueSoon: [],
              unscheduled: [],
              toReceive: [],
              toReview: [],
            },
            waiting_ready: [],
            maintained: [],
            raised: [],
            can_start: { tests: [], upcomingTests: [], acceptDeliver: [] },
            parentRisks: [],
          },
          {
            completeness: "partial",
            gaps: [
              { source: "tasks:9", reason: "部分迭代接口限流，未完整读取" },
            ],
          },
        );
      }),
    };

    await renderPersonalHome(root, ctx);
    shows(
      root,
      "校验部门筛选",
      "部分数据未能完整读取",
      "部分迭代接口限流，未完整读取",
      "需求读取超时",
      "重试需求",
      "已读取范围内暂无父任务风险。",
    );
    expect(root.textContent).toContain("≥1");

    failSecond = false;
    find(root, "button", "重试需求").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.call).toHaveBeenCalledTimes(3);
    shows(
      root,
      "<b>权限筛选</b>",
      "已读取范围内暂无待接收或待评审事项。",
      "已读取范围内暂无可开测、即将开测或待验收交付的事项。",
    );
  });
});

describe("WEB-03 原型角色工作台", () => {
  it("设计主管全封装档的两个面板和底部 R04 提醒使用真实工作范围", async () => {
    const teammate = { account: "teammate", realname: "同组设计" };
    const personal = { ...story, maintainer: person, riskCodes: ["R04"] };
    const managed = {
      ...story,
      id: 52,
      title: "同组维护的需求",
      maintainer: teammate,
    };
    const outside = { ...story, id: 53, title: "其他团队需求" };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      [
        "get_my_work",
        "query_stories",
        "scan_workflow_risks",
        "get_story_progress",
      ],
      {},
      {
        displayName: "登录姓名",
        dashboardLabel: "团队评审",
        designMaintainers: [
          { ...person, lead: true },
          { ...teammate, lead: false },
        ],
      },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      if (tool === "get_my_work") return data({ maintained: [personal] });
      if (tool === "scan_workflow_risks") return data({ hits: [] });
      if (
        tool === "query_stories" &&
        (input as { type?: string }).type === "story"
      ) {
        expect(input).toMatchObject({
          type: "story",
          status: ["all"],
          limit: 100,
          maintainerTeam: "design",
          page: 1,
        });
        expect(input).not.toHaveProperty("role");
        return data({ items: [personal, managed] });
      }
      return data({ items: [] });
    });
    await renderWorkbench(root, ctx);
    shows(
      root,
      "团队评审",
      "现在需要您处理的事项",
      "团队与我维护的需求（按维护人筛选）",
      "全部设计团队",
      "本人（设计主管）",
      managed.title,
      "规范提示",
      "R04",
    );
    find(root, "button", "查看 R04").click();
    expect(ctx.openStory).toHaveBeenCalledWith(personal.id, "full");
    expect(
      root.descendants((node) => node.className.includes("vp-grid-2")),
    ).toHaveLength(1);
    expect(root.textContent).not.toContain(outside.title);
    find(root, "button", "同组设计").click();
    expect(root.textContent).not.toContain(personal.title);
    find(root, "button", "转发进度卡").click();
    expect(ctx.openStory).toHaveBeenCalledWith(managed.id, "card");
    expect(root.textContent).not.toMatch(/工作台视图|融合视图|经典表格/u);
    expect(
      root.descendants((node) => node.className.includes("role-chip")),
    ).toHaveLength(0);
    expect(ctx.setMode).not.toHaveBeenCalled();
    expect(ctx.call).toHaveBeenCalledWith("scan_workflow_risks", {
      scope: { mine: true },
      rules: ["R04"],
    });
  });

  it("融合增强档用真实字段筛选待处理事项和团队维护列表", async () => {
    const requirement = { ...story, id: 54, title: "组织权限调整" };
    const personal = { ...story, maintainer: person };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories"],
      {
        get_my_work: data({ maintained: [personal] }),
        query_stories: data({ items: [requirement] }),
      },
      { mode: "hybrid" },
    );
    await renderWorkbench(root, ctx);
    const keywords = root.descendants(
      (node) => node.tag === "input" && node.className.includes("hybrid-input"),
    );
    expect(keywords).toHaveLength(2);
    shows(root, "全部事项类型", "全部产品", "全部模块", "全部版本");
    keywords[0]?.edit("没有匹配项");
    expect(root.textContent).not.toContain(requirement.title);
    keywords[1]?.edit("#37");
    shows(root, personal.title);
    expect(root.textContent).toContain("当前筛选条件下暂无待处理事项。");
  });

  it("禅道原生档用两张真实台账保留设计需求进度及来源关联", async () => {
    const requirement = {
      ...story,
      id: 54,
      title: "待关联的用户诉求",
      unlinked: true,
    };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "create_story", "get_story_progress"],
      {},
      { mode: "zentao" },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      if (tool === "get_my_work") return data({ maintained: [story] });
      return data({
        items: [
          (input as { type?: string }).type === "requirement"
            ? requirement
            : story,
        ],
      });
    });
    await renderWorkbench(root, ctx);
    shows(root, "研发需求列表", "用户需求池", "阶段进展", story.title);
    expect(
      root.descendants((node) => node.className.includes("kpi-grid-3")),
    ).toHaveLength(0);
    const requirementsTab = root.descendants(
      (node) =>
        node.tag === "button" && node.textContent.startsWith("用户需求池"),
    )[0];
    requirementsTab?.click();
    shows(root, "来源反馈", requirement.title);
    find(root, "button", "一键生成研发需求").click();
    expect(ctx.navigate).toHaveBeenCalledWith(
      "intake",
      expect.objectContaining({ requirementId: requirement.id }),
    );
  });

  it("CR-018 反馈者看得懂下一步，已移交不点亮研发测试", async () => {
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "get_story_progress"],
      {
        get_my_work: data({
          raised: [
            {
              ...story,
              nextStage: "dev",
              progress: { value: "已移交", level: "inferred" },
            },
          ],
        }),
      },
      { readOnly: true },
    );
    await renderWorkbench(root, ctx);
    shows(root, "已移交", "核对接收", "下一步：功能研发");
    expect(root.textContent).not.toContain("下一步：dev");
    expect(root.textContent).not.toContain("研发测试中");
  });

  it("US-FB-02 我的反馈可以核对第四条草稿，按受理单编号精确筛选后可清空", async () => {
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {
        get_my_work: data({
          raised: [1200, 12, 203, 204].map((id) => ({
            ...story,
            id,
            title: "本人草稿" + id,
          })),
        }),
        query_stories: data({
          items: [{ ...story, id: 120, title: "原始诉求" }],
        }),
      },
    );
    await renderWorkbench(root, { ...ctx, feedbackId: 120 });
    shows(root, "受理单 #120", "原始诉求");
    expect(root.textContent).not.toContain("本人草稿1200");
    expect(root.textContent).not.toContain("本人草稿204");
    expect(root.textContent).not.toContain("查看全部");
    find(root, "button", "清空").click();
    shows(root, "本人草稿1200", "本人草稿204");
    const cards = root.descendants(
      (node) => node.tag === "button" && node.textContent === "查看进度卡片",
    );
    expect(cards).toHaveLength(4);
    cards.at(-1)?.click();
    expect(ctx.openStory).toHaveBeenCalledWith(204, "card");
    expect(ctx.navigate).not.toHaveBeenCalled();
  });

  it("CR-025 反馈工作台完整读取本人待办与独立受理单，不请求近期候选", async () => {
    const requirement = { ...story, id: 120, title: "原始诉求" };
    const personal = { ...story, id: 37, title: "本人草稿" };
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    const readRecent = vi.fn(async () =>
      data({ raised: [{ ...story, id: 99, title: "近期候选" }] }),
    );
    const readFirstBatch = vi.fn();
    ctx.call.mockImplementation(async (tool, input) => {
      if (tool === "get_my_work") {
        expect(input).toEqual({ groups: ["raised"], markSeen: false });
        return data({ raised: [personal] });
      }
      if (tool === "query_stories") {
        expect(input).not.toHaveProperty("pageOnly");
        return data({
          items: [requirement],
          countsByProgress: { 用户诉求: 1 },
          total: 1,
        });
      }
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, {
      ...ctx,
      serverMode: true,
      readRecent,
      readFirstBatch,
    });
    expect(readRecent).not.toHaveBeenCalled();
    expect(readFirstBatch).not.toHaveBeenCalled();
    expect(ctx.call).toHaveBeenCalledWith("get_my_work", {
      groups: ["raised"],
      markSeen: false,
    });
    expect(ctx.call).toHaveBeenCalledWith("query_stories", {
      type: "requirement",
      unlinked: true,
      role: "raised",
      limit: 100,
      page: 1,
    });
    shows(root, "受理单 #120", "原始诉求", "本人草稿");
    expect(root.textContent).not.toContain("近期候选");
  });

  it("CR-025 反馈工作台等待完整读取，不提前用候选或部分结果替换占位", async () => {
    const requirement = Promise.withResolvers<unknown>();
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (tool) => {
      if (tool === "get_my_work") return data({ raised: [story] });
      return requirement.promise;
    });
    const readRecent = vi.fn(async () =>
      data({ raised: [{ ...story, id: 99, title: "近期候选" }] }),
    );
    const loading = renderWorkbench(root, {
      ...ctx,
      serverMode: true,
      readRecent,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readRecent).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain("近期候选");
    expect(root.textContent).not.toContain("正在核对其余反馈");
    expect(root.textContent).not.toContain("以下仅显示已读记录");
    requirement.resolve(
      data({
        items: [{ ...story, id: 120, title: "原始诉求" }],
        countsByProgress: { 用户诉求: 1 },
        total: 1,
      }),
    );
    await loading;
    shows(root, "受理单 #120", "原始诉求", story.title);
    expect(root.textContent).not.toContain("正在核对其余反馈");
  });

  it("CR-025 设计工作台集中模式查询需求不带按页候选参数并显示完整统计分页", async () => {
    const { root, ctx } = page(
      "DS",
      "设计人员",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (tool) => {
      if (tool === "get_my_work") return data({ maintained: [story] });
      if (tool === "query_stories")
        return data({
          items: [story],
          countsByProgress: { 未就绪: 25 },
          total: 25,
          page: 1,
          pageSize: 20,
          hasMore: true,
        });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    const queries = ctx.call.mock.calls.filter(
      ([tool]) => tool === "query_stories",
    );
    expect(queries.length).toBeGreaterThanOrEqual(2);
    for (const [, input] of queries)
      expect(input).not.toHaveProperty("pageOnly");
    shows(root, "25 条", "第 1 / 2 页（共 25 条）");
  });

  it("CR-025 反馈工作台受理单超过 100 条时从服务端分页且总数来自全量", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...story,
      id: 2000 + i,
      title: `受理单第 ${i + 1} 条`,
    }));
    const secondPage = [{ ...story, id: 2100, title: "第 101 条受理单" }];
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work")
        return data({ raised: [{ ...story, id: 37, title: "本人草稿" }] });
      if (tool === "query_stories" && params.type === "requirement") {
        expect(params).not.toHaveProperty("pageOnly");
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? firstPage : secondPage,
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(ctx.call).toHaveBeenCalledWith("query_stories", {
      type: "requirement",
      unlinked: true,
      role: "raised",
      limit: 100,
      page: 1,
    });
    shows(root, "第 1 / 2 页（共 101 条）", "受理单第 1 条", "本人草稿");
    expect(root.textContent).not.toContain("第 101 条受理单");
    expect(root.textContent).not.toContain("部分记录未展示");
    find(root, "button", "下一页").click();
    await vi.waitFor(() =>
      shows(root, "第 2 / 2 页（共 101 条）", "第 101 条受理单"),
    );
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "requirement",
        unlinked: true,
        role: "raised",
        limit: 100,
        page: 2,
      }),
    );
    expect(ctx.call).toHaveBeenCalledTimes(4);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
    const feedbackCalls = ctx.call.mock.calls.filter(
      ([tool, input]) =>
        tool === "query_stories" &&
        (input as Record<string, unknown>).type === "requirement",
    );
    expect(feedbackCalls).toHaveLength(2);
    expect(feedbackCalls[1]?.[1]).toEqual(
      expect.objectContaining({
        type: "requirement",
        unlinked: true,
        role: "raised",
        limit: 100,
        page: 2,
      }),
    );
  });

  it("CR-025 反馈工作台本地分页大量本人反馈，保留统一检索并区分受理单页码", async () => {
    const raised = Array.from({ length: 1400 }, (_, i) => ({
      ...story,
      id: 5001 + i,
      title: `反馈·${i + 1}·完`,
    }));
    const reqFirst = { ...story, id: 9001, title: "受理单第一页" };
    const reqSecond = { ...story, id: 9002, title: "受理单第二页" };
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ raised });
      if (tool === "query_stories") {
        const current = Number(params.page ?? 1);
        expect(params).toMatchObject({
          type: "requirement",
          unlinked: true,
          role: "raised",
          limit: 100,
          page: current,
        });
        return {
          ...data({
            items: current === 1 ? [reqFirst] : [reqSecond],
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(ctx.call).toHaveBeenCalledTimes(2);
    const cards = () =>
      root.descendants(
        (node) =>
          node.className.includes("fb-story-card") &&
          node.textContent.includes("反馈·"),
      );
    expect(cards()).toHaveLength(20);
    shows(
      root,
      "受理单第一页",
      "反馈·1·完",
      "受理单 第 1 / 2 页（共 101 条）",
      "本人反馈与诉求 第 1 / 70 页（共 1400 条）",
    );
    expect(root.textContent).not.toContain("反馈·21·完");
    const localPager = () =>
      root.descendants((node) =>
        node.className.includes("feedback-local-pager"),
      )[0]!;
    localPager()
      .descendants(
        (node) => node.tag === "button" && node.textContent === "下一页",
      )[0]!
      .click();
    expect(ctx.call).toHaveBeenCalledTimes(2);
    shows(root, "反馈·21·完", "本人反馈与诉求 第 2 / 70 页（共 1400 条）");
    expect(root.textContent).not.toContain("反馈·1·完");
    expect(root.textContent).toContain("受理单 第 1 / 2 页（共 101 条）");
    const serverPager = () =>
      root.descendants((node) => node.className === "ds-pager")[0]!;
    serverPager()
      .descendants(
        (node) => node.tag === "button" && node.textContent === "下一页",
      )[0]!
      .click();
    await vi.waitFor(() =>
      shows(root, "受理单第二页", "受理单 第 2 / 2 页（共 101 条）"),
    );
    expect(root.textContent).not.toContain("受理单第一页");
    shows(root, "反馈·21·完", "本人反馈与诉求 第 2 / 70 页（共 1400 条）");
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({ page: 2 }),
    );
    expect(ctx.call).toHaveBeenCalledTimes(4);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "query_stories"),
    ).toHaveLength(2);
    const search = find(root, "input");
    search.edit("#6390");
    shows(root, "反馈·1390·完");
    expect(root.textContent).not.toContain("反馈·21·完");
    expect(ctx.call).toHaveBeenCalledTimes(4);
    find(root, "button", "清空").click();
    shows(root, "反馈·1·完", "本人反馈与诉求 第 1 / 70 页（共 1400 条）");
    expect(cards()).toHaveLength(20);
    expect(ctx.call).toHaveBeenCalledTimes(4);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
  });

  it("CR-025 反馈工作台本地分页在读取缺口下标明已读范围", async () => {
    const raised = Array.from({ length: 25 }, (_, i) => ({
      ...story,
      id: 6001 + i,
      title: `缺口反馈·${i + 1}·完`,
    }));
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (tool) => {
      if (tool === "get_my_work")
        return data(
          { raised },
          {
            completeness: "partial",
            gaps: [{ source: "get_my_work", reason: "读取超时" }],
          },
        );
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    shows(
      root,
      "缺口反馈·1·完",
      "本人反馈与诉求 第 1 / 2 页（已读取 25 条，数据不完整）",
    );
    expect(root.textContent).not.toContain("共 25 条");
  });

  it("CR-025 设计主管大量待处理审核本地分页可达且不增加请求", async () => {
    const reviews = Array.from({ length: 45 }, (_, i) => ({
      ...story,
      id: 7300 + i,
      status: "reviewing",
      progress: { value: "未就绪", level: "recorded" },
      title: `待审核·${i + 1}·完`,
    }));
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      { designMaintainers: [{ ...person, lead: true }] },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work")
        return data({ maintained: [], action: { toReview: reviews } });
      if (tool === "query_stories" && params.type === "story")
        return data({
          items: [],
          countsByProgress: {},
          total: 0,
          page: 1,
          pageSize: 100,
          hasMore: false,
        });
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(ctx.call).toHaveBeenCalledTimes(3);
    shows(
      root,
      "待审核·1·完",
      "待审核·20·完",
      "待处理事项 第 1 / 3 页（共 45 条）",
    );
    expect(root.textContent).not.toContain("待审核·21·完");
    const pager = () =>
      root.descendants((node) => node.className.includes("local-pager"))[0]!;
    pager()
      .descendants(
        (node) => node.tag === "button" && node.textContent === "下一页",
      )[0]!
      .click();
    expect(ctx.call).toHaveBeenCalledTimes(3);
    shows(root, "待审核·21·完", "待处理事项 第 2 / 3 页（共 45 条）");
    expect(root.textContent).not.toContain("待审核·1·完");
  });

  it("CR-025 设计主管接入服务端分类统计，分页仍显示准确总数", async () => {
    const handoff = {
      ...story,
      id: 7101,
      title: "待移交设计项",
      category: "design",
      progress: { value: "待移交", level: "recorded" },
      maintainer: person,
    };
    const review = {
      ...story,
      id: 7102,
      title: "独立审核需求",
      status: "reviewing",
      progress: { value: "未就绪", level: "recorded" },
      maintainer: person,
    };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      { designMaintainers: [{ ...person, lead: true }] },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work")
        return data({ maintained: [], action: { toReview: [review] } });
      if (tool === "query_stories" && params.type === "story")
        return data({
          items: [handoff],
          countsByProgress: { 待移交: 1 },
          total: 101,
          page: 1,
          pageSize: 100,
          hasMore: true,
          designTotals: { handoff: 7, acceptance: 5, delivery: 3, open: 15 },
        });
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    shows(
      root,
      handoff.title,
      review.title,
      "分类统计：待移交 7 · 待交付 3 · 待验收 / 可关闭 5",
    );
    expect(metric(root, "设计完成待移交")).toBe("7");
    expect(metric(root, "待验收与可关闭")).toBe("5");
    expect(root.textContent).not.toContain("分类统计：待移交 ≥");
  });

  it("CR-025 设计主管统计不完整时不冒充全量，仍按已读范围标下限", async () => {
    const handoff = {
      ...story,
      id: 7111,
      title: "待移交设计项",
      category: "design",
      progress: { value: "待移交", level: "recorded" },
      maintainer: person,
    };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      { designMaintainers: [{ ...person, lead: true }] },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [], action: {} });
      if (tool === "query_stories" && params.type === "story")
        return data(
          {
            items: [handoff],
            countsByProgress: { 待移交: 1 },
            total: 101,
            page: 1,
            pageSize: 100,
            hasMore: true,
            designTotals: {
              handoff: 70,
              acceptance: 50,
              delivery: 30,
              open: 150,
            },
          },
          {
            completeness: "partial",
            gaps: [{ source: "query_stories", reason: "读取超时" }],
          },
        );
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(metric(root, "设计完成待移交")).toBe("≥1");
    expect(metric(root, "待验收与可关闭")).toBe("—");
    shows(root, "分类统计：待移交 ≥1 · 待交付 — · 待验收 / 可关闭 —");
    expect(root.textContent).not.toContain("待移交 70");
  });

  it("CR-025 设计主管维护台账超过 100 条时按服务端分页且显示全量总数", async () => {
    const teammate = { account: "teammate", realname: "同组设计" };
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...story,
      id: 3000 + i,
      title: `维护需求 ${i + 1}`,
      maintainer: i % 2 === 0 ? person : teammate,
    }));
    const secondPage = [
      {
        ...story,
        id: 3100,
        title: "第 101 条维护需求",
        maintainer: teammate,
      },
    ];
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      {
        designMaintainers: [
          { ...person, lead: true },
          { ...teammate, lead: false },
        ],
      },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [], action: {} });
      if (tool === "query_stories" && params.type === "story") {
        expect(params).not.toHaveProperty("pageOnly");
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? firstPage : secondPage,
            countsByProgress: { 待评审: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      if (tool === "query_stories")
        return data({ items: [], countsByProgress: {}, total: 0 });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "story",
        status: ["all"],
        limit: 100,
        page: 1,
      }),
    );
    shows(root, "第 1 / 2 页（共 101 条）", "维护需求 1");
    expect(root.textContent).not.toContain("第 101 条维护需求");
    expect(root.textContent).not.toContain("部分记录未展示");
    find(root, "button", "下一页").click();
    await vi.waitFor(() =>
      shows(root, "第 2 / 2 页（共 101 条）", "第 101 条维护需求"),
    );
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "story",
        status: ["all"],
        limit: 100,
        page: 2,
      }),
    );
    expect(ctx.call).toHaveBeenCalledTimes(6);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
    const unlinkedCalls = ctx.call.mock.calls.filter(
      ([tool, input]) =>
        tool === "query_stories" &&
        (input as Record<string, unknown>).type === "requirement",
    );
    expect(unlinkedCalls).toHaveLength(2);
    expect(
      unlinkedCalls.every(
        ([, input]) => (input as { page?: number }).page === 1,
      ),
    ).toBe(true);
  });

  it("CR-025 设计主管维护请求带服务端设计团队筛选，分页不再拼接本人造成跨页重复", async () => {
    const teammate = { account: "teammate", realname: "同组设计", lead: false };
    const personal = {
      ...story,
      id: 7001,
      title: "本人维护项",
      maintainer: person,
    };
    const teamItem = {
      ...story,
      id: 7002,
      title: "同组维护项",
      maintainer: { account: teammate.account, realname: teammate.realname },
    };
    const second = {
      ...story,
      id: 7003,
      title: "第二页同组项",
      maintainer: { account: teammate.account, realname: teammate.realname },
    };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      {
        designMaintainers: [{ ...person, lead: true }, teammate],
      },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work")
        return data({ maintained: [personal], action: {} });
      if (tool === "query_stories" && params.type === "story") {
        expect(params).toMatchObject({
          type: "story",
          status: ["all"],
          limit: 100,
          maintainerTeam: "design",
        });
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? [personal, teamItem] : [second],
            countsByProgress: { 待评审: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    shows(root, personal.title, teamItem.title, "第 1 / 2 页（共 101 条）");
    find(root, "button", "下一页").click();
    await vi.waitFor(() =>
      shows(root, second.title, "第 2 / 2 页（共 101 条）"),
    );
    expect(root.textContent).not.toContain(personal.title);
    expect(root.textContent).not.toContain(teamItem.title);
    const designCalls = ctx.call.mock.calls.filter(
      ([tool, input]) =>
        tool === "query_stories" &&
        (input as Record<string, unknown>).type === "story" &&
        (input as Record<string, unknown>).maintainerTeam === "design",
    );
    expect(designCalls).toHaveLength(2);
    expect(designCalls[1]?.[1]).toMatchObject({ page: 2 });
    expect(ctx.call).toHaveBeenCalledTimes(6);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
    expect(
      ctx.call.mock.calls.filter(
        ([tool, input]) =>
          tool === "query_stories" &&
          (input as Record<string, unknown>).type === "requirement",
      ),
    ).toHaveLength(2);
  });

  it("CR-025 设计主管分页时待移交、验收指标不冒充全量且保留独立审核", async () => {
    const handoff = {
      ...story,
      id: 7101,
      title: "待移交设计项",
      category: "design",
      progress: { value: "待移交", level: "recorded" },
      maintainer: person,
    };
    const review = {
      ...story,
      id: 7102,
      title: "独立审核需求",
      status: "reviewing",
      progress: { value: "未就绪", level: "recorded" },
      maintainer: person,
    };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      {
        designMaintainers: [{ ...person, lead: true }],
      },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work")
        return data({ maintained: [], action: { toReview: [review] } });
      if (tool === "query_stories" && params.type === "story") {
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? [handoff] : [review],
            countsByProgress: { 待移交: 1 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    shows(root, handoff.title, "评审", review.title);
    expect(metric(root, "设计完成待移交")).toBe("≥1");
    expect(metric(root, "待验收与可关闭")).toBe("—");
  });

  it("CR-025 设计主管保留待移交、待验收本人与主管办理口径", async () => {
    const lead = { account: "lead2", realname: "另一主管", lead: true };
    const teammate = { account: "teammate", realname: "同组设计", lead: false };
    const handoff = {
      ...story,
      id: 7201,
      title: "同组待移交",
      category: "design",
      progress: { value: "待移交", level: "recorded" },
      maintainer: { account: teammate.account, realname: teammate.realname },
    };
    const selfAccept = {
      ...story,
      id: 7202,
      title: "本人待验收",
      progress: { value: "待验收", level: "recorded" },
      maintainer: person,
    };
    const leadAccept = {
      ...story,
      id: 7203,
      title: "主管待验收",
      progress: { value: "待验收", level: "recorded" },
      maintainer: { account: lead.account, realname: lead.realname },
    };
    const memberAccept = {
      ...story,
      id: 7204,
      title: "成员待验收",
      progress: { value: "待验收", level: "recorded" },
      maintainer: { account: teammate.account, realname: teammate.realname },
    };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "handoff_story", "get_story_progress"],
      {},
      {
        designMaintainers: [{ ...person, lead: true }, lead, teammate],
      },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [], action: {} });
      if (tool === "query_stories" && params.type === "story")
        return data({
          items: [handoff, selfAccept, leadAccept, memberAccept],
          countsByProgress: { 待移交: 1, 待验收: 3 },
          total: 4,
          page: 1,
          pageSize: 100,
          hasMore: false,
        });
      return data({ items: [], countsByProgress: {}, total: 0 });
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(metric(root, "设计完成待移交")).toBe("1");
    expect(metric(root, "待验收与可关闭")).toBe("2");
    shows(
      root,
      handoff.title,
      selfAccept.title,
      leadAccept.title,
      memberAccept.title,
      "一键移交研发",
    );
  });

  it("CR-025 原生档设计人员用户需求池用含未关联的全量查询去重分页并保留一键生成", async () => {
    const linked = {
      ...story,
      id: 8001,
      title: "已关联用户诉求",
      unlinked: false,
    };
    const unlinkedReq = {
      ...story,
      id: 8002,
      title: "待关联用户诉求",
      unlinked: true,
    };
    const last = {
      ...story,
      id: 8003,
      title: "第二页用户诉求",
      unlinked: true,
    };
    const { root, ctx } = page(
      "DS",
      "设计人员",
      ["get_my_work", "query_stories", "create_story", "get_story_progress"],
      {},
      { mode: "zentao" },
    );
    const requirementCalls: Record<string, unknown>[] = [];
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [] });
      if (tool === "query_stories" && params.type === "requirement") {
        requirementCalls.push(params);
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? [linked, unlinkedReq] : [last],
            countsByProgress: { 用户诉求: 21 },
            total: 21,
            page: current,
            pageSize: 20,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      if (tool === "query_stories")
        return data({ items: [], countsByProgress: {}, total: 0 });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, ctx);
    expect(requirementCalls).toHaveLength(1);
    expect(requirementCalls[0]).toMatchObject({
      type: "requirement",
      status: ["all"],
      role: "assigned",
      limit: 20,
      page: 1,
    });
    expect(requirementCalls[0]).not.toHaveProperty("unlinked");
    const requirementsTab = root.descendants(
      (node) =>
        node.tag === "button" && node.textContent.startsWith("用户需求池"),
    )[0];
    expect(requirementsTab?.textContent).toContain("≥2");
    requirementsTab?.click();
    shows(root, linked.title, unlinkedReq.title, "第 1 / 2 页（共 21 条）");
    expect(root.textContent.match(/待关联用户诉求/gu)).toHaveLength(1);
    expect(
      root.descendants(
        (node) =>
          node.tag === "button" && node.textContent === "一键生成研发需求",
      ),
    ).toHaveLength(1);
    expect(
      root.descendants(
        (node) => node.tag === "button" && node.textContent === "下一页",
      ),
    ).toHaveLength(1);
    const next = root.descendants(
      (node) => node.tag === "button" && node.textContent === "下一页",
    )[0];
    next?.click();
    await vi.waitFor(() => shows(root, last.title, "第 2 / 2 页（共 21 条）"));
    expect(root.textContent).not.toContain(unlinkedReq.title);
    expect(requirementCalls).toHaveLength(2);
    expect(requirementCalls[1]).toMatchObject({
      type: "requirement",
      status: ["all"],
      role: "assigned",
      limit: 20,
      page: 2,
    });
    expect(requirementCalls[1]).not.toHaveProperty("unlinked");
    expect(ctx.call).toHaveBeenCalledTimes(6);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
    expect(
      ctx.call.mock.calls.filter(
        ([tool, input]) =>
          tool === "query_stories" &&
          (input as Record<string, unknown>).type === "story",
      ),
    ).toHaveLength(2);
  });

  it("CR-025 原生档用户需求缺少关联标记时显示待核对，不冒充已关联或待回关联", async () => {
    const unknown = { ...story, id: 8101, title: "关联待核对诉求" };
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "create_story", "get_story_progress"],
      {},
      { mode: "zentao" },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [] });
      if (tool === "query_stories" && params.type === "requirement")
        return data(
          {
            items: [unknown],
            countsByProgress: { 用户诉求: 1 },
            total: 1,
            page: 1,
            pageSize: 20,
            hasMore: false,
          },
          {
            completeness: "partial",
            gaps: [{ source: "requirement:8101", reason: "关联关系未核实" }],
          },
        );
      if (tool === "query_stories")
        return data({ items: [], countsByProgress: {}, total: 0 });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, ctx);
    const requirementsTab = root.descendants(
      (node) =>
        node.tag === "button" && node.textContent.startsWith("用户需求池"),
    )[0];
    requirementsTab?.click();
    shows(root, unknown.title, "待核对");
    expect(root.textContent).not.toContain("一键生成研发需求");
  });

  it("CR-025 原生档维护需求列表超过 100 条时也可分页完整访问", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...story,
      id: 5000 + i,
      title: `原生维护需求 ${i + 1}`,
    }));
    const secondPage = [{ ...story, id: 5100, title: "第 101 条原生维护需求" }];
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
      { mode: "zentao" },
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [] });
      if (tool === "query_stories" && params.type === "story") {
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? firstPage : secondPage,
            countsByProgress: { 待评审: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      if (tool === "query_stories")
        return data({ items: [], countsByProgress: {}, total: 0 });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(root.textContent).toContain("第 1 / 2 页（共 101 条）");
    expect(root.textContent).toContain("原生维护需求 1");
    expect(root.textContent).not.toContain("第 101 条原生维护需求");
    find(root, "button", "下一页").click();
    await vi.waitFor(() =>
      shows(root, "第 2 / 2 页（共 101 条）", "第 101 条原生维护需求"),
    );
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "story",
        status: ["all"],
        limit: 100,
        page: 2,
      }),
    );
    expect(ctx.call).toHaveBeenCalledTimes(6);
    expect(
      ctx.call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
    const requirementCalls = ctx.call.mock.calls.filter(
      ([tool, input]) =>
        tool === "query_stories" &&
        (input as Record<string, unknown>).type === "requirement",
    );
    expect(requirementCalls).toHaveLength(2);
    expect(
      requirementCalls.every(
        ([, input]) => (input as { page?: number }).page === 1,
      ),
    ).toBe(true);
  });

  it("CR-025 设计人员待关联用户需求超过一页时按服务端分页完整访问", async () => {
    const firstPage = Array.from({ length: 20 }, (_, i) => ({
      ...story,
      id: 4000 + i,
      title: `待关联诉求 ${i + 1}`,
      feedbackBy: "业务同事",
    }));
    const secondPage = [
      {
        ...story,
        id: 4100,
        title: "第 21 条待关联需求",
        feedbackBy: "业务同事",
      },
    ];
    const { root, ctx } = page(
      "DS",
      "设计人员",
      ["get_my_work", "query_stories", "create_story", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (tool === "get_my_work") return data({ maintained: [] });
      if (tool === "query_stories" && params.type === "requirement") {
        expect(params).not.toHaveProperty("pageOnly");
        const current = Number(params.page ?? 1);
        return {
          ...data({
            items: current === 1 ? firstPage : secondPage,
            countsByProgress: { 用户诉求: 21 },
            total: 21,
            page: current,
            pageSize: 20,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      }
      if (tool === "query_stories")
        return data({
          items: [story],
          countsByProgress: { 未就绪: 1 },
          total: 1,
          page: 1,
          pageSize: 20,
          hasMore: false,
        });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "requirement",
        unlinked: true,
        role: "assigned",
        limit: 20,
        page: 1,
      }),
    );
    shows(
      root,
      "次级入口 · 指派给我的待关联用户需求（21）",
      "第 1 / 2 页（共 21 条）",
      "待关联诉求 1",
    );
    expect(root.textContent).not.toContain("第 21 条待关联需求");
    find(root, "button", "下一页").click();
    await vi.waitFor(() =>
      shows(root, "第 2 / 2 页（共 21 条）", "第 21 条待关联需求"),
    );
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "requirement",
        unlinked: true,
        role: "assigned",
        limit: 20,
        page: 2,
      }),
    );
  });

  it("CR-025 工作台翻页同批重读全部职责查询，立刻移除旧明细并保留统计页码与操作", async () => {
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress", "create_story"],
      {},
      { designMaintainers: [{ ...person, lead: true }] },
    );
    const gate = Promise.withResolvers<void>();
    const calls: Array<{ tool: string; input: Record<string, unknown> }> = [];
    let round = 1;
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      calls.push({ tool, input: params });
      if (round === 2) await gate.promise;
      if (tool === "get_my_work")
        return round === 1
          ? data({ maintained: [], action: {} })
          : data({
              maintained: [],
              action: {
                toReview: [
                  {
                    ...story,
                    id: 9001,
                    title: "翻页后新审核事项",
                    status: "reviewing",
                    progress: { value: "未就绪", level: "recorded" },
                  },
                ],
              },
            });
      if (tool === "query_stories" && params.type === "requirement")
        return data({
          items: [
            {
              ...story,
              id: 8001,
              title: "待回关联用户诉求",
              unlinked: true,
              feedbackBy: "业务同事",
            },
          ],
          countsByProgress: { 用户诉求: 3 },
          total: 3,
          page: 1,
          pageSize: 20,
          hasMore: false,
        });
      if (tool === "query_stories" && params.type === "story") {
        const current = Number(params.page ?? 1);
        return data({
          items: [
            current === 1
              ? {
                  ...story,
                  id: 4001,
                  title: "维护第一页需求",
                  maintainer: person,
                  progress: { value: "待移交", level: "recorded" },
                }
              : {
                  ...story,
                  id: 4002,
                  title: "维护第二页需求",
                  maintainer: person,
                  progress: { value: "待验收", level: "recorded" },
                },
          ],
          countsByProgress: { 待移交: 5, 待验收: 2 },
          designTotals: { handoff: 5, acceptance: 2, delivery: 1, open: 8 },
          total: 101,
          page: current,
          pageSize: 100,
          hasMore: current === 1,
        });
      }
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    expect(calls).toHaveLength(3);
    shows(
      root,
      "维护第一页需求",
      "第 1 / 2 页（共 101 条）",
      "待回关联用户诉求",
    );
    expect(metric(root, "设计完成待移交")).toBe("5");
    expect(metric(root, "待验收与可关闭")).toBe("2");
    expect(metric(root, "待关联用户需求")).toBe("3");
    find(root, "button", "一键生成研发需求");
    find(root, "button", "转发进度卡");
    round = 2;
    find(root, "button", "下一页").click();
    expect(root.textContent).not.toContain("维护第一页需求");
    expect(root.textContent).not.toContain("待回关联用户诉求");
    expect(calls).toHaveLength(6);
    expect(calls.slice(3).map(({ tool }) => tool)).toEqual([
      "query_stories",
      "get_my_work",
      "query_stories",
    ]);
    expect(calls[3]?.input).toMatchObject({
      type: "requirement",
      unlinked: true,
      limit: 20,
      page: 1,
    });
    expect(calls[4]?.input).toMatchObject({
      groups: ["maintained", "action"],
      markSeen: false,
    });
    expect(calls[5]?.input).toMatchObject({
      type: "story",
      maintainerTeam: "design",
      limit: 100,
      page: 2,
    });
    gate.resolve();
    await vi.waitFor(() =>
      shows(root, "维护第二页需求", "第 2 / 2 页（共 101 条）"),
    );
    expect(root.textContent).not.toContain("维护第一页需求");
    expect(root.textContent).toContain("翻页后新审核事项");
    expect(root.textContent).toContain("待回关联用户诉求");
    expect(metric(root, "设计完成待移交")).toBe("5");
    expect(metric(root, "待验收与可关闭")).toBe("2");
    expect(metric(root, "待关联用户需求")).toBe("3");
    expect(root.textContent).toContain(
      "分类统计：待移交 5 · 待交付 1 · 待验收 / 可关闭 2",
    );
    find(root, "button", "一键生成研发需求");
    find(root, "button", "转发进度卡");
  });

  it("CR-025 工作台翻页失败不重绘旧明细，授权失效和迟到响应也不重绘", async () => {
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    let round = 1;
    const calls: Array<{ tool: string; input: Record<string, unknown> }> = [];
    ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      calls.push({ tool, input: params });
      if (round === 2)
        throw Object.assign(new Error("已撤权"), {
          status: 403,
          code: "PERMISSION_DENIED",
        });
      if (tool === "get_my_work")
        return data({
          raised: [{ ...story, id: 37, title: "翻页前本人草稿" }],
        });
      if (tool === "query_stories")
        return data({
          items: [{ ...story, id: 120, title: "翻页前受理单" }],
          countsByProgress: { 用户诉求: 101 },
          total: 101,
          page: 1,
          pageSize: 100,
          hasMore: true,
        });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(root, { ...ctx, serverMode: true });
    shows(root, "翻页前受理单", "翻页前本人草稿");
    round = 2;
    find(root, "button", "下一页").click();
    expect(root.textContent).not.toContain("翻页前受理单");
    expect(root.textContent).not.toContain("翻页前本人草稿");
    await vi.waitFor(() => expect(root.textContent).toContain("已撤权"));
    expect(root.textContent).not.toContain("翻页前受理单");
    expect(root.textContent).not.toContain("翻页前本人草稿");
    expect(calls).toHaveLength(4);
    expect(calls.slice(2).map(({ tool }) => tool)).toEqual([
      "get_my_work",
      "query_stories",
    ]);
    expect(calls[3]?.input).toMatchObject({
      type: "requirement",
      unlinked: true,
      role: "raised",
      limit: 100,
      page: 2,
    });

    const next = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    const held = Promise.withResolvers<void>();
    let lateRound = 1;
    let reload: (() => Promise<void>) | undefined;
    next.ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (lateRound === 2) await held.promise;
      if (tool === "get_my_work")
        return data(
          lateRound === 3
            ? { raised: [{ ...story, id: 37, title: "刷新后本人草稿" }] }
            : { raised: [{ ...story, id: 37, title: "翻页前本人草稿" }] },
        );
      if (tool === "query_stories") {
        const current = Number(params.page ?? 1);
        if (lateRound === 2)
          return data({
            items: [{ ...story, id: 121, title: "迟到第二页" }],
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: 2,
            pageSize: 100,
            hasMore: false,
          });
        if (lateRound === 3)
          return data({
            items: [{ ...story, id: 122, title: "刷新后第二页" }],
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: false,
          });
        return data({
          items: [{ ...story, id: 120, title: "翻页前受理单" }],
          countsByProgress: { 用户诉求: 101 },
          total: 101,
          page: 1,
          pageSize: 100,
          hasMore: true,
        });
      }
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(next.root, {
      ...next.ctx,
      serverMode: true,
      onSync: (fn: () => Promise<void>) => {
        reload = fn;
      },
    });
    shows(next.root, "翻页前受理单", "翻页前本人草稿");
    lateRound = 2;
    find(next.root, "button", "下一页").click();
    expect(next.root.textContent).not.toContain("翻页前受理单");
    expect(next.root.textContent).not.toContain("翻页前本人草稿");
    lateRound = 3;
    await reload!();
    await vi.waitFor(() => shows(next.root, "刷新后第二页", "刷新后本人草稿"));
    held.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(next.root.textContent).toContain("刷新后第二页");
    expect(next.root.textContent).not.toContain("迟到第二页");
    expect(next.root.textContent).not.toContain("翻页前受理单");

    const revoked = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    const revokedGate = Promise.withResolvers<void>();
    let revokedRound = 1;
    revoked.ctx.call.mockImplementation(async (tool, input) => {
      const params = input as Record<string, unknown>;
      if (revokedRound === 2) await revokedGate.promise;
      if (tool === "get_my_work")
        return data({ raised: [{ ...story, id: 37, title: "撤权前草稿" }] });
      if (tool === "query_stories")
        return data({
          items: [
            {
              ...story,
              id: 120,
              title:
                Number(params.page ?? 1) === 1
                  ? "撤权前受理单"
                  : "撤权后迟到受理单",
            },
          ],
          countsByProgress: { 用户诉求: 101 },
          total: 101,
          page: Number(params.page ?? 1),
          pageSize: 100,
          hasMore: Number(params.page ?? 1) === 1,
        });
      throw new Error("unexpected " + tool);
    });
    await renderWorkbench(revoked.root, { ...revoked.ctx, serverMode: true });
    shows(revoked.root, "撤权前受理单", "撤权前草稿");
    revokedRound = 2;
    find(revoked.root, "button", "下一页").click();
    expect(revoked.root.textContent).not.toContain("撤权前受理单");
    expect(revoked.root.textContent).not.toContain("撤权前草稿");
    revoked.ctx.current.mockReturnValue(false);
    revokedGate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(revoked.root.textContent).not.toContain("撤权前受理单");
    expect(revoked.root.textContent).not.toContain("撤权前草稿");
    expect(revoked.root.textContent).not.toContain("撤权后迟到受理单");
  });

  it("CR-023 我的反馈识别完整 INT 回执，按本人权限核对进度，不把回执当标题搜", async () => {
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "get_story_progress"],
      { get_my_work: data({ raised: [story] }) },
    );
    await renderWorkbench(root, ctx);
    const search = find(root, "input");
    search.edit("INT-abc");
    shows(root, "请粘贴完整");
    expect(ctx.openTool).not.toHaveBeenCalled();
    const intakeId = "INT-aabbccdd-1234-5678-8888-0123456789ab";
    search.edit(intakeId);
    expect(root.textContent).not.toContain("暂无需求记录");
    find(root, "button", "查看受理进度").click();
    expect(ctx.openTool).toHaveBeenCalledWith("get_story_progress", {
      intakeId,
      format: "card",
    });
    search.keydown("Enter");
    expect(ctx.openTool).toHaveBeenCalledTimes(2);
    search.edit("37");
    shows(root, story.title);
    search.keydown("Enter");
    expect(ctx.openTool).toHaveBeenCalledTimes(2);
  });

  it("业务反馈显示本人诉求的四步进度，带着原话进入预览流程", async () => {
    const { root, ctx } = page(
      "FB",
      "业务反馈者",
      ["get_my_work", "create_story", "get_story_progress"],
      { get_my_work: data({ raised: [story] }) },
    );
    await renderWorkbench(root, ctx);
    shows(
      root,
      "业务反馈者工作台",
      "提出新诉求",
      "下一步补充",
      "我反馈的需求进展",
      "已受理",
      "设计方案",
      "研发测试中",
      "验收上线",
      story.title,
      "推测",
    );
    expect(root.descendants((entry) => entry.tag === "b")).toHaveLength(0);
    find(root, "button", "查看进度卡片").click();
    expect(ctx.openStory).toHaveBeenCalledWith(story.id, "card");
    find(root, "input").value = "角色列表加部门筛选";
    find(root, "form").submit();
    expect(ctx.navigate).toHaveBeenCalledWith("intake", {
      title: "角色列表加部门筛选",
      spec: { background: "角色列表加部门筛选" },
    });
    expect(ctx.call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
      groups: ["raised"],
      markSeen: false,
    });
  });

  it.each([
    ["DM", "设计主管"],
    ["DS", "设计人员"],
  ])("%s 显示设计移交、收尾、未关联来源和维护列表", async (id, label) => {
    const requirement = { ...story, id: 54, title: "关联这个来源" };
    const handoff = {
      ...story,
      category: "design",
      progress: { value: "待移交" },
    };
    const close = {
      ...story,
      id: 38,
      title: "可关闭的事项",
      progress: { value: "可关闭" },
    };
    const { root, ctx } = page(
      id,
      label,
      [
        "get_my_work",
        "query_stories",
        "handoff_story",
        "create_story",
        "get_story_progress",
      ],
      {
        query_stories: data({
          items: [requirement],
          countsByProgress: { 用户诉求: 1 },
        }),
        get_my_work: data({ maintained: [handoff, close], action: {} }),
      },
    );
    await renderWorkbench(root, ctx);
    if (id === "DS") {
      shows(
        root,
        `${label}工作台`,
        "我的研发需求",
        "次级入口 · 指派给我的待关联用户需求",
        "一键生成研发需求",
      );
      find(root, "button", "一键生成研发需求").click();
      expect(ctx.navigate).toHaveBeenCalledWith("intake", {
        requirementId: requirement.id,
        title: requirement.title,
        category: "feature",
        product: "9",
        module: "12",
        feedbackBy: story.feedbackBy,
      });
      return;
    }
    shows(
      root,
      `${label}工作台`,
      "待关联用户需求",
      "设计完成待移交",
      "待验收与可关闭",
      "现在需要您处理的事项",
      "团队与我维护的需求（按维护人筛选）",
    );
    expect(metric(root, "设计完成待移交")).toBe("1");
    find(root, "button", "一键生成研发需求").click();
    expect(ctx.navigate).toHaveBeenCalledWith("intake", {
      requirementId: requirement.id,
      title: requirement.title,
      category: "feature",
      product: "9",
      module: "12",
      feedbackBy: story.feedbackBy,
    });
    find(root, "button", "一键移交研发").click();
    expect(ctx.openTool).toHaveBeenCalledWith("handoff_story", {
      storyId: story.id,
      mode: "from_design",
    });
    expect(find(root, "a", "在禅道关闭收尾").attributes.get("href")).toBe(
      story.url,
    );
    expect(ctx.openTool).not.toHaveBeenCalledWith(
      "close_stories",
      expect.anything(),
    );
  });

  it("研发主管区分未就绪和待接收，并进入对应的指派和拆解表单", async () => {
    const waiting = {
      ...story,
      id: 99,
      title: "需要完善的草稿",
      status: "draft",
      waitingFor: story.maintainer,
    };
    const { root, ctx } = page(
      "RM",
      "研发主管",
      [
        "get_my_work",
        "get_team_work",
        "get_monthly_dev_queue",
        "assign_story",
        "decompose_stories",
        "get_story_progress",
      ],
      {
        get_my_work: data({
          new: [story],
          waiting_ready: [waiting],
          action: { toReceive: [story, story] },
        }),
        get_team_work: data(
          { totals: { overdue: 4 } },
          { scope: { filters: { teams: ["fe"] } } },
        ),
        get_monthly_dev_queue: data(
          { counts: { inDev: 2 } },
          { scope: { filters: { teamIds: ["fe"] } } },
        ),
      },
    );
    await renderWorkbench(root, ctx);
    expect(metric(root, "待接收并拆解")).toBe("1");
    expect(metric(root, "组内在研需求")).toBe("2");
    expect(metric(root, "团队逾期任务（仅叶子）")).toBe("4");
    shows(
      root,
      "未就绪草稿已自动隔离",
      waiting.title,
      "新到的待接收需求（拆解即接收）",
    );
    find(root, "button", "退回状态维护人").click();
    expect(ctx.openTool).toHaveBeenCalledWith("assign_story", {
      storyIds: [waiting.id],
      to: story.maintainer.account,
    });
    find(root, "button", "一键建齐阶段任务").click();
    expect(ctx.openTool).toHaveBeenCalledWith("decompose_stories", {
      storyIds: [story.id],
      template: "feature",
    });
    find(root, "button", "去批量拆解 →").click();
    expect(ctx.navigate).toHaveBeenCalledWith("schedule", { tab: "queue" });
  });

  it("研发人员区分今日到期与逾期，跳转范围和补录，隐藏未授权写入", async () => {
    const { root, ctx } = page(
      "RD",
      "研发人员",
      ["get_my_work", "create_story", "get_story_progress"],
      {
        get_my_work: data({
          action: {
            overdue: [{ ...task, id: 13, isParent: true }],
            dueToday: [task],
            unscheduled: [],
          },
          new: [
            task,
            story,
            {
              ...task,
              id: 21,
              name: "新分配的正常任务",
              timeState: "on_track",
              url: "javascript:void(0)",
            },
            { ...story, id: 21 },
          ],
        }),
      },
    );
    await renderWorkbench(root, ctx);
    expect(metric(root, "当前逾期")).toBe("0");
    expect(metric(root, "今日到期")).toBe("1");
    expect(metric(root, "临近截止 / 未排期")).toBe("0");
    expect(root.textContent.split(task.name)).toHaveLength(2);
    find(root, "button", "看范围与章节").click();
    expect(ctx.openStory).toHaveBeenCalledWith(story.id, "dev");
    find(root, "button", "急事补录草稿").click();
    expect(ctx.navigate).toHaveBeenCalledWith("intake", { mode: "backfilled" });
    expect(find(root, "a", "在禅道查看或拆子任务").attributes.get("href")).toBe(
      task.url,
    );
    shows(root, "新分配的正常任务");
    expect(root.descendants((entry) => entry.tag === "a")).toHaveLength(1);
    expect(ctx.openTool).not.toHaveBeenCalled();
  });

  it("CR-023 测试就绪单列本人可见的研发完成但无测试任务，不能冒充可开测", async () => {
    const { root, ctx } = page(
      "QA",
      "测试人员",
      ["get_my_work", "scan_workflow_risks", "get_story_progress"],
      {
        get_my_work: data({ can_start: { tests: [], upcomingTests: [] } }),
        scan_workflow_risks: data({
          hits: [
            { rule: "R02", object: { type: "story", id: 108, title: "去重" } },
            {
              rule: "R02",
              waived: {},
              object: { type: "story", id: 5, title: "不应出现" },
            },
          ],
        }),
      },
    );
    await renderWorkbench(root, ctx);
    shows(root, "缺测试任务", "#108", "去重", "请研发主管补建");
    expect(root.textContent).not.toContain("不应出现");
    expect(ctx.call.mock.calls).toContainEqual([
      "scan_workflow_risks",
      { scope: { mine: true }, rules: ["R02"] },
    ]);
    expect(root.textContent).not.toContain("可开始");
  });
  it("CR-023 主管查看需求评审和个人后续评审任务，按需求去重", async () => {
    const { root, ctx } = page(
      "DM",
      "设计主管",
      ["get_my_work", "query_stories", "get_story_progress"],
      {
        get_my_work: data({
          maintained: [],
          action: {
            toReview: [story],
            dueSoon: [
              {
                ...task,
                id: 1192,
                stage: "review",
                status: "wait",
                story: { id: 119, title: "申请入组" },
                deadline: "2026-11-27",
              },
              { ...task, id: 372, stage: "review", story },
            ],
          },
        }),
        query_stories: data({ items: [] }),
      },
    );
    await renderWorkbench(root, ctx);
    shows(root, "#119", "申请入组", "2026-11-27", "评审任务");
    expect(root.textContent.match(/申请入组/gu)).toHaveLength(1);
    expect(root.textContent).not.toContain("#372");
  });

  it("测试人员只依真实就绪分组展示两个任务栏，并选择实际发布版本", async () => {
    const { root, ctx } = page(
      "QA",
      "测试人员",
      [
        "get_my_work",
        "scan_workflow_risks",
        "get_story_progress",
        "get_plan_progress",
      ],
      {
        get_my_work: data({
          can_start: {
            tests: [task],
            upcomingTests: [{ ...task, id: 12, name: "下一项测试" }],
          },
        }),
      },
    );
    await renderWorkbench(root, ctx);
    shows(
      root,
      "现在就能测（研发已完成）",
      "即将转测（可提前排期）",
      task.name,
      "下一项测试",
      "版本发布体检",
    );
    find(root, "button", "查看完整门禁与 Bug →").click();
    expect(ctx.navigate).toHaveBeenCalledWith("release-risks", { tab: "gate" });
    expect(ctx.call).not.toHaveBeenCalledWith(
      "get_plan_progress",
      expect.anything(),
    );
  });

  it.each(["meridian", "zentao"] as const)(
    "测试人员的 %s 首页用已配置产品版本回查门禁与活跃 Bug",
    async (mode) => {
      const release = { product: 9, version: "V2.4.1", date: "2026-11-30" };
      const bug = {
        id: 77,
        title: "正式发布阻断问题",
        severity: 1,
        url: "https://zentao.example/bug/77",
      };
      const { root, ctx } = page(
        "QA",
        "测试人员",
        ["get_my_work", "get_plan_progress"],
        {
          get_my_work: data({ can_start: { tests: [task] } }),
          get_plan_progress: data({
            view: "release",
            productId: release.product,
            version: release.version,
            releaseDate: release.date,
            gate: "blocked",
            testIncompleteStoryIds: [story.id],
            openSeriousBugs: [bug],
            openBugs: [bug],
          }),
        },
        { mode, releaseCalendar: [release] },
      );
      await renderWorkbench(root, ctx);
      expect(ctx.call).toHaveBeenCalledWith("get_plan_progress", {
        view: "release",
        product: String(release.product),
        version: release.version,
      });
      if (mode === "zentao") {
        root
          .descendants(
            (node) =>
              node.tag === "button" &&
              node.textContent.startsWith("活跃 Bug 列表"),
          )[0]
          ?.click();
        shows(root, bug.title);
        expect(find(root, "a", bug.title).attributes.get("href")).toBe(bug.url);
      } else {
        shows(root, release.version, "发布阻断", "1 条");
      }
    },
  );

  it("产品管理使用计划真实月份与不同分母，选择版本后查询发布门禁", async () => {
    const storyDeliveryRate = { numerator: 1, denominator: 2, rate: 0.5 };
    const taskCompletionRate = { numerator: 3, denominator: 4, rate: 0.75 };
    const { root, ctx } = page(
      "PM",
      "产品管理",
      ["get_plan_progress", "scan_workflow_risks", "set_story_meta"],
      {
        get_plan_progress: data({
          view: "plan",
          storyDeliveryRate,
          taskCompletionRate,
          groups: [{ key: 12, storyDeliveryRate }],
        }),
      },
    );
    await renderWorkbench(root, ctx);
    shows(
      root,
      "11 月各模块 L3 计划完成度",
      "需求交付率 50%（1/2）",
      "叶子任务完成率 75%（3/4）",
      "模块 #12",
      "发布门禁",
    );
    find(root, "button", "查看发布门禁").click();
    expect(ctx.navigate).toHaveBeenCalledWith("release-risks", { tab: "gate" });
    expect(ctx.call).toHaveBeenCalledExactlyOnceWith("get_plan_progress", {
      view: "plan",
      month: "本月",
      groupBy: "module",
      includeMembers: true,
    });
  });

  it.each([
    ["DM", "设计主管"],
    ["RM", "研发主管"],
  ])("CR-018 %s 只读职责没有可写操作的承诺", async (id, label) => {
    const { root, ctx } = page(
      id,
      label,
      [
        "get_my_work",
        "query_stories",
        "get_team_work",
        "get_monthly_dev_queue",
      ],
      {
        get_my_work: data({
          action: { toReceive: [] },
          maintained: [],
          waiting_ready: [],
          new: [],
        }),
        query_stories: data({ items: [], total: 0, countsByProgress: {} }),
        get_team_work: data({ members: [], totals: { overdue: 0 } }),
        get_monthly_dev_queue: data({ buckets: { toReceive: [] }, counts: {} }),
      },
      { readOnly: true },
    );
    await renderWorkbench(root, ctx);
    expect(root.textContent).not.toMatch(/一键|建齐阶段任务|去批量拆解/);
  });

  it("CR-018 PM 从本月同一批叶子直接筛选、翻页、跟进，不自动查询版本或全产品需求", async () => {
    const members = Array.from({ length: 12 }, (_, i) => ({
      id: 100 + i,
      product: 29,
      module: 2,
      title: "本月事项" + i,
      productName: "演示产品",
      moduleName: "示例模块",
      ...(i === 1 ? { phaseNote: "测试任务已建，待开测" } : {}),
      owner: i === 2 ? null : "dev",
      progress: "待测试",
      bucket: i === 10 ? "completed" : i === 11 ? "cancelled" : "inProgress",
      leafTasks: 2,
      doneTasks: 1,
      overdue: i === 1 ? 1 : 0,
      ...(i === 1 && {
        earliestOverdue: { owner: "qa-lead", deadline: "2026-11-03" },
      }),
      unassigned: i === 3 ? 1 : 0,
      untrusted: true,
      url: "https://example.invalid/story-view-" + (100 + i) + ".html",
    }));
    const responses = {
      get_plan_progress: data({ view: "plan", members, total: 12, groups: [] }),
    };
    const { root, ctx } = page(
      "PM",
      "产品管理",
      ["get_plan_progress", "get_story_progress", "query_stories"],
      responses,
      { releaseCalendar: [{ product: 29, version: "v7", date: "2026-11-30" }] },
    );
    await renderWorkbench(root, ctx);
    expect(ctx.call).toHaveBeenCalledOnce();
    shows(root, "待跟进 10", "有逾期 1", "待指派 2", "全部 12", "本月事项1");
    shows(
      root,
      "qa-lead",
      "11-03",
      "确认新的交付时间",
      "演示产品",
      "示例模块",
      "测试任务已建，待开测",
    );
    expect(root.textContent).not.toContain("本月事项11");
    find(root, "button", "下一页").click();
    shows(root, "本月事项9");
    find(root, "button", "有逾期 1").click();
    expect(root.textContent).not.toContain("本月事项2");
    find(root, "button", "本月事项1").click();
    expect(ctx.openStory).toHaveBeenCalledWith(101, "full");
    find(root, "button", "全部 12").click();
    const search = root.descendants(
      (n) =>
        n.tag === "input" &&
        n.attributes.get("aria-label") === "搜索计划内需求或处理人",
    )[0];
    search?.edit("#111");
    shows(root, "本月事项11");
    expect(root.textContent).not.toContain("本月事项9");
    expect(ctx.call).toHaveBeenCalledOnce();
    const native = page(
      "PM",
      "产品管理",
      ["get_plan_progress", "query_stories"],
      responses,
      {
        mode: "zentao",
        releaseCalendar: [{ product: 29, version: "v7", date: "2026-11-30" }],
      },
    );
    await renderWorkbench(native.root, native.ctx);
    expect(native.ctx.call).toHaveBeenCalledOnce();
    shows(native.root, "计划内需求");
  });

  it("CR-018 PM 不把读取缺口显示成全量交付", async () => {
    const { root, ctx } = page("PM", "产品管理", ["get_plan_progress"], {
      get_plan_progress: data(
        { view: "plan", members: [], groups: [], total: 0 },
        {
          completeness: "partial",
          gaps: [{ source: "plan", reason: "分页未读完整" }],
        },
      ),
    });
    await renderWorkbench(root, ctx);
    shows(root, "仅显示已核实范围", "分页未读完整");
    expect(root.textContent).not.toContain("全部交付");
  });

  it("项目管理去重快照基线，只数有原因的顺延并将真实风险链接到详情", async () => {
    const { root, ctx } = page(
      "PJ",
      "项目管理",
      ["scan_workflow_risks", "get_plan_progress", "get_story_progress"],
      {
        scan_workflow_risks: data({
          hits: [
            {
              rule: "R02",
              severity: "high",
              level: "inferred",
              object: { ...story, type: "story" },
              owner: person,
              reason: "缺测试任务",
            },
          ],
          summary: [{ rule: "R02", name: "研发完成测试未接续", count: 1 }],
        }),
        get_plan_progress: data({
          view: "commitment",
          snapshotAvailable: true,
          snapshots: [{ productId: 9, takenAt: 1793520000000 }],
          missingSnapshotProductIds: [],
          fulfilled: [37],
          pendingStoryIds: [38, 38],
          cancelledStoryIds: [],
          unknownStoryIds: [],
          carriedOver: [
            { id: 41, reason: "等待接口" },
            { id: 42, reason: null },
          ],
        }),
      },
    );
    await renderWorkbench(root, ctx);
    expect(metric(root, "高危阻断卡点")).toBe("1");
    expect(metric(root, "11 月承诺基线")).toBe("4 条");
    expect(metric(root, "已留痕顺延 / 挪月")).toBe("1 条");
    shows(
      root,
      "最值得现在推动的 5 个卡点",
      "研发完成测试未接续",
      "缺测试任务",
      "推测",
    );
    find(root, "button", "查看详情").click();
    expect(ctx.openStory).toHaveBeenCalledWith(story.id, "full");
  });

  it("来源失败或数据不全时保留缺口，避免把缺失计成零", async () => {
    const { root, ctx } = page(
      "PJ",
      "项目管理",
      ["scan_workflow_risks", "get_plan_progress"],
      {
        scan_workflow_risks: data(
          { hits: [], summary: [] },
          {
            completeness: "partial",
            gaps: [{ source: "迭代 3", reason: "任务读取超时" }],
          },
        ),
        get_plan_progress: Object.assign(new Error("读取快照失败"), {
          status: 503,
        }),
      },
    );
    await renderWorkbench(root, ctx);
    expect(metric(root, "高危阻断卡点")).toBe("—");
    expect(metric(root, "本月承诺基线")).toBe("—");
    shows(root, "数据不完整", "任务读取超时", "读取快照失败");
  });

  it("职责切换后忽略旧工作台返回的结果", async () => {
    const { root, ctx } = page("FB", "业务反馈者", ["get_my_work"], {});
    let finish: (value: unknown) => void = () => {};
    ctx.call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const loading = renderWorkbench(root, ctx);
    ctx.current.mockReturnValue(false);
    root.replaceChildren();
    finish(data({ raised: [story] }));
    await loading;
    expect(root.textContent).toBe("");
  });

  it("CR-013 DS 工作台支持变更中筛选、260ms 搜索防抖、筛选持久化、报错重试与只读收口", async () => {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });

    const changingStory = {
      ...story,
      id: 88,
      title: "变更中的设计规范",
      status: "changing",
    };
    const { root, ctx } = page(
      "DS",
      "设计人员",
      ["get_my_work", "query_stories", "create_story", "get_story_progress"],
      {},
    );
    ctx.call.mockImplementation(async (_tool, input) => {
      const payload = input as {
        type?: string;
        status?: string[];
        keyword?: string;
      };
      if (payload.type === "requirement") {
        return data({ items: [story], countsByProgress: { 用户诉求: 1 } });
      }
      if (payload.keyword === "不存在") {
        return data({ items: [], total: 0 });
      }
      return data({ items: [changingStory], total: 1 });
    });

    await renderWorkbench(root, ctx);
    await vi.waitFor(() => shows(root, "变更中的设计规范"));
    expect(ctx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "story",
        role: "created",
        status: ["unclosed"],
      }),
    );

    // 点击标题按钮直接打开详情抽屉
    find(root, "button", "变更中的设计规范").click();
    expect(ctx.openStory).toHaveBeenCalledWith(88, "full");

    // 切换为“变更中”并验证持久化
    find(root, "button", "变更中").click();
    await vi.waitFor(() =>
      expect(ctx.call).toHaveBeenCalledWith(
        "query_stories",
        expect.objectContaining({ type: "story", status: ["changing"] }),
      ),
    );

    // 搜索防抖：连续输入只合并发送 1 次；Enter 立即触发；清空显示重置
    const callsBeforeSearch = ctx.call.mock.calls.length;
    const searchInput = find(root, "input");
    searchInput.edit("变");
    searchInput.edit("不存在");
    expect(ctx.call.mock.calls.length).toBe(callsBeforeSearch);
    await vi.advanceTimersByTimeAsync(260);
    expect(ctx.call).toHaveBeenCalledTimes(callsBeforeSearch + 1);
    expect(ctx.call).toHaveBeenLastCalledWith(
      "query_stories",
      expect.objectContaining({ keyword: "不存在", status: ["changing"] }),
    );
    shows(root, "重置筛选");
    find(root, "button", "重置筛选").click();
    await vi.waitFor(() =>
      expect(ctx.call).toHaveBeenLastCalledWith(
        "query_stories",
        expect.objectContaining({ role: "created", status: ["unclosed"] }),
      ),
    );

    // 重新挂载时应从 sessionStorage 恢复刚选筛选状态
    find(root, "button", "变更中").click();
    searchInput.edit("规范");
    searchInput.keydown("Enter");
    await vi.waitFor(() =>
      expect(ctx.call).toHaveBeenLastCalledWith(
        "query_stories",
        expect.objectContaining({ status: ["changing"], keyword: "规范" }),
      ),
    );
    const { root: restored, ctx: restoredCtx } = page(
      "DS",
      "设计人员",
      ["get_my_work", "query_stories", "create_story", "get_story_progress"],
      {
        query_stories: data({ items: [changingStory], total: 1 }),
      },
      { readOnly: true },
    );
    await renderWorkbench(restored, restoredCtx);
    expect(restoredCtx.call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({ status: ["changing"], keyword: "规范" }),
    );
    // 只读模式下隐藏页头「提需求」与次级入口「一键生成研发需求」
    expect(
      restored.descendants(
        (node) =>
          node.tag === "button" &&
          (node.textContent === "提需求" ||
            node.textContent === "一键生成研发需求"),
      ),
    ).toHaveLength(0);

    // 报错提供“重试”按钮
    const failing = page(
      "DS",
      "设计人员",
      ["get_my_work", "query_stories", "get_story_progress"],
      {},
    );
    let fail = true;
    failing.ctx.call.mockImplementation(async (_tool, input) => {
      if ((input as { type?: string }).type === "requirement") {
        return data({ items: [], countsByProgress: {} });
      }
      if (fail) throw new Error("网络异常");
      return data({ items: [changingStory], total: 1 });
    });
    await renderWorkbench(failing.root, failing.ctx);
    await vi.waitFor(() => shows(failing.root, "网络异常", "重试"));
    fail = false;
    find(failing.root, "button", "重试").click();
    await vi.waitFor(() => shows(failing.root, "变更中的设计规范"));
  });
});

describe("Neon 首屏", () => {
  it("真实待办优先，设计移交与任务不串号。筛选只改本地显示，预览独立核准", async () => {
    const root = new ElementStub("div");
    const openStory = vi.fn(),
      openDeadlineAdjust = vi.fn(),
      openNotificationPreview = vi.fn();
    const call = vi.fn(async () =>
      data({
        action: {
          overdue: [{ ...task, timeState: "overdue" }],
          dueToday: [{ ...task, id: 14, name: "检查状态" }],
          dueSoon: [
            { ...task, id: 16, timeState: "due_soon", name: "下周安排" },
          ],
        },
        raised: [
          {
            ...story,
            id: 11,
            category: "design",
            progress: { value: "待移交", level: "recorded" },
          },
          {
            ...story,
            id: 17,
            progress: { value: "已移交", level: "recorded" },
          },
        ],
      }),
    );
    const readNotificationPreview = vi.fn(async () => ({
      taskDeadline: {
        mode: "dry-run",
        completeness: "complete",
        digest: {
          segments: { overdue: [11], due_today: [14], due_soon: [] },
          includedTaskIds: [11],
        },
      },
    }));
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "DS" },
      navigation: [],
      account: "operator",
      displayName: "林乔",
      call,
      openStory,
      openDeadlineAdjust,
      openNotificationPreview,
      readNotificationPreview,
    });
    expect(
      digestSummary(await readNotificationPreview.mock.results[0]?.value)
        .excerpt,
    ).toBe("卡片展示 1 项，共 2 项");
    const today = root.descendants((n) => n.className === "neon-dashboard")[0]!;
    shows(
      today,
      "我的已逾期任务",
      "今日待处理",
      "我在跟进",
      "企微提醒",
      "待移交",
      "已移交",
      "检查状态",
      "下周安排",
    );
    expect(
      today.descendants((n) => n.className.includes("neon-todo-row")),
    ).toHaveLength(3);
    const metrics = today.descendants((n) =>
      n.className.includes("neon-metric-value"),
    );
    expect(metrics.map((n) => n.textContent)).toEqual(["1", "3", "1", "2"]);
    metrics[0]!.parent!.click();
    expect(today.textContent).not.toContain("检查状态");
    find(today, "button", "核对与改期").click();
    expect(openDeadlineAdjust).toHaveBeenCalledWith(11);
    find(today, "button", "全部待办").click();
    find(today, "button", "核对移交").click();
    expect(openStory).toHaveBeenCalledWith(11);
    find(today, "button", "展开明细").click();
    expect(openNotificationPreview).toHaveBeenCalled();
    expect(call).toHaveBeenCalledExactlyOnceWith("get_my_work", {
      homeView: "full",
      markSeen: false,
    });
    expect(readNotificationPreview).toHaveBeenCalledOnce();
  });
  it("提醒读取失败不显示零或旧汇总，任务仍可用", async () => {
    const root = new ElementStub("div");
    await renderPersonalHome(root, {
      serverMode: true,
      role: { id: "DS" },
      account: "operator",
      navigation: [],
      call: async () => data({ action: { dueToday: [task] } }),
      readNotificationPreview: async () => {
        throw Error("private");
      },
      openNotificationPreview: vi.fn(),
    });
    const today = root.descendants((n) => n.className === "neon-dashboard")[0]!;
    shows(today, task.name, "提醒暂时无法核对");
    expect(today.textContent).not.toContain("private");
    expect(
      today.descendants((n) => n.className.includes("neon-metric-value")).at(-1)
        ?.textContent,
    ).toBe("—");
  });
  it("日程按叶子任务去重，显示缺口，拒绝后清空", async () => {
    let sync!: () => Promise<void>;
    const root = new ElementStub("div");
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        data(
          {
            action: {
              dueToday: [
                task,
                { ...task, id: 13, name: "父任务", isParent: true },
              ],
            },
            new: [task],
          },
          { completeness: "partial", gaps: [{ reason: "范围未核实" }] },
        ),
      )
      .mockRejectedValueOnce({ status: 403 });
    await renderAgenda(root, {
      current: () => true,
      role: { id: "DS" },
      call,
      onSync: (f: typeof sync) => {
        sync = f;
      },
    });
    expect(call).toHaveBeenCalledWith("get_my_work", {
      homeView: "agenda",
      markSeen: false,
    });
    shows(root, task.name, "范围未核实");
    expect(root.textContent).not.toContain("父任务");
    expect(
      root.descendants((n) => n.className.includes("neon-task-row")),
    ).toHaveLength(1);
    await sync();
    expect(root.textContent).not.toContain(task.name);
  });
});
