// CR-026：需求详情生命周期核对只复述已有阶段、任务、角色和关闭记录，
// 不改写 docs/04 的业务进展判定，也不从关闭或单个任务推定验收/完工。
const statusLabels: Record<string, string> = {
  draft: "草稿",
  reviewing: "待审核",
  active: "激活",
  changing: "变更中",
  closed: "已关闭",
};
const stageLabels: Record<string, string> = {
  design: "设计",
  review: "评审",
  handoff: "传递",
  dev: "研发",
  interface: "接口",
  test: "测试",
  acceptance: "验收",
  delivery: "交付",
};
const stageStateLabels: Record<StoryLifecycleStage["state"], string> = {
  missing: "缺失",
  not_started: "未开始",
  doing: "进行中",
  done: "已完成",
  waived: "已豁免",
  cancelled: "已取消",
};
const closeReasonLabels: Record<string, string> = {
  cancel: "取消",
  duplicate: "重复",
  postponed: "延期",
  willnotdo: "不做",
};

export type StoryLifecycleStepKey =
  "raised" | "handoff" | "decompose" | "finish" | "acceptance" | "close";

export type StoryLifecycleState =
  "done" | "pending" | "unverified" | "not_required" | "cancelled";

export interface StoryLifecycleTask {
  readonly id: number;
  readonly isParent: boolean;
  readonly status: string;
  readonly closedReason?: string | null;
  readonly deleted?: boolean;
}

export interface StoryLifecycleStage {
  readonly stage: string;
  readonly required: boolean;
  readonly state:
    "missing" | "not_started" | "doing" | "done" | "waived" | "cancelled";
  readonly tasks: readonly StoryLifecycleTask[];
}

export interface StoryLifecycleInput {
  readonly category: "feature" | "design" | "other";
  readonly status: string;
  readonly closedReason?: string | null;
  readonly raisedBy: string;
  readonly feedbackBy?: string;
  readonly receiver?: string;
  readonly handoffRecorded: boolean;
  readonly stages: readonly StoryLifecycleStage[];
  readonly tasks: readonly StoryLifecycleTask[];
  readonly relatedFeatures: readonly number[];
  readonly tasksComplete: boolean;
  readonly relationsComplete: boolean;
  readonly complete: boolean;
  readonly hasUnknownTasks: boolean;
}

export interface StoryLifecycleStep {
  readonly step: StoryLifecycleStepKey;
  readonly state: StoryLifecycleState;
  readonly fact: string;
  readonly reason?: string;
}

function statusName(status: string) {
  return statusLabels[status] ?? status;
}

function stageName(stage: string) {
  return stageLabels[stage] ?? stage;
}

// docs/04 §3.3 已关闭但原因是取消的任务不进入有效完成。
function cancelledTask(task: StoryLifecycleTask) {
  return (
    task.status === "cancel" ||
    (task.status === "closed" && task.closedReason === "cancel")
  );
}

function completedTask(task: StoryLifecycleTask) {
  return task.status === "done" || task.status === "closed";
}

// docs/04 §4.3 同一任务只计一次，父任务不进入叶子统计。
function leafTasks(tasks: readonly StoryLifecycleTask[]) {
  const unique = new Map(
    tasks.filter((task) => !task.deleted).map((task) => [task.id, task]),
  );
  return [...unique.values()].filter((task) => !task.isParent);
}

function stageBuilt(stage: StoryLifecycleStage) {
  return (
    stage.state !== "missing" &&
    stage.state !== "cancelled" &&
    stage.state !== "waived" &&
    leafTasks(stage.tasks).some((task) => !cancelledTask(task))
  );
}

function raiseStep(input: StoryLifecycleInput): StoryLifecycleStep {
  const state = statusName(input.status);
  if (input.raisedBy) {
    return {
      step: "raised",
      state: "done",
      fact: `提出人 ${input.raisedBy}${input.feedbackBy ? `，反馈者 ${input.feedbackBy}` : ""}，禅道状态为${state}`,
    };
  }
  if (input.feedbackBy) {
    return {
      step: "raised",
      state: "unverified",
      fact: `未读到提出人，反馈者 ${input.feedbackBy}，禅道状态为${state}`,
      reason: "需求详情未记录提出人",
    };
  }
  return {
    step: "raised",
    state: "unverified",
    fact: "未读到提出人或反馈者记录",
    reason: "需求详情未提供提报人信息",
  };
}

function handoffStep(input: StoryLifecycleInput): StoryLifecycleStep {
  if (input.category === "design") {
    const stage = input.stages.find(({ stage }) => stage === "handoff");
    const features = [...new Set(input.relatedFeatures)];
    const featureList =
      features.length > 5
        ? `共 ${features.length} 条，见下方关联清单`
        : features.map((id) => `#${id}`).join("、");
    const stageState = stage ? stageStateLabels[stage.state] : "未建";
    if (!input.relationsComplete)
      return {
        step: "handoff",
        state: "unverified",
        fact: features.length
          ? `已核实的关联研发需求 ${featureList}`
          : "尚未读到已核实的关联研发需求",
        reason: "关联读取不完整，无法核实是否已移交",
      };
    if (features.length) {
      if (!input.tasksComplete || input.hasUnknownTasks)
        return {
          step: "handoff",
          state: "unverified",
          fact: `已关联研发需求 ${featureList}`,
          reason: "传递任务证据不完整，移交待核实",
        };
      if (stage?.state === "done")
        return {
          step: "handoff",
          state: "done",
          fact: `已关联研发需求 ${featureList}，传递任务已完成`,
        };
      return {
        step: "handoff",
        state: "pending",
        fact: `已关联研发需求 ${featureList}，传递任务${stageState}`,
        reason: "传递任务尚未完成，移交尚不完整",
      };
    }
    if (!input.complete)
      return {
        step: "handoff",
        state: "unverified",
        fact: "尚未读到已核实的关联研发需求",
        reason: "关联或任务读取不完整，无法核实是否已移交",
      };
    if (stage?.state === "done")
      return {
        step: "handoff",
        state: "pending",
        fact: "传递任务已完成，尚无已核实的关联研发需求",
        reason: "移交以关联研发需求为准",
      };
    return {
      step: "handoff",
      state: "pending",
      fact: `尚未移交（传递任务${stageState}）`,
      reason: "尚未关联研发需求",
    };
  }
  if (input.handoffRecorded) {
    if (input.receiver)
      return {
        step: "handoff",
        state: "done",
        fact: `已记录激活或指派，接收研发主管 ${input.receiver}`,
      };
    return {
      step: "handoff",
      state: "unverified",
      fact: "已记录激活或指派，接收研发主管待确认",
      reason: "未读到接收研发主管配置或角色标签",
    };
  }
  if (input.status === "draft" || input.status === "reviewing")
    return {
      step: "handoff",
      state: "pending",
      fact: `尚未移交（禅道状态为${statusName(input.status)}）`,
      reason: "需求尚未激活移交",
    };
  if (
    input.status === "closed" &&
    Object.hasOwn(
      closeReasonLabels,
      input.closedReason?.trim().toLowerCase() ?? "",
    )
  )
    return {
      step: "handoff",
      state: "pending",
      fact: "未移交（需求已取消）",
      reason: "需求已取消关闭",
    };
  if (!input.complete)
    return {
      step: "handoff",
      state: "unverified",
      fact: "未读到激活或指派记录",
      reason: "移交证据读取不完整，无法核实是否已移交",
    };
  return {
    step: "handoff",
    state: "unverified",
    fact: `未读到激活或指派记录（禅道状态为${statusName(input.status)}）`,
    reason: "无法核实是否已移交",
  };
}

function decomposeStep(input: StoryLifecycleInput): StoryLifecycleStep {
  const leaves = leafTasks(input.tasks);
  const cancelled = leaves.filter(cancelledTask).length;
  if (!input.tasksComplete)
    return {
      step: "decompose",
      state: "unverified",
      fact: `任务读取不完整，已读取 ${leaves.length} 项叶子任务`,
      reason: "任务读取不完整，无法核实拆解是否齐全",
    };
  if (input.hasUnknownTasks)
    return {
      step: "decompose",
      state: "unverified",
      fact: `已建 ${leaves.length} 项叶子任务，部分任务无法识别阶段`,
      reason: "请核对任务阶段和父子关系",
    };
  const required = input.stages.filter(({ required }) => required);
  if (!required.length)
    return leaves.length
      ? {
          step: "decompose",
          state: "done",
          fact: `已建 ${leaves.length} 项叶子任务`,
        }
      : {
          step: "decompose",
          state: "not_required",
          fact: "当前需求未设置必需阶段",
        };
  const requiredNames = required
    .map(({ stage }) => stageName(stage))
    .join("、");
  const missing = required.filter((stage) => !stageBuilt(stage));
  if (!missing.length)
    return {
      step: "decompose",
      state: "done",
      fact: `已建 ${leaves.length} 项叶子任务，必需阶段齐全（${requiredNames}）${cancelled ? `，其中已取消 ${cancelled} 项` : ""}`,
    };
  const missingNames = missing.map(({ stage }) => stageName(stage)).join("、");
  return {
    step: "decompose",
    state: "pending",
    fact: leaves.length
      ? `已建 ${leaves.length} 项叶子任务，${missingNames}阶段尚未建齐${cancelled ? `（已取消 ${cancelled} 项）` : ""}`
      : `尚未拆解，缺少${missingNames}阶段的任务`,
    reason: leaves.length
      ? "必需阶段任务未建齐或已取消，不计为拆解完成"
      : "尚未建必需阶段任务",
  };
}

function finishStep(input: StoryLifecycleInput): StoryLifecycleStep {
  const leaves = leafTasks(input.tasks);
  const cancelled = leaves.filter(cancelledTask).length;
  const active = leaves.filter((task) => !cancelledTask(task));
  const done = active.filter(completedTask).length;
  const counts = `${done}/${active.length}${cancelled ? `，已取消 ${cancelled} 项不计入` : ""}`;
  if (!input.tasksComplete)
    return {
      step: "finish",
      state: "unverified",
      fact: `叶子任务完成 ${counts}（读取不完整）`,
      reason: "任务读取不完整，实际完工待核实",
    };
  if (!leaves.length)
    return {
      step: "finish",
      state: "pending",
      fact: "尚无叶子任务",
      reason: "未建任务，实际完工无法确认",
    };
  if (!active.length)
    return {
      step: "finish",
      state: "pending",
      fact: `仅有 ${cancelled} 项叶子任务且均已取消`,
      reason: "已取消任务不计为完工",
    };
  if (input.hasUnknownTasks)
    return {
      step: "finish",
      state: "unverified",
      fact: `叶子任务完成 ${counts}`,
      reason: "有任务无法确定所属阶段，实际完工待核实",
    };
  if (
    done === active.length &&
    input.stages.some((stage) => stage.required && stage.state !== "done")
  )
    return {
      step: "finish",
      state: "pending",
      fact: `叶子任务完成 ${counts}`,
      reason: "仍有必需阶段未建齐或未完成",
    };
  if (done === active.length)
    return {
      step: "finish",
      state: "done",
      fact: `叶子任务完成 ${counts}`,
    };
  return {
    step: "finish",
    state: "pending",
    fact: `叶子任务完成 ${counts}`,
    reason: `尚有 ${active.length - done} 项叶子任务未完成`,
  };
}

function acceptanceStep(input: StoryLifecycleInput): StoryLifecycleStep {
  if (input.category === "design")
    return {
      step: "acceptance",
      state: "not_required",
      fact: "设计类需求无需验收阶段",
    };
  const stage = input.stages.find(({ stage }) => stage === "acceptance");
  if (!stage)
    return {
      step: "acceptance",
      state: "unverified",
      fact: "未读到验收阶段要求",
      reason: "阶段要求缺失，验收是否必需待核实",
    };
  const leaves = leafTasks(stage.tasks);
  const cancelled = leaves.filter(cancelledTask).length;
  const active = leaves.filter((task) => !cancelledTask(task));
  const done = active.filter(completedTask).length;
  const counts = `${done}/${active.length}${cancelled ? `，已取消 ${cancelled} 项不计入` : ""}`;
  if (!stage.required || stage.state === "waived")
    return {
      step: "acceptance",
      state: "not_required",
      fact: leaves.length
        ? `无需验收阶段（验收任务完成 ${counts}）`
        : "无需验收阶段",
    };
  if (!input.tasksComplete)
    return {
      step: "acceptance",
      state: "unverified",
      fact: `已读取验收任务完成 ${counts}`,
      reason: "任务读取不完整，验收任务与反馈人确认待核实",
    };
  const feedbackReason = input.feedbackBy
    ? `反馈人 ${input.feedbackBy} 的确认记录不在当前进度读取范围，验收任务完成不能代替反馈人确认`
    : "未登记反馈人且未取得确认记录，验收任务完成不能代替反馈人确认";
  if (stage.state === "done")
    return {
      step: "acceptance",
      state: "unverified",
      fact: `验收任务已完成（${counts}）`,
      reason: feedbackReason,
    };
  if (stage.state === "missing")
    return {
      step: "acceptance",
      state: "pending",
      fact: "未建验收任务",
      reason: "必需验收阶段缺少任务",
    };
  if (stage.state === "cancelled")
    return {
      step: "acceptance",
      state: "pending",
      fact: `验收任务已取消（${counts}）`,
      reason: "验收任务取消不能视为验收完成，反馈人确认亦未核实",
    };
  return {
    step: "acceptance",
    state: "pending",
    fact: `验收任务完成 ${counts}`,
    reason: "验收任务未完成，反馈人确认亦未核实",
  };
}

function closeStep(input: StoryLifecycleInput): StoryLifecycleStep {
  if (input.status !== "closed")
    return {
      step: "close",
      state: "pending",
      fact: `未关闭（禅道状态为${statusName(input.status)}）`,
    };
  const closedReason = input.closedReason?.trim().toLowerCase() ?? "";
  if (Object.hasOwn(closeReasonLabels, closedReason))
    return {
      step: "close",
      state: "cancelled",
      fact: `已关闭（${closeReasonLabels[closedReason]}）`,
      reason: "取消类关闭不计为完工或验收",
    };
  if (!input.tasksComplete)
    return {
      step: "close",
      state: "unverified",
      fact: "已关闭（完成证据待核实）",
      reason: "任务读取不完整，无法核实关闭时的阶段证据",
    };
  if (input.hasUnknownTasks)
    return {
      step: "close",
      state: "unverified",
      fact: "已关闭（完成证据待核实）",
      reason: "存在无法识别阶段的任务，关闭证据待核实",
    };
  const incomplete = input.stages.filter(
    ({ required, state }) => required && state !== "done",
  );
  if (incomplete.length)
    return {
      step: "close",
      state: "unverified",
      fact: "已关闭（完成证据不足）",
      reason: `关闭时${incomplete.map(({ stage }) => stageName(stage)).join("、")}阶段尚未完成`,
    };
  if (
    input.category === "design" &&
    (!input.relationsComplete || !input.relatedFeatures.length)
  )
    return {
      step: "close",
      state: "unverified",
      fact: "已关闭（完成证据不足）",
      reason: input.relationsComplete
        ? "未核实关联研发需求，设计类需求移交证据不足"
        : "关联读取不完整，无法核实设计需求的移交证据",
    };
  return { step: "close", state: "done", fact: "已关闭" };
}

export function storyLifecycleProgress(
  input: StoryLifecycleInput,
): StoryLifecycleStep[] {
  return [
    raiseStep(input),
    handoffStep(input),
    decomposeStep(input),
    finishStep(input),
    acceptanceStep(input),
    closeStep(input),
  ];
}
