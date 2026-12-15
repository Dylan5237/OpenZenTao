import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allTools } from "../../src/contracts/tools/index.ts";
// @ts-expect-error The packaged portal is a native browser module.
import { renderWrite } from "../../web/write-views.js";

type Call = (tool: string, input: Record<string, unknown>) => Promise<unknown>;
type Listener = (event: { preventDefault: () => void }) => void | Promise<void>;

class ElementStub {
  readonly children: ElementStub[] = [];
  readonly attributes = new Map<string, string>();
  readonly ownerDocument = {
    createElement: (tag: string) => new ElementStub(tag),
  };
  private readonly events = new Map<string, Listener[]>();
  private content = "";
  readonly scrollIntoView = vi.fn();
  parent: ElementStub | undefined;
  value = "";
  name = "";
  checked = false;
  disabled = false;
  hidden = false;
  className = "";

  constructor(readonly tagName: string) {}

  get isConnected(): boolean {
    return this.tagName === "main" || this.parent?.isConnected === true;
  }

  get textContent(): string {
    return (
      this.content + this.children.map((child) => child.textContent).join(" ")
    );
  }

  set textContent(value: string) {
    this.replaceChildren();
    this.content = value;
  }

  set innerHTML(_: string) {
    throw new Error("写入预览与回执必须将业务内容渲染为文本。");
  }

  append(...children: ElementStub[]): void {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children: ElementStub[]): void {
    for (const child of this.children) child.parent = undefined;
    this.children.length = 0;
    this.content = "";
    this.append(...children);
  }

  contains(child: ElementStub): boolean {
    return this === child || this.children.some((item) => item.contains(child));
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

  async emit(type: string): Promise<void> {
    for (const listener of this.events.get(type) ?? []) {
      await listener({ preventDefault: () => {} });
    }
    await this.parent?.emit(type);
  }

  find(predicate: (element: ElementStub) => boolean): ElementStub {
    const found = this.findAll(predicate)[0];
    if (!found) throw new Error("测试找不到对应的表单控件。");
    return found;
  }

  findAll(predicate: (element: ElementStub) => boolean): ElementStub[] {
    return this.children.flatMap((child) => [
      ...(predicate(child) ? [child] : []),
      ...child.findAll(predicate),
    ]);
  }
}

const now = Date.parse("2026-11-25T08:00:00Z");
const storage = new Map<string, string>();
const prepared = (kind = "create_story", level = "W1") => ({
  ok: true,
  opId: "op-72",
  kind,
  level,
  expiresAt: "2026-11-25T08:15:00Z",
  requiresPreviewAck: level === "W2",
  preview: {
    summary: "准备处理 <img src=x> 筛选需求",
    affects: ["设计主管"],
    steps: [
      {
        seq: 1,
        action: "story.create",
        target: "product#4",
        fields: {
          title: { value: "<img src=x>", origin: "user" },
          pri: { value: 3, origin: "default" },
          category: { value: "feature", origin: "derived" },
        },
      },
    ],
  },
  warnings: [{ code: "R06", message: "等待挂接计划" }],
});

const confirmed = {
  ok: true,
  opId: "op-72",
  status: "confirmed",
  steps: [
    {
      seq: 1,
      action: "story.create",
      state: "done",
      zentaoId: 72,
      url: "https://zentao.example/story-view-72.html",
    },
  ],
  created: [
    { type: "story", id: 72, url: "https://zentao.example/story-view-72.html" },
  ],
};

function view(
  tool: string,
  call: Call,
  role: string,
  account = "user_demo",
  initial?: Record<string, unknown>,
  options?: Record<string, unknown>,
) {
  const root = new ElementStub("main");
  renderWrite(root, tool, call, role, account, initial, options);
  return root;
}

function control(root: ElementStub, name: string): ElementStub {
  return root.find((element) => element.name === name);
}

function button(root: ElementStub, label: string): ElementStub {
  return root.find(
    (element) =>
      element.tagName === "button" && element.textContent.trim() === label,
  );
}

function submit(root: ElementStub): Promise<void> {
  return root.find((element) => element.tagName === "form").emit("submit");
}

async function fill(
  root: ElementStub,
  values: Record<string, string>,
): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    const item = control(root, name);
    item.value = value;
    await item.emit("change");
  }
}

const intakeFields = {
  product: "4",
  module: "权限管理",
  title: "按部门筛选",
  "spec.background": "角色列表难定位",
  "spec.scope": "增加部门筛选",
  verify: "验证部门筛选结果",
};

async function acknowledge(root: ElementStub): Promise<void> {
  const field = control(root, "previewAck");
  field.checked = true;
  await field.emit("change");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  storage.clear();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CR-002 WEB-04 门户写入", () => {
  it("移交确认首屏突出范围、验收和接收人，完整原文和步骤可展开，回执可以查看新需求", async () => {
    const plan = prepared("handoff_story", "W2");
    const raw =
      "<h3>本次实现范围</h3><p>保留筛选 &amp; 列顺序</p><h3>来源</h3><ul><li>渠道：meeting</li><li>来源：user</li></ul><p>[bzt:v1 maintainer=ds;receiver=rm]</p>";
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce({
        ...plan,
        warnings: [
          { code: "R06", message: "待挂计划" },
          { code: "R06", message: "待挂计划" },
        ],
        preview: {
          ...plan.preview,
          affects: ["rm 周林"],
          steps: [
            {
              ...plan.preview.steps[0],
              fields: {
                title: { value: "导出", origin: "derived" },
                spec: { value: raw, origin: "derived" },
                verify: { value: "不含隐藏字段", origin: "derived" },
              },
            },
            {
              action: "story.assign",
              target: "研发需求",
              seq: 2,
              fields: {
                assignedTo: { value: "rm", origin: "derived" },
                notify: { value: false, origin: "user" },
              },
            },
          ],
        },
      })
      .mockResolvedValueOnce(confirmed);
    const openCreated = vi.fn();
    const root = view(
      "handoff_story",
      call,
      "DS",
      "ds",
      { storyId: 116, mode: "from_design" },
      { modal: true, openCreated },
    );
    await submit(root);
    const review = root.find((node) => node.className === "neon-review");
    expect(review.textContent).toContain("保留筛选 & 列顺序");
    expect(review.textContent).toContain("不含隐藏字段");
    expect(review.textContent).not.toContain("bzt:v1");
    expect(review.textContent).toContain("渠道：会议");
    expect(review.textContent).toContain("来源：用户反馈");
    expect(root.textContent).toContain("R06 待挂计划（2 条）");
    expect(root.textContent).toContain("研发接收人 rm 周林");
    expect(root.textContent).toContain("企微群提醒");
    const details = root.find(
      (node) => node.className === "neon-write-details",
    );
    expect(details.tagName).toBe("details");
    expect(details.textContent).toContain(raw);
    expect(details.textContent).toContain("操作编号");
    expect(details.textContent).toContain("规则推导");
    await acknowledge(root);
    vi.advanceTimersByTime(4000);
    await button(root, "确认移交").emit("click");
    await button(root, "查看需求 #72").emit("click");
    expect(openCreated).toHaveBeenCalledWith(72);
  });

  it("按需展开待关联清单，带入受权需求时保留已填范围，换步后不重复读取", async () => {
    const call = vi.fn<Call>();
    const renderSources = vi.fn(
      (
        _host: ElementStub,
        select: (fields: Record<string, unknown>) => void,
      ) => {
        select({
          requirementId: 120,
          product: "29",
          module: "7",
          title: "导出表头",
        });
      },
    );
    const root = view(
      "create_story",
      call,
      "DS",
      "ds",
      { spec: { scope: "保留此项" } },
      { modal: true, renderSources },
    );
    const picker = root.find(
      (node) => node.className === "neon-source-picker",
    ) as ElementStub & { open: boolean };
    expect(renderSources).not.toHaveBeenCalled();
    picker.open = true;
    await picker.emit("toggle");
    expect(picker.open).toBe(false);
    expect(control(root, "requirementId").value).toBe("120");
    expect(control(root, "title").value).toBe("导出表头");
    expect(control(root, "spec.scope").value).toBe("保留此项");
    expect(picker.textContent).toContain("#120");
    await submit(root);
    expect(picker.hidden).toBe(true);
    expect(renderSources).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
  });

  it("弹窗提需按职责展示场景，第四步使用真实预览，返回保留输入并作废旧确认", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(prepared("create_story", "W2"));
    const root = view("create_story", call, "DS", "ds", {}, { modal: true });
    const form = root.find((node) => node.tagName === "form");
    const currentStep = () =>
      root.find((node) => node.attributes.get("aria-current") === "step")
        .textContent;
    const cards = root.findAll((node) => node.className === "neon-scenario");
    expect(cards).toHaveLength(4);
    expect(currentStep()).toContain("选场景与归属");
    expect(button(root, "下一步：范围与验收").disabled).toBe(false);
    await root
      .find(
        (node) =>
          node.className === "neon-scenario" &&
          node.textContent.includes("跨模块找后端"),
      )
      .emit("click");
    await fill(root, intakeFields);
    await submit(root);
    expect(currentStep()).toContain("范围与验收");
    expect(root.textContent).toContain("当前场景：跨模块找后端 · 按部门筛选");
    expect(button(root, "下一步：来源与安排").disabled).toBe(false);
    await submit(root);
    expect(currentStep()).toContain("来源与安排");
    expect(button(root, "生成草稿预览").disabled).toBe(false);
    expect(call).not.toHaveBeenCalled();
    await submit(root);
    expect(call).toHaveBeenCalledWith(
      "create_story",
      expect.objectContaining({ crossModule: true }),
    );
    expect(currentStep()).toContain("预览并确认");
    expect(form.hidden).toBe(true);
    expect(root.textContent).toContain("op-72");
    await acknowledge(root);
    vi.advanceTimersByTime(3000);
    const old = button(root, "确认执行");
    await button(root, "返回修改").emit("click");
    expect(form.hidden).toBe(false);
    expect(currentStep()).toContain("来源与安排");
    await button(root, "上一步").emit("click");
    expect(control(root, "verify").value).toBe(intakeFields.verify);
    await old.emit("click");
    expect(call).toHaveBeenCalledTimes(1);
    const rd = view("create_story", call, "RD", "rd", {}, { modal: true });
    expect(
      rd.findAll((node) => node.className === "neon-scenario"),
    ).toHaveLength(3);
    expect(rd.textContent).not.toContain("双建");
  });

  it("弹窗移交从指派步骤核对接收人，需等待并确认后才显示回执", async () => {
    const plan = prepared("handoff_story", "W2");
    const closeModal = vi.fn();
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce({
        ...plan,
        preview: {
          ...plan.preview,
          steps: [
            {
              action: "story.create",
              seq: 1,
              target: "研发需求",
              fields: { assignedTo: { value: "ds", origin: "derived" } },
            },
            {
              action: "story.assign",
              seq: 2,
              target: "研发需求",
              fields: { assignedTo: { value: "rm2", origin: "derived" } },
            },
          ],
        },
      })
      .mockResolvedValueOnce(confirmed);
    const root = view(
      "handoff_story",
      call,
      "DS",
      "ds",
      { storyId: 72, mode: "from_design" },
      { modal: true, closeModal },
    );
    await submit(root);
    expect(root.textContent).toContain("原设计需求 #72");
    expect(root.textContent).toContain("研发接收人 rm2");
    await acknowledge(root);
    const confirm = button(root, "确认移交");
    await confirm.emit("click");
    expect(call).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    await confirm.emit("click");
    expect(call).toHaveBeenLastCalledWith("confirm_operation", {
      opId: "op-72",
      previewAck: true,
    });
    expect(root.textContent).toContain("操作回执");
    await button(root, "完成并关闭").emit("click");
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(storage.size).toBe(0);
  });

  it("弹窗收到无可执行步骤的预览仍可以返回修改", async () => {
    const plan = prepared("handoff_story", "W2");
    const call = vi
      .fn<Call>()
      .mockResolvedValue({ ...plan, preview: { ...plan.preview, steps: [] } });
    const root = view(
      "handoff_story",
      call,
      "DS",
      "ds",
      { storyId: 72, mode: "from_design" },
      { modal: true },
    );
    await submit(root);
    expect(root.findAll((node) => node.name === "previewAck")).toHaveLength(0);
    await button(root, "返回修改").emit("click");
    expect(root.find((node) => node.tagName === "form").hidden).toBe(false);
    expect(control(root, "storyId").value).toBe("72");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("弹窗预览遭服务端退回需重新确认，失效则回到原表单", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(prepared("create_story", "W2"))
      .mockRejectedValueOnce({ code: "PREVIEW_TOO_FAST" })
      .mockRejectedValueOnce({ code: "PLAN_STALE" });
    const root = view("create_story", call, "DS", "ds", {}, { modal: true });
    await fill(root, intakeFields);
    await submit(root);
    await submit(root);
    await submit(root);
    vi.advanceTimersByTime(3000);
    await acknowledge(root);
    await button(root, "确认执行").emit("click");
    expect(
      root.find((node) => node.className === "intake-progress").hidden,
    ).toBe(false);
    expect(control(root, "previewAck").checked).toBe(false);
    await acknowledge(root);
    expect(button(root, "确认执行").disabled).toBe(true);
    vi.advanceTimersByTime(3000);
    await button(root, "确认执行").emit("click");
    expect(root.find((node) => node.tagName === "form").hidden).toBe(false);
    expect(control(root, "verify").value).toBe(intakeFields.verify);
    expect(root.findAll((node) => node.name === "previewAck")).toHaveLength(0);
    expect(storage.size).toBe(0);
  });

  it("弹窗移交断线后只查询原操作，保留未知状态，禁止返回重建", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(prepared("handoff_story", "W2"))
      .mockRejectedValueOnce(new Error("连接中断"))
      .mockResolvedValueOnce({
        data: {
          ...confirmed,
          status: "unknown",
          created: [],
          steps: [{ seq: 1, action: "story.create", state: "unknown" }],
        },
      });
    const open = () =>
      view(
        "handoff_story",
        call,
        "DS",
        "ds",
        { storyId: 72, mode: "from_design" },
        { modal: true, preview: true },
      );
    const root = open();
    await vi.advanceTimersByTimeAsync(3000);
    await acknowledge(root);
    await button(root, "确认移交").emit("click");
    root.replaceChildren();
    const returned = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenLastCalledWith("get_operation", { opId: "op-72" });
    expect(returned.find((node) => node.tagName === "form").hidden).toBe(true);
    expect(returned.textContent).not.toMatch(/返回修改|开始新操作|完成并关闭/);
    await submit(returned);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("CR-021 研发主管可从本人可见的团队内选择成员，保留姓名输入和跨组协作", () => {
    const root = view(
      "decompose_stories",
      vi.fn<Call>(),
      "RM",
      "rm",
      { storyIds: [72], template: "feature" },
      {
        developmentTeams: [{ name: "授权研发组", members: ["rd", "qa", "rd"] }],
      },
    );
    const list = root.find((n) => n.tagName === "datalist");
    expect(
      list.findAll((n) => n.tagName === "option").map((n) => n.value),
    ).toEqual(["rd", "qa"]);
    expect(control(root, "assignees.dev").attributes.get("list")).toBe(
      list.attributes.get("id"),
    );
    expect(control(root, "assignees.test").attributes.get("list")).toBe(
      list.attributes.get("id"),
    );
    expect(control(root, "assignees.dev").value).toBe("");
  });

  it("CR-020 研发拆解先显示三项常用分工，日期与可选阶段留在补充信息", () => {
    const root = view("decompose_stories", vi.fn<Call>(), "RM", "rm", {
      storyIds: [72],
      template: "feature",
    });
    const details = root.find((n) => n.tagName === "details");
    expect(root.textContent).toContain("新建研发任务时必填");
    expect(root.textContent).toContain("验收默认");
    for (const stage of ["dev", "test", "acceptance"]) {
      expect(control(root, "assignees." + stage).disabled).toBe(false);
      expect(details.contains(control(root, "assignees." + stage))).toBe(false);
      expect(
        details.contains(control(root, "dates." + stage + ".deadline")),
      ).toBe(true);
    }
    expect(details.contains(control(root, "assignees.interface"))).toBe(true);
  });
  it("CR-020 移交预览使用业务用语，原始标记只作文本核对，未开通的企微群提醒不承诺发送", async () => {
    const plan = prepared("handoff_story", "W2");
    const spec =
      "<h3>本次实现范围</h3><ul><li>筛选 &amp; 导出</li></ul><img src=x>";
    const call = vi.fn<Call>().mockResolvedValue({
      ...plan,
      preview: {
        ...plan.preview,
        steps: [
          {
            ...plan.preview.steps[0],
            target: "产品 #29 的需求",
            fields: {
              spec: { value: spec, origin: "derived" },
              category: { value: "feature", origin: "derived" },
              assignedTo: { value: "rm", origin: "derived" },
              verify: { value: "保留筛选条件", origin: "derived" },
              notify: { value: false, origin: "user" },
            },
          },
        ],
      },
    });
    const root = view(
      "handoff_story",
      call,
      "DS",
      "ds",
      { storyId: 72, mode: "from_design", notify: true },
      { writeNotification: false },
    );
    expect(root.textContent).toContain("未开通企微群提醒");
    expect(control(root, "receiver")).toMatchObject({
      placeholder: "留空按模块匹配研发主管，请在预览中核对",
    });
    expect(root.textContent).not.toContain("发送企微提醒");
    await submit(root);
    expect(call).toHaveBeenCalledWith(
      "handoff_story",
      expect.objectContaining({ notify: false, storyId: 72 }),
    );
    for (const label of [
      "研发需求",
      "指派给",
      "验收条件",
      "筛选 & 导出",
      "核对写入原文",
      spec,
    ])
      expect(root.textContent).toContain(label);
    expect(root.findAll((node) => node.tagName === "img")).toHaveLength(0);
    expect(root.textContent).not.toMatch(/assignedTo|\bfeature\b|\bverify\b/u);
  });

  it("CR-020 已开通的企微群提醒仍按既有默认值勾选，用户可以取消", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(prepared("handoff_story", "W2"));
    const root = view(
      "handoff_story",
      call,
      "DS",
      "ds",
      { storyId: 72, mode: "from_design" },
      { writeNotification: true },
    );
    const notify = control(root, "notify");
    expect(notify.checked).toBe(true);
    expect(root.textContent).toContain("发送企微群提醒");
    notify.checked = false;
    await submit(root);
    expect(call).toHaveBeenCalledWith(
      "handoff_story",
      expect.objectContaining({ notify: false }),
    );
  });
  it("预览和回执等待时只显示结果骨架，收到 W2 预览后才开始确认等待", async () => {
    const plan = Promise.withResolvers<unknown>();
    const receipt = Promise.withResolvers<unknown>();
    const call = vi
      .fn<Call>()
      .mockReturnValueOnce(plan.promise)
      .mockReturnValueOnce(receipt.promise);
    const root = view("assign_story", call, "DM");
    await fill(root, { storyIds: "72", to: "dev" });

    const previewing = submit(root);
    await vi.advanceTimersByTimeAsync(3000);
    expect(
      root.find((node) => node.className === "daily-preview-skeleton"),
    ).toBeTruthy();
    expect(() => control(root, "previewAck")).toThrow();

    plan.resolve(prepared("assign_story", "W2"));
    await previewing;
    const output = root.find((node) => node.className === "daily-write-inline");
    expect(output.attributes.get("aria-label")).toBe("操作预览");
    expect(output.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(() =>
      root.find((node) => node.className === "daily-preview-skeleton"),
    ).toThrow();
    await acknowledge(root);
    const confirm = button(root, "确认执行");
    await confirm.emit("click");
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    const executing = confirm.emit("click");
    await vi.advanceTimersByTimeAsync(120);
    expect(
      root.find((node) => node.className === "daily-receipt-skeleton"),
    ).toBeTruthy();
    expect(root.textContent).toContain("op-72");
    expect(() => control(root, "previewAck")).toThrow();

    receipt.resolve(confirmed);
    await executing;
    expect(output.attributes.get("aria-label")).toBe("操作回执");
    expect(output.scrollIntoView).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain("已确认");
    expect(
      root.findAll((node) => node.attributes.has("aria-busy")),
    ).toHaveLength(0);
  });

  it("CR-021 业务反馈校验指向屏幕可见的模块选择器", async () => {
    const call = vi.fn<Call>();
    const root = view(
      "create_story",
      call,
      "FB",
      "fb",
      {},
      {
        intakePage: true,
        intakeCatalog: {
          products: [
            { id: 29, name: "示例", modules: [{ id: 7, path: "成员" }] },
          ],
        },
      },
    );
    await submit(root);
    expect(root.textContent).toContain("请选择涉及平台与功能模块。");
    expect(root.textContent).not.toContain("请填写产品名称或编号。");
    expect(call).not.toHaveBeenCalled();
  });

  it("业务反馈保留原话并补齐必填内容后才生成真实草稿预览", async () => {
    const call = vi.fn<Call>().mockResolvedValue(prepared());
    const root = view(
      "create_story",
      call,
      "FB",
      "user_demo",
      {},
      { intakePage: true },
    );
    expect(root.textContent).toContain("一句话诉求简述");
    expect(root.textContent).not.toContain("设计态+运行态双建");
    await fill(root, {
      product: "4",
      module: "权限管理",
      title: "按部门筛选",
      "spec.background": "角色列表难定位",
      "intake.channel": "meeting",
    });
    await submit(root);
    expect(call).not.toHaveBeenCalled();
    await fill(root, {
      "spec.scope": "增加部门筛选",
      verify: "选择后只返回本部门",
    });
    await submit(root);
    const input = call.mock.calls[0]?.[1];
    expect(allTools.create_story.input.safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      feedbackBy: "user_demo",
      intake: { rawText: "按部门筛选\n角色列表难定位", channel: "meeting" },
      spec: { scope: "增加部门筛选" },
    });
  });

  it("批量录入送入同一操作预览并把坏行交给服务逐行判断", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(prepared("import_stories", "W2"));
    const root = view("import_stories", call, "DM");
    await fill(root, {
      "row.0.product": "4",
      "row.0.module": "权限管理",
      "row.0.title": "筛选一",
      "row.0.scope": "按部门筛选",
      "row.0.verify": "筛选结果正确",
    });
    await button(root, "添加一行").emit("click");
    await fill(root, { "row.1.title": "缺少范围的需求" });
    await submit(root);
    const input = call.mock.calls[0]?.[1];
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toBe("import_stories");
    expect(allTools.import_stories.input.safeParse(input).success).toBe(true);
    expect(input).toMatchObject({
      source: {
        kind: "table",
        rows: [
          {
            title: "筛选一",
            spec: { scope: "按部门筛选" },
            verify: "筛选结果正确",
          },
          { title: "缺少范围的需求" },
        ],
      },
    });
    expect(root.textContent).toContain("操作预览");
  });

  it("FB-005 四种提需共用归属、范围、来源三步，只校验和提交当前场景", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(prepared("create_story", "W2"));
    const root = view(
      "create_story",
      call,
      "DS",
      "ds",
      {},
      { intakePage: true },
    );
    const hidden = (name: string) => control(root, name).parent?.hidden;
    expect(hidden("title")).toBe(false);
    expect(hidden("spec.scope")).toBe(true);
    expect(hidden("feedbackBy")).toBe(true);
    expect(button(root, "上一步").hidden).toBe(true);
    expect(root.textContent).toContain("在一个模块登记一条需求");
    expect(root.textContent).not.toMatch(/N01|N02|derivesFrom/);
    await fill(root, { product: "4", module: "权限管理", title: "按部门筛选" });
    await submit(root);
    expect(hidden("title")).toBe(true);
    expect(hidden("spec.scope")).toBe(false);
    await submit(root);
    expect(control(root, "spec.scope").attributes.get("aria-invalid")).toBe(
      "true",
    );
    await fill(root, {
      "spec.scope": "增加部门筛选",
      verify: "筛选正确",
      "spec.designRef.doc": "设计",
    });
    await submit(root);
    expect(
      control(root, "spec.designRef.section").attributes.get("aria-invalid"),
    ).toBe("true");
    await fill(root, { "spec.designRef.section": "第二章" });
    await submit(root);
    expect(hidden("feedbackBy")).toBe(false);
    await fill(root, { feedbackBy: "运营", "intake.channel": "meeting" });
    await button(root, "上一步").emit("click");
    expect(control(root, "spec.scope").value).toBe("增加部门筛选");
    await button(root, "上一步").emit("click");
    expect(control(root, "title").value).toBe("按部门筛选");
    expect(call).not.toHaveBeenCalled();
    for (const [label, fields, expected] of [
      [
        "设计态+运行态双建",
        { "pair.product": "42", "pair.module": "82" },
        { pair: { product: "42", module: "82" } },
      ],
      [
        "跨模块找后端",
        { derivesFrom: "81" },
        { crossModule: true, derivesFrom: 81 },
      ],
      [
        "急事先做后补录",
        { "backfilled.actualStartedAt": "2026-11-24" },
        { backfilled: { actualStartedAt: "2026-11-24" } },
      ],
      ["常规提需", {}, {}],
    ] as const) {
      await button(root, label).emit("click");
      expect(hidden("title")).toBe(false);
      for (const name of Object.keys(fields)) expect(hidden(name)).toBe(false);
      if (label === "急事先做后补录") {
        await submit(root);
        expect(hidden("title")).toBe(false);
        expect(control(root, "backfilled.actualStartedAt").value).toBe("");
      }
      await fill(root, fields);
      const before = call.mock.calls.length;
      await submit(root);
      await submit(root);
      expect(call).toHaveBeenCalledTimes(before);
      expect(button(root, "预览需求")).toBeTruthy();
      await submit(root);
      const input = call.mock.calls.at(-1)?.[1];
      if (label === "急事先做后补录") {
        expect(root.textContent).toContain(
          "补录的研发实际开始日期为 2026-11-24",
        );
      } else {
        expect(root.textContent).not.toContain("补录的研发实际开始日期");
      }
      expect(call).toHaveBeenCalledTimes(before + 1);
      expect(allTools.create_story.input.safeParse(input).success).toBe(true);
      expect(input).toEqual({
        product: "4",
        module: "权限管理",
        title: "按部门筛选",
        feedbackBy: "运营",
        intake: { channel: "meeting", rawText: "按部门筛选" },
        spec: {
          background: "",
          scope: "增加部门筛选",
          designRef: { doc: "设计", section: "第二章" },
        },
        verify: "筛选正确",
        ...expected,
      });
    }
    await acknowledge(root);
    await vi.advanceTimersByTimeAsync(3000);
    call.mockResolvedValueOnce(confirmed);
    await button(root, "确认执行").emit("click");
    expect(call).toHaveBeenLastCalledWith(
      "confirm_operation",
      expect.objectContaining({ previewAck: true }),
    );
    expect(root.textContent).toContain("已确认");
  });

  it("FB-005 预览返回字段问题时定位到对应步骤，修改后重试保留其他输入", async () => {
    const call = vi
      .fn<Call>()
      .mockRejectedValueOnce(
        Object.assign(new Error("请核对范围"), {
          details: { fields: ["spec.scope"] },
        }),
      )
      .mockResolvedValueOnce(prepared());
    const root = view(
      "create_story",
      call,
      "DM",
      "dm",
      {},
      { intakePage: true },
    );
    await fill(root, intakeFields);
    await submit(root);
    await submit(root);
    await fill(root, { feedbackBy: "运营" });
    await submit(root);
    expect(root.textContent).toContain("请核对范围");
    expect(control(root, "spec.scope").parent?.hidden).toBe(false);
    expect(control(root, "spec.scope").attributes.get("aria-invalid")).toBe(
      "true",
    );
    await fill(root, { "spec.scope": "仅按一级部门筛选" });
    await submit(root);
    await submit(root);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith(
      "create_story",
      expect.objectContaining({
        feedbackBy: "运营",
        spec: expect.objectContaining({ scope: "仅按一级部门筛选" }),
      }),
    );
  });

  it("FB-005 RD 默认补录，目录漏选时定位选择器，隐藏双建和未授权导入", async () => {
    const root = view(
      "create_story",
      vi.fn<Call>(),
      "RD",
      "rd",
      {},
      {
        intakePage: true,
        intakeCatalog: {
          products: [
            { id: 4, name: "平台", modules: [{ id: 7, path: "权限" }] },
          ],
        },
      },
    );
    expect(root.textContent).not.toMatch(/双建|批量导入/);
    expect(control(root, "backfilled.actualStartedAt").parent?.hidden).toBe(
      false,
    );
    await submit(root);
    expect(control(root, "catalog").attributes.get("aria-invalid")).toBe(
      "true",
    );
    await fill(root, {
      catalog: "4:7",
      title: "筛选",
      "backfilled.actualStartedAt": "2026-11-24",
    });
    await submit(root);
    expect(control(root, "catalog").parent?.hidden).toBe(true);
    expect(control(root, "spec.scope").parent?.hidden).toBe(false);
  });

  it("用四种提需模式提交真实契约，切换时忽略其他模式的字段", async () => {
    const call = vi.fn<Call>().mockResolvedValue(prepared());
    const root = view("create_story", call, "DS");
    await fill(root, intakeFields);

    await button(root, "设计态+运行态双建").emit("click");
    await fill(root, { "pair.product": "42", "pair.module": "82" });
    await submit(root);
    expect(call).toHaveBeenLastCalledWith(
      "create_story",
      expect.objectContaining({ pair: { product: "42", module: "82" } }),
    );

    await button(root, "跨模块找后端").emit("click");
    await fill(root, { derivesFrom: "81" });
    await submit(root);
    const dependency = call.mock.calls.at(-1)?.[1];
    expect(dependency).toMatchObject({ crossModule: true, derivesFrom: 81 });
    expect(dependency).not.toHaveProperty("pair");

    await button(root, "急事先做后补录").emit("click");
    expect(control(root, "backfilled.actualStartedAt").value).toBe("");
    await submit(root);
    expect(call).toHaveBeenCalledTimes(2);
    await fill(root, { "backfilled.actualStartedAt": "2026-11-24" });
    await submit(root);
    const backfill = call.mock.calls.at(-1)?.[1];
    expect(backfill).toMatchObject({
      backfilled: { actualStartedAt: "2026-11-24" },
    });
    expect(backfill).not.toHaveProperty("crossModule");
    expect(backfill).not.toHaveProperty("derivesFrom");

    await button(root, "常规提需").emit("click");
    await submit(root);
    const standard = call.mock.calls.at(-1)?.[1];
    expect(standard).not.toHaveProperty("backfilled");
    expect(standard).not.toHaveProperty("intakeMode");
    for (const [, input] of call.mock.calls)
      expect(allTools.create_story.input.safeParse(input).success).toBe(true);
  });

  it("主管接收研发需求前先看负责人、日期来源和通知范围，保留完整拆解参数", async () => {
    const plan = prepared("decompose_stories", "W2");
    const call = vi.fn<Call>().mockResolvedValue({
      ...plan,
      preview: {
        ...plan.preview,
        affects: ["rd 程明"],
        steps: [
          {
            seq: 1,
            action: "task.create",
            target: "产品 #29",
            fields: {
              story: { value: 202, origin: "user" },
              execution: { value: 7, origin: "user" },
              name: { value: "【研发】保留筛选", origin: "derived" },
              assignedTo: { value: "rd", origin: "default" },
              estStarted: { value: "2026-12-14", origin: "default" },
              deadline: { value: "2026-12-21", origin: "user" },
              notify: { value: false, origin: "user" },
              pri: { value: 3, origin: "default" },
            },
          },
        ],
      },
    });
    const root = view(
      "decompose_stories",
      call,
      "RM",
      "rm",
      { storyIds: [202], template: "feature", notify: false },
      { modal: true },
    );
    await submit(root);
    const review = root.find((node) => node.className === "neon-review");
    for (const text of [
      "需求 #202",
      "执行 #7",
      "【研发】保留筛选",
      "rd 程明（默认值）",
      "工时未估算",
      "2026-12-14（默认值）",
      "2026-12-21（用户填写）",
      "企微群提醒 · 否",
    ])
      expect(review.textContent).toContain(text);
    expect(
      root.find((node) => node.className === "neon-write-details").textContent,
    ).toContain("优先级");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("快捷入口按工具契约预填并生成真实预览，仍需明确确认", async () => {
    const call = vi
      .fn<Call>()
      .mockResolvedValue(prepared("decompose_stories", "W2"));
    const root = view(
      "decompose_stories",
      call,
      "RM",
      "user_demo",
      { storyIds: [72, 73], template: "design", notify: false },
      { preview: true },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenCalledExactlyOnceWith("decompose_stories", {
      storyIds: [72, 73],
      template: "design",
      notify: false,
    });
    await vi.advanceTimersByTimeAsync(3000);
    await button(root, "确认执行").emit("click");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("配置过的产品与模块默认用选择器，手填与原型入口带入都提交真实字段", async () => {
    const call = vi.fn<Call>().mockResolvedValue(prepared());
    const root = view("create_story", call, "DM", "user_demo", undefined, {
      intakeCatalog: {
        products: [
          { id: 4, name: "业务平台", modules: [{ id: 81, path: "权限管理" }] },
        ],
      },
    });
    expect(control(root, "catalog").value).toBe("");
    expect(control(root, "product").parent?.hidden).toBe(true);
    await fill(root, { catalog: "manual" });
    expect(control(root, "product").parent?.hidden).toBe(false);
    await fill(root, {
      ...intakeFields,
      product: "其他产品",
      module: "其他模块",
    });
    await submit(root);
    expect(call).toHaveBeenLastCalledWith(
      "create_story",
      expect.objectContaining({ product: "其他产品", module: "其他模块" }),
    );
    await fill(root, { catalog: "4:81" });
    expect(control(root, "product").parent?.hidden).toBe(true);
    await submit(root);
    expect(call).toHaveBeenLastCalledWith(
      "create_story",
      expect.objectContaining({ product: "4", module: "81" }),
    );
  });

  it("将中文表单转换成原工具输入，保留八类操作的服务契约", async () => {
    const cases = [
      [
        "create_story",
        "FB",
        intakeFields,
        { product: "4", title: "按部门筛选" },
      ],
      [
        "create_story",
        "RD",
        { ...intakeFields, "backfilled.actualStartedAt": "2026-11-24" },
        { backfilled: { actualStartedAt: "2026-11-24" } },
      ],
      [
        "assign_story",
        "DM",
        { storyIds: "72、73, 72", to: "dev" },
        { storyIds: [72, 73], to: "dev" },
      ],
      [
        "handoff_story",
        "DS",
        { storyId: "72", mode: "from_design", "feature.scope": "筛选模块" },
        { storyId: 72, mode: "from_design", feature: { scope: "筛选模块" } },
      ],
      [
        "decompose_stories",
        "DM",
        { storyIds: "72" },
        { storyIds: [72], template: "design" },
      ],
      [
        "decompose_stories",
        "RM",
        {
          template: "subtasks",
          taskId: "21",
          "subtasks.0.name": "修正筛选",
          "subtasks.0.assignTo": "dev",
        },
        {
          template: "subtasks",
          taskId: 21,
          subtasks: [{ name: "修正筛选", assignTo: "dev" }],
        },
      ],
      [
        "reschedule_story",
        "RM",
        { storyIds: "72 73", toMonth: "下月", reason: "等设计评审" },
        { storyIds: [72, 73], toMonth: "下月", reason: "等设计评审" },
      ],
      [
        "close_stories",
        "RM",
        { storyIds: "72", closedReason: "cancel" },
        { mode: "story", storyIds: [72], closedReason: "cancel" },
      ],
      [
        "set_story_meta",
        "PM",
        { storyId: "72", "waiver.reason": "例外发布已评审" },
        { storyId: 72, waiver: { rule: "R13", reason: "例外发布已评审" } },
      ],
    ] as const;

    for (const [tool, role, values, expected] of cases) {
      const call = vi.fn<Call>().mockResolvedValue(prepared(tool));
      const root = view(tool, call, role);
      await fill(root, values);
      await submit(root);
      expect(call).toHaveBeenCalledExactlyOnceWith(
        tool,
        expect.objectContaining(expected),
      );
      const input = call.mock.calls[0]?.[1];
      expect(allTools[tool].input.safeParse(input).success).toBe(true);
      if (tool === "set_story_meta") expect(input).toEqual(expected);
      if (tool === "decompose_stories" && role === "DM") {
        expect(
          control(root, "template").children.map((option) => option.value),
        ).toEqual(["design"]);
      }
    }
  });

  it("显示预览与字段来源，W2 等待并勾选后只确认一次", async () => {
    let finish: (value: unknown) => void = () => {};
    const result = new Promise((resolve) => {
      finish = resolve;
    });
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(prepared("assign_story", "W2"))
      .mockReturnValueOnce(result);
    const root = view("assign_story", call, "DM");
    await fill(root, { storyIds: "72", to: "dev" });
    await submit(root);

    for (const label of [
      "等待挂接计划",
      "设计主管",
      "product#4",
      "用户填写",
      "默认值",
      "规则推导",
      "<img src=x>",
    ]) {
      expect(root.textContent).toContain(label);
    }
    expect(root.findAll((element) => element.tagName === "img")).toHaveLength(
      0,
    );
    const confirm = button(root, "确认执行");
    await acknowledge(root);
    await confirm.emit("click");
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    const first = confirm.emit("click");
    await confirm.emit("click");
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith("confirm_operation", {
      opId: "op-72",
      previewAck: true,
    });
    finish(confirmed);
    await first;
    expect(root.textContent).toContain("已确认");
    expect(root.textContent).toContain("#72");
  });

  it("确认连接中断时锁住新预览，以同一个操作编号查询和恢复", async () => {
    const partial = {
      ...confirmed,
      ok: false,
      status: "partial",
      steps: [
        ...confirmed.steps,
        { seq: 2, action: "story.assign", state: "pending" },
      ],
      nextActions: ["confirm_operation(op-72, resume=true)"],
    };
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(prepared())
      .mockRejectedValueOnce(new Error("连接中断"))
      .mockResolvedValueOnce({ ok: true, data: partial })
      .mockResolvedValueOnce(confirmed);
    const root = view("create_story", call, "FB");
    await fill(root, intakeFields);
    await submit(root);
    await acknowledge(root);
    await button(root, "确认执行").emit("click");
    await submit(root);
    expect(call).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain("op-72");

    await button(root, "查询回执").emit("click");
    expect(call).toHaveBeenLastCalledWith("get_operation", { opId: "op-72" });
    expect(root.textContent).toContain("部分完成");
    await acknowledge(root);
    await button(root, "恢复此操作").emit("click");
    expect(call).toHaveBeenLastCalledWith("confirm_operation", {
      opId: "op-72",
      previewAck: true,
      resume: true,
    });
    expect(root.textContent).toContain("已确认");
  });

  it("预览过期、表单变更和切换职责都使旧确认失效", async () => {
    const expiring = { ...prepared(), expiresAt: "2026-11-25T08:00:01Z" };
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce(expiring)
      .mockResolvedValue(prepared());
    const root = view("create_story", call, "FB");
    await fill(root, intakeFields);
    await submit(root);
    await acknowledge(root);
    const expiredButton = button(root, "确认执行");
    await vi.advanceTimersByTimeAsync(1001);
    await expiredButton.emit("click");
    expect(root.textContent).toContain("预览已过期");
    expect(call).toHaveBeenCalledTimes(1);

    await submit(root);
    await acknowledge(root);
    const changedButton = button(root, "确认执行");
    await fill(root, { title: "修改后的标题" });
    await changedButton.emit("click");
    expect(call).toHaveBeenCalledTimes(2);

    await submit(root);
    await acknowledge(root);
    const oldRoleButton = button(root, "确认执行");
    root.replaceChildren();
    await oldRoleButton.emit("click");
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("确认前保存操作编号，重进同账号同职责的操作时以原编号继续", async () => {
    let finish: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const firstCall = vi
      .fn<Call>()
      .mockResolvedValueOnce(prepared())
      .mockReturnValueOnce(pending);
    const root = view("create_story", firstCall, "FB");
    await fill(root, intakeFields);
    await submit(root);
    await acknowledge(root);
    const previous = button(root, "确认执行").emit("click");
    expect([...storage.values()].map((value) => JSON.parse(value))).toEqual([
      { account: "user_demo", role: "FB", tool: "create_story", opId: "op-72" },
    ]);
    root.replaceChildren();

    const unrelated = vi.fn<Call>();
    view("create_story", unrelated, "FB", "someone_else");
    view("create_story", unrelated, "DM");
    view("assign_story", unrelated, "FB");
    expect(unrelated).not.toHaveBeenCalled();

    const pendingStep = { seq: 1, action: "story.create", state: "pending" };
    const call = vi
      .fn<Call>()
      .mockResolvedValueOnce({
        ok: true,
        data: {
          ...confirmed,
          ok: false,
          status: "not_executed",
          steps: [pendingStep],
          created: [],
        },
      })
      .mockResolvedValueOnce(confirmed);
    const returned = view("create_story", call, "FB");
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenCalledExactlyOnceWith("get_operation", {
      opId: "op-72",
    });
    expect(returned.textContent).toContain("未执行");
    expect(returned.textContent).not.toContain("开始新操作");
    await submit(returned);
    expect(call).toHaveBeenCalledTimes(1);
    finish(confirmed);
    await previous;

    await acknowledge(returned);
    await button(returned, "恢复此操作").emit("click");
    expect(call).toHaveBeenLastCalledWith("confirm_operation", {
      opId: "op-72",
      previewAck: true,
      resume: true,
    });
    expect(returned.textContent).toContain("已确认");
    await button(returned, "开始新操作").emit("click");
    expect(storage.size).toBe(0);
  });

  it("操作编号跨登录拒绝时保留信息与人工核对入口", async () => {
    storage.set(
      `bzt.portal.operation.${JSON.stringify(["user_demo", "FB", "create_story"])}`,
      JSON.stringify({
        account: "user_demo",
        role: "FB",
        tool: "create_story",
        opId: "original-op",
      }),
    );
    const call = vi
      .fn<Call>()
      .mockRejectedValueOnce(
        Object.assign(new Error("没有查询权限"), { code: "PERMISSION_DENIED" }),
      );
    const root = view("create_story", call, "FB");
    await vi.advanceTimersByTimeAsync(0);
    expect(root.textContent).toContain("当前会话无法查询");
    expect(root.textContent).toContain("original-op");
    await button(root, "核对后开始新操作").emit("click");
    expect(storage.size).toBe(1);
    await acknowledge(root);
    await button(root, "核对后开始新操作").emit("click");
    expect(storage.size).toBe(0);
    expect(call).toHaveBeenCalledExactlyOnceWith("get_operation", {
      opId: "original-op",
    });
  });

  it("显示缺项、变更字段、候选与安全链接，业务值只渲染为文本", async () => {
    const call = vi.fn<Call>().mockRejectedValueOnce(
      Object.assign(new Error("请核对信息"), {
        details: {
          missing: ["spec.scope"],
          fields: ["product"],
          candidates: [{ id: 72, name: "<img src=x>", account: "candidate" }],
          links: [
            { label: "禅道候选", url: "https://zentao.example/story/72" },
            { label: "无效地址", url: "javascript:void(0)" },
          ],
        },
      }),
    );
    const root = view("create_story", call, "FB");
    await fill(root, intakeFields);
    await submit(root);
    for (const label of [
      "请核对信息",
      "本次实现范围",
      "产品名称或编号",
      "候选",
      "<img src=x>",
      "candidate",
    ]) {
      expect(root.textContent).toContain(label);
    }
    expect(root.findAll((element) => element.tagName === "img")).toHaveLength(
      0,
    );
    expect(
      root
        .findAll((element) => element.tagName === "a")
        .map((element) => element.attributes.get("href")),
    ).toEqual(["https://zentao.example/story/72"]);
  });
});
