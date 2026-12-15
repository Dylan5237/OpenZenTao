import { afterEach, expect, it, vi } from "vitest";
import { deadlineDocument } from "../helpers/task-deadline-dom.ts";
// @ts-expect-error Native browser module.
import { renderTaskDeadline } from "../../web/task-deadline.js";

afterEach(() => vi.unstubAllGlobals());
const current = () => true;
function candidates() {
  return Promise.resolve({
    completeness: "complete",
    recent: [],
    writeAvailable: true,
    tasks: [
      {
        id: 31,
        name: "工作项",
        deadline: "2026-12-03",
        estStarted: "2026-12-01",
        timeState: "due_today",
      },
    ],
  });
}
function click(root: ReturnType<typeof deadlineDocument>, label: string) {
  root.find("button", label).dispatchEvent(new Event("click"));
}
function fill(root: ReturnType<typeof deadlineDocument>) {
  if (root.text.includes("核对本次提交")) return click(root, "核对本次提交");
  if (root.text.includes("调整截止日期") && !root.text.includes("第 1/2 步"))
    click(root, "调整截止日期");
  const date = root.find("input");
  date.value = "2026-12-08";
  root.find("textarea").value = "环境联调";
  root.find("form").dispatchEvent(new Event("submit"));
  click(root, "确认调整至 2026-12-08");
}

it("任务详情先核对范围与验收，预览可返回编辑，确认才写入", async () => {
  const root = deadlineDocument();
  const openStory = vi.fn();
  const onDeadlineChanged = vi.fn();
  const receipt = {
    writeState: "confirmed",
    notifyState: "simulated",
    commentState: "confirmed",
  };
  const submit = vi.fn(async () => receipt);
  await renderTaskDeadline(
    root,
    {
      current,
      candidates,
      submit,
      openStory,
      ownerName: "本人姓名",
      onDeadlineChanged,
      context: async () => ({
        taskId: 31,
        story: {
          id: 71,
          title: "部门筛选",
          spec: "范围甲",
          verify: "检查甲\n检查乙",
        },
      }),
    },
    31,
  );
  await vi.waitFor(() => expect(root.text).toContain("范围甲"));
  expect(root.text).toMatch(
    /本人姓名.*2026-12-03.*关联需求.*需求范围.*验收条件.*检查甲/s,
  );
  expect(() => root.find("input")).toThrow();
  click(root, "#71 部门筛选");
  expect(openStory).toHaveBeenCalledWith(71);
  click(root, "调整截止日期");
  expect(root.find("input").value).toBe("");
  root.find("input").value = "2026-12-08";
  root.find("textarea").value = "  环境联调  ";
  root.find("form").dispatchEvent(new Event("submit"));
  expect(submit).not.toHaveBeenCalled();
  expect(root.text).toMatch(/核对改期预览.*2026-12-03.*2026-12-08.*环境联调/s);
  click(root, "返回修改");
  expect(root.find("textarea").value.trim()).toBe("环境联调");
  expect(root.find("input").value).toBe("2026-12-08");
  root.find("textarea").value = "  重排联调  ";
  root.find("form").dispatchEvent(new Event("submit"));
  click(root, "确认调整至 2026-12-08");
  await vi.waitFor(() =>
    expect(onDeadlineChanged).toHaveBeenCalledWith(receipt),
  );
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      taskId: 31,
      expectedOldDeadline: "2026-12-03",
      newDeadline: "2026-12-08",
      reason: "重排联调",
    }),
  );
  expect(root.text).toContain("实际投递为零");
});

it("写能力关闭时不提供改期入口，拒绝读取需求时不提供跳转", async () => {
  const root = deadlineDocument();
  const context = vi.fn().mockRejectedValue({ status: 403 });
  await renderTaskDeadline(
    root,
    {
      current,
      candidates: async () => ({
        ...(await candidates()),
        writeAvailable: false,
      }),
      context,
      openStory: vi.fn(),
    },
    31,
  );
  expect(root.text).toContain("当前改期写入不可用");
  expect(root.text).not.toMatch(/关联需求|调整截止日期/);
  expect(() => root.find("input")).toThrow();
});

it("FB-002 选中后才读，切换清除原文，迟到响应不覆盖，拒绝时隐藏", async () => {
  const root = deadlineDocument();
  const pending = Promise.withResolvers<unknown>();
  const story = {
    id: 101,
    title: "筛选部门",
    spec: "按部门筛选".repeat(40),
    verify: "导出只含已选部门",
    untrusted: true,
  };
  const context = vi
    .fn()
    .mockResolvedValueOnce({ taskId: 31, story })
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce({ status: 403 });
  const data = await candidates();
  await renderTaskDeadline(root, {
    current,
    candidates: async () => ({
      ...data,
      tasks: [...data.tasks, { id: 32, name: "工作项" }],
    }),
    context,
  });
  const picker = root.find("select");
  function pick(id: number) {
    picker.value = String(id);
    picker.dispatchEvent(new Event("change"));
  }
  if (!context.mock.calls.length) pick(31);
  await vi.waitFor(() => expect(root.text).toContain("#101"));
  expect(context.mock.calls).toEqual([[31]]);
  expect(root.text).toContain("筛选部门");
  expect(root.text).toContain(story.verify);
  expect(root.text).toContain(story.spec);
  expect(() => root.find("details")).toThrow();
  pick(32);
  expect(root.text).not.toContain("筛选部门");
  pick(31);
  pending.resolve({ taskId: 32, story: { ...story, title: "迟到标题" } });
  await pending.promise;
  expect(root.text).not.toMatch(/筛选部门|迟到标题|关联需求/);
  expect(root.find("button", "调整截止日期").disabled).toBe(false);
});

it.each([
  [null, "未关联需求"],
  [new Error("网络异常"), "暂时无法读取"],
])("FB-002 缺少资料或失败时仍可改期 %s", async (result, hint) => {
  const root = deadlineDocument();
  const context = async () => {
    if (result instanceof Error) throw result;
    return { taskId: 31, story: result };
  };
  await renderTaskDeadline(root, { current, candidates, context }, 31);
  await vi.waitFor(() => expect(root.text).toContain(hint));
  expect(root.find("button", "调整截止日期").disabled).toBe(false);
});

it("设置预计开始日期下限，失败后相同内容生成新提交编号", async () => {
  const root = deadlineDocument();
  const submit = vi.fn<
    (payload: { requestId: string }) => Promise<{ writeState: string }>
  >(async () => ({
    writeState: "failed",
  }));
  await renderTaskDeadline(root, { current, candidates, submit }, 31);
  click(root, "调整截止日期");
  expect(root.find("input").min).toBe("2026-12-01");
  fill(root);
  await vi.waitFor(() => expect(root.text).toContain("禅道拒绝了本次修改"));
  fill(root);
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  const [first, second] = submit.mock.calls.map(([payload]) => payload);
  expect(second?.requestId).not.toBe(first?.requestId);
});

it.each([400, 403, 404, 409, 422, 503])(
  "提交错误 %i 按是否终态保留编号",
  async (status) => {
    const root = deadlineDocument();
    const submit = vi.fn<(payload: { requestId: string }) => Promise<never>>(
      async () => {
        throw Object.assign(new Error("模拟提交错误"), {
          status,
          code: "RULE_VIOLATION",
        });
      },
    );
    await renderTaskDeadline(root, { current, candidates, submit }, 31);
    fill(root);
    await vi.waitFor(() => expect(root.text).toContain("模拟提交错误"));
    fill(root);
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    const [first, second] = submit.mock.calls.map(([payload]) => payload);
    if (status === 503) expect(second?.requestId).toBe(first?.requestId);
    else expect(second?.requestId).not.toBe(first?.requestId);
  },
);

it("提交回执未知时状态提示展示提交编号", async () => {
  const root = deadlineDocument();
  const submit = vi.fn(async ({ requestId }: { requestId: string }) => ({
    writeState: "unknown",
    requestId,
  }));
  await renderTaskDeadline(root, { current, candidates, submit }, 31);
  fill(root);
  await vi.waitFor(() => {
    const requestId = submit.mock.calls[0]?.[0].requestId;
    expect(requestId).toBeTruthy();
    expect(root.text).toContain(requestId);
  });
});

it("未知结果刷新后保留原编号与锁定的预览，核对沿用同一次请求", async () => {
  const root = deadlineDocument();
  const submit = vi.fn(async ({ requestId }: { requestId: string }) => ({
    writeState: "unknown",
    requestId,
  }));
  await renderTaskDeadline(root, { current, candidates, submit }, 31);
  fill(root);
  await vi.waitFor(() => expect(root.text).toContain("核对本次提交"));
  click(root, "刷新任务");
  await vi.waitFor(() => expect(root.text).toContain("核对本次提交"));
  expect(root.text).toContain(submit.mock.calls[0]?.[0].requestId);
  expect(() => root.find("button", "返回修改")).toThrow();
  click(root, "核对本次提交");
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
});

it("刷新时立即清掉原需求，权限收回时不再展示任务或改期操作", async () => {
  const root = deadlineDocument();
  const read = vi
    .fn()
    .mockResolvedValueOnce(await candidates())
    .mockRejectedValueOnce({ status: 403 });
  const context = async () => ({
    taskId: 31,
    story: { id: 45, title: "筛选部门", spec: "内部正文", verify: "导出" },
  });
  await renderTaskDeadline(root, { current, candidates: read, context }, 31);
  await vi.waitFor(() => expect(root.text).toContain("内部正文"));
  click(root, "刷新任务");
  expect(root.text).not.toContain("内部正文");
  await vi.waitFor(() => expect(root.text).toContain("刷新失败"));
  expect(root.text).not.toMatch(/筛选部门|工作项|调整截止日期/);
});

it("P2-1 GET 收敛为 confirmed+skipped 时保留历史“补写禅道备注”入口并用同编号完成补写", async () => {
  const root = deadlineDocument();
  let phase: "initial" | "confirmed_skipped" | "comment_done" = "initial";
  let capturedId = "";
  const onAdjusted = vi.fn();
  const submit = vi.fn(
    async ({ requestId }: { requestId: string; newDeadline: string }) => {
      capturedId = requestId;
      if (phase === "initial") {
        throw Object.assign(new Error("网络波动"), { status: 503 });
      }
      phase = "comment_done";
      return {
        requestId,
        writeState: "confirmed",
        commentState: "confirmed",
        notifyState: "skipped",
      };
    },
  );
  const candidatesFn = vi.fn(async () => ({
    completeness: "complete",
    writeAvailable: true,
    tasks: [
      {
        id: 31,
        name: "工作项",
        deadline: phase === "initial" ? "2026-12-03" : "2026-12-08",
        estStarted: "2026-12-01",
        timeState: "normal",
      },
    ],
    recent:
      phase === "initial"
        ? []
        : [
            {
              requestId: capturedId,
              taskId: 31,
              oldDeadline: "2026-12-03",
              newDeadline: "2026-12-08",
              reason: "环境联调",
              writeState: "confirmed",
              commentState:
                phase === "confirmed_skipped" ? "skipped" : "confirmed",
              notifyState: "skipped",
              changedAt: Date.UTC(2026, 11, 8, 9),
            },
          ],
  }));

  await renderTaskDeadline(
    root,
    { current, candidates: candidatesFn, submit },
    31,
    { onAdjusted },
  );
  fill(root);
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(onAdjusted).not.toHaveBeenCalled();

  phase = "confirmed_skipped";
  root.find("button", "刷新任务").dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(root.text).toContain("补写禅道备注"));
  expect(onAdjusted).not.toHaveBeenCalled();
  expect(() => root.find("button", "核对状态")).toThrow();

  root.find("button", "补写禅道备注").dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1]?.[0].requestId).toBe(capturedId);
  expect(onAdjusted).toHaveBeenCalledWith(
    expect.objectContaining({
      requestId: capturedId,
      writeState: "confirmed",
      commentState: "confirmed",
    }),
  );
});

it("P2-1 若任务在禅道已被再次改期偏离历史目标日期，则不渲染“补写禅道备注”", async () => {
  const root = deadlineDocument();
  await renderTaskDeadline(
    root,
    {
      current,
      candidates: async () => ({
        completeness: "complete",
        writeAvailable: true,
        tasks: [
          {
            id: 31,
            name: "工作项",
            deadline: "2026-12-15",
            estStarted: "2026-12-01",
            timeState: "normal",
          },
        ],
        recent: [
          {
            requestId: "req-stale-comment",
            taskId: 31,
            oldDeadline: "2026-12-03",
            newDeadline: "2026-12-08",
            reason: "环境联调",
            writeState: "confirmed",
            commentState: "skipped",
            notifyState: "skipped",
            changedAt: Date.UTC(2026, 11, 8, 9),
          },
        ],
      }),
      submit: async () => ({}),
    },
    31,
  );
  expect(() => root.find("button", "补写禅道备注")).toThrow();
});

it("P2-1 若历史已确认任务缺失于当前候选列表或带有阻塞原因，则隐藏“补写禅道备注”与引导横幅", async () => {
  for (const tasks of [
    [],
    [
      {
        id: 31,
        name: "工作项",
        deadline: "2026-12-08",
        estStarted: "2026-12-01",
        timeState: "normal",
        blockedReason: "存在未闭合子任务或无编辑权限",
      },
    ],
  ]) {
    const root = deadlineDocument();
    await renderTaskDeadline(
      root,
      {
        current,
        candidates: async () => ({
          completeness: "complete",
          writeAvailable: true,
          tasks,
          recent: [
            {
              requestId: "req-hidden-comment-replay",
              taskId: 31,
              oldDeadline: "2026-12-03",
              newDeadline: "2026-12-08",
              reason: "环境联调",
              writeState: "confirmed",
              commentState: "skipped",
              notifyState: "skipped",
              changedAt: Date.UTC(2026, 11, 8, 9),
            },
          ],
        }),
        submit: async () => ({}),
      },
      31,
    );
    expect(() => root.find("button", "补写禅道备注")).toThrow();
    expect(root.text).not.toContain("点击“补写禅道备注”");
  }
});

it("CR-022 评审改期只在预览中排版所选日期，确认后提交预览中的原因并回读", async () => {
  const root = deadlineDocument();
  const submit = vi.fn(async () => ({
    writeState: "confirmed",
    newDeadline: "2026-12-18",
    notifyState: "skipped",
    commentState: "confirmed",
  }));
  const data = await candidates();
  await renderTaskDeadline(
    root,
    {
      current,
      candidates: async () => ({
        ...data,
        tasks: data.tasks.map((t) => ({
          ...t,
          managerAccount: "rm",
          managerReasonCode: "manager_notify_not_live",
        })),
      }),
      submit,
    },
    31,
  );
  click(root, "调整截止日期");
  root.find("input").value = "2026-12-18";
  const original =
    "原定评审与评审人时间冲突，经沟通改到本周五 2026-12-18 进行。";
  root.find("textarea").value = original;
  root.find("form").dispatchEvent(new Event("submit"));
  expect(root.text).toContain("本周五 2026年12月18日 进行");
  expect(root.text).toContain("不会发送");
  expect(submit).not.toHaveBeenCalled();
  click(root, "返回修改");
  expect(root.find("textarea").value).toBe(original);
  root.find("form").dispatchEvent(new Event("submit"));
  click(root, "确认调整至 2026-12-18");
  await vi.waitFor(() => expect(root.text).toContain("已更新至 2026-12-18"));
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      reason: original.replace("2026-12-18", "2026年12月18日"),
    }),
  );
});
it.each([
  "联调 13800000000",
  "号码 123-2026-12-18",
  "请看 https://example.org",
  "联系 @test",
  "日期 2026-12-15",
])("CR-022 不放行长数字、联系方式或范围外的日期 %s", async (reason) => {
  const root = deadlineDocument();
  const submit = vi.fn();
  await renderTaskDeadline(root, { current, candidates, submit }, 31);
  click(root, "调整截止日期");
  root.find("input").value = "2026-12-18";
  root.find("textarea").value = reason;
  root.find("form").dispatchEvent(new Event("submit"));
  expect(root.text).not.toContain("核对改期预览");
  expect(root.text).toContain("调整原因中");
  expect(root.find("textarea").value).toBe(reason);
  expect(submit).not.toHaveBeenCalled();
});

it("确认改期后弹窗保留结果，说明未发送和后续动作，不留第二次确认入口", async () => {
  const root = deadlineDocument();
  const onAdjusted = vi.fn(),
    onDeadlineChanged = vi.fn();
  const submit = vi.fn(async () => ({
    writeState: "confirmed",
    commentState: "confirmed",
    notifyState: "skipped",
    newDeadline: "2026-12-08",
  }));
  await renderTaskDeadline(
    root,
    { current, candidates, submit, onDeadlineChanged },
    31,
    { onAdjusted, onClose: vi.fn() },
  );
  fill(root);
  await vi.waitFor(() => expect(onDeadlineChanged).toHaveBeenCalledOnce());
  expect(onAdjusted).not.toHaveBeenCalled();
  expect(root.text).toContain("改期回执");
  expect(root.text).toContain("2026-12-08");
  expect(root.text).toContain("主管通知未发送");
  expect(root.text).toContain("请直接联系主管");
  expect(() => root.find("button", "确认调整至 2026-12-08")).toThrow();
  click(root, "完成并返回");
  expect(onAdjusted).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledOnce();
});
