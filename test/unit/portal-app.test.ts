import { describe, expect, it, vi } from "vitest";
// @ts-expect-error The packaged portal is a native browser module.
import * as app from "../../web/app.js";

const {
  aboutModeText,
  accountSections,
  aggregatedNavigation,
  accountNavigation,
  buildReadInput,
  clearDeadlineLocation,
  clearNotificationPreviewLocation,
  createPortalSession,
  initialAction,
  initializePortalSession,
  loginModeNoteText,
  navigationFor,
  readNavCounts,
  resolveDeadlineLocationAction,
  takeLaunchFragment,
  watchLaunchFragment,
} = app;

const fb = {
  id: "FB",
  label: "业务反馈者",
  actions: ["get_my_work", "query_stories", "create_story"],
};
const qa = {
  id: "QA",
  label: "测试人员",
  actions: ["get_my_work", "scan_workflow_risks"],
};
const json = (data: unknown, status = 200) => Response.json(data, { status });
const unauthorized = () => json({ ok: false, code: "AUTH_FAILED" }, 401);

describe("CR-002 WEB-01 至 WEB-04 门户界面", () => {
  it("FB-006/007 按事项自动选用一项完整授权，不让用户以切换职责寻找功能", () => {
    const common = [
      "get_my_work",
      "query_stories",
      "get_story_progress",
      "get_plan_progress",
      "get_monthly_dev_queue",
    ];
    const ds = {
      id: "DS",
      actions: [
        ...common,
        "create_story",
        "handoff_story",
        "decompose_stories",
      ],
    };
    const rm = {
      id: "RM",
      actions: [
        ...common,
        "decompose_stories",
        "get_member_schedule",
        "close_stories",
      ],
    };
    const pm = {
      id: "PM",
      actions: [...common, "get_member_schedule", "set_story_meta"],
    };
    const restricted = {
      id: "DM",
      products: [31],
      actions: ["query_stories", "assign_story"],
    };
    const sections = accountSections({
      roles: [restricted, fb, pm, rm, ds],
      serverMode: true,
    });
    const match = (id: string) =>
      sections
        .filter((item: { id: string }) => item.id === id)
        .map((item: { roleId: string }) => item.roleId);
    expect(match("home")).toEqual(["DS"]);
    expect(match("agenda")).toEqual(["DS"]);
    expect(
      accountSections({ roles: [fb], serverMode: true }),
    ).not.toContainEqual(expect.objectContaining({ id: "agenda" }));
    expect(match("intake")).toEqual(["DS"]);
    expect(match("stories")).toEqual(["DS"]);
    expect(match("schedule")).toEqual(["RM"]);
    expect(match("release-risks")).toEqual(["PM"]);
    expect(
      new Set(
        sections
          .filter((s: { id: string }) => s.id.startsWith("workbench"))
          .map((s: { roleId: string }) => s.roleId),
      ),
    ).toEqual(new Set(["FB", "PM", "RM", "DS"]));
    expect(
      accountSections({ roles: [rm], serverMode: true }),
    ).not.toContainEqual(expect.objectContaining({ id: "intake" }));
    expect(
      accountSections({ roles: [restricted], serverMode: true }).map(
        (s: { id: string }) => s.id,
      ),
    ).toEqual(["home"]);
    expect(accountSections({ roles: [], serverMode: true })).toEqual([]);
  });

  it("FB-002 改期按本人授权读取所选任务上下文，产品受限或无详情授权不提供读取方法", async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          account: "me",
          roles: [
            { id: "PM", products: [30], actions: ["query_stories"] },
            { id: "DS", actions: ["get_story_progress"] },
          ],
          taskDeadlineAdjust: true,
          serverMode: true,
        }),
      )
      .mockResolvedValueOnce(json({ scope: "仅显示可见内容" }))
      .mockResolvedValueOnce(
        json({
          account: "me",
          roles: [qa],
          taskDeadlineAdjust: true,
          serverMode: true,
        }),
      );
    const portal = createPortalSession(send);
    await portal.restore();
    const ctx = portal.deadlineScope(new AbortController().signal);
    await ctx.context(1182);
    expect(send.mock.calls[1]?.[0]).toBe(
      "/api/tasks/deadline-context?taskId=1182&role=DS",
    );
    await portal.restore();
    expect(
      portal.deadlineScope(new AbortController().signal).context,
    ).toBeUndefined();
    await expect(ctx.context(1182)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("FB-007 共用入口按业务去重，保留不同提需流程和限定产品，不需要切换角色", () => {
    const roles = [
      { id: "FB", actions: ["create_story", "get_my_work"] },
      { id: "RD", actions: ["create_story", "get_my_work"] },
      { id: "DS", actions: ["create_story", "get_my_work", "query_stories"] },
      { id: "DM", actions: ["create_story", "get_my_work", "query_stories"] },
      { id: "RM", actions: ["query_stories"], products: [29] },
    ];
    const nav = accountNavigation(roles);
    const ids = (tool: string) =>
      nav
        .filter((entry: { tool: string }) => entry.tool === tool)
        .map((entry: { roleId: string }) => entry.roleId);
    // 个人明细保留各业务分组，重复的同范围查询只提供一次。
    expect(ids("get_my_work").sort()).toEqual(["DM", "DS", "FB", "RD"]);
    expect(ids("create_story").sort()).toEqual(["DM", "FB", "RD"]);
    expect(ids("query_stories").sort()).toEqual(["DM", "RM"]);
    expect(
      nav.map((item: { scopeLabel: string }) => item.scopeLabel),
    ).toContain("产品 #29");
    expect(
      accountNavigation(roles, true).some(
        (item: { kind: string }) => item.kind === "write",
      ),
    ).toBe(false);
  });

  it("FB-006 受限查询只能提交当前授权允许的范围", () => {
    const [team, schedule, release] = accountNavigation([
      {
        id: "RD",
        actions: ["get_team_work", "get_member_schedule", "get_plan_progress"],
      },
    ]);
    expect([team.label, schedule.label, release.label]).toEqual([
      "我的未完成任务",
      "我的排期",
      "发布门禁",
    ]);
    expect(
      buildReadInput("get_plan_progress", "DS", {
        view: "plan",
        plan: "9",
        version: "V1.1",
      }),
    ).toEqual({ view: "release", version: "V1.1" });
    expect(
      buildReadInput("get_plan_progress", "PJ", {
        view: "release",
        version: "  ",
      }),
    ).toBeNull();
    expect(
      buildReadInput("get_plan_progress", "DS", { view: "release" }),
    ).toBeNull();
    expect(
      buildReadInput("get_team_work", "RD", {
        team: "全组",
        members: "a,b",
        view: "overdue",
      }),
    ).toEqual({ view: "all_open" });
    expect(
      buildReadInput("get_member_schedule", "QA", {
        members: "abc",
        estimateHours: "20",
      }),
    ).not.toHaveProperty("newTask");
    expect(
      buildReadInput("scan_workflow_risks", "DM", { mine: "false" }),
    ).toHaveProperty("scope.mine", true);
  });

  it("FB-007 集中会话撤销其他职责后，页面及迟到结果一并失效", async () => {
    const identity = { account: "me", roles: [qa, fb], serverMode: true };
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(identity))
      .mockResolvedValueOnce(json({ ...identity, roles: [qa] }));
    const portal = createPortalSession(send);
    await portal.restore();
    const stale = portal.scope(undefined, portal.identity.roles[1]);
    expect(await portal.sync()).toBe("workspace");
    expect(stale.current()).toBe(false);
    await expect(stale.call("create_story", {})).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("首屏使用已授予的工具，并按职责选择工作分组或管理视图", () => {
    const groups = {
      FB: ["raised"],
      DM: ["action", "waiting_ready"],
      DS: ["maintained", "can_start"],
      RM: ["action", "waiting_ready"],
      RD: ["action", "new"],
      QA: ["can_start", "action"],
    };
    for (const [id, expected] of Object.entries(groups)) {
      expect(initialAction({ id, actions: ["get_my_work"] })).toBe(
        "get_my_work",
      );
      expect(buildReadInput("get_my_work", id)).toEqual({
        groups: expected,
        markSeen: false,
      });
    }
    for (const [id, view] of [
      ["PM", "plan"],
      ["PJ", "iteration"],
    ]) {
      expect(initialAction({ id, actions: ["get_plan_progress"] })).toBe(
        "get_plan_progress",
      );
      expect(buildReadInput("get_plan_progress", id)).toEqual({ view });
    }
    expect(initialAction({ id: "RM", actions: ["query_stories"] })).toBe(
      "query_stories",
    );
    expect(initialAction({ id: "RM", actions: [] })).toBeUndefined();
    expect(
      navigationFor({
        actions: [
          "get_my_work",
          "get_my_work",
          "confirm_operation",
          "toString",
        ],
      }).map((item: { tool: string }) => item.tool),
    ).toEqual(["get_my_work"]);
    expect(
      navigationFor(
        {
          actions: [
            "get_my_work",
            "query_stories",
            "create_story",
            "assign_story",
            "decompose_stories",
            "handoff_story",
            "reschedule_story",
            "close_stories",
            "set_story_meta",
          ],
        },
        true,
      ).map((item: { tool: string }) => item.tool),
    ).toEqual(["get_my_work", "query_stories"]);
  });

  it("多职责按全部有效授权去重导航，并默认使用非反馈职责", async () => {
    expect(
      aggregatedNavigation([fb, qa]).map(
        ({
          tool,
          roleId,
          shared,
        }: {
          tool: string;
          roleId: string;
          shared: boolean;
        }) => ({ tool, roleId, shared }),
      ),
    ).toEqual([
      { tool: "get_my_work", roleId: "FB", shared: true },
      { tool: "query_stories", roleId: "FB", shared: false },
      { tool: "create_story", roleId: "FB", shared: false },
      { tool: "get_my_work", roleId: "QA", shared: true },
      { tool: "scan_workflow_risks", roleId: "QA", shared: false },
    ]);
    expect(
      aggregatedNavigation([fb, qa], true).map(
        ({ tool, roleId }: { tool: string; roleId: string }) => ({
          tool,
          roleId,
        }),
      ),
    ).toEqual([
      { tool: "get_my_work", roleId: "FB" },
      { tool: "query_stories", roleId: "FB" },
      { tool: "get_my_work", roleId: "QA" },
      { tool: "scan_workflow_risks", roleId: "QA" },
    ]);
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ account: "demo", roles: [fb, qa], serverMode: true }),
      );
    const portal = createPortalSession(request);
    await portal.restore();
    expect(portal.role).toEqual(qa);
    expect(portal.identity?.roles).toEqual([fb, qa]);
  });

  it("按动作使用授权角色调用，不改变当前页面职责", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ account: "demo", roles: [fb, qa] }))
      .mockResolvedValueOnce(json({ ok: true, data: {} }));
    const portal = createPortalSession(request);
    await portal.restore();
    const page = portal.scope();
    const qaRole = portal.identity?.roles.find(
      ({ id }: { id: string }) => id === "QA",
    );
    const override = portal.scope(undefined, qaRole);
    await expect(
      override.call("scan_workflow_risks", {}),
    ).resolves.toMatchObject({ ok: true });
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
      role: "QA",
      tool: "scan_workflow_risks",
      input: {},
    });
    expect(page.current()).toBe(true);
    expect(portal.role).toEqual(fb);
    await expect(page.call("scan_workflow_risks", {})).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await expect(override.call("create_story", {})).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  });

  it("按现有查询契约转换筛选值，分开需求和来源编号", () => {
    expect(
      buildReadInput("get_story_progress", "RD", {
        lookup: "storyId",
        storyId: "19",
        intakeId: "hidden",
      }),
    ).toEqual({ storyId: 19, view: "dev" });
    expect(
      buildReadInput("get_story_progress", "FB", {
        lookup: "intakeId",
        intakeId: " IN-42 ",
      }),
    ).toEqual({ intakeId: "IN-42", format: "card" });
    expect(
      buildReadInput("get_story_progress", "QA", {
        lookup: "requirementId",
        requirementId: "21",
      }),
    ).toEqual({ requirementId: 21 });
    expect(
      buildReadInput("get_story_progress", "QA", { storyId: "0" }),
    ).toBeNull();
    expect(
      buildReadInput("query_stories", "FB", {
        keyword: "样例",
        role: "assigned",
        who: "other",
      }),
    ).toEqual({ keyword: "样例" });
    expect(
      buildReadInput("scan_workflow_risks", "QA", {
        product: "4",
        rules: "R02、R03",
        minSeverity: "high",
      }),
    ).toEqual({
      scope: { product: "4", mine: true },
      rules: ["R02", "R03"],
      minSeverity: "high",
    });
    expect(
      buildReadInput("get_member_schedule", "RM", {
        members: "a, b",
        estimateHours: "6.5",
        deadline: "2026-12-04",
      }),
    ).toEqual({
      members: ["a", "b"],
      format: "table",
      newTask: { estimateHours: 6.5, deadline: "2026-12-04" },
    });
  });

  it("使用服务端授予的职责和显示中的账号发请求，原样返回业务回执", async () => {
    const receipt = { ok: false, status: "partial", opId: "demo" };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ account: "demo", roles: [fb] }))
      .mockResolvedValueOnce(json(receipt));
    const portal = createPortalSession(request);
    await portal.login("demo", "test-password");
    expect(portal.selectRole("PM")).toBe(false);
    expect(portal.role.id).toBe("FB");
    const action = portal.scope();
    await expect(action.call("close_stories", {})).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await expect(
      action.call("confirm_operation", { opId: "demo", previewAck: true }),
    ).resolves.toEqual(receipt);
    expect(request).toHaveBeenCalledTimes(2);
    const call = request.mock.calls[1]?.[1];
    expect(call?.headers).toMatchObject({ "X-Bzt-Account": "demo" });
    expect(JSON.parse(String(call?.body))).toEqual({
      role: "FB",
      tool: "confirm_operation",
      input: { opId: "demo", previewAck: true },
    });
  });

  it("CR-020 断网提供中文恢复路径，写入无回执时不能提示重复提交", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ account: "demo", roles: [fb], taskDeadlineAdjust: true }),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(json({ ok: true }));
    const portal = createPortalSession(request);
    await portal.restore();
    const scope = portal.scope();
    await expect(scope.call("get_my_work", {})).rejects.toThrow(
      "请检查网络连接",
    );
    await expect(
      scope.call("confirm_operation", { opId: "demo" }),
    ).rejects.toThrow("先按原操作编号查询回执");
    await expect(
      portal.deadlineScope(new AbortController().signal).submit({ taskId: 31 }),
    ).rejects.toThrow("先核对原任务的截止日期");
    await expect(scope.call("get_my_work", {})).resolves.toEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("CR-023 只读草稿不跨账号、授权变化和退出", async () => {
    const identity = {
      account: "demo",
      serverMode: true,
      readOnly: true,
      roles: [qa],
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(identity))
      .mockResolvedValueOnce(json({ ...identity, displayName: "更新显示名" }))
      .mockResolvedValueOnce(json({ ...identity, roles: [fb] }))
      .mockResolvedValueOnce(json({ ...identity, account: "next" }))
      .mockResolvedValueOnce(json({ ok: true }));
    const portal = createPortalSession(request);
    await portal.restore();
    const saved = portal.localDraft;
    saved.problem = "待查重";
    await portal.sync();
    expect(portal.localDraft.problem).toBe("待查重");
    await portal.sync();
    expect(portal.localDraft.problem).toBeUndefined();
    expect(saved.problem).toBeUndefined();
    portal.localDraft.problem = "临时";
    await portal.sync();
    expect(portal.localDraft.problem).toBeUndefined();
    portal.localDraft.problem = "退出";
    await portal.logout();
    expect(portal.localDraft).toBeUndefined();
  });

  it("切换、导航和退出会拒绝旧页面请求，并保留退出账号校验", async () => {
    let respond: (response: Response) => void = () => {};
    const delayed = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ account: "demo", roles: [fb, qa] }))
      .mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(json({ ok: true }));
    const portal = createPortalSession(request);
    await portal.restore();
    const oldPage = portal.scope();
    const reading = oldPage.call("get_my_work", { markSeen: false });
    expect(portal.selectRole("QA")).toBe(true);
    respond(json({ ok: true, data: [] }));
    await expect(reading).rejects.toMatchObject({ name: "StalePortalRequest" });
    await expect(oldPage.call("confirm_operation", {})).rejects.toMatchObject({
      name: "StalePortalRequest",
    });
    const navigation = new AbortController();
    const current = portal.scope(navigation.signal);
    navigation.abort();
    await expect(current.call("get_my_work", {})).rejects.toMatchObject({
      name: "StalePortalRequest",
    });
    const quitting = portal.scope();
    await portal.logout();
    expect(portal.identity).toBeNull();
    await expect(quitting.call("get_my_work", {})).rejects.toMatchObject({
      name: "StalePortalRequest",
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2]).toEqual([
      "/api/logout",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Bzt-Account": "demo" }),
      }),
    ]);
  });

  it("回读空映射与换号时只保留最新账号，非 2xx 响应按错误处理", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ account: "one", roles: [fb] }))
      .mockResolvedValueOnce(
        json(
          { ok: false, code: "SESSION_CHANGED", message: "会话已切换" },
          409,
        ),
      )
      .mockResolvedValueOnce(json({ account: "two", roles: [] }));
    const portal = createPortalSession(request);
    await portal.restore();
    await expect(portal.scope().call("get_my_work", {})).rejects.toMatchObject({
      status: 409,
      code: "SESSION_CHANGED",
    });
    await portal.restore();
    expect(portal.identity).toEqual({ account: "two", roles: [] });
    expect(portal.role).toBeUndefined();
  });

  it("403 保留工具错误细节，只在角色确被撤销时更新工作台权限", async () => {
    const account = "演练账号";
    const selected = { account, roles: [fb, qa] };
    const details = { fields: ["product"] };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(selected))
      .mockResolvedValueOnce(
        json(
          {
            ok: false,
            code: "PERMISSION_DENIED",
            message: "当前工具受限",
            details,
          },
          403,
        ),
      )
      .mockResolvedValueOnce(json(selected))
      .mockResolvedValueOnce(json({ account, roles: [qa] }));
    const portal = createPortalSession(request);
    await portal.restore();
    portal.selectRole("FB");
    const scope = portal.scope();
    await expect(scope.call("get_my_work", {})).rejects.toMatchObject({
      status: 403,
      details,
    });
    expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({
      "X-Bzt-Account": encodeURIComponent(account),
    });
    await expect(scope.refreshIfRevoked()).resolves.toBe(false);
    expect(portal.role).toEqual(fb);
    expect(scope.current()).toBe(true);
    await expect(scope.refreshIfRevoked()).resolves.toBe(true);
    expect(portal.role).toEqual(qa);
    expect(scope.current()).toBe(false);
  });

  it("在其他标签页回读时保留同帐号同职责的表单，换号则作废旧操作", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ account: "one", roles: [fb, qa] }))
      .mockResolvedValueOnce(json({ account: "one", roles: [fb, qa] }))
      .mockResolvedValueOnce(json({ account: "one", roles: [fb] }))
      .mockResolvedValueOnce(json({ account: "two", roles: [fb] }))
      .mockResolvedValueOnce(json({ ok: false, code: "AUTH_FAILED" }, 401));
    const portal = createPortalSession(request);
    await portal.restore();
    portal.selectRole("FB");
    const form = portal.scope();
    await expect(portal.sync()).resolves.toBe("unchanged");
    await expect(portal.sync()).resolves.toBe("roles");
    expect(form.current()).toBe(true);
    await expect(portal.sync()).resolves.toBe("workspace");
    expect(form.current()).toBe(false);
    expect(portal.identity?.account).toBe("two");
    await expect(portal.sync()).resolves.toBe("workspace");
    expect(portal.identity).toBeNull();
  });
});

describe("本机门户首次登录与职责设置", () => {
  it("立即从地址栏移除启动凭证，保留普通页内锚点", () => {
    const history = { state: { entry: 1 }, replaceState: vi.fn() };
    expect(
      takeLaunchFragment(
        new URL("http://127.0.0.1:17329/?demo=1#launch=opaque%2Bvalue"),
        history,
      ),
    ).toBe("opaque+value");
    expect(history.replaceState).toHaveBeenCalledWith(
      history.state,
      "",
      "http://127.0.0.1:17329/?demo=1",
    );
    history.replaceState.mockClear();
    expect(
      takeLaunchFragment(new URL("http://127.0.0.1:17329/#work-area"), history),
    ).toBeUndefined();
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("在原标签页打开启动链接时，清除地址凭证后再执行启动", () => {
    const location = new URL("http://127.0.0.1:17329/");
    const browser = Object.assign(new EventTarget(), {
      location,
      history: {
        state: null,
        replaceState: vi.fn((_state: unknown, _title: string, url: string) => {
          location.href = url;
        }),
      },
    });
    const onLaunch = vi.fn(() => expect(location.hash).toBe(""));
    watchLaunchFragment(browser, onLaunch);
    location.hash = "work-area";
    browser.dispatchEvent(new Event("hashchange"));
    expect(location.hash).toBe("#work-area");
    expect(onLaunch).not.toHaveBeenCalled();
    location.hash = "launch=new-tabless-ticket";
    browser.dispatchEvent(new Event("hashchange"));
    expect(onLaunch).toHaveBeenCalledExactlyOnceWith("new-tabless-ticket");
  });

  it("刷新优先恢复现有会话，有旧启动链接时也不重复登录", async () => {
    const identity = { account: "demo", roles: [fb] };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json(identity));
    const portal = createPortalSession(request);
    await initializePortalSession(portal, "old-launch");
    expect(portal.identity).toEqual(identity);
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/session"]);
  });

  it("仅在启动凭证及已保存登录同时存在时快速登录", async () => {
    const startup = {
      needsBaseUrl: false,
      account: "demo",
      hasSavedLogin: true,
    };
    const plainRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json(startup));
    const plainPortal = createPortalSession(plainRequest);
    await expect(initializePortalSession(plainPortal)).resolves.toMatchObject({
      startup,
    });
    expect(plainPortal.identity).toBeNull();
    expect(plainRequest.mock.calls.map(([path]) => path)).toEqual([
      "/api/session",
      "/api/startup",
    ]);
    expect(plainRequest.mock.calls[1]?.[1]?.headers).not.toHaveProperty(
      "X-Bzt-Launch",
    );

    const identity = { account: "demo", roles: [fb] };
    const launchRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json(startup))
      .mockResolvedValueOnce(json(identity));
    const launchPortal = createPortalSession(launchRequest);
    await initializePortalSession(launchPortal, "launch-ticket");
    expect(launchPortal.identity).toEqual(identity);
    expect(launchRequest.mock.calls[1]).toEqual([
      "/api/startup",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Bzt-Launch": "launch-ticket" }),
      }),
    ]);
    expect(launchRequest.mock.calls[2]).toEqual([
      "/api/login",
      expect.objectContaining({
        body: JSON.stringify({ launch: "launch-ticket", saved: true }),
      }),
    ]);
  });

  it("快速登录失败后可以用同一凭证和手工填写的信息登录", async () => {
    const startup = {
      needsBaseUrl: false,
      account: "demo",
      hasSavedLogin: true,
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json(startup))
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json({ account: "other", roles: [] }));
    const portal = createPortalSession(request);
    await expect(
      initializePortalSession(portal, "still-available"),
    ).resolves.toMatchObject({ startup, savedFailed: true });
    expect(portal.identity).toBeNull();
    await portal.login("other", "synthetic-password", {
      launch: "still-available",
    });
    expect(JSON.parse(String(request.mock.calls[3]?.[1]?.body))).toEqual({
      account: "other",
      password: "synthetic-password",
      launch: "still-available",
    });
    expect(portal.identity?.account).toBe("other");
  });

  it("首次配置地址由手工表单提交，不使用未保存的登录", async () => {
    const startup = { needsBaseUrl: true, hasSavedLogin: false };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json(startup))
      .mockResolvedValueOnce(json({ account: "demo", roles: [] }));
    const portal = createPortalSession(request);
    await expect(
      initializePortalSession(portal, "launch-ticket"),
    ).resolves.toMatchObject({ startup });
    expect(portal.identity).toBeNull();
    await portal.login("demo", "synthetic-password", {
      baseUrl: "https://zentao.example.test/",
      launch: "launch-ticket",
    });
    expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toEqual({
      baseUrl: "https://zentao.example.test/",
      account: "demo",
      password: "synthetic-password",
      launch: "launch-ticket",
    });
  });

  it("启动链接失效时改读普通入口，无保存登录的后备请求", async () => {
    const startup = { needsBaseUrl: true, hasSavedLogin: false };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(json({ code: "PERMISSION_DENIED" }, 403))
      .mockResolvedValueOnce(json(startup));
    const portal = createPortalSession(request);
    await expect(initializePortalSession(portal, "expired")).resolves.toEqual({
      startup,
      launchRejected: true,
    });
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      "/api/session",
      "/api/startup",
      "/api/startup",
    ]);
    expect(request.mock.calls[2]?.[1]?.headers).not.toHaveProperty(
      "X-Bzt-Launch",
    );
    expect(portal.identity).toBeNull();
  });

  it("没有服务端职责设置权限时不会发出修改请求", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ account: "ordinary", roles: [] }));
    const portal = createPortalSession(request);
    await portal.restore();
    await expect(portal.saveRoles(["PM"], "stale")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("职责编辑提交当前账号和编辑版本，保持旧身份直到保存成功", async () => {
    const roleSetup = {
      choices: [
        { id: "FB", label: "业务反馈者" },
        { id: "QA", label: "测试人员" },
      ],
      selected: ["QA"],
      locked: ["QA"],
      revision: "before",
    };
    const original = { account: "演练", roles: [qa], roleSetup };
    const saved = {
      ...original,
      roles: [fb, qa],
      roleSetup: {
        ...roleSetup,
        selected: ["FB", "QA"],
        revision: "after",
      },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(original))
      .mockResolvedValueOnce(
        json({ code: "PLAN_STALE", message: "职责已变更" }, 409),
      )
      .mockResolvedValueOnce(json(saved));
    const portal = createPortalSession(request);
    await portal.restore();
    await expect(portal.saveRoles(["FB", "QA"], "older")).rejects.toMatchObject(
      {
        code: "PLAN_STALE",
      },
    );
    expect(portal.identity).toEqual(original);
    const oldWork = portal.scope();
    await portal.saveRoles(["FB", "QA"], roleSetup.revision);
    expect(request.mock.calls[2]).toEqual([
      "/api/roles",
      expect.objectContaining({
        body: JSON.stringify({ roles: ["FB", "QA"], revision: "before" }),
        headers: expect.objectContaining({
          "X-Bzt-Account": encodeURIComponent("演练"),
        }),
      }),
    ]);
    expect(portal.identity).toEqual(saved);
    expect(portal.role).toEqual(qa);
    expect(oldWork.current()).toBe(false);
  });

  it("SRV-ISO-04 同名账号切换实例时携带新 CSRF、作废旧作用域并丢弃晚到响应", async () => {
    const delayed = Promise.withResolvers<Response>();
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          instanceId: "instanceA",
          account: "alice",
          csrfToken: "csrf-a",
          roles: [fb, qa],
        }),
      )
      .mockImplementationOnce(() => delayed.promise)
      .mockResolvedValueOnce(
        json({
          instanceId: "instanceB",
          account: "alice",
          csrfToken: "csrf-b",
          roles: [fb],
        }),
      )
      .mockResolvedValueOnce(json({ ok: true, from: "instanceB" }));

    const portal = createPortalSession(request);
    await portal.login("alice", "pw", { instanceId: "instanceA" });
    portal.selectRole("QA");
    const scopeA = portal.scope();
    const staleCall = scopeA.call("get_my_work", {});
    expect(request.mock.calls[1]).toEqual([
      "/api/call",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Bzt-Csrf": "csrf-a" }),
      }),
    ]);

    await portal.login("alice", "pw", { instanceId: "instanceB" });
    expect(scopeA.current()).toBe(false);
    expect(portal.identity).toMatchObject({
      instanceId: "instanceB",
      account: "alice",
    });
    expect(portal.role).toEqual(fb);

    delayed.resolve(json({ ok: true, from: "instanceA" }));
    await expect(staleCall).rejects.toMatchObject({
      name: "StalePortalRequest",
    });

    const scopeB = portal.scope();
    await expect(scopeB.call("get_my_work", {})).resolves.toEqual({
      ok: true,
      from: "instanceB",
    });
    expect(request.mock.calls[3]).toEqual([
      "/api/call",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Bzt-Csrf": "csrf-b" }),
      }),
    ]);
  });

  it("M0.7 解析改期深链并在无权时给出提示，关闭后清理地址栏参数且保留其他参数", () => {
    expect(
      resolveDeadlineLocationAction(
        new URL("https://work.internal/?view=task-deadline&taskId=37"),
        undefined,
      ),
    ).toEqual({ kind: "none" });
    expect(
      resolveDeadlineLocationAction(
        new URL("https://work.internal/?view=task-deadline&taskId=37"),
        { account: "alice", taskDeadlineAdjust: false },
      ),
    ).toEqual({
      kind: "denied",
      message: "当前账号或环境未开通改期入口。",
    });
    expect(
      resolveDeadlineLocationAction(
        new URL("https://work.internal/?view=task-deadline&taskId=37"),
        { account: "alice", taskDeadlineAdjust: true },
      ),
    ).toEqual({ kind: "open", taskId: 37 });
    expect(
      resolveDeadlineLocationAction(
        new URL("https://work.internal/?foo=1#task-deadline"),
        { account: "alice", taskDeadlineAdjust: true },
      ),
    ).toEqual({ kind: "open", taskId: undefined });

    const history = { state: { s: 1 }, replaceState: vi.fn() };
    expect(
      clearDeadlineLocation(
        new URL(
          "https://work.internal/?view=task-deadline&taskId=37&keep=yes#other",
        ),
        history,
      ),
    ).toBe(true);
    expect(history.replaceState).toHaveBeenCalledWith(
      history.state,
      "",
      "https://work.internal/?keep=yes#other",
    );
    history.replaceState.mockClear();
    expect(
      clearDeadlineLocation(
        new URL("https://work.internal/?keep=yes#task-deadline"),
        history,
      ),
    ).toBe(true);
    expect(history.replaceState).toHaveBeenCalledWith(
      history.state,
      "",
      "https://work.internal/?keep=yes",
    );
    history.replaceState.mockClear();
    expect(
      clearDeadlineLocation(
        new URL("https://work.internal/?keep=yes#work-area"),
        history,
      ),
    ).toBe(false);
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("CR-020 企微预览只打开一次，保留非预览参数和锚点", () => {
    const history = { state: { s: 1 }, replaceState: vi.fn() };
    const base = "https://work.internal/";
    for (const [url, expected] of [
      ["?view=notifications-preview&keep=yes#work", "?keep=yes#work"],
      ["?keep=yes#notifications-preview", "?keep=yes"],
    ] as const) {
      clearNotificationPreviewLocation(new URL(base + url), history);
      expect(history.replaceState).toHaveBeenLastCalledWith(
        history.state,
        "",
        base + expected,
      );
    }
    clearNotificationPreviewLocation(
      new URL(base + "?view=task-deadline&taskId=37"),
      history,
    );
    expect(history.replaceState).toHaveBeenCalledTimes(2);
  });

  it("M2 预备：本机门户显示冻结与迁移至集中工作台提示", () => {
    expect(loginModeNoteText({}, true, true)).toContain("已冻结新功能");
    expect(loginModeNoteText({}, true, true)).toContain("团队集中工作台");
    expect(
      loginModeNoteText(
        { instances: [{ id: "a" }], readOnly: true },
        false,
        false,
      ),
    ).toBe(
      "查看个人待办和协作进度，也可以在本页起草需求。工作台只读，正式操作请在禅道按本人权限办理。",
    );
    expect(aboutModeText({ account: "alice" })).toContain("已冻结新功能");
    expect(aboutModeText({ account: "alice", readOnly: true })).toBe(
      "集中只读工作台",
    );
  });
});

it("成员排期在管理岗单一可见团队时带出成员，保留指定范围，多个团队不猜", () => {
  const team = { name: "交付团队", members: ["rm", "rd"] };
  for (const role of ["PJ", "PM"]) {
    expect(app.schedulePreset(role, [team])).toEqual(team);
    expect(app.schedulePreset(role, [team], "qa")).toBeUndefined();
    expect(
      app.schedulePreset(role, [team, { name: "设计", members: ["ds"] }]),
    ).toBeUndefined();
    expect(app.schedulePreset(role, [])).toBeUndefined();
  }
  expect(app.schedulePreset("QA", [team])).toBeUndefined();
});

it("CR-025 同一次页面加载的并行读取只提交一组，保持顺序、隔离失败，写入及下一次刷新单独发送", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      json({ account: "demo", roles: [fb], serverMode: true, readBatch: true }),
    )
    .mockResolvedValueOnce(
      json({
        results: [
          { statusCode: 200, body: { ok: true, data: { total: 7 } } },
          {
            statusCode: 400,
            body: { code: "INVALID_INPUT", message: "查询条件无效" },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(json({ ok: true, data: { total: 8 } }))
    .mockResolvedValueOnce(json({ ok: true }));
  const portal = createPortalSession(request);
  await portal.restore();
  const scope = portal.scope();
  const [left, right] = await Promise.allSettled([
    scope.call("query_stories", { limit: 20 }),
    scope.call("get_my_work", { markSeen: false }),
  ]);
  expect(left).toMatchObject({
    status: "fulfilled",
    value: { data: { total: 7 } },
  });
  expect(right).toMatchObject({
    status: "rejected",
    reason: { status: 400, code: "INVALID_INPUT" },
  });
  expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
    reads: [
      { role: "FB", tool: "query_stories", input: { limit: 20 } },
      { role: "FB", tool: "get_my_work", input: { markSeen: false } },
    ],
  });
  await expect(
    scope.call("query_stories", { limit: 20 }),
  ).resolves.toMatchObject({ data: { total: 8 } });
  await scope.call("create_story", {});
  expect(request).toHaveBeenCalledTimes(4);
  expect(JSON.parse(String(request.mock.calls[3]?.[1]?.body))).toMatchObject({
    tool: "create_story",
  });
});

it("CR-025 导航计数禁用旧快照后实时读取，不补发缓存或重复请求", async () => {
  const slotAttributes = new Map<string, string>();
  const slot = {
    className: "",
    textContent: "",
    setAttribute: (name: string, value: string) =>
      slotAttributes.set(name, value),
    removeAttribute: (name: string) => slotAttributes.delete(name),
    remove: () => {},
  };
  vi.stubGlobal("document", {
    createElement: () => ({
      className: "",
      textContent: "",
      setAttribute: slot.setAttribute,
      removeAttribute: slot.removeAttribute,
      remove: slot.remove,
    }),
  });
  try {
    const controller = new AbortController();
    const role = {
      id: "DS",
      label: "设计人员",
      actions: [
        "get_monthly_dev_queue",
        "scan_workflow_risks",
        "query_stories",
        "create_story",
        "get_story_progress",
      ],
    };
    const sections = accountSections({ roles: [role], serverMode: true });
    const targets = new Map(
      ["schedule", "release-risks", "intake", "stories"].map((id) => [
        id,
        { disabled: false, append: () => {} },
      ]),
    );
    const nav = {
      querySelector: (selector: string) => {
        const id = selector.match(/data-view="([^"]+)"/u)?.[1] ?? "";
        return targets.get(id) ?? null;
      },
    };
    const calls: unknown[][] = [];
    const viewContext = vi.fn(() => ({
      signal: controller.signal,
      current: () => true,
      call: vi.fn(async (...args: unknown[]) => {
        calls.push(args);
        return { ok: false };
      }),
    }));
    await readNavCounts(controller.signal, {
      sections,
      nav: nav as never,
      badges: new Map<string, number>(),
      viewContext: viewContext as never,
    });
    expect(calls).toHaveLength(4);
    expect(calls.every((args) => args.length === 2)).toBe(true);
    expect(calls.every((args) => !args.includes("cached"))).toBe(true);
    expect(calls.map(([tool]) => tool)).toEqual([
      "get_monthly_dev_queue",
      "scan_workflow_risks",
      "query_stories",
      "query_stories",
    ]);
    expect(calls[2]?.[1]).toEqual({
      type: "requirement",
      unlinked: true,
      role: "assigned",
      limit: 1,
    });
    expect(calls[3]?.[1]).toEqual({
      type: "story",
      category: "design",
      progress: ["待移交"],
      limit: 1,
    });
    expect(viewContext).toHaveBeenCalledTimes(4);
    expect(slotAttributes.has("aria-busy")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["same", "other", "narrower", "leave", "cancel", "denial"])(
  "CR-025 仅本次首页同一授权的真实导航计数并入首个请求 · %s",
  async (mode) => {
    const role = {
      id: "DM",
      actions: ["get_my_work", "query_stories", "get_story_progress"],
    };
    const grant =
      mode === "other"
        ? { ...role, id: "DS" }
        : mode === "narrower"
          ? { ...role, products: [10] }
          : role;
    const page = new AbortController();
    const counts = new AbortController();
    const removed = vi.fn();
    vi.stubGlobal("document", {
      createElement: () => ({
        setAttribute: vi.fn(),
        removeAttribute: vi.fn(),
        remove: removed,
      }),
    });
    try {
      const ok = { statusCode: 200, body: { ok: true } };
      const bodies: {
        reads?: { role: string; tool: string }[];
        role?: string;
        tool?: string;
      }[] = [];
      const request = vi.fn(async (_url: string, options?: RequestInit) => {
        if (!options?.body)
          return json({
            account: "demo",
            roles: [role],
            serverMode: true,
            readBatch: true,
          });
        const body = JSON.parse(String(options.body));
        bodies.push(body);
        if (mode === "denial") return json({ code: "PERMISSION_DENIED" }, 403);
        if (mode === "leave" && bodies.length === 1) page.abort();
        return json(body.reads ? { results: [ok, ok] } : ok.body);
      });
      const session = createPortalSession(request);
      await session.restore();
      const home = {
        ...session.scope(page.signal, role),
        role,
        signal: page.signal,
      };
      const viewContext = vi.fn(
        (signal: AbortSignal, _: boolean, other: typeof role) => ({
          ...session.scope(signal, other),
          signal,
          role: other,
        }),
      );
      const nav = {
        querySelector: (selector: string) =>
          selector.includes('"stories"') ? { append: vi.fn() } : null,
      };
      if (mode === "cancel") counts.abort();
      const read = Promise.resolve().then(() =>
        home.call("get_my_work", { homeView: "full", markSeen: false }),
      );
      const badge = readNavCounts(counts.signal, {
        sections: [{ id: "stories", role: grant }],
        nav,
        badges: new Map(),
        viewContext,
        home,
      });
      const [result] = await Promise.allSettled([read, badge]);
      if (mode === "other" || mode === "narrower") {
        expect(bodies).toHaveLength(2);
        expect(bodies.every(({ reads }) => !reads)).toBe(true);
        expect(bodies).toContainEqual(
          expect.objectContaining({ role: grant.id, tool: "query_stories" }),
        );
        expect(viewContext).toHaveBeenCalledWith(counts.signal, false, grant);
      } else if (mode === "cancel") {
        expect(bodies).toEqual([
          expect.objectContaining({ tool: "get_my_work" }),
        ]);
        expect(removed).not.toHaveBeenCalled();
      } else {
        expect(bodies[0]?.reads?.map((r) => r.tool).sort()).toEqual([
          "get_my_work",
          "query_stories",
        ]);
        expect(bodies[0]?.reads?.every((r) => r.role === "DM")).toBe(true);
        expect(bodies[0]?.reads).toContainEqual(
          expect.objectContaining({
            tool: "query_stories",
            input: {
              type: "story",
              category: "design",
              progress: ["待移交"],
              limit: 1,
            },
          }),
        );
        expect(removed).toHaveBeenCalledOnce();
        if (mode === "leave") {
          expect(result.status).toBe("rejected");
          expect(bodies[1]).toMatchObject({
            role: "DM",
            tool: "query_stories",
          });
          expect(bodies).toHaveLength(2);
        } else {
          expect(result.status).toBe(
            mode === "denial" ? "rejected" : "fulfilled",
          );
          expect(bodies).toHaveLength(1);
          expect(viewContext).not.toHaveBeenCalled();
        }
      }
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each(["single", "batch", "denied", "write"])(
  "CR-025 门户保留读取冲突并避免误显示为空结果 · %s",
  async (mode) => {
    const message =
      "读取期间禅道数据或权限发生变化，本次结果已丢弃，请重新读取。";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          account: "demo",
          roles: [fb],
          serverMode: true,
          readBatch: true,
        }),
      )
      .mockResolvedValueOnce(
        json(
          { code: "PERMISSION_DENIED", message },
          mode === "denied" ? 403 : 409,
        ),
      );
    const session = createPortalSession(request);
    await session.restore();
    const scope = session.scope();
    const queries =
      mode === "batch"
        ? [
            scope.call("query_stories", {}),
            scope.call("get_my_work", { markSeen: false }),
          ]
        : [
            scope.call(
              mode === "write" ? "confirm_operation" : "query_stories",
              {},
            ),
          ];
    const results = await Promise.allSettled(queries);
    for (const result of results)
      expect(result).toMatchObject({
        status: "rejected",
        reason: {
          status: mode === "denied" ? 403 : 409,
          code: ["single", "batch"].includes(mode)
            ? "READ_SNAPSHOT_CHANGED"
            : "PERMISSION_DENIED",
          message,
        },
      });
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it("CR-025 首页同批加载导航、本人提醒和完整工作，旧服务和独立预览保持原路径", async () => {
  const role = { id: "RD", actions: ["get_my_work", "query_stories"] };
  const preview = { taskDeadline: { summary: { total: 3 } } };
  const work = { homeView: "full", markSeen: false };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      json({
        account: "demo",
        roles: [role],
        serverMode: true,
        notificationPreview: true,
        readBatch: true,
        homePreviewBatch: true,
      }),
    )
    .mockResolvedValueOnce(
      json({
        results: [
          { statusCode: 200, body: { ok: true, data: { total: 7 } } },
          { statusCode: 200, body: { ok: true, data: { total: 9 } } },
        ],
        homePreview: preview,
      }),
    )
    .mockResolvedValueOnce(
      json({
        results: [{ statusCode: 200, body: { ok: true } }],
        homePreview: preview,
      }),
    );
  const portal = createPortalSession(request);
  await portal.restore();
  const scope = portal.scope();
  const fallback = vi.fn(async () => preview);
  const results = await Promise.all([
    scope.call("query_stories", { limit: 1 }),
    scope.homePreview(fallback),
    scope.call("get_my_work", work),
  ]);
  expect(results).toEqual([
    { ok: true, data: { total: 7 } },
    preview,
    { ok: true, data: { total: 9 } },
  ]);
  expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
    homePreview: true,
    reads: [
      { role: "RD", tool: "query_stories", input: { limit: 1 } },
      { role: "RD", tool: "get_my_work", input: work },
    ],
  });
  await expect(
    Promise.all([scope.homePreview(fallback), scope.call("get_my_work", work)]),
  ).resolves.toEqual([preview, { ok: true }]);
  expect(fallback).not.toHaveBeenCalled();
  await scope.homePreview(fallback);
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(3);
  const old = createPortalSession(async () =>
    json({
      account: "demo",
      roles: [role],
      serverMode: true,
      notificationPreview: true,
      readBatch: true,
    }),
  );
  await old.restore();
  await old.scope().homePreview(fallback);
  expect(fallback).toHaveBeenCalledTimes(2);
});
