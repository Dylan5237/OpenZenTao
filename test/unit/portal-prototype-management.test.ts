import { describe, expect, it, vi } from "vitest";

const managementModule = "../../web/management-pages.js";
const { renderReleaseRisks, renderSchedule } = (await import(
  managementModule
)) as {
  renderReleaseRisks: PageRenderer;
  renderSchedule: PageRenderer;
};

const reviewModule = "../../web/review-page.js";
const { sectionsFor, renderReview, renderGuide, renderShortcuts } =
  (await import(reviewModule)) as {
    sectionsFor: (
      role: { id: string; actions: string[] },
      serverReadOnly?: boolean,
      serverMode?: boolean,
    ) => {
      id: string;
      enabled: boolean;
      readOnly: boolean;
    }[];
    renderReview: (
      parent: ElementStub,
      ctx: ReturnType<typeof context>,
      records: Map<string, { status: string; note?: string }>,
    ) => void;
    renderGuide: PageRenderer;
    renderShortcuts: PageRenderer;
  };

type PageRenderer = (
  parent: ElementStub,
  ctx: ReturnType<typeof context>,
  initial?: Record<string, unknown>,
) => void;

type Listener = (event: { preventDefault: () => void }) => void;

class ElementStub {
  readonly children: ElementStub[] = [];
  readonly attributes = new Map<string, string>();
  readonly ownerDocument = {
    createElement: (tag: string) => new ElementStub(tag),
    createElementNS: (_namespace: string, tag: string) => new ElementStub(tag),
  };
  readonly style: Record<string, string> = {};
  private readonly listeners = new Map<string, Listener>();
  private content = "";
  className = "";
  name = "";
  value = "";
  checked = false;
  disabled = false;
  hidden = false;

  constructor(readonly tagName: string) {}

  get textContent(): string {
    return [this.content, ...this.children.map((child) => child.textContent)]
      .filter(Boolean)
      .join(" ");
  }

  set textContent(value: string) {
    this.content = value;
    this.children.length = 0;
  }

  set innerHTML(_: string) {
    throw new Error("需求与风险证据必须用安全的文本节点展示。");
  }

  append(...children: Array<ElementStub | string>) {
    for (const child of children) {
      if (typeof child !== "string") this.children.push(child);
      else {
        const node = new ElementStub("#text");
        node.textContent = child;
        this.children.push(node);
      }
    }
  }

  replaceChildren(...children: ElementStub[]) {
    this.textContent = "";
    this.append(...children);
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, listener);
  }

  emit(type: string) {
    if (type !== "click" || !this.disabled)
      this.listeners.get(type)?.({ preventDefault: () => {} });
  }

  find(predicate: (element: ElementStub) => boolean): ElementStub | undefined {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const result = child.find(predicate);
      if (result) return result;
    }
  }

  button(label: string): ElementStub {
    return this.get(
      (node) => node.tagName === "button" && node.textContent.includes(label),
    );
  }

  get(predicate: (element: ElementStub) => boolean): ElementStub {
    const node = this.find(predicate);
    if (!node) throw new Error("未找到对应的管理页控件。");
    return node;
  }
}

function query(data: unknown, extras: object = {}) {
  return {
    ok: true,
    data,
    scope: {
      asOf: "2026-11-25T08:08:00.000Z",
      filters: { month: "2026-11" },
    },
    completeness: "complete",
    gaps: [],
    inferences: [],
    ...extras,
  };
}

function context(
  id: string,
  actions: string[],
  respond: (name: string, input: Record<string, unknown>) => unknown,
) {
  return {
    role: { id, label: id, actions },
    account: "signed-in",
    call: vi.fn(async (name: string, input: Record<string, unknown>) =>
      respond(name, input),
    ),
    current: () => true,
    navigate: vi.fn(),
    openTool: vi.fn(),
    openStory: vi.fn(),
    renderRead: vi.fn(),
    close: vi.fn(),
    canSwitchRole: (target: string) => target === id,
    switchRole: vi.fn(),
  };
}

function klass(node: ElementStub, name: string): boolean {
  return node.className.split(" ").includes(name);
}

function nodes(
  root: ElementStub,
  predicate: (node: ElementStub) => boolean,
): ElementStub[] {
  const found: ElementStub[] = [];
  if (predicate(root)) found.push(root);
  for (const child of root.children) found.push(...nodes(child, predicate));
  return found;
}

function buttons(root: ElementStub, label?: string): ElementStub[] {
  return nodes(
    root,
    (node) =>
      node.tagName === "button" &&
      (label === undefined || node.textContent.includes(label)),
  );
}

function buttonWithin(root: ElementStub, label: string): ElementStub {
  const found = buttons(root, label)[0];
  if (!found) throw new Error(`未找到按钮 ${label}`);
  return found;
}

function cardWithTitle(root: ElementStub, title: string): ElementStub {
  const found = nodes(
    root,
    (node) =>
      node.tagName === "section" &&
      klass(node, "panel-card") &&
      nodes(
        node,
        (child) => child.tagName === "h2" && child.textContent.includes(title),
      ).length > 0,
  )[0];
  if (!found) throw new Error(`未找到卡片 ${title}`);
  return found;
}

const toReceive = {
  id: 72,
  title: "<img src=x> 排期优化",
  receiver: { account: "rm", realname: "研发主管" },
  progress: { value: "待接收", level: "inferred" },
  carriedOver: true,
};

describe("WEB-03 / WEB-04 原型管理页面", () => {
  it("v11 的拆解工作队列使用五项分桶样式，只读角色可进入并查看", async () => {
    const root = new ElementStub("main");
    const ctx = context("DM", ["get_monthly_dev_queue"], () =>
      query({
        buckets: {
          toReceive: [toReceive],
          inDev: [],
          carriedOver: [],
          planNoIteration: [],
          iterationNoPlan: [],
        },
        counts: { mainPool: 1 },
      }),
    );
    renderSchedule(root, ctx);
    await vi.waitFor(() => expect(root.textContent).toContain(toReceive.title));
    expect(
      root.get((node) => klass(node, "bucket-strip")).children,
    ).toHaveLength(5);
    expect(root.textContent).toContain("只读查看");
    expect(root.textContent).not.toContain("一键建齐阶段任务 (");
  });

  it("个人排期请求只读本人数据，无法提交团队临时指派试算", async () => {
    const root = new ElementStub("main");
    const ctx = context("RD", ["get_member_schedule"], () =>
      query({ members: [] }),
    );
    renderSchedule(root, ctx, {
      tab: "matrix",
      members: ["other"],
      newTask: { estimateHours: 10 },
    });
    await vi.waitFor(() => expect(ctx.call).toHaveBeenCalled());
    expect(ctx.call).toHaveBeenCalledWith("get_member_schedule", {
      members: ["signed-in"],
      bucket: "week",
    });
    expect(root.textContent).toContain("我的月度排期");
    expect(root.textContent).not.toContain("临时任务推荐谁");
  });

  it("AC-42 / AC-54 展示五桶和未就绪，所选需求进入一张真实批量预览", async () => {
    const root = new ElementStub("main");
    const ctx = context(
      "RM",
      ["get_monthly_dev_queue", "decompose_stories"],
      () =>
        query({
          buckets: {
            toReceive: [toReceive, { ...toReceive, id: 73 }],
            inDev: [],
            carriedOver: [],
            planNoIteration: [],
            iterationNoPlan: [],
          },
          counts: {
            mainPool: 2,
            toReceive: 2,
            inDev: 0,
            carriedOver: 0,
            planNoIteration: 0,
            iterationNoPlan: 0,
            notReady: 1,
            missing: 0,
            unbucketed: 0,
          },
          notReady: [{ ...toReceive, id: 75, title: "等待设计完成" }],
        }),
    );
    renderSchedule(root, ctx);
    await vi.waitFor(() => expect(root.textContent).toContain("等待设计完成"));
    expect(
      root.get((node) => klass(node, "bucket-strip")).children,
    ).toHaveLength(5);
    expect(root.textContent).toContain(toReceive.title);
    expect(ctx.call).toHaveBeenCalledWith("get_monthly_dev_queue", {
      includeNotReady: true,
    });
    for (const id of [72, 73]) {
      const pick = root.get(
        (node) => node.attributes.get("aria-label") === `选择需求 #${id}`,
      );
      pick.checked = true;
      pick.emit("change");
    }
    root.button("一键建齐阶段任务 (2)").emit("click");
    root.get((node) => node.name === "devAssignee").value = "rd-dev";
    root.get((node) => node.name === "devDeadline").value = "2026-12-03";
    root.get((node) => node.name === "testAssignee").value = "qa-member";
    root
      .get(
        (node) =>
          node.tagName === "form" && klass(node, "management-decompose"),
      )
      .emit("submit");
    expect(ctx.openTool).toHaveBeenCalledWith(
      "decompose_stories",
      {
        storyIds: [72, 73],
        template: "feature",
        assignees: { dev: "rd-dev", test: "qa-member" },
        dates: { dev: { deadline: "2026-12-03" } },
        notify: true,
      },
      { preview: true },
    );
    expect(ctx.call).toHaveBeenCalledTimes(1);
  });

  it("AC-40 / AC-41 从排期契约展示四周负荷，提交工时和日期试算", async () => {
    const root = new ElementStub("main");
    const ctx = context("PJ", ["get_member_schedule"], (_name, input) =>
      query({
        members: [
          {
            account: "rd-dev",
            realname: "研发同事",
            capacityHours: 42,
            buckets: [
              ["11-26", "12-02"],
              ["12-03", "12-09"],
              ["12-10", "12-16"],
              ["12-17", "12-23"],
            ].map(([start, end]) => ({
              start: `2026-${start}`,
              end: `2026-${end}`,
              leftHours: 4,
              taskCount: 2,
              missingEstimate: 1,
            })),
            overdue: [
              { id: 8, name: "逾期核对", deadline: "2026-11-23", left: 2 },
            ],
            unscheduled: [{ id: 9, name: "尚未排期" }],
          },
        ],
        suggestions: input.newTask
          ? [
              {
                account: "rd-dev",
                realname: "研发同事",
                suggestedDeadline: "2026-12-03",
                reason: "截至期望日期，已知剩余容量 10 小时。",
              },
            ]
          : undefined,
      }),
    );
    renderSchedule(root, ctx, { tab: "matrix" });
    await vi.waitFor(() =>
      expect(root.textContent).toContain("区间已排 16h / 总容量 58h"),
    );
    expect(root.textContent).toContain("缺工时 4");
    expect(root.textContent).toContain("逾期任务");
    expect(root.textContent).toContain("未排期任务");
    expect(root.textContent).toContain("12-17 ~ 12-23");
    expect(root.textContent).not.toContain("月度待研发与批量拆解");
    expect(
      root.button("月度排期与人选试算").attributes.get("aria-pressed"),
    ).toBe("true");
    root.get((node) => node.name === "estimateHours").value = "5.5";
    root.get((node) => node.name === "deadline").value = "2026-12-04";
    root
      .get(
        (node) => node.tagName === "form" && klass(node, "management-suggest"),
      )
      .emit("submit");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("已知剩余容量 10 小时"),
    );
    expect(ctx.call).toHaveBeenLastCalledWith("get_member_schedule", {
      bucket: "week",
      newTask: { estimateHours: 5.5, deadline: "2026-12-04" },
    });
  });

  it("CR-023 项目经理显式带出唯一可见研发团队，试算失败时在推荐栏解释下一步", async () => {
    const root = new ElementStub("main");
    const ctx = {
      ...context("PJ", ["get_member_schedule"], (_name, input) => {
        if (input.newTask)
          throw Object.assign(new Error("缺少所需配置。"), {
            code: "CONFIG_MISSING",
          });
        return query({ members: [] });
      }),
      developmentTeams: [
        { id: "dev", name: "研发组", members: ["rm", "rd", "qa"] },
      ],
    };
    renderSchedule(root, ctx, { tab: "matrix" });
    await vi.waitFor(() =>
      expect(ctx.call).toHaveBeenCalledWith("get_member_schedule", {
        bucket: "week",
        members: ["rm", "rd", "qa"],
      }),
    );
    root.get((node) => node.name === "estimateHours").value = "4";
    root
      .get(
        (node) => node.tagName === "form" && klass(node, "management-suggest"),
      )
      .emit("submit");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("本次试算未完成"),
    );
    expect(root.textContent).toContain("成员账号");
    const another = new ElementStub("main");
    renderSchedule(another, ctx, { tab: "matrix", members: ["ds"] });
    expect(ctx.call).toHaveBeenLastCalledWith("get_member_schedule", {
      bucket: "week",
      members: ["ds"],
    });
  });

  it("AC-46 设计人员从拆解与排期进入设计模板，不读取研发队列", () => {
    const root = new ElementStub("main");
    const ctx = context("DS", ["decompose_stories"], () => {
      throw new Error("设计任务入口不应调用研发队列或成员排期。");
    });
    renderSchedule(root, ctx, { storyId: 72 });
    root.button("配置设计阶段任务").emit("click");
    expect(root.textContent).toContain("【设计】【评审】【传递】");
    expect(ctx.openTool).toHaveBeenCalledWith("decompose_stories", {
      template: "design",
      storyIds: [72],
    });
    expect(ctx.call).not.toHaveBeenCalled();
  });

  it("AC-62 / AC-63 门禁读实际版本，产品管理跳转关联需求的例外预览", async () => {
    const root = new ElementStub("main");
    const ctx = context(
      "PM",
      ["get_plan_progress", "set_story_meta", "get_story_progress"],
      () =>
        query({
          view: "release",
          version: "V7.1.0",
          productId: 29,
          releaseDate: "2026-12-08",
          workdaysUntilRelease: 2,
          gate: "blocked",
          storyIds: [72],
          progressGroups: [{ progress: "测试中", storyIds: [72] }],
          testCompletionRate: { numerator: 0, denominator: 1, rate: 0 },
          testIncompleteStoryIds: [72],
          testEvidenceMissingStoryIds: [],
          openSeriousBugs: [
            { id: 21, story: 72, severity: 1, title: "阻断下载" },
          ],
          waivers: [],
        }),
    );
    renderReleaseRisks(root, ctx, {
      tab: "release",
      version: "V7.1.0",
      product: "29",
    });
    await vi.waitFor(() => expect(root.textContent).toContain("红灯阻断"));
    expect(ctx.call).toHaveBeenCalledWith("get_plan_progress", {
      view: "release",
      version: "V7.1.0",
      product: "29",
    });
    expect(root.textContent).toContain("阻断下载");
    root.button("批准例外放行").emit("click");
    root.button("填写例外原因").emit("click");
    expect(ctx.openTool).toHaveBeenCalledWith("set_story_meta", {
      storyId: 72,
      waiver: { rule: "R13" },
    });
  });

  it("FB-006 空版本保持待查询，QA 风险页保留真实缺口并隐藏无权标签", async () => {
    const pm = new ElementStub("main");
    const pmCtx = context("PM", ["get_plan_progress"], () => {
      throw new Error("空版本不应调用查询");
    });
    renderReleaseRisks(pm, pmCtx);
    expect(pm.textContent).toContain("选择产品与发布版本");
    expect(pmCtx.call).not.toHaveBeenCalled();

    const qa = new ElementStub("main");
    const qaCtx = context("QA", ["scan_workflow_risks"], () =>
      query(
        { hits: [], summary: [] },
        {
          completeness: "partial",
          gaps: [{ source: "tasks:49", reason: "迭代读取超时" }],
        },
      ),
    );
    renderReleaseRisks(qa, qaCtx, { tab: "risks" });
    await vi.waitFor(() => expect(qa.textContent).toContain("迭代读取超时"));
    expect(qaCtx.call).toHaveBeenCalledWith("scan_workflow_risks", {
      scope: { mine: true },
    });
    expect(qa.textContent).toContain("无法确认全量风险");
    expect(qa.textContent).not.toContain("模拟");
    expect(qa.textContent).not.toMatch(
      /版本发布门禁|L3 计划与承诺|没有发布门禁读取权限/u,
    );
    expect(qaCtx.call).toHaveBeenCalledTimes(1);
  });

  it("CR-025 门禁可切回上次输入的标识，不复用其他版本的发布事实", async () => {
    const root = new ElementStub("main");
    const ctx = context("QA", ["get_plan_progress"], (_, input) =>
      query({
        view: "release",
        version: input.version,
        productId: 29,
        releaseDate: input.version === "V7.1.1" ? "2026-12-05" : "2026-12-18",
        gate: "ready",
        testCompletionRate: { numerator: 1, denominator: 1, rate: 1 },
        waivers: [],
      }),
    );
    renderReleaseRisks(root, ctx, { tab: "gate", version: "V7.1.1" });
    await vi.waitFor(() => expect(root.textContent).toContain("2026-12-05"));
    root.get((node) => node.name === "version").value = "V7.1.2";
    root.get((node) => node.tagName === "form").emit("submit");
    expect(root.button("V7.1.1").textContent).not.toContain("2026-12-05");
    await vi.waitFor(() => expect(root.textContent).toContain("2026-12-18"));
    expect(root.textContent).not.toContain("2026-12-05");
    root.button("V7.1.1").emit("click");
    await vi.waitFor(() => expect(root.textContent).toContain("2026-12-05"));
    expect(root.textContent).not.toContain("2026-12-18");
    expect(ctx.call).toHaveBeenCalledTimes(3);
  });

  it("QA 可读取实际版本，部分数据不能给绿灯，切换风险标签保留版本查询", async () => {
    const root = new ElementStub("main");
    const ctx = context(
      "QA",
      ["get_plan_progress", "scan_workflow_risks"],
      (tool) => {
        if (tool === "scan_workflow_risks")
          return query({ hits: [], summary: [] });
        return query(
          {
            view: "release",
            version: "V7.1.1",
            gate: "ready",
            testCompletionRate: { numerator: 1, denominator: 1, rate: 1 },
            waivers: [],
          },
          {
            completeness: "partial",
            gaps: [{ source: "bugs:29", reason: "产品缺陷读取超时" }],
          },
        );
      },
    );
    renderReleaseRisks(root, ctx, { tab: "gate", version: "V7.1.1" });
    await vi.waitFor(() => expect(root.textContent).toContain("门禁待核实"));
    expect(root.textContent).toContain("产品缺陷读取超时");
    expect(root.textContent).not.toContain("绿灯通过");
    expect(root.textContent).not.toMatch(/仅产品管理可批准例外|L3 计划与承诺/u);
    root.button("风险与卡点").emit("click");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("当前筛选范围暂未发现卡点"),
    );
    expect(root.textContent).toContain("本人相关卡点 (0)");
    expect(root.textContent).toContain("不代表团队没有风险");
    root.button("版本发布门禁").emit("click");
    expect(root.get((node) => node.name === "version").value).toBe("V7.1.1");
    expect(root.textContent).not.toContain("产品缺陷读取超时");
    await vi.waitFor(() => expect(root.textContent).toContain("门禁待核实"));
    expect(ctx.call).toHaveBeenCalledTimes(3);
    expect(ctx.call).toHaveBeenLastCalledWith("get_plan_progress", {
      view: "release",
      version: "V7.1.1",
    });
    expect(ctx.openTool).not.toHaveBeenCalled();
  });

  it("AC-53 / AC-69 巡检按严重程度筛选，研发主管可进入缺阶段补建预览", async () => {
    const root = new ElementStub("main");
    const ctx = context(
      "RM",
      ["scan_workflow_risks", "decompose_stories", "get_story_progress"],
      () =>
        query({
          hits: [
            {
              rule: "R02",
              severity: "high",
              level: "inferred",
              object: { type: "story", id: 72, title: "测试待接续" },
              reason: "研发已完成",
              suggestion: "补建测试任务",
            },
            {
              rule: "R05",
              severity: "medium",
              level: "recorded",
              object: { type: "story", id: 73, title: "验收范围待核对" },
              reason: "验收标准缺失",
            },
          ],
          summary: [
            { rule: "R02", name: "阶段缺口", count: 1 },
            { rule: "R05", name: "验收内容", count: 1 },
          ],
        }),
    );
    renderReleaseRisks(root, ctx, { tab: "risks", team: "fe", product: "29" });
    await vi.waitFor(() => expect(root.textContent).toContain("测试待接续"));
    expect(ctx.call).toHaveBeenCalledWith("scan_workflow_risks", {
      scope: { team: "fe", product: "29" },
    });
    root.button("高危阻断").emit("click");
    expect(root.textContent).toContain("推测");
    expect(root.textContent).not.toContain("验收范围待核对");
    root.button("补齐阶段任务").emit("click");
    expect(ctx.openTool).toHaveBeenCalledWith("decompose_stories", {
      storyIds: [72],
      template: "next_stage",
    });
  });

  it("CR-025 计划切回及展开按当前权限重新取证，撤权清除旧统计", async () => {
    const root = new ElementStub("main");
    let count = 0;
    const ctx = context(
      "PJ",
      ["get_plan_progress", "scan_workflow_risks"],
      (tool, input) => {
        if (tool === "scan_workflow_risks")
          return query({ hits: [], summary: [] });
        if (input.view === "plan") {
          count++;
          if (count === 3)
            throw Object.assign(new Error("计划已撤权"), {
              status: 403,
              code: "PERMISSION_DENIED",
            });
          return query({
            view: "plan",
            groups: [],
            planIds: [1],
            storyDeliveryRate: {
              numerator: count,
              denominator: 4,
              rate: count / 4,
            },
            taskCompletionRate: { numerator: 3, denominator: 4, rate: 0.75 },
          });
        }
        return query({
          view: input.view,
          executionIds: [],
          storyIds: [],
          snapshots: [],
          snapshotAvailable: false,
          missingSnapshotProductIds: [29],
          carriedOver: [],
        });
      },
    );
    renderReleaseRisks(root, ctx, { tab: "plans", product: "29", plan: "51" });
    await vi.waitFor(() => expect(root.textContent).toContain("25%（1 / 4）"));
    root.button("风险与卡点").emit("click");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("当前筛选范围暂未发现卡点"),
    );
    root.button("L3 计划与承诺").emit("click");
    expect(root.textContent).not.toContain("25%（1 / 4）");
    await vi.waitFor(() => expect(root.textContent).toContain("50%（2 / 4）"));
    root.button("查看月度承诺与迭代").emit("click");
    expect(root.textContent).not.toContain("50%（2 / 4）");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("未能核对所选范围"),
    );
    expect(root.textContent).not.toContain("缺少月初承诺快照");
    expect(ctx.call.mock.calls.slice(-3).map(([, input]) => input)).toEqual([
      {
        view: "plan",
        groupBy: "module",
        includeMembers: true,
        product: "29",
        plan: "51",
      },
      { view: "commitment", product: "29" },
      { view: "iteration", product: "29" },
    ]);
  });

  it("AC-60 / AC-65 计划比率分开展示，无快照显示待补齐", async () => {
    const root = new ElementStub("main");
    const ctx = context("PJ", ["get_plan_progress"], (_, input) =>
      query(
        input.view === "plan"
          ? {
              view: "plan",
              groups: [],
              planIds: [1],
              storyDeliveryRate: { numerator: 2, denominator: 4, rate: 0.5 },
              taskCompletionRate: { numerator: 3, denominator: 4, rate: 0.75 },
            }
          : {
              view: "commitment",
              snapshots: [],
              snapshotAvailable: false,
              missingSnapshotProductIds: [29],
              carriedOver: [],
            },
      ),
    );
    renderReleaseRisks(root, ctx, { tab: "plans" });
    await vi.waitFor(() => expect(root.textContent).toContain("50%（2 / 4）"));
    expect(ctx.call).toHaveBeenCalledOnce();
    expect(ctx.call).toHaveBeenCalledWith("get_plan_progress", {
      view: "plan",
      groupBy: "module",
      includeMembers: true,
    });
    root.button("查看月度承诺与迭代").emit("click");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("缺少月初承诺快照"),
    );
    expect(ctx.call).toHaveBeenCalledTimes(4);
    expect(ctx.call.mock.calls.map(([, input]) => input.view)).toEqual([
      "plan",
      "plan",
      "commitment",
      "iteration",
    ]);
    expect(root.textContent).toContain("50%（2 / 4）");
    expect(root.textContent).toContain("75%（3 / 4）");
    expect(root.textContent).toContain("#29");
  });
});

describe("v11 评审与说明抽屉", () => {
  it("业务反馈者本地保留两个入口，集中模式增加个人待办", () => {
    expect(
      sectionsFor({ id: "FB", actions: ["create_story"] }).map(({ id }) => id),
    ).toEqual(["workbench", "intake"]);
    expect(
      sectionsFor({ id: "FB", actions: ["create_story"] }, false, true).map(
        ({ id }) => id,
      ),
    ).toEqual(["home", "workbench", "intake"]);
    const dm = sectionsFor({
      id: "DM",
      actions: ["query_stories", "create_story"],
    });
    expect(dm).toContainEqual(
      expect.objectContaining({
        id: "schedule",
        enabled: true,
        readOnly: true,
      }),
    );
    expect(dm).toContainEqual(
      expect.objectContaining({
        id: "release-risks",
        enabled: true,
        readOnly: true,
      }),
    );
    expect(dm).toContainEqual(
      expect.objectContaining({
        id: "review-board",
        enabled: true,
        readOnly: false,
      }),
    );
  });

  it("现场评审进度随获准角色表决更新，只读角色无法修改已有表决", () => {
    const records = new Map<string, { status: string; note?: string }>();
    const root = new ElementStub("main");
    renderReview(
      root,
      context("DM", [], () => undefined),
      records,
    );
    expect(
      root.get((node) => klass(node, "decisions-grid-2")).children,
    ).toHaveLength(5);
    root.button("✓ 通过").emit("click");
    expect(root.textContent).toContain("现场表决进度：1 / 16");
    expect(records.get("D-01")?.status).toBe("通过");
    const readonly = new ElementStub("main");
    renderReview(
      readonly,
      context("QA", [], () => undefined),
      records,
    );
    expect(readonly.button("需调整").disabled).toBe(true);
    readonly.button("需调整").emit("click");
    expect(records.get("D-01")?.status).toBe("通过");
    expect(readonly.textContent).toContain("17 条协作规范速查");
  });

  it("评审说明包含四段走查，一句话示例走真实入口而不执行写入", () => {
    const guide = new ElementStub("div");
    const ctx = context("FB", ["get_my_work", "create_story"], () => undefined);
    renderGuide(guide, ctx);
    expect(
      guide.get((node) => klass(node, "walkthrough-list")).children,
    ).toHaveLength(4);
    const assistant = new ElementStub("div");
    renderShortcuts(assistant, ctx);
    assistant.button("发送这句话").emit("click");
    expect(
      assistant.get((node) => klass(node, "chat-bubble")).textContent,
    ).toContain("我提的需求");
    expect(ctx.call).not.toHaveBeenCalled();
    expect(ctx.openTool).not.toHaveBeenCalled();
  });

  it("CR-013 集中只读模式隐藏排期与发布页面中的写操作按钮并强制只读横幅", async () => {
    const scheduleCtx = {
      ...context(
        "RM",
        ["get_monthly_dev_queue", "decompose_stories", "reschedule_story"],
        () =>
          query({
            counts: { toReceive: 1, mainPool: 1 },
            buckets: {
              toReceive: [toReceive],
              inDev: [],
              carriedOver: [],
              planNoIteration: [],
              iterationNoPlan: [],
            },
          }),
      ),
      readOnly: true,
    };
    const scheduleRoot = new ElementStub("main");
    renderSchedule(scheduleRoot, scheduleCtx);
    await vi.waitFor(() =>
      expect(scheduleRoot.textContent).toContain("排期优化"),
    );
    expect(() => scheduleRoot.button("一键建齐阶段任务")).toThrow();
    expect(() => scheduleRoot.button("挪至下月")).toThrow();
    expect(scheduleRoot.textContent).toContain("核对接收人和缺少的阶段任务");
    expect(scheduleRoot.textContent).not.toContain("月度排期与人选试算");
    expect(scheduleRoot.textContent).not.toMatch(
      /一站式建齐|一键建齐|仅研发主管|批量拆解|临时指派/u,
    );

    const releaseCtx = {
      ...context("PM", ["get_plan_progress", "set_story_meta"], () =>
        query({
          view: "release",
          version: "V7.1.0",
          productId: 29,
          releaseDate: "2026-12-08",
          workdaysUntilRelease: 2,
          gate: "blocked",
          storyIds: [72],
          progressGroups: [{ progress: "测试中", storyIds: [72] }],
          testCompletionRate: { numerator: 0, denominator: 1, rate: 0 },
          testIncompleteStoryIds: [72],
          testEvidenceMissingStoryIds: [],
          openSeriousBugs: [
            { id: 21, story: 72, severity: 1, title: "阻断下载" },
          ],
          waivers: [],
        }),
      ),
      readOnly: true,
    };
    const releaseRoot = new ElementStub("main");
    renderReleaseRisks(releaseRoot, releaseCtx, {
      tab: "release",
      version: "V7.1.0",
      product: "29",
    });
    await vi.waitFor(() =>
      expect(releaseRoot.textContent).toContain("红灯阻断"),
    );
    expect(releaseRoot.textContent).toContain("只读查看");
    expect(() => releaseRoot.button("批准例外放行")).toThrow();
    expect(() => releaseRoot.button("仅产品管理可批准例外")).toThrow();
  });
});

describe("CR-025 大型列表使用本地分页", () => {
  it("风险页只渲染当前页，筛选基于全体命中并保留全量统计、翻页、缺口和操作", async () => {
    const activeHits = Array.from({ length: 4000 }, (_, index) => {
      const id = index + 1;
      const high = id <= 25;
      return {
        rule: high ? "R02" : "R06",
        severity: high ? "high" : "low",
        level: "recorded",
        object: { type: "story", id, title: `风险需求 ${id}` },
        reason: `阻塞原因 ${id}`,
        owner: { account: "rd", realname: "研发" },
        ...(high && { suggestion: "补建测试任务" }),
      };
    });
    const waivedHits = Array.from({ length: 25 }, (_, index) => ({
      rule: "R01",
      severity: "medium",
      level: "recorded",
      object: {
        type: "story",
        id: 5001 + index,
        title: `豁免需求 ${5001 + index}`,
      },
      reason: "历史豁免",
      waived: { by: "产品管理", reason: "已批准" },
    }));
    const root = new ElementStub("main");
    const ctx = context(
      "RM",
      ["scan_workflow_risks", "get_story_progress", "decompose_stories"],
      () =>
        query(
          {
            hits: [...activeHits, ...waivedHits],
            summary: [
              { rule: "R02", name: "阶段缺口", count: 25 },
              { rule: "R06", name: "结构违规", count: 3975 },
              { rule: "R01", name: "任务逾期", count: 25 },
            ],
          },
          {
            completeness: "partial",
            gaps: [{ source: "tasks:49", reason: "迭代读取超时" }],
          },
        ),
    );
    renderReleaseRisks(root, ctx, { tab: "risks", team: "fe", product: "29" });
    await vi.waitFor(() => expect(root.textContent).toContain("风险需求 1"));
    expect(ctx.call).toHaveBeenCalledTimes(1);
    expect(ctx.call).toHaveBeenCalledWith("scan_workflow_risks", {
      scope: { product: "29", team: "fe" },
    });
    expect(root.textContent).toContain("风险与卡点（已读取 4000）");
    expect(root.textContent).toContain("全部卡点 (已读取 4000)");
    expect(root.textContent).toContain("迭代读取超时");
    expect(root.textContent).toContain("风险需求 20");
    expect(root.textContent).not.toContain("风险需求 21");
    expect(root.textContent).not.toContain("风险需求 1021");
    expect(root.textContent).toContain(
      "第 1 / 200 页（已读取 4000 条，数据不完整）",
    );
    expect(buttons(root).length).toBeLessThan(120);

    buttonWithin(root, "下一页").emit("click");
    expect(root.textContent).toContain("风险需求 21");
    expect(root.textContent).not.toContain("风险需求 1 ");
    expect(root.textContent).toContain(
      "第 2 / 200 页（已读取 4000 条，数据不完整）",
    );

    root.button("高危阻断").emit("click");
    expect(root.textContent).toContain(
      "第 1 / 2 页（已读取 25 条，数据不完整）",
    );
    expect(root.textContent).toContain("风险需求 1");
    expect(root.textContent).not.toContain("风险需求 21");
    buttonWithin(root, "下一页").emit("click");
    expect(root.textContent).toContain("风险需求 21");
    expect(root.textContent).toContain("风险需求 25");
    expect(root.textContent).not.toContain("风险需求 1 ");
    expect(buttons(root, "下一页")[0]?.disabled).toBe(true);
    buttons(root, "查看需求")[0]?.emit("click");
    expect(ctx.openStory).toHaveBeenCalledWith(21, undefined);
    buttons(root, "补齐阶段任务")[0]?.emit("click");
    expect(ctx.openTool).toHaveBeenCalledWith("decompose_stories", {
      storyIds: [21],
      template: "next_stage",
    });

    const waivedCard = cardWithTitle(root, "已登记规则豁免记录");
    expect(waivedCard.textContent).toContain("豁免需求 5001");
    expect(waivedCard.textContent).not.toContain("豁免需求 5021");
    expect(waivedCard.textContent).toContain(
      "第 1 / 2 页（已读取 25 条，数据不完整）",
    );
    buttonWithin(waivedCard, "下一页").emit("click");
    expect(waivedCard.textContent).toContain("豁免需求 5021");
    expect(buttonWithin(waivedCard, "下一页").disabled).toBe(true);
  });

  it("排期队列分页渲染大批待接收需求，跨页保留勾选与批量数量", async () => {
    const stories = Array.from({ length: 45 }, (_, index) => ({
      ...toReceive,
      id: 100 + index,
      title: `待接收需求 ${100 + index}`,
      carriedOver: false,
    }));
    const root = new ElementStub("main");
    const ctx = context(
      "RM",
      ["get_monthly_dev_queue", "decompose_stories", "get_story_progress"],
      () =>
        query({
          buckets: {
            toReceive: stories,
            inDev: [],
            carriedOver: [],
            planNoIteration: [],
            iterationNoPlan: [],
          },
          counts: {
            mainPool: 45,
            toReceive: 45,
            inDev: 0,
            carriedOver: 0,
            planNoIteration: 0,
            iterationNoPlan: 0,
            notReady: 0,
            missing: 0,
            unbucketed: 0,
          },
        }),
    );
    renderSchedule(root, ctx);
    await vi.waitFor(() =>
      expect(root.textContent).toContain("待接收需求 100"),
    );
    expect(root.textContent).toContain("待接收需求 119");
    expect(root.textContent).not.toContain("待接收需求 120");
    expect(root.textContent).not.toContain("待接收需求 121");
    expect(root.textContent).toContain("第 1 / 3 页（共 45 条）");
    expect(buttons(root).length).toBeLessThan(100);
    const firstPick = root.get(
      (node) => node.attributes.get("aria-label") === "选择需求 #100",
    );
    firstPick.checked = true;
    firstPick.emit("change");
    expect(root.textContent).toContain("一键建齐阶段任务 (1)");

    buttonWithin(root, "下一页").emit("click");
    expect(root.textContent).toContain("待接收需求 120");
    expect(root.textContent).toContain("待接收需求 121");
    expect(root.textContent).not.toContain("待接收需求 100");
    const secondPick = root.get(
      (node) => node.attributes.get("aria-label") === "选择需求 #120",
    );
    secondPick.checked = true;
    secondPick.emit("change");
    expect(root.textContent).toContain("一键建齐阶段任务 (2)");

    buttonWithin(root, "下一页").emit("click");
    expect(root.textContent).toContain("待接收需求 144");
    expect(root.textContent).toContain("第 3 / 3 页（共 45 条）");
    expect(buttonWithin(root, "下一页").disabled).toBe(true);

    buttonWithin(root, "上一页").emit("click");
    buttonWithin(root, "上一页").emit("click");
    expect(root.textContent).toContain("第 1 / 3 页（共 45 条）");
    const restored = root.get(
      (node) => node.attributes.get("aria-label") === "选择需求 #100",
    );
    expect(restored.checked).toBe(true);
  });

  it("计划页的 L3 分组、承诺分类、挪月留痕和配对组都采用本地分页", async () => {
    const root = new ElementStub("main");
    const ctx = context(
      "PJ",
      ["get_plan_progress", "get_story_progress"],
      (_name, input) => {
        if (input.view === "commitment")
          return query({
            view: "commitment",
            snapshots: [
              {
                productId: 29,
                takenAt: "2026-11-01T00:00:00.000Z",
                source: "imported",
              },
            ],
            snapshotAvailable: true,
            fulfilled: Array.from({ length: 45 }, (_, index) => 1001 + index),
            inserted: [],
            pendingStoryIds: [],
            cancelledStoryIds: [],
            unknownStoryIds: [],
            carriedOver: Array.from({ length: 25 }, (_, index) => ({
              id: 2001 + index,
              reason: `顺延原因 ${2001 + index}`,
            })),
          });
        if (input.view === "iteration")
          return query({
            view: "iteration",
            executionIds: [],
            storyIds: [],
            crossProduct: Array.from({ length: 45 }, (_, index) => ({
              stories: [
                {
                  id: 3001 + index,
                  title: `跨产品需求 ${3001 + index}`,
                  product: { name: "产品A" },
                  progress: { value: "测试中" },
                },
              ],
            })),
          });
        return query({
          view: "plan",
          planIds: [1],
          groups: Array.from({ length: 25 }, (_, index) => ({
            key: index + 1,
            total: 1,
            counts: { completed: 1 },
            storyDeliveryRate: { numerator: 1, denominator: 1, rate: 1 },
          })),
          storyDeliveryRate: { numerator: 2, denominator: 4, rate: 0.5 },
          taskCompletionRate: { numerator: 3, denominator: 4, rate: 0.75 },
        });
      },
    );
    renderReleaseRisks(root, ctx, { tab: "plans", product: "29" });
    await vi.waitFor(() => expect(root.textContent).toContain("模块 #1"));
    const l3 = cardWithTitle(root, "月度模块计划（L3）进度");
    expect(l3.textContent).toContain("模块 #20");
    expect(l3.textContent).not.toContain("模块 #21");
    expect(l3.textContent).toContain("第 1 / 2 页（共 25 组）");
    buttonWithin(l3, "下一页").emit("click");
    expect(l3.textContent).toContain("模块 #21");
    expect(l3.textContent).not.toContain("模块 #1 ");
    expect(buttonWithin(l3, "下一页").disabled).toBe(true);

    root.button("查看月度承诺与迭代").emit("click");
    await vi.waitFor(() => expect(root.textContent).toContain("已兑现 45 条"));
    expect(ctx.call).toHaveBeenCalledWith("get_plan_progress", {
      view: "plan",
      groupBy: "module",
      includeMembers: true,
      product: "29",
    });
    expect(ctx.call).toHaveBeenCalledWith("get_plan_progress", {
      view: "commitment",
      product: "29",
    });
    expect(ctx.call).toHaveBeenCalledWith("get_plan_progress", {
      view: "iteration",
      product: "29",
    });

    const commitment = cardWithTitle(root, "月度承诺");
    const fulfilled = nodes(
      commitment,
      (node) =>
        klass(node, "item-row") && node.textContent.includes("已兑现 45 条"),
    )[0];
    if (!fulfilled) throw new Error("未找到已兑现分类。");
    expect(fulfilled.textContent).toContain("#1001");
    expect(fulfilled.textContent).not.toContain("#1021");
    expect(fulfilled.textContent).toContain("第 1 / 3 页（共 45 条）");
    buttonWithin(fulfilled, "下一页").emit("click");
    expect(fulfilled.textContent).toContain("#1021");
    expect(fulfilled.textContent).not.toContain("#1001 ");
    buttonWithin(fulfilled, "下一页").emit("click");
    expect(fulfilled.textContent).toContain("#1041");
    expect(buttonWithin(fulfilled, "下一页").disabled).toBe(true);

    buttonWithin(commitment, "挪月顺延留痕").emit("click");
    expect(commitment.textContent).toContain("需求 #2001");
    expect(commitment.textContent).not.toContain("需求 #2021");
    expect(commitment.textContent).toContain("第 1 / 2 页（共 25 条）");
    buttonWithin(commitment, "下一页").emit("click");
    expect(commitment.textContent).toContain("需求 #2021");
    expect(buttonWithin(commitment, "下一页").disabled).toBe(true);

    const pairs = cardWithTitle(root, "跨产品配对进度对比");
    expect(pairs.textContent).toContain("跨产品需求 3001");
    expect(pairs.textContent).not.toContain("跨产品需求 3021");
    expect(pairs.textContent).toContain("第 1 / 3 页（共 45 组）");
    buttonWithin(pairs, "下一页").emit("click");
    expect(pairs.textContent).toContain("跨产品需求 3021");
    expect(buttonWithin(pairs, "下一页").disabled).toBe(false);
  });

  it("排期矩阵的成员行和成员任务展开都采用本地分页", async () => {
    const membersRoot = new ElementStub("main");
    const membersCtx = context("PJ", ["get_member_schedule"], () =>
      query({
        members: Array.from({ length: 25 }, (_, index) => ({
          account: `u${index + 1}`,
          realname: `成员${index + 1}`,
          capacityHours: 0,
          buckets: [
            {
              start: "2026-12-01",
              end: "2026-12-07",
              leftHours: 1,
              taskCount: 1,
              missingEstimate: 0,
            },
          ],
          overdue: [],
          unscheduled: [],
        })),
      }),
    );
    renderSchedule(membersRoot, membersCtx, { tab: "matrix" });
    await vi.waitFor(() =>
      expect(membersRoot.textContent).toContain("区间已排 1h / 总容量 1h"),
    );
    expect(membersRoot.textContent).toContain("成员20");
    expect(membersRoot.textContent).not.toContain("成员21");
    expect(membersRoot.textContent).toContain("第 1 / 2 页（共 25 条）");
    buttonWithin(membersRoot, "下一页").emit("click");
    expect(membersRoot.textContent).toContain("成员21");
    expect(membersRoot.textContent).not.toContain("成员1 ");
    expect(buttonWithin(membersRoot, "下一页").disabled).toBe(true);

    const tasksRoot = new ElementStub("main");
    const tasksCtx = context("PJ", ["get_member_schedule"], () =>
      query({
        members: [
          {
            account: "u1",
            realname: "成员1",
            capacityHours: 0,
            buckets: [
              {
                start: "2026-12-01",
                end: "2026-12-07",
                leftHours: 1,
                taskCount: 1,
                missingEstimate: 0,
              },
            ],
            overdue: Array.from({ length: 25 }, (_, index) => ({
              id: 4000 + index,
              name: `逾期任务 ${index + 1}`,
              deadline: "2026-11-30",
              left: 1,
            })),
            unscheduled: Array.from({ length: 25 }, (_, index) => ({
              id: 5000 + index,
              name: `未排期任务 ${index + 1}`,
            })),
          },
        ],
      }),
    );
    renderSchedule(tasksRoot, tasksCtx, { tab: "matrix" });
    await vi.waitFor(() =>
      expect(tasksRoot.textContent).toContain("逾期任务 1"),
    );
    expect(tasksRoot.textContent).toContain("逾期任务（25 项）");
    expect(tasksRoot.textContent).toContain("未排期任务（25 项）");
    expect(tasksRoot.textContent).not.toContain("逾期任务 21");
    expect(tasksRoot.textContent).not.toContain("未排期任务 21");
    const detail = nodes(tasksRoot, (node) =>
      klass(node, "heat-expand-row"),
    )[0];
    if (!detail) throw new Error("未找到成员任务展开。");
    expect(detail.textContent).toContain("第 1 / 2 页（共 25 条）");
    buttons(detail, "下一页")[0]?.emit("click");
    expect(detail.textContent).toContain("逾期任务 21");
    expect(detail.textContent).not.toContain("逾期任务 1 ");
    expect(detail.textContent).not.toContain("未排期任务 21");
    buttons(detail, "下一页")[1]?.emit("click");
    expect(detail.textContent).toContain("未排期任务 21");
  });

  it("发布门禁的未完成需求、严重 Bug、超期任务和未关联 Bug 都采用本地分页", async () => {
    const root = new ElementStub("main");
    const ctx = context(
      "PM",
      ["get_plan_progress", "set_story_meta", "get_story_progress"],
      () =>
        query({
          view: "release",
          version: "V8.0.0",
          productId: 29,
          releaseDate: "2026-12-08",
          workdaysUntilRelease: 2,
          gate: "blocked",
          storyIds: Array.from({ length: 45 }, (_, index) => 7001 + index),
          progressGroups: [
            {
              progress: "测试中",
              storyIds: Array.from({ length: 45 }, (_, index) => 7001 + index),
            },
          ],
          testCompletionRate: { numerator: 0, denominator: 45, rate: 0 },
          testIncompleteStoryIds: Array.from(
            { length: 45 },
            (_, index) => 7001 + index,
          ),
          testEvidenceMissingStoryIds: [],
          openSeriousBugs: Array.from({ length: 25 }, (_, index) => ({
            id: 8001 + index,
            story: 7001,
            severity: 1,
            title: `严重缺陷 ${index + 1}`,
          })),
          lateLeafTasks: Array.from({ length: 25 }, (_, index) => ({
            taskId: 9001 + index,
            storyId: 7001,
            deadline: "2026-12-10",
          })),
          unlinkedSeriousBugs: Array.from({ length: 25 }, (_, index) => ({
            id: 8501 + index,
            severity: 2,
            title: `未关联缺陷 ${index + 1}`,
          })),
          waivers: [],
        }),
    );
    renderReleaseRisks(root, ctx, {
      tab: "release",
      version: "V8.0.0",
      product: "29",
    });
    await vi.waitFor(() =>
      expect(root.textContent).toContain("V8.0.0 发布门禁：红灯阻断"),
    );
    const tests = cardWithTitle(root, "未完成测试的需求");
    expect(tests.textContent).toContain("45 条");
    expect(tests.textContent).toContain("需求 #7001");
    expect(tests.textContent).not.toContain("需求 #7021");
    expect(tests.textContent).toContain("第 1 / 3 页（共 45 条）");
    buttonWithin(tests, "下一页").emit("click");
    expect(tests.textContent).toContain("需求 #7021");
    expect(tests.textContent).not.toContain("需求 #7001 ");

    const defects = cardWithTitle(root, "阻断发布的 1–2 级未关闭 Bug");
    expect(defects.textContent).toContain("25 条");
    expect(defects.textContent).toContain("严重缺陷 1");
    expect(defects.textContent).not.toContain("严重缺陷 21");
    expect(defects.textContent).toContain("第 1 / 2 页（共 25 条）");
    buttonWithin(defects, "下一页").emit("click");
    expect(defects.textContent).toContain("严重缺陷 21");

    const late = cardWithTitle(root, "任务截止晚于计划发布日");
    expect(late.textContent).toContain("任务 #9001");
    expect(late.textContent).not.toContain("任务 #9021");
    expect(late.textContent).toContain("第 1 / 2 页（共 25 条）");
    buttonWithin(late, "下一页").emit("click");
    expect(late.textContent).toContain("任务 #9021");

    const unlinked = cardWithTitle(root, "产品内未关联需求的活跃 Bug");
    expect(unlinked.textContent).toContain("未关联缺陷 1");
    expect(unlinked.textContent).not.toContain("未关联缺陷 21");
    expect(unlinked.textContent).toContain("第 1 / 2 页（共 25 条）");
    buttonWithin(unlinked, "下一页").emit("click");
    expect(unlinked.textContent).toContain("未关联缺陷 21");
  });
});
