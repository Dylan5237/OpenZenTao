import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
// @ts-expect-error Native browser module.
import * as guide from "../../web/review-page.js";
// @ts-expect-error Native browser module.
import * as shared from "../../web/notification-admin-shared.js";
// @ts-expect-error Native browser module.
import * as shellNavigation from "../../web/meridian-shell.js";
// @ts-expect-error Native browser module.
import { sectionsFor } from "../../web/app.js";

const { createMeridianShell, dailyNavigation, notificationNavigation } =
  shellNavigation;

it("真实工作台在集中模式开放个人待办，本地模式保留原工作台", () => {
  const role = { id: "RD", actions: ["get_my_work"] };
  expect(sectionsFor(role, true, true)).toContainEqual(
    expect.objectContaining({ id: "home", enabled: true }),
  );
  expect(sectionsFor(role, false, false)).toContainEqual(
    expect.objectContaining({ id: "workbench", enabled: true }),
  );
  expect(sectionsFor(role, false, false)).not.toContainEqual(
    expect.objectContaining({ id: "home" }),
  );
});

it("按原型保留个人待办、五个业务入口与独立的评审入口，操作受当前职责与集中只读限制", () => {
  const nav = guide.sectionsFor({
    id: "FB",
    actions: ["get_my_work", "query_stories", "create_story"],
  });
  expect(nav.map((entry: { id: string }) => entry.id)).toEqual([
    "workbench",
    "intake",
  ]);
  expect(
    guide
      .sectionsFor(
        { id: "FB", actions: ["get_my_work", "query_stories", "create_story"] },
        false,
        true,
      )
      .map((entry: { id: string }) => entry.id),
  ).toEqual(["home", "workbench", "intake"]);
  expect(
    nav.find((entry: { id: string }) => entry.id === "intake").recommended,
  ).toBe(true);

  const readonlyNav = guide.sectionsFor(
    {
      id: "DM",
      actions: [
        "get_my_work",
        "query_stories",
        "create_story",
        "handoff_story",
      ],
    },
    true,
  );
  expect(
    readonlyNav.find((entry: { id: string }) => entry.id === "workbench"),
  ).toMatchObject({ readOnly: false, access: "edit" });
  for (const id of [
    "intake",
    "stories",
    "schedule",
    "release-risks",
    "review-board",
  ]) {
    expect(
      readonlyNav.find((entry: { id: string }) => entry.id === id),
    ).toMatchObject({ readOnly: true, access: "readonly" });
  }
});

it("FB-007 真实入口只在账号菜单展示职责，保留侧栏与原型样式", async () => {
  const html = await readFile("web/index.html", "utf8");
  expect(html).not.toContain('id="role-tabs"');
  expect(html).toContain('id="account-popover"');
  expect(html).toContain('class="bzt-sidebar"');
  expect(html).toContain('class="bzt-main"');
  expect(html).toContain("/meridian.css");
});

it("导出的结果区分待讨论和用户在本次会议记录的意见", () => {
  const minutes = guide.meetingMarkdown(
    new Map([["D-01", { status: "需调整", note: "保留月度目标" }]]),
  );
  expect(minutes).toContain("保留月度目标");
  expect(minutes).toMatch(/D-01[^\n]*需调整/u);
  expect(minutes).toMatch(/D-02[^\n]*待讨论/u);
  expect(minutes).toContain("D-16");
});

it("固定 1.0 产品化外壳、账号浮层、关于弹窗、命令检索、折叠及深浅主题", async () => {
  const html = await readFile("web/index.html", "utf8");
  expect(html).not.toContain("脉序 × better-zentao");
  expect(html).not.toContain("v3.1");
  expect(html).not.toContain("sidebar-role-card");
  for (const value of [
    "better-zentao",
    "brand-sub",
    "toolbar-data-group",
    "account-menu-wrap",
    "account-popover",
    "about-dialog",
    "login-mode-note",
    "sidebar-scroll",
    "theme-button",
    "command-button",
  ])
    expect(html).toContain(value);
});

it("载入伏羲 mwskyptfsv2y4a 第 11 版的两段原始样式", async () => {
  const css = (await readFile("web/meridian.css", "utf8")).replaceAll(
    "\r\n",
    "\n",
  );
  // 伏羲 v11 正式入口的两个 style 按原顺序拼接并用项目 Prettier 格式化。
  expect(createHash("sha256").update(css).digest("hex")).toBe(
    "35ce5dbf2e1bc48939d08563cdaada3ce6c38d15d24777dda65a28b30e450ae2",
  );
});

it("通知界面将技术状态与原因码映射为中文业务说明，且唯一姓名不附带原始账号", async () => {
  expect(shared.collectorStateLabel("ready")).toBe("连接正常");
  expect(shared.collectorStateLabel("suspended")).toBe("认证已暂停");
  expect(shared.collectorStateLabel("unknown_custom_state")).toBe("状态待核对");
  expect(shared.reasonCodeLabel("recipient_scenario_denied")).toBe(
    "接收人未获该场景通知授权",
  );
  expect(shared.reasonCodeLabel("manager_notify_not_live")).toBe(
    "当前为试运行模式，未执行真实外发",
  );
  expect(shared.reasonCodeLabel("unregistered_code")).toBe("待进一步核对");
  expect(shared.reasonCodeLabel(null)).toBe("—");

  const nameOf = shared.createMemberNameResolver([
    { account: "demo_rd", realname: "示例研发甲" },
    { account: "demo_hm1", realname: "示例同名" },
    { account: "demo_hm2", realname: "示例同名" },
  ]);
  expect(nameOf("demo_rd")).toBe("示例研发甲");
  expect(nameOf("demo_hm1")).toBe("示例同名（demo_hm1）");
  expect(nameOf("demo_hm2")).toBe("示例同名（demo_hm2）");
  expect(nameOf("unknown_user")).toBe("unknown_user");

  const forbiddenTokens = [
    "（outboxId）",
    "（requestId）",
    "（recipientKey）",
    "（wecomUserId）",
    "（reasonCode）",
    "（incomplete）",
    "（departmentUnavailable）",
    "诊断原因 ",
  ];
  for (const file of [
    "web/notification-admin-bugs.js",
    "web/notification-admin-records.js",
    "web/notification-admin-policy.js",
    "web/notification-admin-scopes.js",
    "web/notification-admin-overview.js",
    "web/notification-preview.js",
  ]) {
    const content = await readFile(file, "utf8");
    for (const token of forbiddenTokens) expect(content).not.toContain(token);
  }
});

class ShellNodeStub {
  readonly children: ShellNodeStub[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly ownerDocument = {
    createElement: (tag: string) => new ShellNodeStub(tag),
  };
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  private text = "";
  parent: ShellNodeStub | null = null;
  type = "";
  value = "";
  placeholder = "";
  title = "";
  disabled = false;
  hidden = false;
  open = false;
  onclick: ((event: unknown) => void) | null = null;

  readonly classList = {
    toggle: (cls: string, force?: boolean) => {
      const list = new Set(this.className.split(/\s+/u).filter(Boolean));
      const add = force ?? !list.has(cls);
      if (add) list.add(cls);
      else list.delete(cls);
      this.className = [...list].join(" ");
      return add;
    },
    remove: (cls: string) => {
      const list = new Set(this.className.split(/\s+/u).filter(Boolean));
      list.delete(cls);
      this.className = [...list].join(" ");
    },
    contains: (cls: string) =>
      this.className.split(/\s+/u).filter(Boolean).includes(cls),
  };

  constructor(readonly tag: string) {}

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", val);
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(val: string) {
    this.text = val;
    this.children.length = 0;
  }

  append(...nodes: (ShellNodeStub | string)[]) {
    for (const entry of nodes) {
      const node =
        typeof entry === "string" ? new ShellNodeStub("span") : entry;
      if (typeof entry === "string") node.textContent = entry;
      node.parent = this;
      this.children.push(node);
    }
  }

  prepend(...nodes: (ShellNodeStub | string)[]) {
    for (const entry of nodes.reverse()) {
      const node =
        typeof entry === "string" ? new ShellNodeStub("span") : entry;
      if (typeof entry === "string") node.textContent = entry;
      node.parent = this;
      this.children.unshift(node);
    }
  }

  replaceChildren(...nodes: (ShellNodeStub | string)[]) {
    for (const child of this.children) child.parent = null;
    this.text = "";
    this.children.length = 0;
    this.append(...nodes);
  }

  remove() {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  contains(other: ShellNodeStub | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    return this.children.some((child) => child.contains(other));
  }

  setAttribute(name: string, val: string) {
    this.attributes.set(name, String(val));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  addEventListener(event: string, listener: (event: unknown) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }

  input(value: string) {
    this.value = value;
    for (const listener of this.listeners.get("input") ?? []) listener({});
  }

  showModal() {
    this.open = true;
  }

  close() {
    this.open = false;
    for (const listener of this.listeners.get("close") ?? []) listener({});
  }

  focus() {}

  scrollIntoView() {}

  click() {
    const event = { preventDefault() {}, stopPropagation() {}, target: this };
    this.onclick?.(event);
    for (const listener of this.listeners.get("click") ?? []) {
      listener(event);
    }
  }

  descendants(match: (node: ShellNodeStub) => boolean): ShellNodeStub[] {
    return this.children.flatMap((child) => [
      ...(match(child) ? [child] : []),
      ...child.descendants(match),
    ]);
  }

  querySelectorAll(selector: string): ShellNodeStub[] {
    if (selector === "[data-view]") {
      return this.descendants((node) => Boolean(node.dataset.view));
    }
    if (selector === "button") {
      return this.descendants((node) => node.tag === "button");
    }
    return [];
  }

  querySelector(selector: string): ShellNodeStub | null {
    if (selector.startsWith(".")) {
      const cls = selector.slice(1);
      return (
        this.descendants((node) => node.classList.contains(cls))[0] ?? null
      );
    }
    return null;
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setupShell(feedbackOnly = false) {
  const ids = new Map<string, ShellNodeStub>();
  for (const id of [
    "portal-shell",
    "sidebar",
    "role-tabs",
    "role-nav",
    "side-modes",
    "notify-nav-section",
    "notify-nav",
    "account-avatar",
    "account-label",
    "account-role-tag",
    "role-group",
    "role-focus",
    "account-popover",
    "account-menu",
    "account-menu-wrap",
    "brand-sub",
    "nav-heading",
    "quick-intake",
    "fb-perm-note",
    "as-of",
    "command-button",
    "key-guide",
    "about-close",
    "role-settings-button",
    "about-button",
    "reset-view",
    "theme-button",
    "collapse-button",
    "about-dialog",
  ]) {
    const node = new ShellNodeStub(id === "role-nav" ? "nav" : "div");
    ids.set(id, node);
  }
  const popHead = new ShellNodeStub("div");
  popHead.className = "account-pop-head";
  ids.get("account-popover")!.append(popHead);

  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
  });
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("document", {
    documentElement: { dataset: {} },
    createElement: (tag: string) => new ShellNodeStub(tag),
    createElementNS: (_ns: string, tag: string) => new ShellNodeStub(tag),
    addEventListener: () => {},
    querySelector: () => null,
  });

  const rdRole = {
    id: "RD",
    label: "研发人员",
    actions: ["get_my_work", "query_stories"],
  };
  const fbRole = {
    id: "FB",
    label: "业务反馈者",
    actions: ["get_my_work", "query_stories", "get_story_progress"],
  };
  const identity = {
    account: "demo",
    notificationPreview: true,
    displayName: "示例成员",
    serverMode: true,
    readOnly: true,
    roles: feedbackOnly ? [fbRole] : [fbRole, rdRole],
  };
  const openRoleTool = vi.fn();
  const openSection = vi.fn();
  const openStory = vi.fn();
  const call = vi.fn<(tool: string, input: unknown) => Promise<unknown>>(
    async () => ({
      ok: true,
      data: { items: [] },
      completeness: "complete",
      truncated: false,
      gaps: [],
    }),
  );
  const active = feedbackOnly ? fbRole : rdRole;
  const shell = createMeridianShell({
    byId: (id: string) => ids.get(id),
    session: { identity, role: active },
    sectionsFor: (role: typeof rdRole) =>
      sectionsFor(role, identity.readOnly, identity.serverMode).map(
        (route: { id: string }) => ({ ...route, roleId: role.id }),
      ),
    openSection,
    openStory,
    openTool: vi.fn(),
    getCurrent: () => "home",
    showAccount: vi.fn(),
    selectRole: vi.fn(),
    toolsFor: () => [],
    allToolsFor: () => [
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
    ],
    openRoleTool,
    contextFor: () => ({ role: active, call }),
  });

  shell.drawSidebar(identity, active);
  return { shell, ids, openRoleTool, identity, openSection, openStory, call };
}

it("US-FB-02 业务反馈者按受理单编号先查本人反馈，不把受理单当成研发需求", () => {
  const { ids, openSection, openStory } = setupShell(true);
  ids.get("command-button")!.click();
  const dialog = ids
    .get("portal-shell")!
    .descendants((node) => node.classList.contains("cmd-palette"))[0]!;
  dialog
    .descendants((node) => node.classList.contains("cmd-input"))[0]!
    .input("#120");
  const results = dialog.descendants((node) =>
    node.classList.contains("cmd-item"),
  );
  expect(results[0]?.textContent).toContain("在我的反馈中查找 #120");
  results[0]?.click();
  expect(openSection).toHaveBeenCalledWith("workbench", { feedbackId: 120 });
  expect(openStory).not.toHaveBeenCalled();
});

it("CR-025 快速检索需求不传 pageOnly，保留摘要上限并明确截断", async () => {
  vi.useFakeTimers();
  const { ids, call } = setupShell();
  call.mockResolvedValueOnce({
    ok: true,
    data: { items: [{ id: 88, title: "匹配需求" }] },
    completeness: "complete",
    truncated: true,
    gaps: [],
  });
  ids.get("command-button")!.click();
  const dialog = ids
    .get("portal-shell")!
    .descendants((node) => node.classList.contains("cmd-palette"))[0]!;
  dialog
    .descendants((node) => node.classList.contains("cmd-input"))[0]!
    .input("需求");
  await vi.advanceTimersByTimeAsync(260);
  expect(call).toHaveBeenCalledWith("query_stories", {
    keyword: "需求",
    limit: 8,
  });
  expect(call.mock.calls[0]?.[1]).not.toHaveProperty("pageOnly");
  expect(dialog.textContent).toContain("仅显示前 8 条匹配");
});

it("有提需职责的只读账号仍可起草，移除职责后隐藏入口", () => {
  const { shell, ids, identity } = setupShell();
  const action = ids.get("quick-intake")!;
  const role = {
    id: "DS",
    label: "产品设计",
    actions: ["get_my_work", "create_story"],
  };
  expect(action.hidden).toBe(true);
  shell.drawSidebar({ ...identity, roles: [role] }, role);
  expect(action.hidden).toBe(false);
  expect(action.getAttribute("aria-label")).toBe("起草需求");
  expect(action.textContent).toContain("起草需求");
  role.actions = ["get_my_work"];
  shell.drawSidebar({ ...identity, roles: [role] }, role);
  expect(action.hidden).toBe(true);
});

it("普通员工在切换页面时仍能进入本人企微提醒，撤权后清除", () => {
  const { shell, ids, identity } = setupShell();
  shell.clear();
  expect(ids.get("notify-nav-section")!.hidden).toBe(false);
  expect(ids.get("notify-nav")!.textContent).toContain("我的企微提醒");
  expect(ids.get("notify-nav")!.textContent).not.toContain("通知管理");
  identity.notificationPreview = false;
  shell.clear();
  expect(ids.get("notify-nav-section")!.hidden).toBe(true);
});

it("改期等提示能自动消失、手动关闭，退出时立即清除，不能带到下一账号", () => {
  vi.useFakeTimers();
  const { shell, ids } = setupShell();
  const portal = ids.get("portal-shell")!;
  shell.toast("上一个账号的改期回执", "warning");
  expect(portal.textContent).toContain("改期回执");
  shell.clear();
  expect(portal.textContent).not.toContain("改期回执");
  expect(vi.getTimerCount()).toBe(0);
  shell.toast("同步完成");
  portal.querySelector(".toast-close-btn")!.click();
  expect(portal.textContent).not.toContain("同步完成");
  expect(vi.getTimerCount()).toBe(0);
  shell.toast("下一条");
  vi.advanceTimersByTime(2000);
  shell.toast("最新提示");
  vi.advanceTimersByTime(1500);
  expect(portal.textContent).not.toContain("下一条");
  expect(portal.textContent).toContain("最新提示");
  vi.advanceTimersByTime(2000);
  expect(portal.textContent).not.toContain("最新提示");
});

it("M2 集中模式多职责导航去重并保留独立动作授权与干净外壳文案", async () => {
  const html = await readFile("web/index.html", "utf8");
  expect(html).toContain("<span>企微通知</span>");
  expect(html).not.toContain(">仅管理员<");
  expect(html).toContain("按本人禅道与职责授权显示");
  const { ids, openRoleTool } = setupShell();

  // 顶栏去重复组标签与重复账号角色徽标
  const tabs = ids.get("role-tabs")!;
  expect(
    tabs.descendants((node) => node.classList.contains("role-group-tag")),
  ).toHaveLength(0);
  expect(ids.get("account-role-tag")!.hidden).toBe(true);
  expect(ids.get("account-popover")!.textContent).toContain(
    "已授权 2 项职责：业务反馈者、研发人员",
  );

  // 侧栏全局只读不逐项贴“只读”标签，且个人待办与职责工作区分组清晰
  const roleNav = ids.get("role-nav")!;
  expect(roleNav.textContent).toContain("今日工作");
  expect(roleNav.textContent).not.toContain("职责工作区");
  expect(roleNav.textContent).not.toContain("只读");

  // ⌘K 命令面板列出共享能力的独立职责授权入口
  ids.get("command-button")!.click();
  const cmdDialog = ids
    .get("portal-shell")!
    .descendants((node) => node.classList.contains("cmd-palette"))[0];
  expect(cmdDialog).toBeDefined();
  expect(cmdDialog!.textContent).not.toMatch(/切换角色|工作台模式|融合视图/u);
  const fbQueryItem = cmdDialog!
    .descendants((node) => node.classList.contains("cmd-item"))
    .find((btn) => btn.textContent.includes("业务反馈者"));
  fbQueryItem?.click();
  expect(openRoleTool).toHaveBeenCalledWith("FB", "query_stories");
});

it("Neon 日常按工作目的合并，同一入口仍携带一份完整路由授权", () => {
  const input = [
    { id: "home", roleId: "DS" },
    { id: "workbench:PM", view: "workbench", roleId: "PM" },
    { id: "workbench:DS", view: "workbench", roleId: "DS" },
    { id: "workbench:DM", view: "workbench", roleId: "DM" },
    { id: "stories", roleId: "DS" },
    { id: "intake", roleId: "DM" },
    { id: "agenda", roleId: "DS" },
    { id: "schedule", roleId: "DM" },
    { id: "release-risks", roleId: "DM" },
  ].map((route) => ({ ...route, enabled: true }));
  const items = dailyNavigation(input);
  expect(items.map((item: { label: string }) => item.label)).toEqual([
    "今日工作",
    "需求协作",
    "日程排期",
    "团队进展",
  ]);
  expect(items.map((item: { id: string }) => item.id)).toEqual([
    "home",
    "stories",
    "agenda",
    "workbench:DS",
  ]);
  expect(dailyNavigation([{ id: "stories", enabled: false }])).toEqual([]);
  expect(
    dailyNavigation([{ id: "workbench", roleId: "FB", enabled: true }])[0]
      .label,
  ).toBe("我的反馈");
});

it("Neon 个人提醒、人员授权与通知管理按独立授权收口", () => {
  const ids = (identity: object) =>
    notificationNavigation(identity).map((r: { id: string }) => r.id);
  expect(ids({})).toEqual([]);
  expect(ids({ notificationPreview: true })).toEqual(["notifications-preview"]);
  expect(ids({ peopleAdmin: true })).toEqual(["notify-people"]);
  expect(ids({ notificationAdmin: true, notificationPreview: true })).toEqual([
    "notifications-preview",
    "notify-policy",
  ]);
});
