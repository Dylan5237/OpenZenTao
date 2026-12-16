import { afterEach, describe, expect, it, vi } from "vitest";
import { allTools } from "../../src/contracts/tools/index.ts";
// @ts-expect-error The packaged portal is a native browser module.
import * as dailyPages from "../../web/daily-pages.js";

const { renderIntake, renderStories, renderStoryDrawer } = dailyPages;

type Call = (tool: string, input: Record<string, unknown>) => Promise<unknown>;
type Listener = (event: Event) => void | Promise<void>;

class ElementStub {
  readonly children: ElementStub[] = [];
  readonly attributes = new Map<string, string>();
  readonly ownerDocument = {
    createElement: (tag: string) => new ElementStub(tag),
  };
  private readonly events = new Map<string, Listener[]>();
  private content = "";
  parent?: ElementStub;
  value = "";
  hidden = false;
  className = "";

  constructor(readonly tagName: string) {}

  get isConnected(): boolean {
    return this.tagName === "main" || this.parent?.isConnected === true;
  }

  get textContent(): string {
    return [
      this.content,
      ...this.children.map((child) => child.textContent),
    ].join(" ");
  }

  set textContent(value: string) {
    this.replaceChildren();
    this.content = value;
  }

  set innerHTML(_: string) {
    throw new Error("禅道内容必须作为文本展示。");
  }

  append(...children: ElementStub[]): void {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }

  replaceChildren(...children: ElementStub[]): void {
    for (const child of this.children) delete child.parent;
    this.children.length = 0;
    this.content = "";
    this.append(...children);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  remove(): void {
    const parent = this.parent;
    if (parent)
      parent.replaceChildren(
        ...parent.children.filter((child) => child !== this),
      );
  }

  addEventListener(type: string, listener: Listener): void {
    this.events.set(type, [...(this.events.get(type) ?? []), listener]);
  }

  async emit(
    type: string,
    event = new Event(type, { bubbles: true }),
  ): Promise<void> {
    for (const listener of this.events.get(type) ?? []) await listener(event);
    if (!event.cancelBubble) await this.parent?.emit(type, event);
  }

  find(predicate: (node: ElementStub) => boolean): ElementStub {
    const nodes: ElementStub[] = [...this.children];
    for (const node of nodes) {
      if (predicate(node)) return node;
      nodes.push(...node.children);
    }
    throw new Error("测试找不到对应控件。");
  }
}

const date = "2026-11-26T01:02:03Z";
const story = {
  id: 72,
  title: "<img src=x> 部门筛选",
  url: "https://zentao.example/story-view-72.html",
  category: "design",
  status: "draft",
  product: { id: 4, name: "业务平台", untrusted: true },
  module: { id: 81, path: "组织管理", untrusted: true },
  progress: { value: "未就绪", level: "recorded" },
  maintainer: { account: "design", realname: "设计人员", untrusted: true },
  currentOwner: { account: "review", realname: "评审人员", untrusted: true },
  riskCodes: [],
  untrusted: true,
};

function result(data: object, partial = false) {
  return {
    ok: true,
    data,
    scope: { asOf: date, filters: {} },
    completeness: partial ? "partial" : "complete",
    gaps: partial ? [{ source: "story:82", reason: "读取超时" }] : [],
    inferences: [],
  };
}

function context(call: Call, actions: readonly string[] = []) {
  const prefill = vi.fn();
  return {
    role: { id: "DM", label: "设计主管", actions },
    account: "design",
    call,
    current: () => true,
    navigate: vi.fn(),
    openTool: vi.fn(),
    openStory: vi.fn(),
    close: vi.fn(),
    prefill,
    renderWrite: vi.fn(() => ({ prefill })),
  };
}

function button(root: ElementStub, text: string) {
  return root.find(
    (node) => node.tagName === "button" && node.textContent === text,
  );
}

function keydown(node: ElementStub, key: string) {
  return node.emit("keydown", Object.assign(new Event("keydown"), { key }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CR-002 WEB-03 原型需求工作流", () => {
  it("只在延迟读取的诉求列表显示卡片骨架，完成时进入空态", async () => {
    vi.useFakeTimers();
    const response = Promise.withResolvers<unknown>();
    const call = vi.fn<Call>().mockReturnValue(response.promise);
    const ctx = context(call, ["query_stories", "create_story"]);
    const root = new ElementStub("main");
    const loading = renderIntake(root, ctx);
    const list = root.find((node) =>
      node.className.includes("intake-req-list"),
    );
    expect(root.textContent).toContain("待关联的用户需求");
    expect(list.attributes.get("aria-busy")).toBe("true");
    await vi.advanceTimersByTimeAsync(119);
    expect(list.children).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(
      list.find((node) => node.className === "req-intake-card"),
    ).toBeTruthy();
    expect(() => list.find((node) => node.tagName === "button")).toThrow();

    response.resolve(result({ items: [], countsByProgress: {} }));
    await loading;
    expect(list.attributes.has("aria-busy")).toBe(false);
    expect(list.textContent).toContain("当前范围内没有待关联的用户需求");
  });

  it("看板保留列头，切换台账后旧请求不会移除台账骨架或覆盖失败提示", async () => {
    vi.useFakeTimers();
    const board = Promise.withResolvers<unknown>();
    const ledger = Promise.withResolvers<unknown>();
    const call = vi
      .fn<Call>()
      .mockReturnValueOnce(board.promise)
      .mockReturnValueOnce(ledger.promise);
    const root = new ElementStub("main");
    const loading = renderStories(root, context(call, ["query_stories"]));
    const firstColumn = root.find(
      (node) => node.className === "board-col-card",
    );
    expect(firstColumn.textContent).toContain("设计中");
    await vi.advanceTimersByTimeAsync(120);
    expect(
      firstColumn.find((node) => node.className === "story-board-card"),
    ).toBeTruthy();

    const change = button(root, "全部需求台账").emit("click");
    const table = root.find(
      (node) => node.className === "table-wrap vp-table-scroll",
    );
    expect(table.textContent).toContain("需求标题与归属");
    expect(root.find((node) => node.tagName === "select")).toBeTruthy();
    await vi.advanceTimersByTimeAsync(120);
    expect(table.find((node) => node.tagName === "td")).toBeTruthy();
    board.resolve(result({ items: [story], countsByProgress: { 未就绪: 1 } }));
    await loading;
    expect(table.find((node) => node.tagName === "td")).toBeTruthy();
    expect(root.textContent).not.toContain(story.title);
    ledger.reject(new Error("台账读取超时"));
    await change;
    expect(root.textContent).toContain("台账读取超时");
    expect(() => table.find((node) => node.tagName === "td")).toThrow();
    expect(table.attributes.has("aria-busy")).toBe(false);
  });

  it("详情抽屉按标签显示不同骨架，迟到的概览结果不覆盖研发范围", async () => {
    vi.useFakeTimers();
    const overview = Promise.withResolvers<unknown>();
    const dev = Promise.withResolvers<unknown>();
    const call = vi
      .fn<Call>()
      .mockReturnValueOnce(overview.promise)
      .mockReturnValueOnce(dev.promise);
    const root = new ElementStub("main");
    const loading = renderStoryDrawer(
      root,
      context(call, ["get_story_progress"]),
      72,
    );
    const content = root.find((node) =>
      node.className.includes("daily-drawer-content"),
    );
    await vi.advanceTimersByTimeAsync(120);
    expect(
      content.find((node) => node.className === "drawer-meta-card"),
    ).toBeTruthy();
    expect(button(root, "范围与验收")).toBeTruthy();

    const change = button(root, "范围与验收").emit("click");
    await vi.advanceTimersByTimeAsync(120);
    expect(
      content.find((node) => node.className.includes("daily-spec-card")),
    ).toBeTruthy();
    overview.resolve(result({ story }));
    await loading;
    expect(content.attributes.get("aria-busy")).toBe("true");
    expect(root.textContent).not.toContain(story.title);
    dev.resolve(result({ scope: "增加部门筛选", tasks: [] }));
    await change;
    expect(content.textContent).toContain("增加部门筛选");
    expect(content.attributes.has("aria-busy")).toBe(false);
  });

  it.each(["待接收", "已移交"])(
    "CR-018 反馈记录 %s 保留交接含义，不推断研发测试已经开始",
    async (value) => {
      const call = vi.fn<Call>(async (_, input) =>
        result({
          items:
            input.type === "requirement"
              ? []
              : [{ ...story, progress: { value, level: "inferred" } }],
          countsByProgress: {},
        }),
      );
      const ctx = {
        ...context(call, ["query_stories", "get_story_progress"]),
        readOnly: true,
      };
      ctx.role.id = "FB";
      const root = new ElementStub("main");
      await renderIntake(root, ctx);
      expect(root.textContent).toContain(value);
      expect(root.textContent).toContain("核对接收");
      expect(root.textContent).not.toContain("研发测试");
    },
  );

  it("按 v11 呈现业务反馈专用提需与本人进度", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(result({ items: [], countsByProgress: {} }));
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "FB";
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    expect(root.textContent).toContain("极简提诉求");
    expect(root.textContent).toContain("我反馈的诉求与进展");
    expect(
      root.find((node) => node.className === "intake-split vp-fill"),
    ).toBeTruthy();
    expect(call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "story",
        role: "raised",
        who: "design",
        limit: 100,
        page: 1,
      }),
    );
  });

  it("P1-1 FB 提需求页超过 20 条记录时不静默缩减，全部可达", async () => {
    const manyStories = Array.from({ length: 25 }, (_, i) => ({
      ...story,
      id: 200 + i,
      title: `反馈需求 ${i + 1}`,
    }));
    const call = vi.fn<Call>().mockImplementation(async (_tool, input) => {
      if (input.type === "requirement")
        return result({ items: [], countsByProgress: {} });
      return result({
        items: manyStories,
        countsByProgress: { 未就绪: 25 },
        total: 25,
        hasMore: false,
      });
    });
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "FB";
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    expect(call).toHaveBeenCalledWith("query_stories", {
      type: "requirement",
      unlinked: true,
      role: "raised",
      who: "design",
      limit: 100,
      page: 1,
    });
    expect(call).toHaveBeenCalledWith("query_stories", {
      type: "story",
      status: ["all"],
      role: "raised",
      who: "design",
      limit: 100,
      page: 1,
    });
    expect(root.textContent).toContain("反馈需求 1");
    expect(root.textContent).toContain("反馈需求 25");
  });

  it("CR-025 FB 提需求页受理单超过 100 条时按服务端分页完整访问", async () => {
    const firstPage = [{ ...story, id: 501, title: "第 1 条受理单" }];
    const secondPage = [{ ...story, id: 601, title: "第 101 条受理单" }];
    const call = vi.fn<Call>().mockImplementation(async (_tool, input) => {
      expect(input).not.toHaveProperty("pageOnly");
      const current = Number(input.page ?? 1);
      if (input.type === "requirement")
        return {
          ...result({
            items: current === 1 ? firstPage : secondPage,
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      return result({
        items: [],
        countsByProgress: {},
        total: 0,
        page: 1,
        pageSize: 100,
        hasMore: false,
      });
    });
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "FB";
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    expect(call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "requirement",
        unlinked: true,
        role: "raised",
        who: "design",
        limit: 100,
        page: 1,
      }),
    );
    expect(call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        type: "story",
        status: ["all"],
        role: "raised",
        who: "design",
        limit: 100,
        page: 1,
      }),
    );
    expect(root.textContent).toContain("第 1 / 2 页（共 101 条）");
    expect(root.textContent).toContain("第 1 条受理单");
    expect(root.textContent).not.toContain("第 101 条受理单");
    expect(root.textContent).not.toContain("当前只显示部分结果");
    await button(root, "下一页").emit("click");
    await vi.waitFor(() => {
      expect(root.textContent).toContain("第 2 / 2 页（共 101 条）");
      expect(root.textContent).toContain("第 101 条受理单");
    });
    const pagedCalls = call.mock.calls.filter(
      ([tool]) => tool === "query_stories",
    );
    expect(pagedCalls).toHaveLength(4);
    expect(pagedCalls.slice(2)).toEqual([
      [
        "query_stories",
        expect.objectContaining({
          type: "requirement",
          unlinked: true,
          role: "raised",
          limit: 100,
          page: 2,
        }),
      ],
      [
        "query_stories",
        expect.objectContaining({
          type: "story",
          status: ["all"],
          role: "raised",
          limit: 100,
          page: 1,
        }),
      ],
    ]);
    expect(root.textContent).not.toContain("当前只显示部分结果");
  });

  it("CR-025 FB 提需两栏翻页同批重读并保留各自页码", async () => {
    const titles: Record<"story" | "requirement", Record<number, string>> = {
      requirement: {
        1: "受理单第一页",
        2: "受理单第二页",
      },
      story: {
        1: "本人反馈第一页",
        2: "本人反馈第二页",
        3: "本人反馈第三页",
      },
    };
    const calls: Record<string, unknown>[] = [];
    const call = vi.fn<Call>().mockImplementation(async (_tool, input) => {
      calls.push(input);
      const current = Number(input.page ?? 1);
      if (input.type === "requirement")
        return {
          ...result({
            items: [
              {
                ...story,
                id: 900 + current,
                title: titles.requirement[current],
              },
            ],
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: current,
            pageSize: 100,
            hasMore: current === 1,
          }),
          truncated: current === 1,
        };
      return {
        ...result({
          items: [
            { ...story, id: 950 + current, title: titles.story[current] },
          ],
          countsByProgress: { 未就绪: 201 },
          total: 201,
          page: current,
          pageSize: 100,
          hasMore: current < 3,
        }),
        truncated: current < 3,
      };
    });
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "FB";
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    const pager = (info: string) =>
      root.find(
        (node) =>
          node.className === "daily-pager" && node.textContent.includes(info),
      );
    const turn = (info: string, label: string) =>
      pager(info)
        .find((node) => node.tagName === "button" && node.textContent === label)
        .emit("click");
    expect(calls).toHaveLength(2);
    expect(root.textContent).toContain("受理单第一页");
    expect(root.textContent).toContain("本人反馈第一页");
    await turn("第 1 / 2 页（共 101 条）", "下一页");
    await vi.waitFor(() => {
      expect(root.textContent).toContain("受理单第二页");
      expect(root.textContent).toContain("本人反馈第一页");
    });
    expect(root.textContent).not.toContain("受理单第一页");
    expect(calls).toHaveLength(4);
    expect(calls.slice(2)).toEqual([
      expect.objectContaining({ type: "requirement", page: 2 }),
      expect.objectContaining({ type: "story", page: 1 }),
    ]);
    await turn("第 1 / 3 页（共 201 条）", "下一页");
    await vi.waitFor(() => {
      expect(root.textContent).toContain("本人反馈第二页");
      expect(root.textContent).toContain("受理单第二页");
    });
    expect(root.textContent).not.toContain("本人反馈第一页");
    expect(calls).toHaveLength(6);
    expect(calls.slice(4)).toEqual([
      expect.objectContaining({ type: "requirement", page: 2 }),
      expect.objectContaining({ type: "story", page: 2 }),
    ]);
    await turn("第 2 / 2 页（共 101 条）", "上一页");
    await vi.waitFor(() => {
      expect(root.textContent).toContain("受理单第一页");
      expect(root.textContent).toContain("本人反馈第二页");
    });
    expect(root.textContent).not.toContain("受理单第二页");
    expect(root.textContent).not.toContain("本人反馈第一页");
    expect(calls).toHaveLength(8);
    expect(calls.slice(6)).toEqual([
      expect.objectContaining({ type: "requirement", page: 1 }),
      expect.objectContaining({ type: "story", page: 2 }),
    ]);
  });

  it("CR-025 FB 提需翻页失败不重绘旧结果，重新读取按两栏重试", async () => {
    let failRequirementPage2 = true;
    let storyRound = 1;
    const calls: Record<string, unknown>[] = [];
    const call = vi.fn<Call>().mockImplementation(async (_tool, input) => {
      const params = input ?? {};
      calls.push(params);
      const current = Number(params.page ?? 1);
      if (params.type === "requirement") {
        if (current === 1)
          return result({
            items: [{ ...story, id: 901, title: "第一页受理单" }],
            countsByProgress: { 用户诉求: 101 },
            total: 101,
            page: 1,
            pageSize: 100,
            hasMore: true,
          });
        if (failRequirementPage2) throw new Error("受理单读取超时");
        return result({
          items: [{ ...story, id: 902, title: "第二页受理单" }],
          countsByProgress: { 用户诉求: 101 },
          total: 101,
          page: 2,
          pageSize: 100,
          hasMore: false,
        });
      }
      return result({
        items: [
          {
            ...story,
            id: 910 + storyRound,
            title: storyRound === 1 ? "旧版第一页反馈" : "新版第一页反馈",
          },
        ],
        countsByProgress: { 未就绪: 1 },
        total: 1,
        page: 1,
        pageSize: 100,
        hasMore: false,
      });
    });
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "FB";
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    expect(root.textContent).toContain("第一页受理单");
    expect(root.textContent).toContain("旧版第一页反馈");
    storyRound = 2;
    await button(root, "下一页").emit("click");
    await vi.waitFor(() =>
      expect(root.textContent).toContain("部分数据未读取"),
    );
    expect(root.textContent).toContain("新版第一页反馈");
    expect(root.textContent).not.toContain("旧版第一页反馈");
    expect(root.textContent).not.toContain("第一页受理单");
    expect(calls).toHaveLength(4);
    expect(calls.slice(2)).toEqual([
      expect.objectContaining({ type: "requirement", page: 2 }),
      expect.objectContaining({ type: "story", page: 1 }),
    ]);
    failRequirementPage2 = false;
    await button(root, "重新读取").emit("click");
    await vi.waitFor(() => expect(root.textContent).toContain("第二页受理单"));
    expect(root.textContent).toContain("新版第一页反馈");
    expect(root.textContent).not.toContain("第一页受理单");
    expect(root.textContent).not.toContain("旧版第一页反馈");
    expect(calls).toHaveLength(6);
    expect(calls.slice(4)).toEqual([
      expect.objectContaining({ type: "requirement", page: 2 }),
      expect.objectContaining({ type: "story", page: 1 }),
    ]);
  });

  it("按 v11 展示九步标准流转图并跳转实际业务入口", async () => {
    const call = vi.fn<Call>();
    const ctx = context(call, ["query_stories", "create_story"]);
    const root = new ElementStub("main");
    await renderStories(root, ctx, { tab: "flow" });
    expect(root.textContent).toContain("需求协作");
    expect(
      root.find((node) => node.className === "flow-grid").children,
    ).toHaveLength(9);
    await button(root, "前往对应视图").emit("click");
    expect(ctx.navigate).toHaveBeenCalledWith("intake");
    expect(call).not.toHaveBeenCalled();
  });

  it("FB-006 提需目录不可用时不回退到未过滤的产品，读取失败明确提示可手填", async () => {
    const root = new ElementStub("main");
    const ctx = context(vi.fn<Call>(), ["create_story"]);
    const loadIntakeCatalog = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("未授权"), { code: "PERMISSION_DENIED" }),
      )
      .mockRejectedValueOnce(new Error("目录超时"));
    const page = {
      ...ctx,
      loadIntakeCatalog,
      intakeCatalog: { products: [{ id: 30 }] },
    };
    await renderIntake(root, page);
    expect(ctx.renderWrite).not.toHaveBeenCalled();
    expect(root.textContent).not.toMatch(/未授权|报错|没有权限/);
    await renderIntake(root, page);
    expect(root.textContent).toContain("可手动填写产品和模块");
    expect(ctx.renderWrite).toHaveBeenCalledWith(
      expect.anything(),
      "create_story",
      expect.anything(),
      expect.objectContaining({ intakeCatalog: undefined }),
    );
  });

  it("FB-005 提需页只提供当前职责可用的清单和操作", async () => {
    const call = vi.fn<Call>();
    const root = new ElementStub("main");
    const ctx = context(call, ["create_story"]);
    await renderIntake(root, ctx);
    expect(
      root.find((node) => node.className.includes("intake-req-panel")).hidden,
    ).toBe(true);
    expect(root.textContent).not.toContain("可提需 + 带入用户需求");
    expect(call).not.toHaveBeenCalled();
    await renderIntake(root, context(call));
    expect(root.textContent).not.toContain("前往需求流转");
  });

  it.each(["PERMISSION_DENIED", "NOT_FOUND"])(
    "FB-005 自动加载清单遇到 %s 时仅收起附属区域，刷新恢复后可继续带入",
    async (code) => {
      const denied = { ok: false, code, message: "对象不存在或没有查看权限。" };
      const call = vi
        .fn<Call>()
        .mockResolvedValueOnce(denied)
        .mockResolvedValueOnce(
          result({ items: [story], countsByProgress: { 未就绪: 1 } }),
        );
      const root = new ElementStub("main");
      const onSync = vi.fn<(load: () => Promise<void>) => void>();
      const ctx = context(call, ["create_story", "query_stories"]);
      await renderIntake(root, { ...ctx, onSync });
      const panel = root.find((node) =>
        node.className.includes("intake-req-panel"),
      );
      expect(panel.hidden).toBe(true);
      expect(root.textContent).not.toContain(denied.message);
      expect(ctx.renderWrite).toHaveBeenCalledOnce();
      await onSync.mock.calls[0]?.[0]();
      expect(panel.hidden).toBe(false);
      expect(button(root, "一键带入并关联")).toBeTruthy();
    },
  );

  it("FB-005 清单加载保留网络和条件错误，业务反馈部分成功时仍展示数据与缺口", async () => {
    const root = new ElementStub("main");
    const call = vi
      .fn<Call>()
      .mockRejectedValueOnce(new Error("请求超时"))
      .mockResolvedValueOnce({
        ok: false,
        code: "MISSING_REQUIRED",
        message: "需要补齐条件",
      })
      .mockRejectedValueOnce(
        Object.assign(new Error("清单不可读"), { code: "PERMISSION_DENIED" }),
      )
      .mockResolvedValueOnce(
        result({ items: [story], countsByProgress: { 未就绪: 1 } }),
      );
    const ctx = context(call, ["create_story", "query_stories"]);
    await renderIntake(root, ctx);
    expect(root.textContent).toContain("请求超时");
    await button(root, "重新读取").emit("click");
    expect(root.textContent).toContain("需要补齐条件");
    ctx.role.id = "FB";
    await renderIntake(root, ctx);
    expect(
      root.find((node) => node.className.includes("intake-req-panel")).hidden,
    ).toBe(false);
    expect(root.textContent).toContain("部分数据未读取");
    expect(root.textContent).toContain(story.title);
  });

  it("交接与评审保留禅道指派给本人的待审核需求，阶段记录去重且不推进已读", async () => {
    const native = {
      ...story,
      id: 103,
      status: "reviewing",
      title: "审核搜索",
    };
    const listed = {
      ...story,
      id: 119,
      status: "reviewing",
      title: "申请协作",
      progress: { value: "待评审", level: "recorded" },
    };
    const call = vi
      .fn<Call>()
      .mockImplementation(async (tool) =>
        tool === "get_my_work"
          ? result({ action: { toReview: [native, listed] } })
          : result({ items: [listed], total: 1 }),
      );
    const ctx = context(call, [
      "query_stories",
      "get_story_progress",
      "get_my_work",
    ]);
    const root = new ElementStub("main");
    await dailyPages.renderCoordination(root, ctx);
    await button(root, "评审与传递").emit("click");
    expect(root.textContent).toContain(native.title);
    expect(root.textContent).toContain("待审核");
    expect(root.textContent.split(listed.title)).toHaveLength(2);
    expect(call).toHaveBeenCalledWith("get_my_work", {
      groups: ["action"],
      markSeen: false,
    });
    await button(root, "研发接收").emit("click");
    expect(root.textContent).not.toContain(native.title);
    expect(
      call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(2);
  });

  it("CR-025 交接一次完整读取当前页与完整统计，不调用首批候选", async () => {
    const root = new ElementStub("main");
    const readFirstBatch = vi.fn(async () =>
      result({ items: [{ ...story, id: 119, title: "首批候选" }] }),
    );
    const call = vi.fn<Call>().mockImplementation(async (tool) =>
      tool === "get_my_work"
        ? result({
            action: {
              toReview: [
                {
                  ...story,
                  id: 103,
                  status: "reviewing",
                  title: "待审核搜索",
                },
              ],
            },
          })
        : result({
            items: [{ ...story, id: 120, title: "完整结果" }],
            countsByProgress: { 待移交: 25 },
            total: 25,
            page: 1,
            pageSize: 20,
            hasMore: true,
          }),
    );
    const ctx = context(call, [
      "query_stories",
      "get_story_progress",
      "get_my_work",
    ]);
    await dailyPages.renderCoordination(root, {
      ...ctx,
      serverMode: true,
      readFirstBatch,
    });
    expect(readFirstBatch).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalledWith("query_stories", {
      type: "story",
      status: ["unclosed"],
      progress: expect.any(Array),
      page: 1,
      limit: 20,
    });
    expect(
      call.mock.calls.filter(([tool]) => tool === "query_stories"),
    ).toHaveLength(1);
    expect(root.textContent).toContain("25 条阶段事项 · 另有 1 条待我审核");
    expect(root.textContent).toContain("完整结果");
    expect(root.textContent).toContain("待审核搜索");
    expect(root.textContent).not.toContain("首批候选");
    await button(root, "下一页").emit("click");
    expect(call).toHaveBeenLastCalledWith(
      "query_stories",
      expect.objectContaining({ page: 2, limit: 20 }),
    );
    expect(call.mock.calls.at(-1)?.[1]).not.toHaveProperty("pageOnly");
  });

  it("CR-023 分页交接只显示本页阶段事项，补充个人待审核且不把补充项算到下一页", async () => {
    const call = vi.fn<Call>().mockImplementation(async (tool) =>
      tool === "get_my_work"
        ? result({
            action: {
              toReview: [
                {
                  ...story,
                  id: 103,
                  status: "reviewing",
                  title: "待审核搜索",
                },
              ],
            },
          })
        : result({
            items: [{ ...story, id: 119, title: "交接申请" }],
            countsByProgress: { 待移交: 25 },
            total: 25,
            page: Number(1),
            hasMore: true,
          }),
    );
    const ctx = context(call, [
      "query_stories",
      "get_story_progress",
      "get_my_work",
    ]);
    const root = new ElementStub("main");
    await dailyPages.renderCoordination(root, { ...ctx, serverMode: true });
    expect(root.textContent).toContain("25 条阶段事项 · 另有 1 条待我审核");
    expect(root.textContent).toContain("待审核搜索");
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty("pageOnly");
    expect(call.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ page: 1, limit: 20 }),
    );
    await button(root, "下一页").emit("click");
    expect(root.textContent).toContain("25 条阶段事项");
    expect(root.textContent).not.toContain("待审核搜索");
    expect(call.mock.calls.at(-1)?.[0]).toBe("query_stories");
    expect(call.mock.calls.at(-1)?.[1]).toEqual(
      expect.objectContaining({ page: 2, limit: 20 }),
    );
    expect(
      call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(1);
  });

  it("CR-025 交接页本地分页大量本人待审核，独立页码且不改变阶段分页", async () => {
    const reviews = Array.from({ length: 600 }, (_, i) => ({
      ...story,
      id: 3000 + i,
      status: "reviewing",
      title: `待审核·${i + 1}·完`,
    }));
    const stageFirst = { ...story, id: 119, title: "第一页交接" };
    const stageSecond = { ...story, id: 120, title: "第二页交接" };
    const call = vi.fn<Call>().mockImplementation(async (tool, input) => {
      if (tool === "get_my_work")
        return result({ action: { toReview: reviews } });
      const current = Number(input.page ?? 1);
      expect(input).toMatchObject({ page: current, limit: 20 });
      return result({
        items: [current === 1 ? stageFirst : stageSecond],
        countsByProgress: { 待移交: 25 },
        total: 25,
        page: current,
        hasMore: current === 1,
      });
    });
    const ctx = context(call, [
      "query_stories",
      "get_story_progress",
      "get_my_work",
    ]);
    const root = new ElementStub("main");
    await dailyPages.renderCoordination(root, { ...ctx, serverMode: true });
    expect(root.textContent).toContain("25 条阶段事项 · 另有 600 条待我审核");
    expect(root.textContent).toContain("待审核·1·完");
    expect(root.textContent).toContain("待审核·20·完");
    expect(root.textContent).not.toContain("待审核·21·完");
    expect(
      root
        .find((node) => node.className.includes("review-list"))
        .children.filter((node) => node.className.includes("neon-row")),
    ).toHaveLength(20);
    const reviewPager = () =>
      root.find((node) => node.className.includes("review-pager"));
    expect(
      reviewPager().find((node) => node.className.includes("daily-pager-info"))
        .textContent,
    ).toContain("待我审核 第 1 / 30 页（共 600 条）");
    await reviewPager()
      .find(
        (node) => node.tagName === "button" && node.textContent === "下一页",
      )
      .emit("click");
    expect(root.textContent).toContain("待审核·21·完");
    expect(root.textContent).not.toContain("待审核·1·完");
    expect(
      reviewPager().find((node) => node.className.includes("daily-pager-info"))
        .textContent,
    ).toContain("待我审核 第 2 / 30 页（共 600 条）");
    expect(
      call.mock.calls.filter(([tool]) => tool === "query_stories"),
    ).toHaveLength(1);
    expect(
      call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(1);
    const stagePager = () =>
      root.find(
        (node) =>
          node.className === "daily-pager" &&
          node.textContent.includes("第 1 / 2 页"),
      );
    await stagePager()
      .find(
        (node) => node.tagName === "button" && node.textContent === "下一页",
      )
      .emit("click");
    expect(root.textContent).toContain("第二页交接");
    expect(root.textContent).not.toContain("待审核·21·完");
    expect(call.mock.calls.at(-1)?.[1]).toEqual(
      expect.objectContaining({ page: 2, limit: 20 }),
    );
    expect(
      call.mock.calls.filter(([tool]) => tool === "get_my_work"),
    ).toHaveLength(1);
  });

  it("CR-025 待审核本地分页在撤权刷新后清空", async () => {
    const reviews = Array.from({ length: 25 }, (_, i) => ({
      ...story,
      id: 3100 + i,
      status: "reviewing",
      title: `待审核·${i + 1}·完`,
    }));
    let denied = false;
    const call = vi.fn<Call>().mockImplementation(async (tool) => {
      if (tool === "get_my_work")
        return result({ action: { toReview: reviews } });
      if (denied)
        throw Object.assign(new Error("已撤权"), {
          code: "PERMISSION_DENIED",
        });
      return result({ items: [], total: 0 });
    });
    const root = new ElementStub("main");
    const onSync = vi.fn<(load: () => Promise<void>) => void>();
    await dailyPages.renderCoordination(root, {
      ...context(call, ["query_stories", "get_story_progress", "get_my_work"]),
      serverMode: true,
      onSync,
    });
    const reviewPager = () =>
      root.find((node) => node.className.includes("review-pager"));
    await reviewPager()
      .find(
        (node) => node.tagName === "button" && node.textContent === "下一页",
      )
      .emit("click");
    expect(root.textContent).toContain("待审核·21·完");
    denied = true;
    await onSync.mock.calls[0]?.[0]();
    expect(root.textContent).not.toContain("待审核·21·完");
    expect(root.textContent).not.toContain("待审核·1·完");
    expect(root.textContent).toContain("当前范围无法核对协作进展");
  });

  it("个人审核读取失败时交接列表仍可核对，不把缺口当作清空", async () => {
    const call = vi
      .fn<Call>()
      .mockImplementation(async (tool) =>
        tool === "get_my_work"
          ? Promise.reject(new Error("timeout"))
          : result({ items: [], total: 0 }),
      );
    const root = new ElementStub("main");
    await dailyPages.renderCoordination(
      root,
      context(call, ["query_stories", "get_story_progress", "get_my_work"]),
    );
    expect(root.textContent).toContain("本人待审核需求未完整读取");
    expect(root.textContent).not.toContain("暂无需要跟进");
  });

  it("团队进展展示可见的交接与评审，保留缺口，切换阶段后从服务端重新查询", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(
        result(
          {
            items: [
              {
                ...story,
                progress: { value: "待移交", level: "recorded" },
                receiver: { account: "rm", realname: "研发主管" },
              },
            ],
            hasMore: true,
            total: 25,
            countsByProgress: { 待移交: 25 },
          },
          true,
        ),
      )
      .mockResolvedValueOnce(result({ items: [], total: 0 }));
    const ctx = context(call, [
      "query_stories",
      "get_story_progress",
      "handoff_story",
    ]);
    const root = new ElementStub("main");
    await dailyPages.renderCoordination(root, { ...ctx, serverMode: true });
    expect(call).toHaveBeenCalledWith(
      "query_stories",
      expect.objectContaining({
        status: ["unclosed"],
        progress: expect.arrayContaining([
          "待接收",
          "待评审",
          "待移交",
          "待验收",
        ]),
        page: 1,
        limit: 20,
      }),
    );
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty("pageOnly");
    expect(root.textContent).toContain("读取超时");
    expect(root.textContent).toContain("研发主管");
    expect(button(root, "下一页")).toMatchObject({ disabled: false });
    await button(root, "核对移交").emit("click");
    expect(ctx.openStory).toHaveBeenCalledWith(72);
    await button(root, "研发接收").emit("click");
    expect(call).toHaveBeenLastCalledWith(
      "query_stories",
      expect.objectContaining({ progress: ["待接收"], page: 1 }),
    );
    expect(call.mock.calls.at(-1)?.[1]).not.toHaveProperty("pageOnly");
    expect(root.textContent).not.toContain(story.title);
    expect(root.textContent).toContain("暂无");
  });

  it("需求协作默认按列表查询，常用关系和待移交一键定位，不保留冲突阶段", async () => {
    const call = vi.fn<Call>().mockResolvedValue({
      ...result({
        items: [story],
        countsByProgress: { 待移交: 21 },
        total: 21,
        page: 1,
        pageSize: 20,
        hasMore: true,
      }),
      truncated: true,
    });
    const root = new ElementStub("main");
    await renderStories(root, {
      ...context(call, ["query_stories", "get_story_progress"]),
      serverMode: true,
    });
    expect(call).toHaveBeenLastCalledWith(
      "query_stories",
      expect.objectContaining({ page: 1 }),
    );
    expect(root.textContent).not.toContain("显示前 100 条");
    expect(root.textContent).toContain("第 1 / 2 页");
    await button(root, "我维护的").emit("click");
    expect(call).toHaveBeenLastCalledWith(
      "query_stories",
      expect.objectContaining({ role: "maintainer" }),
    );
    await button(root, "待移交").emit("click");
    expect(call.mock.calls.at(-1)?.[1]).toMatchObject({ progress: ["待移交"] });
    expect(call.mock.calls.at(-1)?.[1]).not.toHaveProperty("role");
  });

  it("弹窗带入复用待关联清单，设计人员仅查询指派给本人的用户需求", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(
        result(
          { items: [story], total: 1, countsByProgress: { 用户诉求: 1 } },
          true,
        ),
      );
    const root = new ElementStub("main");
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "DS";
    await dailyPages.renderIntakeSources(root, ctx, ctx.prefill);
    expect(call).toHaveBeenCalledExactlyOnceWith("query_stories", {
      type: "requirement",
      role: "assigned",
      unlinked: true,
      page: 1,
      limit: 20,
    });
    expect(root.textContent).toContain("读取超时");
    await button(root, "一键带入并关联").emit("click");
    expect(ctx.prefill).toHaveBeenCalledWith(
      expect.objectContaining({ requirementId: 72, title: story.title }),
    );
  });

  it("从真实未关联清单带入当前提需表单并保留读取缺口", async () => {
    const requirement = { ...story, feedbackBy: "业务同事" };
    const call = vi
      .fn<Call>()
      .mockResolvedValue(
        result(
          { items: [requirement], countsByProgress: { 用户诉求: 1 } },
          true,
        ),
      );
    const ctx = context(call, ["query_stories", "create_story"]);
    const root = new ElementStub("main");
    await renderIntake(root, ctx, { mode: "backfilled" });

    expect(ctx.renderWrite).toHaveBeenCalledWith(
      expect.anything(),
      "create_story",
      {},
      expect.objectContaining({ intakeMode: "backfilled" }),
    );
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "query_stories",
      expect.objectContaining({ type: "requirement", unlinked: true }),
    );
    expect(root.textContent).toContain("读取超时");
    expect(root.textContent).toContain("<img src=x>");
    expect(() => root.find((node) => node.tagName === "img")).toThrow();
    await button(root, "一键带入并关联").emit("click");
    expect(ctx.prefill).toHaveBeenCalledWith({
      requirementId: 72,
      product: "4",
      module: "81",
      title: story.title,
      feedbackBy: "业务同事",
    });
  });

  it("用已有查询服务显示看板、台账筛选和按行开详情，快捷操作受角色权限约束", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(
        result({ items: [story], countsByProgress: { 未就绪: 1 } }),
      );
    const ctx = context(call, [
      "query_stories",
      "get_story_progress",
      "decompose_stories",
    ]);
    const root = new ElementStub("main");
    await renderStories(root, ctx);
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "query_stories",
      expect.objectContaining({ category: "design", status: ["all"] }),
    );
    expect(root.textContent).toContain("评审与传递中");
    expect(root.textContent).toContain("已完待移交 / 已移交");
    // 禅道草稿还不能关联执行，实际拆解必须等激活后再做。
    expect(() => button(root, "生成三段任务")).toThrow();
    expect(root.textContent).toContain("先在禅道激活");
    expect(ctx.openStory).not.toHaveBeenCalled();
    await button(root, story.title).emit("click");
    expect(ctx.openStory).toHaveBeenCalledWith(72);

    await button(root, "全部需求台账").emit("click");
    expect(root.find((node) => node.tagName === "table")).toBeTruthy();
    const filter = root.find((node) => node.tagName === "select");
    filter.value = "未就绪";
    await filter.emit("change");
    expect(call).toHaveBeenLastCalledWith(
      "query_stories",
      expect.objectContaining({ progress: ["未就绪"], status: ["all"] }),
    );
    expect(() => button(root, "激活移交")).toThrow();
    for (const [, input] of call.mock.calls)
      expect(allTools.query_stories.input.safeParse(input).success).toBe(true);
  });

  it("CR-025 集中台账一次正常页带 total 和 counts，可翻页且不请求首批", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        items: [story],
        countsByProgress: { 未就绪: 25 },
        total: 25,
        page: 1,
        pageSize: 20,
        hasMore: true,
      }),
    );
    const root = new ElementStub("main");
    await renderStories(
      root,
      { ...context(call, ["query_stories"]), serverMode: true },
      { tab: "all-stories" },
    );
    expect(call).toHaveBeenCalledExactlyOnceWith("query_stories", {
      status: ["all"],
      page: 1,
      limit: 20,
    });
    expect(root.textContent).toContain("全部需求台账 (25)");
    expect(root.textContent).toContain("第 1 / 2 页（共 25 条）");
    expect(root.textContent).toContain(story.title);
    expect(() => button(root, "核对全部")).toThrow();
    await button(root, "下一页").emit("click");
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      page: 2,
      limit: 20,
    });
    expect(root.textContent).toContain("第 2 / 2 页（共 25 条）");
  });

  it("CR-025 集中台账加载时保持占位，撤权后立即移除旧行", async () => {
    const pending = Promise.withResolvers<unknown>();
    let reload: (() => Promise<void>) | undefined;
    const call = vi.fn<Call>().mockReturnValueOnce(pending.promise);
    const root = new ElementStub("main");
    const loading = renderStories(
      root,
      {
        ...context(call, ["query_stories"]),
        serverMode: true,
        onSync: (fn: () => Promise<void>) => {
          reload = fn;
        },
      },
      { tab: "all-stories" },
    );
    await vi.waitFor(() =>
      expect(call).toHaveBeenCalledExactlyOnceWith("query_stories", {
        status: ["all"],
        page: 1,
        limit: 20,
      }),
    );
    expect(root.textContent).not.toContain(story.title);
    expect(root.textContent).not.toContain("正在核对本页其余需求");
    pending.resolve(
      result({
        items: [story],
        countsByProgress: { 未就绪: 1 },
        total: 1,
        page: 1,
        pageSize: 20,
        hasMore: false,
      }),
    );
    await loading;
    expect(root.textContent).toContain(story.title);
    expect(reload).toBeTypeOf("function");
    call.mockRejectedValueOnce(
      Object.assign(new Error("已撤权"), { code: "PERMISSION_DENIED" }),
    );
    await reload!();
    expect(root.textContent).not.toContain(story.title);
    expect(root.textContent).toContain("当前范围内没有可显示的需求");
    expect(root.textContent).not.toContain("正在核对本页其余需求");
  });

  it("CR-025 设计阶段看板超过 100 条时可分页完整访问", async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({
      ...story,
      id: 1000 + i,
      title: `设计需求 ${i + 1}`,
    }));
    const secondPage = [{ ...story, id: 1100, title: "第 101 条设计需求" }];
    const call = vi.fn<Call>().mockImplementation(async (_tool, input) => {
      expect(input).not.toHaveProperty("pageOnly");
      expect(input).not.toHaveProperty("firstBatch");
      const page = input.page ?? 1;
      return result({
        items: page === 1 ? firstPage : secondPage,
        countsByProgress: { 待评审: 101 },
        total: 101,
        page,
        pageSize: 100,
        hasMore: page === 1,
      });
    });
    const root = new ElementStub("main");
    await renderStories(
      root,
      { ...context(call, ["query_stories"]), serverMode: true },
      { tab: "design-board" },
    );
    expect(call).toHaveBeenCalledExactlyOnceWith("query_stories", {
      status: ["all"],
      category: "design",
      page: 1,
      limit: 100,
    });
    expect(root.textContent).toContain("设计需求 1");
    expect(root.textContent).toContain("第 1 / 2 页（共 101 条）");
    expect(root.textContent).not.toContain("第 101 条设计需求");
    await button(root, "下一页").emit("click");
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      category: "design",
      page: 2,
      limit: 100,
    });
    expect(root.textContent).toContain("第 101 条设计需求");
    expect(root.textContent).toContain("第 2 / 2 页（共 101 条）");
    expect(root.textContent).not.toContain("设计需求 1 ");
    const cards: ElementStub[] = [];
    const queue = [...root.children];
    while (queue.length) {
      const node = queue.shift()!;
      if (node.className === "story-board-card") cards.push(node);
      queue.push(...node.children);
    }
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toContain("第 101 条设计需求");
  });

  it("CR-025 集中提需清单正常读取，不传按页参数", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        items: [story],
        countsByProgress: { 未就绪: 1 },
        total: 1,
      }),
    );
    const root = new ElementStub("main");
    await renderIntake(root, {
      ...context(call, ["query_stories", "create_story"]),
      serverMode: true,
    });
    const queries = call.mock.calls.filter(
      ([tool]) => tool === "query_stories",
    );
    expect(queries.length).toBeGreaterThan(0);
    for (const [, input] of queries) {
      expect(input).not.toHaveProperty("pageOnly");
      expect(input).toEqual(
        expect.objectContaining({ type: "requirement", limit: 20 }),
      );
    }
  });

  it("台账折叠同类缺口，标记当前受影响的需求", async () => {
    const call = vi.fn<Call>().mockResolvedValue({
      ...result({ items: [story], countsByProgress: {} }, true),
      gaps: [
        { source: "story:72:tasks", reason: "关联任务不完整" },
        { source: "story:79:tasks", reason: "关联任务不完整" },
        { source: "executions", reason: "关联迭代无法核实" },
      ],
    });
    const root = new ElementStub("main");
    await renderStories(root, context(call, ["query_stories"]), {
      tab: "all-stories",
    });
    expect(
      root.find(
        (n) => n.tagName === "summary" && n.textContent.includes("2 条需求"),
      ),
    ).toBeTruthy();
    expect(root.find((n) => n.tagName === "tbody").textContent).toContain(
      "任务待核对",
    );
    expect(root.textContent).not.toContain("story:72:tasks");
    expect(root.textContent).toContain("关联迭代无法核实");
  });

  it("从快捷入口直接打开全部研发需求及阶段筛选，并支持分页翻页", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        items: [story],
        countsByProgress: { 未就绪: 25 },
        page: 1,
        pageSize: 20,
        total: 25,
        hasMore: true,
      }),
    );
    const root = new ElementStub("main");
    await renderStories(root, context(call, ["query_stories"]), {
      tab: "all-stories",
    });
    expect(call).toHaveBeenCalledExactlyOnceWith("query_stories", {
      status: ["all"],
      page: 1,
      limit: 20,
    });
    expect(root.find((node) => node.tagName === "table")).toBeTruthy();
    expect(
      button(root, "全部需求台账 (25)").attributes.get("aria-pressed"),
    ).toBe("true");
    expect(
      root.find((node) => node.tagName === "select").parent?.parent?.hidden,
    ).toBe(false);
    await button(root, "下一页").emit("click");
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      page: 2,
      limit: 20,
    });

    // P1-2：关键词检索 260ms 防抖透传后端 query_stories.keyword 并重置到第 1 页（跨页命中）
    vi.useFakeTimers();
    const searchInput = root.find(
      (node) =>
        node.tagName === "input" &&
        node.attributes.get("aria-label") === "检索当前台账结果",
    );
    call.mockResolvedValueOnce(
      result({
        items: [{ ...story, id: 99, title: "第2页目标需求" }],
        countsByProgress: { 未就绪: 1 },
        page: 1,
        pageSize: 20,
        total: 1,
        hasMore: false,
      }),
    );
    searchInput.value = "#99";
    await searchInput.emit("input");
    await vi.advanceTimersByTimeAsync(260);
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      keyword: "#99",
      page: 1,
      limit: 20,
    });
    expect(root.textContent).toContain("第2页目标需求");

    // 无结果空态与 Enter 立即检索、清空恢复
    call.mockResolvedValueOnce(
      result({
        items: [],
        countsByProgress: {},
        page: 1,
        pageSize: 20,
        total: 0,
        hasMore: false,
      }),
    );
    searchInput.value = "不存在的关键词";
    await searchInput.emit("input");
    await keydown(searchInput, "Enter");
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      keyword: "不存在的关键词",
      page: 1,
      limit: 20,
    });

    const clearBtn = root.find((node) => node.className === "ledger-clear-btn");
    call.mockResolvedValueOnce(
      result({
        items: [story],
        countsByProgress: { 未就绪: 25 },
        page: 1,
        pageSize: 20,
        total: 25,
        hasMore: true,
      }),
    );
    await clearBtn.emit("click");
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      page: 1,
      limit: 20,
    });
  });

  it("设计人员（DS）打开提需求页时仅查询指派给自己的待关联用户需求", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(result({ items: [], countsByProgress: {} }));
    const ctx = context(call, ["query_stories", "create_story"]);
    ctx.role.id = "DS";
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "query_stories",
      expect.objectContaining({
        type: "requirement",
        unlinked: true,
        role: "assigned",
        page: 1,
        limit: 20,
      }),
    );
  });

  it("详情抽屉展示服务端进度、实现范围和可复制的真实卡片", async () => {
    const card = "【需求进度】部门筛选\n当前：准备中（记录）";
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(
        result({
          story,
          progress: {
            value: "未就绪",
            level: "recorded",
            basis: "需求尚为草稿。",
          },
          people: { raisedBy: "business" },
          stages: [],
          related: { bugs: [] },
          risks: [],
          card,
        }),
      )
      .mockResolvedValueOnce(
        result({
          scope: "增加筛选 不做 / 已实现：不做批量导出",
          designRef: "业务说明第 4 节",
          verify: "选择部门后结果正确",
          tasks: [],
        }),
      );
    const copy = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    const ctx = context(call, ["get_story_progress"]);
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    expect(root.textContent).toContain("需求尚为草稿");
    await button(root, "范围与验收").emit("click");
    expect(root.textContent).toContain("不做批量导出");
    expect(root.textContent).toContain("业务说明第 4 节");
    expect(call).toHaveBeenLastCalledWith("get_story_progress", {
      storyId: 72,
      view: "dev",
    });
    await button(root, "转发给业务").emit("click");
    await button(root, "一键复制企微进度卡").emit("click");
    expect(copy).toHaveBeenCalledExactlyOnceWith(card);
    expect(root.textContent).toContain("进度卡片已复制");
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenNthCalledWith(1, "get_story_progress", {
      storyId: 72,
      format: "card",
    });
  });

  it("CR-013 全部需求台账支持关系与原生状态组合筛选、持久化和全维度重置", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        items: [{ ...story, status: "reviewing" }],
        countsByProgress: { 待评审: 1 },
        total: 1,
      }),
    );
    const root = new ElementStub("main");
    await renderStories(root, context(call, ["query_stories"]), {
      tab: "all-stories",
    });

    const roleSelect = root.find(
      (node) =>
        node.tagName === "select" &&
        node.attributes.get("aria-label") === "按归属关系筛选",
    );
    const statusSelect = root.find(
      (node) =>
        node.tagName === "select" &&
        node.attributes.get("aria-label") === "按原生状态筛选",
    );
    roleSelect.value = "assigned";
    await roleSelect.emit("change");
    statusSelect.value = "changing";
    await statusSelect.emit("change");

    expect(call).toHaveBeenLastCalledWith("query_stories", {
      role: "assigned",
      status: ["changing"],
      page: 1,
      limit: 20,
    });
    for (const [, input] of call.mock.calls)
      expect(allTools.query_stories.input.safeParse(input).success).toBe(true);

    // 清空筛选应还原所有筛选维度
    call.mockResolvedValueOnce(
      result({ items: [], countsByProgress: {}, total: 0 }),
    );
    const stageSelect = root.find((node) => node.tagName === "select");
    stageSelect.value = "未就绪";
    await stageSelect.emit("change");
    await button(root, "清空筛选").emit("click");
    expect(call).toHaveBeenLastCalledWith("query_stories", {
      status: ["all"],
      page: 1,
      limit: 20,
    });
  });

  const designDetail = {
    story: { ...story, status: "active" },
    progress: { value: "待传递", level: "recorded" },
    people: { raisedBy: "pm" },
    stages: [
      {
        stage: "review",
        required: true,
        state: "done",
        tasks: [],
        evidence: [],
      },
    ],
    related: { bugs: [], features: [] },
    risks: [],
    card: "已核实的进度卡",
  };

  it("已建任务全部结束但缺少必需测试时，不把需求画成百分之百完成", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        ...designDetail,
        story: { ...story, status: "active", category: "feature" },
        progress: { value: "待测试", level: "recorded" },
        stages: [
          {
            stage: "dev",
            required: true,
            state: "done",
            tasks: [{ id: 51, name: "研发", status: "done" }],
            evidence: [],
          },
          {
            stage: "test",
            required: true,
            state: "missing",
            tasks: [],
            evidence: [],
          },
        ],
      }),
    );
    const root = new ElementStub("main");
    await renderStoryDrawer(root, context(call, ["get_story_progress"]), 72);
    expect(root.textContent).toContain("已完成 1 / 1 项任务");
    expect(root.textContent).toContain("仍缺测试任务");
    expect(root.textContent).not.toContain("100%");
  });

  it.each([
    ["reviewing", "待审核", "核对范围与验收条件"],
    ["draft", "准备中", "待当前处理人评估"],
  ])(
    "未就绪记录 %s 在详情与业务进度卡给同样的下一步",
    async (status, label, hint) => {
      const call = vi.fn<Call>().mockResolvedValue(
        result({
          ...designDetail,
          story: { ...story, status },
          progress: story.progress,
          stages: [],
        }),
      );
      const root = new ElementStub("main");
      await renderStoryDrawer(root, context(call, ["get_story_progress"]), 72);
      expect(root.textContent).toContain(label);
      expect(root.textContent).toContain(hint);
      await button(root, "转发给业务").emit("click");
      expect(root.textContent).toContain(label);
      expect(root.textContent).toContain(hint);
    },
  );

  it.each(["可接收", "只读", "其他人", "数据不全", "已拆解"])(
    "CR-020 主管从本人新接收的需求打开拆解表单，%s",
    async (mode) => {
      const incoming = {
        ...designDetail,
        story: {
          ...designDetail.story,
          category: "feature",
          currentOwner: { account: mode === "其他人" ? "other" : "lead" },
        },
        progress: {
          value: mode === "已拆解" ? "研发中" : "待接收",
          level: "recorded",
        },
        stages: [
          {
            stage: "dev",
            state: mode === "已拆解" ? "doing" : "missing",
            required: true,
            tasks: [],
            evidence: [],
          },
        ],
      };
      const call = vi
        .fn<Call>()
        .mockResolvedValue(result(incoming, mode === "数据不全"));
      const ctx = {
        ...context(call),
        account: "lead",
        role: {
          id: "RM",
          label: "研发主管",
          actions: ["get_story_progress", "decompose_stories"],
        },
        readOnly: mode === "只读",
      };
      const root = new ElementStub("main");
      await renderStoryDrawer(root, ctx, 72);
      if (mode === "可接收") {
        await button(root, "拆解任务并接收").emit("click");
        expect(ctx.openTool).toHaveBeenCalledWith(
          "decompose_stories",
          { storyIds: [72], template: "feature" },
          { preview: false },
        );
      } else expect(root.textContent).not.toContain("拆解任务并接收");
    },
  );

  it("CR-020 集中详情权限失效，立即撤掉标题和操作，切换卡片不能复活旧数据", async () => {
    const denied = Object.assign(new Error("无法核实当前权限"), {
      code: "PERMISSION_DENIED",
    });
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(result(designDetail))
      .mockRejectedValue(denied);
    const root = new ElementStub("main");
    const ctx = {
      ...context(call, ["get_story_progress", "handoff_story"]),
      serverMode: true,
    };
    await renderStoryDrawer(root, ctx, 72);
    expect(root.textContent).toContain(story.title);
    await button(root, "同步详情").emit("click");
    expect(root.textContent).not.toContain(story.title);
    expect(root.textContent).not.toContain("待传递");
    expect(root.textContent).not.toMatch(
      /无法核实当前权限|转发给业务|重新读取/u,
    );
    expect(root.textContent).toContain("当前范围内没有可显示的需求");
    expect(root.textContent).not.toContain(designDetail.card);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("FB-006 未授权详情不出现红色报错、编号或刷新按钮，连接失败仍可重试", async () => {
    for (const code of ["NOT_FOUND", "NETWORK_ERROR"]) {
      const denied = code === "NOT_FOUND";
      const call = vi
        .fn<Call>()
        .mockRejectedValue(
          Object.assign(
            new Error(denied ? "对象不存在或没有查看权限。" : "连接中断"),
            { code },
          ),
        );
      const root = new ElementStub("main");
      await renderStoryDrawer(
        root,
        { ...context(call, ["get_story_progress"]), serverMode: true },
        201,
      );
      if (denied) {
        expect(root.textContent).not.toMatch(
          /查看权限|#201|转发给业务|重新读取/u,
        );
        expect(root.textContent).toContain("当前范围内没有可显示的需求");
      } else {
        expect(root.textContent).toContain("连接中断");
        expect(root.textContent).toContain("重新读取");
      }
    }
  });

  it("CR-020 评审已完成可准备移交并核对接收人，不能自动确认传递", async () => {
    const call = vi.fn<Call>().mockResolvedValue(result(designDetail));
    const ctx = context(call, ["get_story_progress", "handoff_story"]);
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    await button(root, "准备移交研发").emit("click");
    expect(ctx.openTool).toHaveBeenCalledWith(
      "handoff_story",
      { storyId: 72, mode: "from_design" },
      { preview: true },
    );
    expect(root.textContent).toContain("传递任务");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("CR-020 激活后无任务才可预览三段拆解", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        ...designDetail,
        progress: { value: "设计中", level: "recorded" },
        stages: [],
      }),
    );
    const ctx = context(call, ["get_story_progress", "decompose_stories"]);
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    await button(root, "生成【设计/评审/传递】三段任务").emit("click");
    expect(ctx.openTool).toHaveBeenCalledWith(
      "decompose_stories",
      { storyIds: [72], template: "design" },
      { preview: true },
    );
  });

  it("CR-020 研发中和测试中是需求业务阶段，不冒充任务已开工", async () => {
    for (const [stage, value, label] of [
      ["dev", "研发中", "研发"],
      ["test", "测试中", "测试"],
    ]) {
      const payload = {
        ...designDetail,
        story: { ...designDetail.story, category: "feature" },
        progress: { value, level: "recorded" },
        stages: [
          {
            stage,
            state: "not_started",
            required: true,
            tasks: [
              { id: 11, name: "核对需求", status: "wait", isParent: false },
            ],
          },
        ],
      };
      const call = vi.fn<Call>().mockResolvedValue(result(payload));
      const root = new ElementStub("main");
      await renderStoryDrawer(root, context(call, ["get_story_progress"]), 72);
      expect(root.textContent).toContain(label + "任务已建，尚未开始");
    }
  });

  it("CR-020 关联研发直接跟进，不能引导重复创建或从缺口生成进度卡", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result(
        {
          ...designDetail,
          related: { bugs: [], features: [88] },
          progress: { value: "待移交", level: "recorded" },
        },
        true,
      ),
    );
    const ctx = context(call, ["get_story_progress", "handoff_story"]);
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    expect(root.textContent).toContain("关联研发需求");
    await button(root, "#88").emit("click");
    expect(ctx.openStory).toHaveBeenCalledWith(88);
    expect(root.textContent).not.toContain("移交研发");
    await button(root, "转发给业务").emit("click");
    expect(root.textContent).not.toContain("一键复制");
    expect(root.textContent).toContain("请先同步详情");
  });

  it("CR-020 只读工作台可带编号向本地 Agent 提问，不带入禅道原文或授权", async () => {
    const call = vi.fn<Call>().mockResolvedValue(result(designDetail));
    const copy = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    const ctx = { ...context(call, ["get_story_progress"]), readOnly: true };
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    await button(root, "复制给本地 Agent").emit("click");
    expect(copy).toHaveBeenCalledWith(
      expect.stringMatching(/#72.*预览.*等我确认/u),
    );
    expect(copy.mock.calls[0]?.[0]).not.toContain(story.title);
    expect(ctx.openTool).not.toHaveBeenCalled();
  });

  it("CR-013 详情抽屉同步失败保留已有内容、显示待审核/变更中状态且关联需求可点击跳转", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(
        result({
          story: { ...story, status: "reviewing" },
          progress: { value: "待评审", level: "recorded" },
          people: { raisedBy: "pm" },
          stages: [],
          related: { bugs: [], pair: 88, derivesFrom: 55 },
          risks: [],
          card: "卡片",
        }),
      )
      .mockRejectedValueOnce(new Error("同步超时"));
    const ctx = context(call, ["get_story_progress"]);
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    expect(root.textContent).toContain("待审核");

    // 关联区配对与派生编号可点击跳转
    await button(root, "#88").emit("click");
    await button(root, "#55").emit("click");
    expect(ctx.openStory).toHaveBeenCalledWith(88);
    expect(ctx.openStory).toHaveBeenCalledWith(55);

    // 手动刷新失败保留已渲染详情并在顶部提醒
    await button(root, "同步详情").emit("click");
    expect(root.textContent).toContain("同步失败，仍显示上次已加载的详情");
    expect(root.textContent).toContain("#88");
  });

  it("CR-023 只读查重返回能继续写，清空只影响当前草稿", async () => {
    const call = vi.fn<Call>();
    const ctx = {
      ...context(call, ["query_stories"]),
      readOnly: true,
      localDraft: {},
    };
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    const problem = root.find((n) => n.tagName === "textarea");
    problem.value = "列表查重后可继续填";
    await problem.emit("input");
    await button(root, "查看已有需求").emit("click");
    expect(ctx.navigate).toHaveBeenCalledWith("stories");
    await renderIntake(root, ctx);
    expect(root.find((n) => n.tagName === "textarea").value).toBe(
      problem.value,
    );
    expect(root.textContent).toContain("列表查重后可继续填");
    await button(root, "清空草稿").emit("click");
    await renderIntake(root, ctx);
    expect(root.find((n) => n.tagName === "textarea").value).toBe("");
    // 右侧仍会读取本人待关联需求，不应将草稿带入读取参数。
    expect(call.mock.calls.every(([name]) => name === "query_stories")).toBe(
      true,
    );
    expect(JSON.stringify(call.mock.calls)).not.toContain("列表查重后可继续填");
  });

  it("CR-023 集中详情核验范围后仍能辨认原需求，撤权立即撤下原内容", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(
        result({
          story: { ...story, version: "V1" },
          progress: story.progress,
          people: {},
          stages: [],
          related: { bugs: [] },
          risks: [],
        }),
      )
      .mockResolvedValueOnce(result({ scope: "仅当前列表", tasks: [] }))
      .mockRejectedValueOnce(
        Object.assign(new Error("拒绝"), { code: "PERMISSION_DENIED" }),
      );
    const root = new ElementStub("main");
    await renderStoryDrawer(
      root,
      { ...context(call, ["get_story_progress"]), serverMode: true },
      72,
    );
    await button(root, "范围与验收").emit("click");
    expect(root.textContent).toContain("仅当前列表");
    expect(root.textContent).toContain(story.title);
    expect(root.textContent).toContain("V1");
    await button(root, "同步详情").emit("click");
    expect(root.textContent).not.toContain(story.title);
    expect(root.textContent).not.toContain("仅当前列表");
  });

  it("CR-018 只读提需允许一句话起草、回看与手动复制，不调用写入、不保存原文", async () => {
    const call = vi.fn<Call>();
    const ctx = { ...context(call), readOnly: true };
    const root = new ElementStub("main");
    await renderIntake(root, ctx);
    const draft = root.find((n) => n.tagName === "textarea");
    const copy = button(root, "复制草稿");
    await copy.emit("click");
    expect(root.textContent).toContain("先写下");
    draft.value = "<b>列表筛选</b> 切换后希望保留";
    await draft.emit("input");
    await copy.emit("click");
    expect(root.textContent).toContain("<b>列表筛选</b>");
    expect(root.textContent).toContain("待确认");
    expect(root.textContent).toContain("未提交");
    expect(root.textContent).not.toContain("已受理");
    expect(ctx.renderWrite).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    await renderIntake(root, ctx);
    expect(root.find((n) => n.tagName === "textarea").value).toBe("");
    expect(root.textContent).not.toContain("列表筛选");
  });

  it("CR-013 集中只读模式下禁用提需求写入并隐藏流转写操作按钮", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        items: [{ ...story, status: "draft", progress: { value: "未就绪" } }],
        countsByProgress: { 未就绪: 1 },
      }),
    );
    const intakeCtx = {
      ...context(call, ["query_stories", "create_story"]),
      readOnly: true,
    };
    const intakeRoot = new ElementStub("main");
    await renderIntake(intakeRoot, intakeCtx);
    expect(intakeCtx.renderWrite).not.toHaveBeenCalled();
    expect(intakeRoot.textContent).toContain("集中只读模式");

    const storiesCtx = {
      ...context(call, [
        "query_stories",
        "get_story_progress",
        "decompose_stories",
        "handoff_story",
      ]),
      readOnly: true,
    };
    const storiesRoot = new ElementStub("main");
    await renderStories(storiesRoot, storiesCtx);
    expect(storiesRoot.textContent).toContain("只读查看");
    expect(() => button(storiesRoot, "生成三段任务")).toThrow();
  });

  it("CR-026 已读但未分阶段的任务仍在详情可查，取消关闭不计为完成", async () => {
    const call = vi.fn<Call>().mockResolvedValue(
      result({
        ...designDetail,
        story: { ...story, status: "active", category: "feature" },
        stages: [
          {
            stage: "dev",
            required: true,
            state: "cancelled",
            tasks: [
              {
                id: 53,
                name: "已撤销的实现",
                status: "closed",
                cancelled: true,
              },
            ],
          },
        ],
        unclassifiedTasks: [
          { id: 51, name: "需要确认阶段", status: "wait" },
          { id: 52, name: "待归类父任务", status: "done", isParent: true },
        ],
        lifecycle: [
          { step: "finish", state: "unverified", fact: "叶子任务完成 0/1" },
        ],
      }),
    );
    const root = new ElementStub("main");
    await renderStoryDrawer(root, context(call, ["get_story_progress"]), 72);
    for (const expected of [
      "已完成 0 / 1 项任务",
      "需要确认阶段",
      "待归类父任务",
      "阶段待核实",
      "取消关闭",
    ])
      expect(root.textContent).toContain(expected);
    expect(root.textContent).not.toContain("尚未读到任务");
    expect(root.textContent).not.toContain("100%");
  });

  it("CR-026 需求详情展示生命周期事实与待核实原因，并保留现有操作和跳转", async () => {
    const lifecycle = [
      {
        step: "raised",
        state: "done",
        fact: "提出人 design；反馈者 同事3；禅道状态 激活",
      },
      {
        step: "handoff",
        state: "pending",
        fact: "已关联研发需求 #88；传递任务进行中",
        reason: "传递任务尚未完成，移交尚不完整",
      },
      {
        step: "decompose",
        state: "done",
        fact: "已建 3 项叶子任务，必需阶段齐全（设计、评审、传递）",
      },
      {
        step: "finish",
        state: "pending",
        fact: "叶子任务完成 1/2，已取消 1 项不计入",
        reason: "尚有 1 项叶子任务未完成",
      },
      {
        step: "acceptance",
        state: "not_required",
        fact: "设计类需求无需验收阶段",
      },
      {
        step: "close",
        state: "unverified",
        fact: "已关闭（完成证据不足）",
        reason: "关闭时仍有必需阶段未完成：传递",
      },
    ];
    const call = vi
      .fn<Call>()
      .mockResolvedValue(result({ ...designDetail, lifecycle }));
    const ctx = context(call, ["get_story_progress", "handoff_story"]);
    const root = new ElementStub("main");
    await renderStoryDrawer(root, ctx, 72);
    expect(root.textContent).toContain("生命周期核对");
    for (const label of [
      "提报",
      "移交或接收",
      "拆解",
      "实际完工",
      "验收",
      "关闭",
      "已核实",
      "未完成",
      "无需",
      "待核实",
    ])
      expect(root.textContent).toContain(label);
    expect(root.textContent).toContain("提出人 design");
    expect(root.textContent).toContain("传递任务尚未完成，移交尚不完整");
    expect(root.textContent).toContain("已取消 1 项不计入");
    expect(root.textContent).toContain("设计类需求无需验收阶段");
    expect(root.textContent).toContain("关闭时仍有必需阶段未完成：传递");
    expect(button(root, "准备移交研发")).toBeTruthy();
    expect(
      root
        .find(
          (node) =>
            node.tagName === "a" && node.textContent === "在禅道查看原需求",
        )
        .attributes.get("href"),
    ).toBe(designDetail.story.url);
  });
});
