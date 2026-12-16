import { describe, expect, it } from "vitest";
import {
  storyLifecycleProgress,
  type StoryLifecycleInput,
  type StoryLifecycleTask,
} from "../../src/domain/story-lifecycle-progress.ts";

const task = (
  id: number,
  status: string,
  extra: Partial<StoryLifecycleTask> = {},
): StoryLifecycleTask => ({
  id,
  isParent: false,
  status,
  closedReason: null,
  deleted: false,
  ...extra,
});

const featureStages = (
  statuses: Partial<
    Record<
      "dev" | "interface" | "test" | "acceptance" | "delivery",
      {
        required?: boolean;
        state: StoryLifecycleInput["stages"][number]["state"];
        tasks: StoryLifecycleTask[];
      }
    >
  > = {},
): StoryLifecycleInput["stages"] =>
  (
    [
      ["dev", true, "done"],
      ["interface", false, "waived"],
      ["test", true, "done"],
      ["acceptance", true, "done"],
      ["delivery", false, "waived"],
    ] as const
  ).map(([stage, required, state]) => ({
    stage,
    required: statuses[stage]?.required ?? required,
    state: statuses[stage]?.state ?? state,
    tasks: statuses[stage]?.tasks ?? [task(100 + stage.length, "done")],
  }));

function input(
  overrides: Partial<StoryLifecycleInput> = {},
): StoryLifecycleInput {
  const stages = overrides.stages ?? featureStages();
  const tasks = overrides.tasks ?? [
    ...new Map(
      stages.flatMap(({ tasks }) => tasks.map((t) => [t.id, t])),
    ).values(),
  ];
  return {
    category: "feature",
    status: "active",
    closedReason: null,
    raisedBy: "design",
    feedbackBy: "同事3",
    receiver: "dev",
    handoffRecorded: true,
    stages,
    tasks,
    relatedFeatures: [],
    tasksComplete: true,
    relationsComplete: true,
    complete: true,
    hasUnknownTasks: false,
    ...overrides,
  };
}

function steps(value: StoryLifecycleInput) {
  return Object.fromEntries(
    storyLifecycleProgress(value).map((step) => [step.step, step]),
  );
}

describe("故事生命周期核对", () => {
  it("关联需求较多时只在核对说明中摘要展示，不能超出详情的输出限制", () => {
    const x = steps(
      input({
        category: "design",
        relatedFeatures: Array.from({ length: 300 }, (_, i) => 20001 + i),
      }),
    );
    expect(x.handoff?.fact).toContain("300");
    expect(x.handoff?.fact.length).toBeLessThan(1000);
  });
  it("正常路径分别给出台账事实，验收任务完成仍需反馈人确认", () => {
    const stages = featureStages({
      dev: { state: "done", tasks: [task(11, "done")] },
      test: { state: "done", tasks: [task(12, "closed")] },
      acceptance: { state: "done", tasks: [task(13, "done")] },
    });
    const result = steps(
      input({
        status: "closed",
        stages,
        tasks: [
          task(10, "done", { isParent: true }),
          task(11, "done"),
          task(12, "closed"),
          task(13, "done"),
        ],
      }),
    );
    expect(result.raised).toMatchObject({
      state: "done",
      fact: expect.stringContaining("提出人 design"),
    });
    expect(result.raised?.fact).toContain("反馈者 同事3");
    expect(result.handoff).toMatchObject({
      state: "done",
      fact: expect.stringContaining("已记录激活或指派"),
    });
    expect(result.handoff?.fact).toContain("dev");
    expect(result.decompose).toMatchObject({
      state: "done",
      fact: expect.stringContaining("已建 3 项叶子任务"),
    });
    expect(result.decompose?.fact).toContain("研发、测试、验收");
    expect(result.finish).toMatchObject({
      state: "done",
      fact: "叶子任务完成 3/3",
    });
    expect(result.acceptance).toMatchObject({
      state: "unverified",
      fact: expect.stringContaining("验收任务已完成（1/1）"),
      reason: expect.stringContaining("反馈人 同事3"),
    });
    expect(result.acceptance?.reason).toContain("不能代替反馈人确认");
    expect(result.close).toMatchObject({ state: "done", fact: "已关闭" });
  });

  it("父任务不重复计数，关闭原因为取消的任务不算完成", () => {
    const tasks = [
      task(10, "done", { isParent: true }),
      task(11, "done"),
      task(12, "cancel"),
      task(13, "closed", { closedReason: "cancel" }),
      task(14, "wait"),
    ];
    const result = steps(
      input({
        stages: featureStages({
          dev: { state: "doing", tasks: tasks.slice(1) },
        }),
        tasks,
      }),
    );
    expect(result.decompose?.fact).toContain("已建 4 项叶子任务");
    expect(result.decompose?.fact).toContain("其中已取消 2 项");
    expect(result.finish).toMatchObject({
      state: "pending",
      fact: "叶子任务完成 1/2，已取消 2 项不计入",
      reason: "尚有 1 项叶子任务未完成",
    });
  });

  it("仅有已取消任务时不能视为实际完工", () => {
    const result = steps(
      input({
        stages: [
          {
            stage: "dev",
            required: true,
            state: "cancelled",
            tasks: [task(11, "cancel")],
          },
          {
            stage: "test",
            required: true,
            state: "missing",
            tasks: [],
          },
          {
            stage: "acceptance",
            required: true,
            state: "missing",
            tasks: [],
          },
        ],
        tasks: [task(11, "cancel")],
      }),
    );
    expect(result.finish).toMatchObject({
      state: "pending",
      fact: "仅有 1 项叶子任务且均已取消",
      reason: "已取消任务不计为完工",
    });
    expect(result.decompose).toMatchObject({
      state: "pending",
      reason: expect.stringContaining("未建齐或已取消"),
    });
    expect(result.close).toMatchObject({ state: "pending" });
  });

  it("草稿阶段只标未完成和待核实原因，不推定移交、拆解或验收", () => {
    const result = steps(
      input({
        status: "draft",
        raisedBy: "design",
        feedbackBy: "",
        receiver: "dev",
        handoffRecorded: false,
        stages: featureStages({
          dev: { state: "missing", tasks: [] },
          test: { state: "missing", tasks: [] },
          acceptance: { state: "missing", tasks: [] },
        }),
        tasks: [],
      }),
    );
    expect(result.handoff).toMatchObject({
      state: "pending",
      fact: expect.stringContaining("尚未移交"),
      reason: "需求尚未激活移交",
    });
    expect(result.decompose).toMatchObject({
      state: "pending",
      fact: "尚未拆解，缺少研发、测试、验收阶段的任务",
      reason: "尚未建必需阶段任务",
    });
    expect(result.finish).toMatchObject({
      state: "pending",
      fact: "尚无叶子任务",
    });
    expect(result.acceptance).toMatchObject({
      state: "pending",
      fact: "未建验收任务",
    });
    expect(result.close).toMatchObject({
      state: "pending",
      fact: "未关闭（禅道状态为草稿）",
    });
  });

  it("关闭但缺必需阶段证据时标待核实，验收不因关闭变成已完成", () => {
    const stages = featureStages({
      dev: { state: "done", tasks: [task(11, "done")] },
      test: { state: "missing", tasks: [] },
      acceptance: { state: "missing", tasks: [] },
    });
    const result = steps(
      input({
        status: "closed",
        stages,
        tasks: [task(11, "done")],
      }),
    );
    expect(result.finish).toMatchObject({
      state: "pending",
      reason: expect.stringContaining("仍有必需阶段"),
      fact: "叶子任务完成 1/1",
    });
    expect(result.acceptance).toMatchObject({
      state: "pending",
      fact: "未建验收任务",
    });
    expect(result.close).toMatchObject({
      state: "unverified",
      fact: "已关闭（完成证据不足）",
      reason: "关闭时测试、验收阶段尚未完成",
    });
  });

  it("取消类关闭单独标记，不计为完成", () => {
    for (const [closedReason, label] of [
      ["cancel", "取消"],
      ["duplicate", "重复"],
      ["postponed", "延期"],
      ["willnotdo", "不做"],
    ] as const) {
      const result = steps(
        input({ status: "closed", closedReason, stages: [], tasks: [] }),
      );
      expect(result.close).toMatchObject({
        state: "cancelled",
        fact: `已关闭（${label}）`,
        reason: "取消类关闭不计为完工或验收",
      });
    }
  });

  it("任务读取不完整时拆分、完工、验收与关闭均标待核实", () => {
    const result = steps(
      input({
        status: "closed",
        tasksComplete: false,
        stages: featureStages({
          acceptance: { state: "done", tasks: [task(13, "done")] },
        }),
        tasks: [task(13, "done")],
      }),
    );
    expect(result.decompose).toMatchObject({
      state: "unverified",
      reason: "任务读取不完整，无法核实拆解是否齐全",
    });
    expect(result.finish).toMatchObject({
      state: "unverified",
      reason: "任务读取不完整，实际完工待核实",
    });
    expect(result.acceptance).toMatchObject({
      state: "unverified",
      reason: "任务读取不完整，验收任务与反馈人确认待核实",
    });
    expect(result.close).toMatchObject({
      state: "unverified",
      reason: "任务读取不完整，无法核实关闭时的阶段证据",
    });
  });

  it("已建任务都完成时，缺少必需阶段或存在未知任务仍不能判实际完工", () => {
    const missing = steps(
      input({
        stages: featureStages({ acceptance: { state: "missing", tasks: [] } }),
      }),
    );
    expect(missing.finish?.state).toBe("pending");
    const unknown = steps(input({ hasUnknownTasks: true }));
    expect(unknown.finish?.state).toBe("unverified");
    const gap = steps(
      input({
        category: "design",
        tasksComplete: false,
        complete: false,
        relatedFeatures: [33],
        stages: [
          {
            stage: "handoff",
            state: "done",
            required: true,
            tasks: [task(1, "done")],
          },
        ],
      }),
    );
    expect(gap.handoff?.state).toBe("unverified");
  });

  it("存在无法识别阶段的任务时不把拆解或关闭判作完成", () => {
    const result = steps(
      input({
        status: "closed",
        hasUnknownTasks: true,
      }),
    );
    expect(result.decompose).toMatchObject({
      state: "unverified",
      fact: expect.stringContaining("无法识别阶段"),
    });
    expect(result.close).toMatchObject({
      state: "unverified",
      reason: "存在无法识别阶段的任务，关闭证据待核实",
    });
  });

  it("设计类需求按移交研发核对，验收阶段标明无需", () => {
    const stages: StoryLifecycleInput["stages"] = [
      {
        stage: "design",
        required: true,
        state: "done",
        tasks: [task(51, "done")],
      },
      {
        stage: "review",
        required: true,
        state: "done",
        tasks: [task(52, "done")],
      },
      {
        stage: "handoff",
        required: true,
        state: "done",
        tasks: [task(53, "done")],
      },
    ];
    const handed = steps(
      input({
        category: "design",
        stages,
        tasks: [task(51, "done"), task(52, "done"), task(53, "done")],
        relatedFeatures: [92],
      }),
    );
    expect(handed.handoff).toMatchObject({
      state: "done",
      fact: "已关联研发需求 #92，传递任务已完成",
    });
    const incomplete = steps(
      input({
        category: "design",
        status: "closed",
        stages,
        relatedFeatures: [92],
        relationsComplete: false,
      }),
    );
    expect(incomplete.handoff).toMatchObject({ state: "unverified" });
    expect(incomplete.close).toMatchObject({ state: "unverified" });
    expect(handed.acceptance).toMatchObject({
      state: "not_required",
      fact: "设计类需求无需验收阶段",
    });

    const pending = steps(
      input({
        category: "design",
        stages: [stages[0]!, stages[1]!, { ...stages[2]!, state: "doing" }],
        relatedFeatures: [92],
      }),
    );
    expect(pending.handoff).toMatchObject({
      state: "pending",
      reason: "传递任务尚未完成，移交尚不完整",
    });

    const missingFeature = steps(
      input({
        category: "design",
        stages,
        relatedFeatures: [],
      }),
    );
    expect(missingFeature.handoff).toMatchObject({
      state: "pending",
      fact: "传递任务已完成，尚无已核实的关联研发需求",
      reason: "移交以关联研发需求为准",
    });
    expect(
      steps(
        input({
          category: "design",
          status: "closed",
          stages,
          relatedFeatures: [],
        }),
      ).close,
    ).toMatchObject({
      state: "unverified",
      reason: "未核实关联研发需求，设计类需求移交证据不足",
    });
  });

  it("移交证据缺失和阶段取消分别标明原因", () => {
    const noEvidence = steps(input({ handoffRecorded: false }));
    expect(noEvidence.handoff).toMatchObject({
      state: "unverified",
      reason: "无法核实是否已移交",
    });
    const noReceiver = steps(input({ handoffRecorded: true, receiver: "" }));
    expect(noReceiver.handoff).toMatchObject({
      state: "unverified",
      reason: "未读到接收研发主管配置或角色标签",
    });
    const cancelledBeforeHandoff = steps(
      input({
        status: "closed",
        closedReason: "cancel",
        handoffRecorded: false,
      }),
    );
    expect(cancelledBeforeHandoff.handoff).toMatchObject({
      state: "pending",
      fact: "未移交（需求已取消）",
    });
    const cancelledAcceptance = steps(
      input({
        stages: featureStages({
          acceptance: {
            state: "cancelled",
            tasks: [task(13, "cancel")],
          },
        }),
      }),
    );
    expect(cancelledAcceptance.acceptance).toMatchObject({
      state: "pending",
      fact: expect.stringContaining("验收任务已取消"),
      reason: "验收任务取消不能视为验收完成，反馈人确认亦未核实",
    });
    const waivedAcceptance = steps(
      input({
        stages: featureStages({
          acceptance: {
            required: false,
            state: "waived",
            tasks: [],
          },
        }),
      }),
    );
    expect(waivedAcceptance.acceptance).toMatchObject({
      state: "not_required",
      fact: "无需验收阶段",
    });
  });

  it("验收任务未完成时明确任务缺口，提报缺记录时标待核实", () => {
    const result = steps(
      input({
        raisedBy: "",
        feedbackBy: "",
        stages: featureStages({
          acceptance: {
            state: "not_started",
            tasks: [task(13, "wait")],
          },
        }),
      }),
    );
    expect(result.raised).toMatchObject({
      state: "unverified",
      fact: "未读到提出人或反馈者记录",
      reason: "需求详情未提供提报人信息",
    });
    expect(result.acceptance).toMatchObject({
      state: "pending",
      fact: "验收任务完成 0/1",
      reason: "验收任务未完成，反馈人确认亦未核实",
    });
    const feedbackOnly = steps(input({ raisedBy: "", feedbackBy: "业务" }));
    expect(feedbackOnly.raised).toMatchObject({
      state: "unverified",
      reason: "需求详情未记录提出人",
    });
  });
});
