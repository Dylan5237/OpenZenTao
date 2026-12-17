import { icon } from "./meridian-icons.js";
import {
  createMeridianShell,
  managementSectionsFor,
  notificationAdminSections,
  workGroup,
} from "./meridian-shell.js";
import { beginSkeleton, skeletonBlock } from "./skeleton.js";
import { querySkeleton, roleOptionsSkeleton } from "./portal-skeleton.js";
import { renderPersonalHome, renderAgenda } from "./personal-home.js";
import { sectionsFor as prototypeSections } from "./review-page.js";
import { feedbackEnabled, mountFeedback } from "./workbench-feedback.js";

// 入口来自会话中的一项完整授权。禁止将甲职责的功能与乙职责的产品范围拼接。
const dashboardLabels = {
  FB: "我的反馈",
  DS: "设计进展",
  DM: "团队评审",
  RD: "研发任务",
  RM: "研发接收",
  QA: "测试进展",
  PM: "产品计划",
  PJ: "项目进展",
};
export function sectionsFor(role, readOnly = false, serverMode = false) {
  const has = (name) => role.actions.includes(name);
  return prototypeSections(role, readOnly, serverMode).filter(({ id }) => {
    switch (id) {
      case "home":
        return true;
      case "workbench":
        return has("get_my_work");
      case "intake":
        return has("create_story");
      case "stories":
        return has("query_stories") && has("get_story_progress");
      case "schedule":
        return has("get_monthly_dev_queue") || has("get_member_schedule");
      case "release-risks":
        return has("get_plan_progress") || has("scan_workflow_risks");
      default:
        return false;
    }
  });
}

// 多职责账号只有一个首页。各业务页使用能办理对应事务的职责，原有专属看板按业务名称保留。
export function accountSections(identity) {
  const choices = (identity?.roles ?? []).flatMap((role) =>
    sectionsFor(
      role,
      Boolean(identity.readOnly),
      Boolean(identity.serverMode),
    ).map((section) => ({ ...section, roleId: role.id, role })),
  );
  const result = [];
  for (const id of [
    "home",
    "workbench",
    "intake",
    "stories",
    "schedule",
    "release-risks",
  ]) {
    const available = choices.filter((s) => s.id === id);
    if (!available.length) continue;
    if (id === "workbench" && available.length > 1) {
      for (const section of available)
        result.push({
          ...section,
          id: "workbench:" + section.roleId,
          view: "workbench",
          label: dashboardLabels[section.roleId],
        });
      continue;
    }
    const preference =
      {
        home: ["DM", "DS", "RM", "RD", "QA", "PM", "PJ", "FB"],
        intake: ["DM", "DS", "RD", "FB"],
        stories: ["DM", "DS", "RM"],
        schedule: ["RM", "DM", "PJ", "PM", "RD", "QA", "DS"],
        "release-risks": ["PM", "PJ", "RM"],
      }[id] ?? [];
    const candidates =
      id === "home" &&
      available.some((s) => s.role.actions.includes("get_my_work"))
        ? available.filter((s) => s.role.actions.includes("get_my_work"))
        : available;
    const section =
      preference
        .map((r) => candidates.find((s) => s.roleId === r))
        .find(Boolean) ?? candidates[0];
    result.push(id === "home" ? { ...section, label: "首页" } : section);
    if (
      id === "home" &&
      section.roleId !== "FB" &&
      section.role.actions.includes("get_my_work")
    )
      result.push({ ...section, id: "agenda", label: "我的日程" });
  }
  return result;
}
const notificationSectionIds = new Set(
  notificationAdminSections.map(({ id }) => id),
);

function notificationSectionFromLocation() {
  const location = new URL(window.location.href);
  const id = location.hash.slice(1) || location.searchParams.get("view");
  if (id === "notification-admin") return "notify-overview";
  return notificationSectionIds.has(id) ? id : undefined;
}

const roleHome = {
  FB: {
    title: "我提出的需求",
    description: "查看自己反馈的事项、处理进展和回执。",
    groups: ["raised"],
  },
  DM: {
    title: "待接收与评审",
    description: "查看需要设计评审、接收或继续跟进的需求。",
    groups: ["action", "waiting_ready"],
  },
  DS: {
    title: "设计维护与交付",
    description: "跟踪自己维护的需求，以及可以开始的验收和交付。",
    groups: ["maintained", "can_start"],
  },
  RM: {
    title: "接收与研发就绪",
    description: "查看待接收的需求、未就绪的事项和需要处理的任务。",
    groups: ["action", "waiting_ready"],
  },
  RD: {
    title: "我的研发待办",
    description: "查看新分配、逾期和临期任务，按需求查看研发范围。",
    groups: ["action", "new"],
  },
  QA: {
    title: "测试就绪",
    description: "查看可开测、即将开测和待处理的事项。",
    groups: ["can_start", "action"],
  },
  PM: {
    title: "月度计划与发布",
    description: "查看计划交付、版本门禁、承诺和迭代指标。",
    view: "plan",
  },
  PJ: {
    title: "迭代与承诺",
    description: "查看迭代指标、月度承诺和计划完成情况。",
    view: "iteration",
  },
};

const roleResponsibilities = {
  FB: "反馈业务需求，跟进本人提出的事项。",
  PM: "跟进月度计划和版本发布，登记门禁例外。",
  PJ: "核对迭代、月度承诺和成员排期。",
  DM: "评审、指派和移交设计需求，安排设计任务。",
  DS: "维护设计需求，跟踪验收与交付。",
  RM: "接收研发需求，安排排期和指派，跟进挪月和收尾。",
  RD: "处理研发待办，核对需求范围与验收条件。",
  QA: "核对可开测需求，跟进测试事项与风险。",
};

const textField = (name, label, placeholder) => ({ name, label, placeholder });
const select = (name, label, options) => ({ name, label, options });
const number = (name, label, min = 1, step = 1) => ({
  name,
  label,
  type: "number",
  min,
  step,
});
const date = (name, label) => ({ name, label, type: "date" });
const checkbox = (name, label) => ({ name, label, type: "checkbox" });

const product = textField("product", "产品", "名称或编号");
const team = textField("team", "团队", "名称或代号");
const moduleField = textField("module", "模块", "名称、路径或编号");
const plan = textField("plan", "计划", "名称或编号");
const members = textField("members", "成员账号", "多个账号用逗号隔开");
const version = textField("version", "版本", "禅道版本标识");

const reads = {
  get_my_work: {
    label: "我的工作",
    fields: [number("horizonDays", "临期窗口（工作日）", 0)],
  },
  query_stories: {
    label: "需求查询",
    description: "按关键词、范围或登记时间查找禅道需求。",
    fields: [
      textField("keyword", "关键词", "需求标题或关键词"),
      product,
      moduleField,
      plan,
      version,
      select("category", "需求类别", [
        ["", "全部"],
        ["design", "设计"],
        ["feature", "研发"],
      ]),
      select("type", "记录类型", [
        ["", "全部"],
        ["story", "需求"],
        ["requirement", "来源需求"],
      ]),
      select("role", "关联方式", [
        ["", "不限"],
        ["maintainer", "维护人"],
        ["receiver", "接收人"],
        ["raised", "提出者"],
        ["assigned", "当前处理人"],
      ]),
      textField("who", "关联人", "账号、姓名或角色"),
      date("openedFrom", "登记日期起"),
      date("openedTo", "登记日期止"),
      number("limit", "最多返回条数"),
    ],
  },
  get_story_progress: {
    label: "需求进展",
    description: "用需求编号或来源编号核对进展、阶段和待办。",
    fields: [
      select("lookup", "查找方式", [
        ["storyId", "需求编号"],
        ["intakeId", "提需回执编号"],
        ["requirementId", "来源需求编号"],
      ]),
      {
        ...number("storyId", "需求编号"),
        when: ["lookup", "storyId"],
        required: true,
      },
      {
        ...textField("intakeId", "提需回执编号"),
        when: ["lookup", "intakeId"],
        required: true,
      },
      {
        ...number("requirementId", "来源需求编号"),
        when: ["lookup", "requirementId"],
        required: true,
      },
      select("view", "内容范围", [
        ["full", "完整进展"],
        ["dev", "研发范围与验收"],
      ]),
      select("format", "显示方式", [
        ["data", "工作台明细"],
        ["card", "可转发进度卡"],
      ]),
    ],
  },
  get_team_work: {
    label: "团队工作",
    description: "查看团队或指定成员的未完成、逾期和临期任务。",
    fields: [
      team,
      members,
      product,
      select("view", "任务范围", [
        ["overdue", "逾期"],
        ["due_soon", "临期"],
        ["all_open", "全部未完成"],
      ]),
      select("groupBy", "分组", [
        ["member", "按成员"],
        ["story", "按需求"],
        ["execution", "按迭代"],
      ]),
    ],
  },
  get_member_schedule: {
    label: "成员排期",
    description: "查看所选月份禅道可见的排期，可按预计工时试算人选。",
    fields: [
      textField("members", "成员姓名或账号", "多人用逗号隔开"),
      select("bucket", "汇总方式", [
        ["week", "按周"],
        ["day", "按日"],
      ]),
      number("estimateHours", "拟增任务预计工时", 0, "any"),
      date("earliestStart", "最早开始日期"),
      date("deadline", "预计截止日期"),
    ],
  },
  get_plan_progress: {
    label: "计划与交付",
    fields: [
      select("view", "管理视图", [
        ["plan", "计划交付"],
        ["release", "发布门禁"],
        ["commitment", "月度承诺"],
        ["iteration", "迭代指标"],
      ]),
      product,
      { ...plan, when: ["view", "plan"] },
      {
        ...version,
        label: "发布版本（必填）",
        placeholder: "如 V1.0.0",
        required: true,
        when: ["view", "release"],
      },
      {
        ...textField("execution", "迭代", "名称或编号"),
        when: ["view", "iteration"],
      },
      {
        ...select("groupBy", "分组", [
          ["owner", "按负责人"],
          ["module", "按模块"],
          ["progress", "按进展"],
        ]),
        when: ["view", "plan"],
      },
    ],
  },
  get_monthly_dev_queue: {
    label: "月度研发队列",
    description: "查看待接收、开发中、结转和计划与迭代衔接情况。",
    fields: [team, checkbox("includeNotReady", "同时显示未就绪需求")],
  },
  scan_workflow_risks: {
    label: "流程风险",
    description: "按范围核对流程风险、命中依据和处理建议。",
    fields: [
      product,
      team,
      moduleField,
      select("minSeverity", "最低严重程度", [
        ["info", "提示"],
        ["low", "低"],
        ["medium", "中"],
        ["high", "高"],
      ]),
      select("groupBy", "分组", [
        ["rule", "按规则"],
        ["owner", "按负责人"],
        ["story", "按需求"],
      ]),
      textField("rules", "风险规则", "如 R02，多个用逗号隔开"),
      checkbox("mine", "仅看与我相关的风险"),
    ],
  },
};

const writes = {
  import_stories: {
    label: "批量导入草稿",
    description: "逐行检查草稿，预览后确认导入。",
  },
  create_story: {
    label: "提出需求",
    description: "填写实际背景、范围和验收条件，先查看操作预览。",
  },
  assign_story: {
    label: "指派需求",
    description: "核对需求编号和接收人的账号。",
  },
  decompose_stories: {
    label: "拆解任务",
    description: "按角色适用的模板预览阶段任务。",
  },
  handoff_story: {
    label: "需求移交",
    description: "核对移交方式、接收人和本次实现范围。",
  },
  reschedule_story: {
    label: "需求挪月",
    description: "说明拟调整月份和变更原因。",
  },
  close_stories: {
    label: "关闭与收尾",
    description: "核对待关闭需求或清理范围。",
  },
  set_story_meta: {
    label: "登记门禁例外",
    description: "填写已确认的例外原因，查看登记预览。",
  },
};

export function navigationFor(role, readOnly = false) {
  return [...new Set(role.actions)].flatMap((tool) => {
    if (Object.hasOwn(reads, tool))
      return [{ tool, label: reads[tool].label, kind: "read" }];
    if (!readOnly && Object.hasOwn(writes, tool))
      return [{ tool, label: writes[tool].label, kind: "write" }];
    return [];
  });
}

export function aggregatedNavigation(roles, readOnly = false) {
  const items = roles.flatMap((role) =>
    navigationFor(role, readOnly).map((item) => ({
      ...item,
      roleId: role.id,
      roleLabel: role.label,
    })),
  );
  const counts = new Map();
  for (const item of items)
    counts.set(item.tool, (counts.get(item.tool) ?? 0) + 1);
  return items.map((item) => ({
    ...item,
    shared: (counts.get(item.tool) ?? 0) > 1,
  }));
}

// 工作入口按实际办理范围去重，每个入口始终携带完整的单项授权。
function actionScope(tool, role) {
  const id = role.id;
  if (Array.isArray(role.products)) return "产品 #" + role.products.join("、#");
  switch (tool) {
    case "get_my_work":
      return roleHome[id]?.title;
    case "create_story":
      return id === "FB" ? "提诉求" : id === "RD" ? "补录需求" : "登记需求";
    case "get_story_progress":
    case "query_stories":
      return id === "FB" ? "我的反馈" : "可见需求";
    case "get_team_work":
      return id === "RD" ? "我的未完成任务" : "团队任务";
    case "get_member_schedule":
      return ["QA", "RD"].includes(id) ? "我的排期" : "团队排期";
    case "get_plan_progress":
      return ["PM", "PJ"].includes(id) ? "计划与交付" : "发布门禁";
    case "scan_workflow_risks":
      return ["DM", "DS", "RD", "QA"].includes(id) ? "我的风险" : "团队风险";
    case "decompose_stories":
      return id === "RM" ? "研发拆解" : "设计拆解";
    default:
      return "可见范围";
  }
}

const personalEntryDescriptions = {
  我的未完成任务: "按需求或迭代查看分配给自己的未完成任务",
  我的排期: "按周或按日查看自己的计划和工作量",
  发布门禁: "核对当前可见版本的发布条件和未完成事项",
  我的风险: "查看与本人有关的逾期、阻塞和待协调事项",
};
export function accountNavigation(roles, readOnly = false) {
  const order = ["DM", "RM", "PM", "PJ", "RD", "QA", "DS", "FB"];
  const sorted = [...roles].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
  );
  const entries = new Map();
  for (const item of aggregatedNavigation(sorted, readOnly)) {
    const role = sorted.find((r) => r.id === item.roleId);
    const scopeLabel = actionScope(item.tool, role);
    const key = item.tool + "/" + scopeLabel;
    if (!entries.has(key)) entries.set(key, { ...item, scopeLabel });
  }
  const list = [...entries.values()];
  return list.map((item) => {
    const shared = list.some(
      (other) => other !== item && other.tool === item.tool,
    );
    const summary = personalEntryDescriptions[item.scopeLabel];
    return !shared && summary
      ? { ...item, shared, label: item.scopeLabel, summary }
      : { ...item, shared };
  });
}

export function initialAction(role) {
  const items = navigationFor(role);
  const preferred = roleHome[role.id]?.view
    ? "get_plan_progress"
    : "get_my_work";
  return items.find(({ tool }) => tool === preferred)?.tool ?? items[0]?.tool;
}

function defaults(tool, role) {
  switch (tool) {
    case "get_story_progress":
      if (role === "RD") return { view: "dev" };
      if (role === "FB") return { format: "card" };
      return {};
    case "get_plan_progress":
      if (!["PM", "PJ"].includes(role)) return { view: "release" };
      return { view: roleHome[role]?.view ?? "plan" };
    case "get_team_work":
      return role === "RD" ? { view: "all_open" } : {};
    case "get_monthly_dev_queue":
      return { includeNotReady: true };
    default:
      return {};
  }
}

function listed(value) {
  return (value ?? "")
    .split(/[,，、\n]/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function readFields(tool, role) {
  return reads[tool].fields.filter(({ name }) => {
    if (["DM", "DS", "QA", "RD"].includes(role) && name === "mine")
      return false;
    if (
      tool === "get_team_work" &&
      role === "RD" &&
      ["team", "members", "view"].includes(name)
    )
      return false;
    if (
      tool === "get_member_schedule" &&
      ["RD", "QA"].includes(role) &&
      [
        "members",
        "team",
        "estimateHours",
        "earliestStart",
        "deadline",
      ].includes(name)
    )
      return false;
    return (
      role !== "FB" ||
      tool !== "query_stories" ||
      !["role", "who"].includes(name)
    );
  });
}

export function schedulePreset(role, teams, members) {
  if (!["PM", "PJ"].includes(role) || members?.length) return;
  const visible = teams?.filter((team) => team.members.length) ?? [];
  if (visible.length === 1) return visible[0];
}

export function buildReadInput(tool, role, values = {}) {
  const input = defaults(tool, role);
  const lookup = values.lookup || "storyId";
  if (
    tool === "get_story_progress" &&
    !["storyId", "intakeId", "requirementId"].includes(lookup)
  )
    return null;
  if (tool === "get_plan_progress" && !["PM", "PJ"].includes(role))
    values = { ...values, view: "release" };
  const selections = { ...input, ...values, lookup };
  for (const field of readFields(tool, role)) {
    const { name, type, min, step, when, required } = field;
    if (name === "lookup" || (when && selections[when[0]] !== when[1]))
      continue;
    const value = values[name]?.trim();
    if (!value) {
      if (required) return null;
      continue;
    }
    if (type === "number") {
      const parsed = Number(value);
      if (
        !Number.isFinite(parsed) ||
        parsed < min ||
        (step === 1 && !Number.isSafeInteger(parsed))
      )
        return null;
      input[name] = parsed;
    } else if (type === "checkbox") {
      input[name] = value === "true";
    } else {
      input[name] = value;
    }
  }
  if (tool === "get_my_work") {
    return { ...input, groups: roleHome[role]?.groups, markSeen: false };
  }
  if (tool === "scan_workflow_risks") {
    const { product, team, module, month, mine, rules, ...options } = input;
    const scope = Object.fromEntries(
      Object.entries({
        product,
        team,
        module,
        month,
        mine: ["QA", "DS", "DM", "RD"].includes(role) ? true : mine,
      }).filter(([, value]) => value !== undefined),
    );
    const ruleList = listed(rules);
    return {
      ...options,
      scope,
      ...(ruleList.length ? { rules: ruleList } : {}),
    };
  }
  if (tool === "get_member_schedule") {
    const { estimateHours, earliestStart, deadline, members, ...options } =
      input;
    if ((estimateHours === 0 || earliestStart || deadline) && !estimateHours)
      return null;
    const newTask =
      estimateHours === undefined
        ? undefined
        : {
            estimateHours,
            ...(earliestStart && { earliestStart }),
            ...(deadline && { deadline }),
          };
    const memberList = listed(members);
    return {
      ...options,
      format: "table",
      ...(memberList.length ? { members: memberList } : {}),
      ...(newTask ? { newTask } : {}),
    };
  }
  if (tool === "get_team_work" && input.members) {
    const entries = listed(input.members);
    if (entries.length) input.members = entries;
    else delete input.members;
  }
  return input;
}

class StalePortalRequest extends Error {
  constructor() {
    super("此页面已失效，请回到当前工作区重新操作。");
    this.name = "StalePortalRequest";
  }
}

async function requestJson(
  send,
  url,
  { body, account, launch, csrfToken, signal, json = false } = {},
) {
  const headers = { Accept: "application/json" };
  if (account !== undefined)
    headers["X-Bzt-Account"] = encodeURIComponent(account);
  if (launch) headers["X-Bzt-Launch"] = launch;
  if (csrfToken) headers["X-Bzt-Csrf"] = csrfToken;
  if (body !== undefined || json) headers["Content-Type"] = "application/json";
  // 确认和改期可能已经在禅道生效。断网或网关返回非 JSON 时不能建议再次提交。
  const lostResponse =
    body?.tool === "confirm_operation"
      ? "未收到执行结果。请先按原操作编号查询回执，不要重复提交。"
      : url === "/api/tasks/deadline-adjust"
        ? "未收到改期结果。请先核对原任务的截止日期和调整记录，不要重复提交。"
        : "未能连接工作台，请检查网络连接后重试。";
  const options = {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    // 仅保留同源校验所需的来源，避免发送业务路径和查询参数。
    ...(url === "/api/workbench-feedback" && { referrerPolicy: "origin" }),
    cache: "no-store",
    headers,
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  let response;
  try {
    response = await send(url, options);
  } catch (error) {
    if (signal?.aborted || !(error instanceof TypeError)) throw error;
    throw new Error(lostResponse);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw Object.assign(new Error(data?.message || lostResponse), {
      status: response.status,
      code: data?.code,
      details: data?.details,
    });
  }
  return data;
}

export function takeLaunchFragment(location, history) {
  if (!location.hash.startsWith("#launch=")) return undefined;
  const launch = new URLSearchParams(location.hash.slice(1)).get("launch");
  if (!launch) return undefined;
  const url = new URL(location.href);
  url.hash = "";
  history.replaceState(history.state, "", url.href);
  return launch;
}

export function resolveDeadlineLocationAction(location, identity) {
  const isDeadlineHash = location.hash === "#task-deadline";
  const isDeadlineQuery = location.searchParams.get("view") === "task-deadline";
  if ((!isDeadlineHash && !isDeadlineQuery) || !identity) {
    return { kind: "none" };
  }
  if (!identity.taskDeadlineAdjust) {
    return { kind: "denied", message: "当前账号或环境未开通改期入口。" };
  }
  const rawId = location.searchParams.get("taskId");
  const taskId =
    rawId &&
    /^[1-9]\d{0,9}$/u.test(rawId) &&
    Number.isSafeInteger(Number(rawId))
      ? Number(rawId)
      : undefined;
  return { kind: "open", taskId };
}

export function clearDeadlineLocation(location, history) {
  const url = new URL(location.href);
  let changed = false;
  if (url.hash === "#task-deadline") {
    url.hash = "";
    url.searchParams.delete("taskId");
    changed = true;
  }
  if (url.searchParams.get("view") === "task-deadline") {
    url.searchParams.delete("view");
    url.searchParams.delete("taskId");
    changed = true;
  }
  if (changed && history?.replaceState) {
    history.replaceState(history.state, "", url.href);
  }
  return changed;
}

export function clearNotificationPreviewLocation(location, history) {
  const url = new URL(location.href);
  if (url.hash === "#notifications-preview") url.hash = "";
  if (url.searchParams.get("view") === "notifications-preview")
    url.searchParams.delete("view");
  if (url.href !== location.href && history?.replaceState)
    history.replaceState(history.state, "", url.href);
}

export function aboutModeText(identity) {
  if (identity.readOnly) return "集中只读工作台";
  if (identity.instanceId) return "团队集中工作台";
  return "本机门户（已冻结新功能，请迁移至团队集中工作台）";
}

export function loginModeNoteText(info, canSetBaseUrl, needsBaseUrl) {
  if (Array.isArray(info?.instances)) {
    return info.readOnly
      ? "查看个人待办和协作进度，也可以在本页起草需求。工作台只读，正式操作请在禅道按本人权限办理。"
      : "当前为团队集中工作台，请使用本人禅道账号登录。";
  }
  if (canSetBaseUrl || !needsBaseUrl) {
    return "本机门户（已冻结新功能，仅作兼容过渡）；凭据仅用于连接当前禅道实例，请逐步迁移至团队集中工作台。";
  }
  return undefined;
}

export function watchLaunchFragment(browser, onLaunch) {
  browser.addEventListener("hashchange", () => {
    const launch = takeLaunchFragment(browser.location, browser.history);
    if (launch) onLaunch(launch);
  });
}

function launchDenied(error) {
  return error.status === 403 && error.code === "PERMISSION_DENIED";
}

export async function initializePortalSession(session, launch) {
  await session.restore();
  if (session.identity) return {};
  let startup;
  try {
    startup = await session.startup(launch);
  } catch (error) {
    if (!launch || !launchDenied(error)) throw error;
    return { startup: await session.startup(), launchRejected: true };
  }
  if (!launch || !startup.hasSavedLogin) return { startup };
  try {
    await session.loginSaved(launch);
  } catch (error) {
    if (error.name === "StalePortalRequest") throw error;
    if (launchDenied(error))
      return { startup: await session.startup(), launchRejected: true };
    return { startup, savedFailed: true };
  }
  return { startup };
}

export function createPortalSession(send = fetch) {
  let version = 0;
  let identity = null;
  let role;
  let localDraft = {};
  // 与工作区共用失效边界，不在浏览器存储、地址栏或会话请求中留下草稿。
  function discardDraft() {
    for (const key of Object.keys(localDraft)) delete localDraft[key];
    localDraft = {};
  }

  function invalidate() {
    discardDraft();
    identity = null;
    role = undefined;
    return ++version;
  }

  function setIdentity(next, preferred) {
    discardDraft();
    identity = next;
    const retained =
      identity.account === preferred?.account &&
      (identity.instanceId ?? "") === (preferred?.instanceId ?? "")
        ? identity.roles.find(({ id }) => id === preferred.role)
        : undefined;
    role =
      retained ??
      (identity.serverMode === true
        ? identity.roles.find(({ id }) => id !== "FB")
        : undefined) ??
      identity.roles[0];
  }

  async function load(url, body, preferred) {
    const attempt = invalidate();
    let next;
    try {
      next = await requestJson(send, url, { body });
    } catch (error) {
      if (version !== attempt) throw new StalePortalRequest();
      if (body === undefined && error.status === 401) return;
      throw error;
    }
    if (version !== attempt) throw new StalePortalRequest();
    setIdentity(next, preferred);
  }

  return {
    get localDraft() {
      return identity?.readOnly ? localDraft : undefined;
    },
    get identity() {
      return identity;
    },
    get role() {
      return role;
    },
    restore() {
      return load("/api/session", undefined, {
        account: identity?.account,
        instanceId: identity?.instanceId,
        role: role?.id,
      });
    },
    async sync() {
      const before = version;
      let next;
      try {
        next = await requestJson(send, "/api/session");
      } catch (error) {
        if (error.status !== 401) throw error;
        next = null;
      }
      if (
        before !== version ||
        JSON.stringify(next) === JSON.stringify(identity)
      )
        return "unchanged";
      const retained =
        next?.account === identity?.account &&
        (next?.instanceId ?? "") === (identity?.instanceId ?? "")
          ? next?.roles.find(({ id }) => id === role?.id)
          : undefined;
      // 集中工作台展示所有已授予的入口。任一职责、范围或管理权限改变后旧表单均不可继续使用。
      const preserveForm =
        retained &&
        JSON.stringify(retained.actions) === JSON.stringify(role.actions) &&
        (!next.serverMode ||
          (JSON.stringify(next.roles) === JSON.stringify(identity.roles) &&
            [
              "readOnly",
              "peopleAdmin",
              "notificationAdmin",
              "taskDeadlineAdjust",
              "notificationPreview",
              "workbenchFeedback",
              "csrfToken",
            ].every((key) => next[key] === identity[key])));
      identity = next;
      role =
        retained ??
        (next?.serverMode === true
          ? next.roles.find(({ id }) => id !== "FB")
          : undefined) ??
        next?.roles[0];
      if (preserveForm) return "roles";
      discardDraft();
      ++version;
      return "workspace";
    },
    startup(launch) {
      return requestJson(send, "/api/startup", { launch });
    },
    login(account, password, { baseUrl, launch, instanceId } = {}) {
      return load("/api/login", {
        account,
        password,
        ...(instanceId && { instanceId }),
        ...(baseUrl && { baseUrl }),
        ...(launch && { launch }),
      });
    },
    loginSaved(launch) {
      return load("/api/login", { launch, saved: true });
    },
    async saveRoles(roles, revision) {
      if (!identity?.roleSetup)
        throw Object.assign(new Error("当前账号无法设置职责。"), {
          code: "PERMISSION_DENIED",
        });
      const account = identity.account;
      const instanceId = identity.instanceId;
      const csrfToken = identity.csrfToken;
      const before = version;
      const next = await requestJson(send, "/api/roles", {
        account,
        csrfToken,
        body: { roles, revision },
      });
      if (version !== before || next.account !== account)
        throw new StalePortalRequest();
      ++version;
      setIdentity(next, { account, instanceId, role: role?.id });
    },
    async submitFeedback(body, signal) {
      if (!feedbackEnabled(identity)) throw new StalePortalRequest();
      return requestJson(send, "/api/workbench-feedback", {
        body,
        csrfToken: identity.csrfToken,
        signal,
      });
    },
    async logout() {
      const account = identity?.account;
      const csrfToken = identity?.csrfToken;
      invalidate();
      if (account !== undefined)
        await requestJson(send, "/api/logout", {
          account,
          csrfToken,
          body: {},
        });
    },
    selectRole(id) {
      const next = identity?.roles.find((entry) => entry.id === id);
      if (!next) return false;
      if (next !== role) ++version;
      role = next;
      return true;
    },
    scope(signal, roleOverride) {
      const versionAtOpen = version;
      const accountAtOpen = identity?.account;
      const instanceAtOpen = identity?.instanceId ?? "";
      const csrfAtOpen = identity?.csrfToken;
      const roleAtOpen = roleOverride ?? role;
      const current = () =>
        Boolean(roleAtOpen && version === versionAtOpen && !signal?.aborted);
      function check() {
        if (!current()) throw new StalePortalRequest();
      }
      const execute = (body) =>
        requestJson(send, "/api/call", {
          account: accountAtOpen,
          csrfToken: csrfAtOpen,
          signal,
          body,
        });
      // CR-025 只合并同一个页面、职责和当前事件循环内发起的读取。翻页、刷新重新取证。
      const pending = [];
      async function flush() {
        const entries = pending.splice(0, 8);
        if (pending.length) globalThis.queueMicrotask(flush);
        const items = entries.filter((item) => item.body);
        const notices = entries.filter((item) => item.preview);
        const homePreview =
          notices.length > 0 &&
          items.some(
            ({ body }) =>
              body.tool === "get_my_work" &&
              body.input?.homeView === "full" &&
              body.input.markSeen === false,
          );
        try {
          check();
          if (!homePreview)
            for (const item of notices) item.resolve(item.preview());
          if (!items.length) return;
          if (items.length === 1 && !homePreview) {
            items[0].resolve(await execute(items[0].body));
            return;
          }
          const response = await execute({
            reads: items.map((item) => item.body),
            ...(homePreview && { homePreview: true }),
          });
          check();
          if (
            !Array.isArray(response?.results) ||
            response.results.length !== items.length ||
            response.results.some(
              (r) => !Number.isInteger(r?.statusCode) || !r.body,
            )
          )
            throw new Error("未收到完整的页面查询结果，请重新同步。");
          if (homePreview)
            for (const item of notices)
              item.resolve(response.homePreview ?? undefined);
          items.forEach(({ resolve, reject }, index) => {
            const { body, statusCode } = response.results[index];
            if (statusCode === 200) resolve(body);
            else
              reject(
                Object.assign(new Error(body.message || "页面数据读取失败。"), {
                  status: statusCode,
                  code: body.code,
                  details: body.details,
                }),
              );
          });
        } catch (error) {
          for (const item of entries) item.reject(error);
        }
      }
      function sendCall(body) {
        if (
          !identity?.readBatch ||
          body.readMode === "cached" ||
          !Object.hasOwn(reads, body.tool)
        )
          return execute(body);
        return enqueue({ body });
      }
      function enqueue(entry) {
        return new Promise((resolve, reject) => {
          if (!pending.length) globalThis.queueMicrotask(flush);
          pending.push({ ...entry, resolve, reject });
        });
      }
      return {
        current,
        async homePreview(preview) {
          check();
          if (
            !identity?.readBatch ||
            !identity.homePreviewBatch ||
            !identity.notificationPreview ||
            roleAtOpen.id === "FB"
          )
            return preview();
          const result = await enqueue({ preview });
          check();
          return result;
        },
        async intakeCatalog() {
          check();
          const result = await requestJson(send, "/api/intake/catalog", {
            csrfToken: csrfAtOpen,
            account: accountAtOpen,
            signal,
          });
          check();
          return result;
        },
        async refreshIfRevoked() {
          check();
          const latest = await requestJson(send, "/api/session", { signal });
          check();
          if (
            latest.account !== accountAtOpen ||
            (latest.instanceId ?? "") !== instanceAtOpen
          ) {
            throw Object.assign(new Error("登录账号已切换。"), {
              status: 409,
              code: "AUTH_FAILED",
            });
          }
          if (
            latest.roles.some(({ id }) => id === roleAtOpen.id) &&
            (!latest.serverMode ||
              JSON.stringify(latest.roles) === JSON.stringify(identity.roles))
          )
            return false;
          ++version;
          setIdentity(latest);
          return true;
        },
        async call(tool, input, readMode, month) {
          check();
          if (
            !roleAtOpen.actions.includes(tool) &&
            !["confirm_operation", "get_operation"].includes(tool)
          ) {
            throw Object.assign(new Error("当前职责无权执行该操作。"), {
              code: "PERMISSION_DENIED",
            });
          }
          try {
            const result = await sendCall({
              role: roleAtOpen.id,
              tool,
              input,
              ...(readMode && { readMode }),
              ...(month && { month }),
            });
            check();
            return result;
          } catch (error) {
            check();
            // 只读快照失效需提示重新读取，不能被各页面当成无权或空结果。
            if (
              Object.hasOwn(reads, tool) &&
              error.status === 409 &&
              error.code === "PERMISSION_DENIED"
            )
              throw Object.assign(new Error(error.message), {
                status: error.status,
                code: "READ_SNAPSHOT_CHANGED",
              });
            throw error;
          }
        },
        async checkUpdates(section, acknowledge) {
          check();
          const result = await requestJson(send, "/api/updates", {
            account: accountAtOpen,
            csrfToken: csrfAtOpen,
            signal,
            body: {
              role: roleAtOpen.id,
              section,
              ...(acknowledge && { acknowledge }),
            },
          });
          check();
          return result;
        },
      };
    },
    deadlineScope(signal) {
      const initial = identity;
      const reader =
        initial?.roles.find(
          (r) =>
            r.id !== "FB" &&
            !Array.isArray(r.products) &&
            r.actions.includes("get_story_progress"),
        ) ??
        initial?.roles.find(
          (r) =>
            !Array.isArray(r.products) &&
            r.actions.includes("get_story_progress"),
        );
      const current = () =>
        identity === initial &&
        Boolean(initial?.taskDeadlineAdjust) &&
        !signal.aborted;
      async function request(path, body) {
        if (!current()) throw new StalePortalRequest();
        const result = await requestJson(send, path, {
          body,
          csrfToken: initial.csrfToken,
          signal,
        });
        if (!current()) throw new StalePortalRequest();
        return result;
      }
      return {
        current,
        candidates: () => request("/api/tasks/deadline-candidates"),
        ...(reader && {
          context: (taskId) =>
            request(
              "/api/tasks/deadline-context?taskId=" +
                encodeURIComponent(taskId) +
                "&role=" +
                encodeURIComponent(reader.id),
            ),
        }),
        submit: (body) => request("/api/tasks/deadline-adjust", body),
      };
    },
    notificationAdminScope(signal, { people = false } = {}) {
      const initial = identity;
      const canManageNotifications = initial?.notificationAdmin === true;
      const canManagePeople = initial?.peopleAdmin === true;
      const current = () =>
        identity === initial &&
        (canManageNotifications || (people && canManagePeople)) &&
        !signal.aborted;
      function request(path, body) {
        if (!current()) throw new Error("管理会话已结束。");
        return requestJson(send, path, {
          body,
          json: true,
          csrfToken: initial.csrfToken,
          signal,
        });
      }
      return {
        current,
        canManageNotifications,
        basicCatalog: initial?.serverMode === true,
        stateCatalog: canManageNotifications && initial?.stateCatalog === true,
        stateDirectory:
          canManageNotifications && initial?.stateDirectory === true,
        peopleDirectory:
          people && initial?.serverMode === true
            ? () => request("/api/admin/people/directory")
            : undefined,
        requestRoles(action, body) {
          if (!people || !canManagePeople)
            throw new Error("当前账号无权维护人员授权。");
          return request("/api/admin/people/" + action, body);
        },
        request(action, body) {
          if (!canManageNotifications)
            throw new Error("当前账号无权维护通知授权。");
          return request("/api/admin/notifications/" + action, body);
        },
      };
    },
    notificationPreviewScope(signal) {
      const initial = identity;
      const current = () =>
        identity === initial &&
        Boolean(initial?.notificationPreview) &&
        !signal.aborted;
      return {
        signal,
        current,
        notificationAdmin: false,
        async preview(view = "personal") {
          if (!current()) throw new StalePortalRequest();
          const result = await requestJson(
            send,
            "/api/notifications/preview?view=" +
              (view === "home" ? "home" : "personal"),
            {
              csrfToken: initial.csrfToken,
              signal,
            },
          );
          if (!current()) throw new StalePortalRequest();
          return result;
        },
      };
    },
  };
}

function make(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notice(text, error = false) {
  const message = make("p", text, error ? "notice notice-error" : "notice");
  message.setAttribute("role", error ? "alert" : "status");
  return message;
}

function queryError(tool, error) {
  if (["NOT_FOUND", "PERMISSION_DENIED"].includes(error.code))
    return make("p", "当前范围内没有可显示的结果。", "empty-inline");
  const message = notice(
    error.status ? error.message : "查询失败，请检查本机服务后重试。",
    true,
  );
  const details = error.details;
  if (!details) return message;
  const labels = new Map(
    reads[tool].fields.map(({ name, label }) => [name, label]),
  );
  for (const [key, title] of [
    ["missing", "需要补齐"],
    ["fields", "请核对字段"],
  ]) {
    if (!Array.isArray(details[key])) continue;
    const names = details[key]
      .filter((value) => typeof value === "string")
      .map((name) => labels.get(name) ?? name);
    if (names.length)
      message.append(make("small", `${title} ${names.join("、")}`));
  }
  if (Array.isArray(details.candidates)) {
    const names = details.candidates
      .map((entry) => {
        if (typeof entry === "string") return entry;
        const name = entry?.realname ?? entry?.name ?? entry?.title;
        const key = entry?.account ?? entry?.id;
        return [name, key]
          .filter(
            (value) => typeof value === "string" || typeof value === "number",
          )
          .join(" · ");
      })
      .filter(Boolean);
    if (names.length) message.append(make("small", `候选 ${names.join("、")}`));
  }
  return message;
}

function accountChanged(error) {
  return error.status === 409 && error.code === "AUTH_FAILED";
}

function queryForm(tool, role, preset = {}) {
  const form = make("form", undefined, "filter-panel");
  const grid = make("div", undefined, "filter-grid");
  const labels = [];
  const initial = { ...defaults(tool, role), ...preset };
  for (const field of readFields(tool, role)) {
    const wrapper = make(
      "label",
      undefined,
      field.type === "checkbox" ? "filter-check" : "field",
    );
    const label = make("span", field.label);
    const control = make(field.options ? "select" : "input");
    control.name = field.name;
    if (field.options) {
      for (const [value, text] of field.options) {
        if (
          !["PM", "PJ"].includes(role) &&
          tool === "get_plan_progress" &&
          field.name === "view" &&
          value !== "release"
        )
          continue;
        const option = make("option", text);
        option.value = value;
        control.append(option);
      }
    } else {
      control.type = field.type ?? "text";
      if (field.placeholder) control.placeholder = field.placeholder;
      if (field.min !== undefined) control.min = field.min;
      if (field.step !== undefined) control.step = field.step;
    }
    if (field.type === "checkbox") {
      control.value = "true";
      control.checked = initial[field.name] === true;
      wrapper.append(control, label);
      if (field.name === "includeNotReady") {
        const unchecked = make("input");
        unchecked.type = "hidden";
        unchecked.name = field.name;
        unchecked.value = "false";
        wrapper.prepend(unchecked);
      }
    } else {
      if (initial[field.name] !== undefined)
        control.value = initial[field.name];
      wrapper.append(label, control);
    }
    labels.push({ field, control, wrapper });
    grid.append(wrapper);
  }
  const sync = () => {
    for (const { field, control, wrapper } of labels) {
      const visible =
        !field.when ||
        form.elements.namedItem(field.when[0]).value === field.when[1];
      wrapper.hidden = !visible;
      control.disabled = !visible;
      control.required = visible && Boolean(field.required);
    }
  };
  const submit = make("button", "查询", "btn-primary");
  submit.type = "submit";
  const footer = make("div", undefined, "filter-actions");
  footer.append(submit);
  form.append(grid, footer);
  form.addEventListener("change", sync);
  sync();
  return { form, submit };
}

export async function readNavCounts(
  signal,
  { sections, nav, badges, viewContext, home },
) {
  const queries = [
    ["schedule", "get_monthly_dev_queue", {}],
    ["release-risks", "scan_workflow_risks", { scope: {} }],
    [
      "intake",
      "query_stories",
      {
        type: "requirement",
        unlinked: true,
        ...(sections.some((s) => s.id === "intake" && s.roleId === "DS")
          ? { role: "assigned" }
          : {}),
        limit: 1,
      },
    ],
    [
      "stories",
      "query_stories",
      { type: "story", category: "design", progress: ["待移交"], limit: 1 },
    ],
  ];
  for (const [id, tool, input] of queries) {
    if (signal.aborted) return;
    const grant = sections.find((s) => s.id === id)?.role;
    if (
      !grant ||
      grant.id === "FB" ||
      badges.has(id) ||
      !grant.actions.includes(tool)
    )
      continue;
    const target = nav.querySelector(`[data-view="${id}"]`);
    if (!target || target.disabled) continue;
    // 仅本次首页选中的同一份授权可以共用读取批次。相同职责名不代表相同产品范围。
    const ctx =
      home?.role === grant && home.current()
        ? home
        : viewContext(signal, false, grant);
    const slot = make("span", undefined, "sk-nav-slot");
    target.append(slot);
    const finish = beginSkeleton(slot, (doc) => skeletonBlock(doc, "chip"), {
      signal: ctx.signal,
      current: () => ctx.current() && !badges.has(id),
    });
    try {
      // CR-025 旧快照已禁用，导航计数直接实时读取，不先发缓存请求再补发。
      await ctx.call(tool, input);
    } catch {
      // 离开首页只取消页面请求。账号和月份仍有效时，导航独立补读一次。
      if (
        ctx === home &&
        ctx.signal.aborted &&
        !signal.aborted &&
        !badges.has(id)
      )
        await viewContext(signal, false, grant)
          .call(tool, input)
          .catch(() => {});
    } finally {
      finish();
      slot.remove();
    }
  }
}

function mountPortal(
  {
    renderRead,
    renderWrite,
    renderWorkbench,
    renderStories,
    renderCoordination,
    renderIntakeSources,
    renderLocalDraft,
    renderStoryDrawer,
    renderSchedule,
    renderReleaseRisks,
    renderTaskDeadline,
    deadlineReceiptMessage,
  },
  launch,
) {
  const byId = (id) => document.getElementById(id);
  const session = createPortalSession();
  const loginPage = byId("login-page");
  const loginForm = byId("login-form");
  const loginStatus = byId("login-status");
  const accountInput = byId("login-account");
  const passwordInput = byId("login-password");
  const instanceInput = byId("login-instance");
  const instanceField = byId("login-instance-field");
  const baseUrlInput = byId("login-base-url");
  const baseUrlField = byId("login-base-url-field");
  const launchRequired = byId("launch-required");
  const loginButton = byId("login-button");
  const startup = byId("startup");
  const portal = byId("portal-shell");
  const accountDisplay = byId("session-account");
  const toolbarDataGroup = byId("toolbar-data-group");
  const notificationPreview = byId("notification-preview-button");
  const notificationAdmin = byId("notification-admin-button");
  const reportPeriod = byId("report-period");
  const reportMonth = byId("report-month");
  const reportMonthReset = byId("report-month-reset");
  const roleSettings = byId("role-settings-button");
  const accountPopover = byId("account-popover");
  const accountMenu = byId("account-menu");
  const aboutMode = byId("about-mode");
  const loginModeNote = byId("login-mode-note");
  const nav = byId("role-nav");
  const workspace = byId("workspace");
  const sessionStatus = byId("session-status");
  const syncButton = byId("sync-data");
  const updateLabel = byId("data-update");
  const sessionUpdates =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel("bzt-portal-session")
      : undefined;
  let page;
  let overlay;
  let selectedMonth;
  let periodAccount;
  const badges = new Map();
  const badgeRevisions = new Map();
  let readRevision = 0;

  let editingRoles = false;
  let pendingLaunch;
  let currentSection = "workbench";
  let removeFeedback;
  function clearFeedback() {
    removeFeedback?.();
    removeFeedback = undefined;
  }

  function feedbackPage() {
    if (overlay?.feedbackLabel) return overlay.feedbackLabel;
    if (currentSection === "notifications-preview") return "我的企微提醒";
    return (
      [
        ...accountSections(session.identity),
        ...managementSectionsFor(session.identity),
      ].find(({ id }) => id === currentSection)?.label ?? "工作台"
    );
  }
  let currentInitial = {};
  let activeStory;
  let pendingReturnStory;
  let needsSectionRefresh = false;
  let badgeReads;
  let currentView;
  let activity;
  let activityScope;
  let activityTimer;
  let viewSavedAt;

  function currentMonth() {
    const now = new Date();
    return (
      session.identity?.dataMonth ??
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
    );
  }

  function showPeriod() {
    const baseMonth = currentMonth();
    const activeMonth = selectedMonth ?? baseMonth;
    const historical = activeMonth !== baseMonth;
    reportMonth.value = activeMonth;
    reportPeriod.classList.toggle("is-historical", historical);
    reportMonthReset.hidden = !historical;
  }

  function resetBadges() {
    badgeReads?.abort();
    badges.clear();
    badgeRevisions.clear();
    for (const badge of nav.querySelectorAll(".nav-badge, .sk-nav-slot"))
      badge.remove();
  }

  function loadBadges() {
    badgeReads = new AbortController();
    const signal = badgeReads.signal;
    // runView 已排入微任务，在首个请求提交前加入同一职责的计数。
    void readNavCounts(signal, {
      sections: accountSections(session.identity),
      nav,
      badges,
      viewContext,
      home:
        currentSection === "home" && session.identity?.readBatch
          ? currentView
          : undefined,
    });
  }

  function changeMonth(value) {
    const month = value || currentMonth();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month) || month.startsWith("0000")) {
      showPeriod();
      return;
    }
    selectedMonth = month === currentMonth() ? undefined : month;
    showPeriod();
    resetBadges();
    const { tab, ...filters } = currentInitial;
    openSection(currentSection, {
      ...filters,
      ...(tab &&
        (currentSection === "release-risks" ||
          !workspace.querySelector(
            ".management-tab-body, .daily-story-results",
          )) && { tab }),
    });
    loadBadges();
  }

  reportMonth.onchange = () => changeMonth(reportMonth.value);
  reportMonthReset.onclick = () => changeMonth(currentMonth());

  function syncToolbarGroup() {
    if (toolbarDataGroup)
      toolbarDataGroup.hidden =
        notificationSectionIds.has(currentSection) ||
        currentSection === "notifications-preview" ||
        (reportPeriod.hidden && syncButton.hidden && updateLabel.hidden);
  }

  function showDataStatus() {
    syncButton.hidden = !currentView?.canSync();
    const changed = activity?.changed === true;
    if (changed) {
      updateLabel.hidden = false;
      updateLabel.dataset.changed = "true";
      updateLabel.dataset.tone = "accent";
      updateLabel.textContent = "检测到待办有更新";
    } else if (!syncButton.hidden && viewSavedAt) {
      updateLabel.hidden = false;
      updateLabel.dataset.changed = "false";
      updateLabel.dataset.tone = "muted";
      updateLabel.textContent =
        "更新于 " +
        new Date(viewSavedAt).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        });
    } else {
      updateLabel.hidden = true;
      updateLabel.dataset.changed = "false";
      updateLabel.dataset.tone = "";
      updateLabel.textContent = "";
    }
    syncToolbarGroup();
    syncButton.title = viewSavedAt
      ? "本页最早快照：" + new Date(viewSavedAt).toLocaleString("zh-CN")
      : "从禅道同步当前页面的数据";
  }

  async function checkActivity(acknowledge) {
    if (document.hidden || !activityScope?.current() || !currentView?.canSync())
      return;
    const scope = activityScope;
    const section = currentSection.startsWith("workbench:")
      ? "workbench"
      : currentSection;
    const view = currentView;
    try {
      const next = await scope.checkUpdates(section, acknowledge);
      if (activityScope !== scope || !scope.current() || currentView !== view)
        return;
      if (next.available) activity = next;
      showDataStatus();
    } catch {
      // 后台探测失败时保留已显示的快照和提醒。
    }
  }

  syncButton.onclick = async () => {
    const view = currentView;
    if (!view?.canSync() || syncButton.disabled) return;
    const revision = activity?.revision;
    syncButton.disabled = true;
    syncButton.textContent = "同步中…";
    try {
      const result = await view.sync();
      if (currentView !== view || !view.current()) return;
      if (result?.failed || result?.retained)
        shell.toast("有数据未能同步，请稍后重试。", "warning");
      else if (result?.reads) {
        if (result.partial)
          shell.toast("已同步，禅道仍有数据缺口。", "warning");
        else shell.toast("本页数据已同步", "success");
        if (revision) void checkActivity(revision);
      }
    } catch {
      if (view.current()) shell.toast("同步失败，请稍后重试。", "warning");
    } finally {
      syncButton.disabled = false;
      syncButton.textContent = "同步本页";
    }
  };
  const sectionKey = () =>
    session.identity?.instanceId
      ? "bzt.portal.section/" +
        encodeURIComponent(session.identity.instanceId) +
        "/" +
        encodeURIComponent(session.identity.account ?? "") +
        "/" +
        (session.role?.id ?? "")
      : "bzt.portal.section/" +
        encodeURIComponent(session.identity?.account ?? "") +
        "/" +
        (session.role?.id ?? "");
  function readSavedSection() {
    try {
      const raw = sessionStorage.getItem(sectionKey());
      return raw ? JSON.parse(raw) : undefined;
    } catch {
      return undefined;
    }
  }
  function saveSection(id, initial) {
    try {
      const payload = {
        id,
        ...(typeof initial?.tab === "string" && { tab: initial.tab }),
      };
      sessionStorage.setItem(sectionKey(), JSON.stringify(payload));
    } catch {
      /* Storage may be disabled. */
    }
  }
  const sidebar = byId("sidebar");
  const closeAccountMenu = () => {
    if (accountPopover) accountPopover.hidden = true;
    accountMenu?.setAttribute("aria-expanded", "false");
  };
  const shell = createMeridianShell({
    byId,
    session,
    sectionsFor: () => accountSections(session.identity),
    openSection,
    openStory,
    openTool,
    getCurrent: () => currentSection,
    showAccount: () => {
      if (accountPopover) accountPopover.hidden = false;
      accountMenu?.setAttribute("aria-expanded", "true");
    },
    toolsFor: (role, readOnly) => navigationFor(role, readOnly),
    allToolsFor: (identity) =>
      accountNavigation(identity.roles ?? [], Boolean(identity.readOnly)),
    openRoleTool: (roleId, tool, initial) => {
      const target = session.identity?.roles.find(({ id }) => id === roleId);
      if (target) openTool(tool, initial, { role: target });
    },
    contextFor: (signal) => {
      const reader =
        session.identity?.roles.find(
          (r) =>
            r.id !== "FB" &&
            r.actions.includes("get_story_progress") &&
            r.actions.includes("query_stories"),
        ) ??
        session.identity?.roles.find(
          (r) =>
            r.actions.includes("get_story_progress") &&
            r.actions.includes("query_stories"),
        );
      return reader ? viewContext(signal, false, reader) : undefined;
    },
  });

  function openPendingLaunch() {
    if (
      !pendingLaunch ||
      session.identity ||
      !startup.hidden ||
      loginButton.disabled
    )
      return;
    launch = pendingLaunch;
    pendingLaunch = undefined;
    void restore("", true);
  }

  function discardPage() {
    shell.clear();
    closeOverlay();
    page?.abort();
    currentView = undefined;
    viewSavedAt = undefined;
    activity = undefined;
    showDataStatus();
    byId("section-tabs").replaceChildren();
    byId("section-tabs").hidden = true;
    workspace.replaceChildren();
  }

  function showRoleOptions(identity, role) {
    shell.drawAccount(identity, role);
    roleSettings.hidden = !identity.roleSetup || !role;
    reportPeriod.hidden = !role;
    syncToolbarGroup();
  }

  async function syncSession() {
    if (!startup.hidden || loginButton.disabled) return;
    const previousAccount = session.identity?.account;
    try {
      const change = await session.sync();
      if (
        editingRoles &&
        session.identity?.account === previousAccount &&
        session.identity?.roleSetup
      )
        return;
      if (change === "workspace" || (editingRoles && change === "roles")) {
        if (session.identity) showSession("本机会话已更新。");
        else await showLogin("请重新登录禅道。");
      } else if (change === "roles") {
        showRoleOptions(session.identity, session.role);
      }
    } catch {
      // 等待下一次会话信号或工具调用验证状态，避免中断正在填写的表单。
    }
  }

  function showSession(message = "", { signedIn = false } = {}) {
    clearFeedback();
    const { identity, role } = session;
    if (identity) {
      launch = undefined;
      pendingLaunch = undefined;
    }
    discardPage();
    editingRoles = false;
    startup.hidden = true;
    loginPage.hidden = Boolean(identity);
    portal.hidden = !identity;
    if (notificationPreview)
      notificationPreview.hidden = !identity?.notificationPreview;
    const managementSections = managementSectionsFor(identity);
    if (notificationAdmin) {
      notificationAdmin.hidden =
        managementSections.length === 0 || Boolean(role);
      notificationAdmin.textContent =
        identity?.notificationAdmin === true ? "通知配置管理" : "人员与授权";
    }
    loginStatus.textContent = identity ? "" : message;
    sessionStatus.textContent = identity ? message : "";
    sessionStatus.hidden = !sessionStatus.textContent;
    nav.replaceChildren();
    resetBadges();
    clearInterval(activityTimer);
    activityScope = undefined;
    activity = undefined;
    showDataStatus();
    const nextPeriodKey = identity
      ? `${identity.instanceId ?? ""}\0${identity.account}`
      : undefined;
    if (periodAccount !== nextPeriodKey) {
      selectedMonth = undefined;
      periodAccount = nextPeriodKey;
    }
    if (!identity) {
      closeAccountMenu();
      accountDisplay.textContent = "";
      if (aboutMode) aboutMode.textContent = "禅道协作工作台";
      openPendingLaunch();
      return;
    }
    accountDisplay.textContent = "当前账号 · " + identity.account;
    if (feedbackEnabled(identity)) {
      removeFeedback = mountFeedback({
        toolbar: byId("theme-button"),
        getPage: feedbackPage,
        submit: session.submitFeedback,
        expired: () => restore("反馈权限或会话已更新，请核对当前账号。"),
      });
    }
    if (aboutMode) {
      aboutMode.textContent = aboutModeText(identity);
    }
    passwordInput.value = "";
    showRoleOptions(identity, role);
    showPeriod();
    sidebar.hidden = !role && !managementSections.length;
    nav.hidden = !role;
    const requestedAdminSection = notificationSectionFromLocation();
    const allowedAdminSection = (id) =>
      managementSections.some((section) => section.id === id);
    shell.drawSidebar(identity, role);
    if (role) {
      const sections = accountSections(identity);
      // 主动登录从首页开始。刷新仍可回到原页，通知链接在下面单独处理。
      const saved =
        signedIn && identity.serverMode ? undefined : readSavedSection();
      const restored =
        saved?.id &&
        saved.id !== "intake" &&
        ((saved.id === "notifications-preview" &&
          identity.notificationPreview) ||
          allowedAdminSection(saved.id) ||
          sections.some((s) => s.id === saved.id && s.enabled))
          ? saved
          : sections[0];
      if (allowedAdminSection(requestedAdminSection))
        openSection(requestedAdminSection);
      else if (restored)
        openSection(restored.id, restored.tab ? { tab: restored.tab } : {});
      loadBadges();
      activityTimer = setInterval(() => void checkActivity(), 5 * 60_000);
    } else if (managementSections.length) {
      openSection(
        allowedAdminSection(requestedAdminSection)
          ? requestedAdminSection
          : identity.notificationAdmin
            ? "notify-policy"
            : managementSections[0].id,
      );
    } else if (identity.roleSetup) {
      showRoleSetup();
    } else {
      showEmpty(
        "当前账号尚未配置职责",
        identity.serverMode
          ? "请联系团队管理员核对账号和职责，开通后重新登录。"
          : "请让团队配置维护者在角色表中加入此账号，保存后退出并重新登录。可用 bzt config-ui 打开配置编辑器。",
      );
    }
    openDeadlineFromLocation();
    openPreviewFromLocation();
  }

  function openPreviewFromLocation() {
    const location = new URL(window.location.href);
    if (
      location.hash !== "#notifications-preview" &&
      location.searchParams.get("view") !== "notifications-preview"
    ) {
      return;
    }
    clearNotificationPreviewLocation(location, window.history);
    if (!session.identity?.notificationPreview) {
      shell.toast(
        "当前工作台未启用通知预览，可在个人待办核对任务。",
        "warning",
      );
      return;
    }
    openNotificationPreview();
  }

  function openNotificationPreview() {
    if (session.identity?.notificationPreview)
      openSection("notifications-preview");
  }

  let openedDeadlineLocation;
  function openDeadlineFromLocation() {
    const location = new URL(window.location.href);
    const action = resolveDeadlineLocationAction(location, session.identity);
    if (action.kind === "none") {
      openedDeadlineLocation = undefined;
      return;
    }
    const marker = JSON.stringify([
      session.identity.instanceId,
      session.identity.account,
      location.href,
    ]);
    if (marker === openedDeadlineLocation) return;
    openedDeadlineLocation = marker;
    if (action.kind === "denied") {
      clearDeadlineLocation(window.location, window.history);
      openedDeadlineLocation = undefined;
      shell.toast(action.message, "warning");
      return;
    }
    openDeadlineAdjust(action.taskId);
  }

  function finishDeadlineModal() {
    clearDeadlineLocation(window.location, window.history);
    openedDeadlineLocation = undefined;
  }

  function openDeadlineAdjust(taskId) {
    if (!session.identity?.taskDeadlineAdjust) return;
    closeOverlay({ preserveReturn: true });
    const dialog = make(
      "dialog",
      undefined,
      "portal-dialog task-deadline-dialog",
    );
    dialog.setAttribute("aria-label", "调整任务截止日期");
    const controller = new AbortController();
    overlay = { dialog, controller, feedbackLabel: "任务详情与改期" };
    dialog.addEventListener("close", () => {
      if (overlay?.dialog === dialog) closeOverlay();
      finishDeadlineModal();
    });
    const body = make("div", undefined, "task-deadline-body");
    dialog.append(body);
    portal.append(dialog);
    dialog.showModal();
    const scope = session.deadlineScope(controller.signal);
    void runView(
      (content, ctx) =>
        renderTaskDeadline(
          content,
          {
            ...ctx,
            ownerName: session.identity.displayName || session.identity.account,
            openStory: session.identity.roles.some((r) =>
              r.actions.includes("get_story_progress"),
            )
              ? (id) => openStory(id)
              : undefined,
            onDeadlineChanged: () => {
              if (ctx.current()) needsSectionRefresh = true;
            },
          },
          taskId,
          {
            onClose: () => {
              closeOverlay();
              finishDeadlineModal();
            },
            onAdjusted(receipt) {
              if (!scope.current()) return;
              needsSectionRefresh = true;
              closeOverlay({ readMode: "sync" });
              finishDeadlineModal();
              shell.toast(
                deadlineReceiptMessage(receipt),
                ["accepted", "simulated"].includes(receipt.notifyState)
                  ? "success"
                  : "warning",
              );
            },
          },
        ),
      body,
      scope,
    );
  }

  function showRoleSetup({ changes = new Map(), message = "" } = {}) {
    const { identity, role } = session;
    const setup = identity?.roleSetup;
    if (!setup) return;
    discardPage();
    editingRoles = true;
    sidebar.hidden = true;
    nav.hidden = true;
    reportPeriod.hidden = true;
    syncToolbarGroup();
    roleSettings.hidden = true;

    const form = make("form", undefined, "role-setup");
    const heading = make("h1", role ? "我的职责" : "选择你的职责");
    heading.tabIndex = -1;
    const hint = make("p", "可多选，只会更新当前账号的职责。", "muted");
    const options = make("fieldset", undefined, "role-options");
    options.setAttribute("aria-label", "可选择的职责");
    const selected = new Set(setup.selected);
    const locked = new Set(setup.locked);
    const controls = setup.choices.map(({ id, label }) => {
      const item = make("label", undefined, "role-option");
      const input = make("input");
      input.type = "checkbox";
      input.name = "roles";
      input.value = id;
      input.checked = locked.has(id) || (changes.get(id) ?? selected.has(id));
      const title = make("strong", label);
      const summary = make("small", roleResponsibilities[id], "muted");
      const text = make("span");
      text.append(title, summary);
      if (locked.has(id))
        text.append(make("small", "由已有测试主管职责保留。", "muted"));
      item.append(input, text);
      options.append(item);
      return input;
    });

    const actions = make("div", undefined, "role-setup-actions");
    const save = make(
      "button",
      role ? "保存职责" : "保存并进入工作台",
      "btn-primary",
    );
    save.type = "submit";
    const refresh = make("button", "重新读取职责", "btn-secondary");
    refresh.type = "button";
    refresh.hidden = true;
    const cancel = make("button", "取消", "btn-ghost");
    cancel.type = "button";
    cancel.hidden = !role;
    const status = notice(message);
    status.hidden = !message;
    actions.append(save, refresh, cancel);
    const stack = make("div", undefined, "sk-role-stack");
    const overlaySlot = make("div", undefined, "sk-role-overlay");
    stack.append(options, overlaySlot);
    form.append(heading, hint, stack, actions, status);
    workspace.append(form);
    heading.focus();

    let busy = false;
    function syncControls() {
      for (const input of controls)
        input.disabled = busy || locked.has(input.value);
      save.disabled =
        busy || (!role && !controls.some(({ checked }) => checked));
      refresh.disabled = busy;
      cancel.disabled = busy;
    }
    syncControls();
    function setStatus(text, error = false) {
      status.textContent = text;
      status.hidden = false;
      status.classList.toggle("notice-error", error);
    }
    async function run(reloading, action) {
      if (busy) return;
      busy = true;
      syncControls();
      status.textContent = "";
      status.hidden = reloading;
      const finish = reloading
        ? beginSkeleton(
            overlaySlot,
            (doc) => roleOptionsSkeleton(doc, controls.length),
            { current: () => form.isConnected },
          )
        : beginSkeleton(status, (doc) => skeletonBlock(doc, "short"), {
            current: () => form.isConnected,
          });
      try {
        await action();
      } catch (error) {
        if (!form.isConnected) return;
        setStatus(
          error.status ? error.message : "无法完成操作，请重试或重新读取职责。",
          true,
        );
        refresh.hidden = false;
      } finally {
        finish();
        busy = false;
        syncControls();
      }
    }
    options.addEventListener("change", syncControls);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const roles = controls
        .filter(({ checked }) => checked)
        .map(({ value }) => value);
      void run(false, async () => {
        await session.saveRoles(roles, setup.revision);
        if (!form.isConnected) return;
        showSession("已保存你的职责。");
        sessionUpdates?.postMessage("changed");
        workspace.querySelector("h1")?.focus();
      });
    });
    refresh.addEventListener("click", () => {
      const edits = new Map();
      for (const input of controls) {
        if (
          !locked.has(input.value) &&
          input.checked !== selected.has(input.value)
        )
          edits.set(input.value, input.checked);
      }
      void run(true, async () => {
        await session.sync();
        if (!form.isConnected) return;
        if (!session.identity) await showLogin("请重新登录禅道。");
        else if (
          session.identity.account === identity.account &&
          session.identity.roleSetup
        )
          showRoleSetup({
            changes: edits,
            message: "已读取最新职责，请核对勾选后保存。",
          });
        else showSession("本机会话已更新。");
      });
    });
    cancel.addEventListener("click", () => {
      showSession();
      roleSettings.focus();
    });
  }

  function showEmpty(title, description) {
    const panel = make("section", undefined, "empty-panel");
    const heading = make("h1", title);
    heading.tabIndex = -1;
    panel.append(heading, make("p", description, "muted"));
    workspace.append(panel);
  }

  async function showLogin(message, settings) {
    clearFeedback();
    discardPage();
    loginPage.hidden = true;
    portal.hidden = true;
    startup.hidden = false;
    try {
      const info = settings ?? (await session.startup());
      const { needsBaseUrl, account, mode, instances } = info;
      const isServer = mode === "server" && Array.isArray(instances);
      if (instanceField && instanceInput) {
        instanceField.hidden = !isServer;
        instanceInput.disabled = !isServer;
        instanceInput.required = isServer;
        if (isServer) {
          const previous = instanceInput.value;
          instanceInput.replaceChildren(
            ...instances.map(({ id, name }) => {
              const option = make("option", name || id);
              option.value = id;
              return option;
            }),
          );
          if (instances.some(({ id }) => id === previous))
            instanceInput.value = previous;
        }
      }
      const canSetBaseUrl = !isServer && needsBaseUrl && Boolean(launch);
      baseUrlField.hidden = !canSetBaseUrl;
      baseUrlInput.disabled = !canSetBaseUrl;
      baseUrlInput.required = canSetBaseUrl;
      launchRequired.hidden = isServer || !needsBaseUrl || canSetBaseUrl;
      loginForm.hidden = !launchRequired.hidden;
      if (loginModeNote) {
        const noteText = loginModeNoteText(info, canSetBaseUrl, needsBaseUrl);
        if (noteText) {
          loginModeNote.textContent = noteText;
          loginModeNote.hidden = false;
        } else {
          loginModeNote.hidden = true;
        }
      }
      if (account && !accountInput.value) accountInput.value = account;
    } catch {
      if (loginModeNote) loginModeNote.hidden = true;
      message = "无法读取本机登录设置，请刷新页面后重试。";
    }
    showSession(message);
    if (!loginPage.hidden && !loginForm.hidden)
      (accountInput.value.trim() ? passwordInput : accountInput).focus?.();
  }

  async function restore(message, launched = false) {
    clearFeedback();
    discardPage();
    loginPage.hidden = true;
    portal.hidden = true;
    startup.hidden = false;
    try {
      const result = await initializePortalSession(
        session,
        launched ? launch : undefined,
      );
      if (result.launchRejected) {
        launch = undefined;
        message = "启动链接已失效，请双击本机启动器打开新页面。";
      } else if (result.savedFailed) {
        message = "已保存的账号登录失败，请手动登录。";
      }
      if (session.identity) showSession(message);
      else await showLogin(message, result.startup);
    } catch (error) {
      if (error.name !== "StalePortalRequest")
        await showLogin("无法读取本机会话。请确认服务已启动后重试。");
    }
  }

  function setBadge(id, count, revision = ++readRevision) {
    if ((badgeRevisions.get(id) ?? 0) > revision) return;
    const target = Array.from(nav.querySelectorAll("[data-view]")).find(
      (el) => el.dataset.view === id,
    );
    if (!target || target.disabled) return;
    badgeRevisions.set(id, revision);
    if (badges.get(id) === count) return;
    badges.set(id, count);
    target.querySelector(".sk-nav-slot")?.remove();
    target.querySelector(".nav-badge")?.remove();
    if (Number.isSafeInteger(count) && count > 0)
      target.append(
        make(
          "span",
          String(count),
          "nav-badge tabular " +
            (id === "release-risks" ? "tone-danger" : "tone-accent"),
        ),
      );
  }

  function countFromReport(tool, input, report, revision) {
    if (!report?.ok || report.completeness !== "complete" || !report.data)
      return;
    const data = report.data;
    if (tool === "get_monthly_dev_queue" && !input.team && !input.month)
      setBadge("schedule", data.counts?.toReceive, revision);
    if (
      tool === "scan_workflow_risks" &&
      !input.rules &&
      !input.minSeverity &&
      !Object.keys(input.scope ?? {}).length &&
      !report.truncated
    )
      setBadge(
        "release-risks",
        data.hits?.filter((hit) => !hit.waived).length,
        revision,
      );
    if (
      tool === "query_stories" &&
      !input.who &&
      !input.keyword &&
      !input.product &&
      !input.module &&
      data.countsByProgress
    ) {
      if (input.type === "requirement" && input.unlinked)
        setBadge(
          "intake",
          Object.values(data.countsByProgress).reduce(
            (total, n) => total + n,
            0,
          ),
          revision,
        );
      if (
        input.category === "design" &&
        input.progress?.length === 1 &&
        input.progress[0] === "待移交"
      )
        setBadge("stories", data.countsByProgress["待移交"] ?? 0, revision);
    }
  }

  function closeOverlay({ preserveReturn = false, readMode } = {}) {
    const active = overlay;
    if (!active) return;
    overlay = undefined;
    activeStory = undefined;
    active.controller.abort();
    active.dialog.close();
    active.dialog.remove();
    if (!preserveReturn) {
      const returnStory = pendingReturnStory;
      const shouldRefresh = needsSectionRefresh;
      pendingReturnStory = undefined;
      needsSectionRefresh = false;
      if (
        shouldRefresh &&
        (session.role || currentSection === "notifications-preview")
      ) {
        openSection(currentSection, currentInitial, { readMode });
      }
      if (returnStory && session.role) {
        openStory(returnStory.id, returnStory.tab, returnStory.role);
      }
    }
  }

  function openOverlay(
    label,
    storyDetail,
    render,
    { provideHeader = true, createContext = viewContext } = {},
  ) {
    if (!session.role && createContext === viewContext) return;
    closeOverlay({ preserveReturn: true });
    const dialog = make(
      "dialog",
      undefined,
      storyDetail ? "portal-dialog story-modal" : "write-modal portal-dialog",
    );
    const controller = new AbortController();
    // 仅收录固定业务界面，禁止动态标题进入反馈记录。
    const feedbackLabel = [
      "起草需求",
      "需求详情",
      "提需求",
      "提诉求",
      "需求移交",
      "拆解任务",
    ].includes(label)
      ? label
      : undefined;
    overlay = { dialog, controller, feedbackLabel };
    dialog.setAttribute("aria-label", label);
    dialog.addEventListener("close", () => {
      if (overlay?.dialog === dialog) closeOverlay();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        closeOverlay();
    });
    let content = dialog;
    if (provideHeader) {
      const head = make("div", undefined, "modal-head modal-header");
      const close = make("button", undefined, "icon-btn-subtle");
      close.setAttribute("aria-label", "关闭");
      close.append(icon("X", 16));
      close.type = "button";
      close.addEventListener("click", closeOverlay);
      const heading = make("div", undefined, "modal-head-title");
      heading.append(make("strong", label));
      head.append(heading, close);
      content = make("div", undefined, "modal-body");
      dialog.append(head, content);
    }
    portal.append(dialog);
    dialog.showModal();
    runView(render, content, createContext(controller.signal));
  }

  function runView(render, content, ctx, initial) {
    return Promise.resolve()
      .then(() => ctx.current() && render(content, ctx, initial))
      .catch((error) => {
        if (ctx.current())
          content.append(
            notice(
              error.status ? error.message : "页面加载失败，请重新打开此入口。",
              true,
            ),
          );
      });
  }

  function openStory(id, tab, preferred = currentView?.role) {
    const reader = preferred?.actions.includes("get_story_progress")
      ? preferred
      : session.identity?.roles.find((r) =>
          r.actions.includes("get_story_progress"),
        );
    if (!reader) return;
    openOverlay(
      "需求详情",
      true,
      (content, ctx) => renderStoryDrawer(content, ctx, id, tab),
      {
        provideHeader: false,
        createContext: (signal) => viewContext(signal, false, reader),
      },
    );
    activeStory = { id, tab, role: reader };
  }

  function viewContext(signal, pageView = false, roleOverride) {
    const scope = session.scope(signal, roleOverride);
    const role = roleOverride ?? session.role;
    const month = selectedMonth ?? currentMonth();
    function recoverSession(error) {
      if (!scope.current()) return;
      if (error.status === 401) void restore("请重新登录禅道。");
      if (accountChanged(error)) void restore("登录账号已切换，已刷新工作台。");
    }
    let reload;
    let syncing;
    let storyChanged;
    async function refreshAccess(error) {
      if (
        scope.current() &&
        (error.status === 403 || error.code === "READ_SNAPSHOT_CHANGED")
      ) {
        try {
          if (await scope.refreshIfRevoked())
            showSession("当前职责已撤销，已刷新工作台。");
        } catch (sessionError) {
          recoverSession(sessionError);
        }
      } else {
        recoverSession(error);
      }
    }
    const call = async (name, input, mode) => {
      const revision = ++readRevision;
      const batch = Object.hasOwn(reads, name) ? syncing : undefined;
      try {
        const result = await scope.call(
          name,
          input,
          mode ?? (batch ? "sync" : undefined),
          Object.hasOwn(reads, name) ? month : undefined,
        );
        if (scope.current()) {
          if (
            !pageView &&
            name === "get_story_progress" &&
            currentSection === "home" &&
            (mode === "sync" ||
              currentView?.changedSinceHome?.(input.storyId, result))
          )
            needsSectionRefresh = true;
          if (pageView && result.snapshot?.savedAt !== undefined) {
            viewSavedAt = Math.min(
              viewSavedAt ?? Infinity,
              result.snapshot.savedAt,
            );
            showDataStatus();
          }
          if (batch) {
            batch.reads++;
            batch.failed ||= result.ok !== true;
            batch.retained ||= result.snapshot?.retained === true;
            batch.partial ||= result.completeness === "partial";
          }
          shell.date(result.scope?.asOf);
          countFromReport(name, input, result, revision);
        }
        return result;
      } catch (error) {
        if (batch) batch.failed = true;
        if (
          !pageView &&
          scope.current() &&
          name === "get_story_progress" &&
          currentSection === "home"
        )
          needsSectionRefresh = true;
        await refreshAccess(error);
        throw error;
      }
    };
    return {
      role,
      roles: session.identity.roles,
      dashboardLabel: dashboardLabels[role.id],
      navigation: accountNavigation(
        session.identity.roles,
        Boolean(session.identity?.readOnly),
      ),
      openRoleTool: (roleId, tool, initial) => {
        const target = session.identity.roles.find(({ id }) => id === roleId);
        if (!target) return;
        openTool(tool, initial, { role: target });
      },
      month,
      bindHomeSections: shell.bindHomeSections,
      isCurrentMonth: month === currentMonth(),
      readNotificationPreview:
        session.identity.notificationPreview && pageView
          ? () =>
              scope.homePreview(() =>
                session.notificationPreviewScope(signal).preview("home"),
              )
          : undefined,
      openNotificationPreview: session.identity.notificationPreview
        ? openNotificationPreview
        : undefined,
      serverMode: session.identity?.serverMode === true,
      readOnly: Boolean(session.identity?.readOnly),
      localDraft: session.localDraft,
      account: session.identity.account,
      displayName: session.identity.displayName || session.identity.account,
      releaseCalendar:
        role.id !== "FB"
          ? session.identity.releaseCalendar?.filter(({ date }) =>
              date.startsWith(month),
            )
          : undefined,
      designMaintainers:
        role.id === "DM" ? session.identity.designMaintainers : undefined,
      developmentTeams: ["DM", "PM", "PJ", "RM"].includes(role.id)
        ? session.identity.developmentTeams
        : undefined,
      intakeCatalog: session.identity.intakeCatalog,
      loadIntakeCatalog: session.identity.serverMode
        ? async () => {
            try {
              return await scope.intakeCatalog();
            } catch (error) {
              await refreshAccess(error);
              throw error;
            }
          }
        : undefined,
      current: scope.current,
      signal,
      call,
      onSync(callback, compareStory) {
        reload = callback;
        storyChanged = compareStory;
        if (pageView) showDataStatus();
      },
      changedSinceHome: (id, result) =>
        scope.current() && storyChanged?.(id, result),
      canSync: () => Boolean(reload),
      isSyncing: () => Boolean(syncing),
      async sync() {
        if (!reload || syncing || !scope.current()) return;
        const previousDate = viewSavedAt;
        viewSavedAt = undefined;
        const batch = {
          reads: 0,
          failed: false,
          retained: false,
          partial: false,
        };
        syncing = batch;
        try {
          await reload();
          return batch;
        } finally {
          if (scope.current()) {
            viewSavedAt ??= previousDate;
            showDataStatus();
          }
          syncing = undefined;
        }
      },
      navigate: (id, initial, options) =>
        openSection(
          id,
          initial,
          id === "intake" && role.actions.includes("create_story")
            ? { ...options, intakeRole: role.id }
            : options,
        ),
      openTool: (tool, initial, options) =>
        openTool(tool, initial, { ...options, role }),
      openStory: role.actions.includes("get_story_progress")
        ? (id, tab) => openStory(id, tab, role)
        : undefined,
      openDeadlineAdjust: session.identity.taskDeadlineAdjust
        ? openDeadlineAdjust
        : undefined,
      close: closeOverlay,
      toast: (message, tone) => {
        if (scope.current()) shell.toast(message, tone);
      },
      setBadge: (id, count) => {
        if (scope.current()) setBadge(id, count);
      },
      renderRead,
      tools: navigationFor(role, Boolean(session.identity?.readOnly)),
      renderWrite: (container, tool, initial, options) =>
        renderWrite(
          container,
          tool,
          call,
          role.id,
          session.identity.account,
          initial,
          {
            ...options,
            signal,
            developmentTeams:
              tool === "decompose_stories" && role.id === "RM"
                ? session.identity.developmentTeams
                : undefined,
            writeNotification: session.identity.serverMode
              ? Boolean(
                  session.identity.writeNotificationEvents?.includes(
                    {
                      handoff_story: "handoff",
                      decompose_stories: "decompose",
                      assign_story: "assign_other",
                    }[tool],
                  ),
                )
              : undefined,
          },
        ),
    };
  }

  function canReviewHandoffs(entry) {
    return (
      session.identity?.serverMode &&
      (entry.view ?? entry.id) === "workbench" &&
      ["DS", "DM"].includes(entry.roleId) &&
      entry.role.actions.includes("query_stories") &&
      entry.role.actions.includes("get_story_progress")
    );
  }
  function drawSectionTabs(routes, route, initial) {
    if (!route) return;
    const group = workGroup(route);
    if (!["team", "schedule"].includes(group)) return;
    const related = routes.filter(
      (entry) => entry.enabled && workGroup(entry) === group,
    );
    const design = related.find(canReviewHandoffs);
    const bar = byId("section-tabs");
    function addTab(entry, name, tab, active) {
      const button = make("button", name, "neon-tab");
      button.type = "button";
      if (entry.id === route.id && active)
        button.setAttribute("aria-current", "page");
      button.onclick = () => openSection(entry.id, tab ? { tab } : {});
      bar.append(button);
    }
    if (design)
      addTab(design, "交接与评审", "handoffs", initial.tab !== "design-team");
    for (const entry of related) {
      if (entry.id === "release-risks") {
        const hasPlan = entry.role.actions.includes("get_plan_progress");
        const hasRisks = entry.role.actions.includes("scan_workflow_risks");
        const risks = initial.tab === "risks" || !hasPlan;
        const plans =
          initial.tab === "plans" && ["PM", "PJ"].includes(entry.roleId);
        if (hasPlan)
          addTab(
            entry,
            ["PM", "PJ"].includes(entry.roleId) ? "版本发布" : "计划与发布",
            "release",
            !risks && !plans,
          );
        if (hasPlan && ["PM", "PJ"].includes(entry.roleId))
          addTab(entry, "计划进展", "plans", plans);
        if (hasRisks) addTab(entry, "阻塞与风险", "risks", risks);
      } else if (entry === design) {
        if (entry.roleId === "DM")
          addTab(
            entry,
            "设计分工",
            "design-team",
            initial.tab === "design-team",
          );
      } else {
        const name =
          entry.id === "schedule"
            ? "团队排期"
            : entry.id === "workbench"
              ? (dashboardLabels[entry.roleId] ?? entry.label)
              : entry.label;
        addTab(entry, name, undefined, true);
      }
    }
    bar.hidden = bar.childElementCount < 2;
  }

  function openSection(id, initial = {}, { readMode, intakeRole } = {}) {
    if (
      notificationSectionIds.has(id) &&
      !managementSectionsFor(session.identity).some(
        (section) => section.id === id,
      )
    ) {
      return;
    }
    const adminPage = notificationSectionIds.has(id);
    const personalPreview =
      id === "notifications-preview" &&
      Boolean(session.identity?.notificationPreview);
    const sections = accountSections(session.identity);
    const route =
      sections.find((section) => section.id === id) ??
      (id === "workbench"
        ? sections.find((section) => section.view === id)
        : undefined);
    if (!adminPage && !personalPreview && !route?.enabled) return;
    const requested =
      id === "intake" && intakeRole
        ? session.identity.roles.find(
            (r) => r.id === intakeRole && r.actions.includes("create_story"),
          )
        : undefined;
    if (intakeRole && !requested) return;
    if (id === "intake") {
      const role = requested ?? route.role;
      if (session.identity.readOnly) {
        // 对原有提需职责保留只在本页整理、复制草稿的能力。这里不读取目录或挂载写表单。
        return openOverlay("起草需求", false, renderLocalDraft, {
          createContext: (signal) => viewContext(signal, false, role),
        });
      }
      return openTool("create_story", initial, { role });
    }
    if (route) id = route.id;
    const changed =
      currentSection !== id ||
      currentInitial?.tab !== initial.tab ||
      initial.feedbackId !== undefined;
    discardPage();
    currentSection = id;
    if (changed || (id === "home" && !readMode)) {
      byId("work-area").scrollTop = 0;
      if (window.scrollY) window.scrollTo(0, 0);
    }
    currentInitial = initial;
    saveSection(id, initial);
    page = new AbortController();
    shell.setActiveSection(id);
    drawSectionTabs(sections, route, initial);
    if (personalPreview) {
      showDataStatus();
      const scope = session.notificationPreviewScope(page.signal);
      return runView(
        async (content, context) => {
          const { renderNotificationPreview } =
            await import("./notification-preview.js");
          if (context.current())
            await renderNotificationPreview(content, {
              ...context,
              page: true,
              openDeadline: session.identity?.taskDeadlineAdjust
                ? openDeadlineAdjust
                : undefined,
              openAdmin: session.identity?.notificationAdmin
                ? () => openSection("notify-policy")
                : undefined,
              reload: openNotificationPreview,
            });
        },
        workspace,
        scope,
      );
    }
    if (adminPage) {
      showDataStatus();
      const adminScope = session.notificationAdminScope(page.signal, {
        people: id === "notify-people",
      });
      return runView(
        async (content, scope) => {
          const { renderNotificationAdminPage } =
            await import("./notification-admin.js");
          if (scope.current())
            await renderNotificationAdminPage(content, scope, id, initial, {
              navigatePage: (targetId, opts) => openSection(targetId, opts),
              openPersonalPreview: session.identity?.notificationPreview
                ? openNotificationPreview
                : undefined,
              updateNotifyBadges: (badges) => {
                if (scope.current()) shell.updateNotifyBadges(badges);
              },
              toast: (message, tone) => {
                if (scope.current()) shell.toast(message, tone);
              },
            });
        },
        workspace,
        adminScope,
      );
    }
    const renderer = {
      home: renderPersonalHome,
      workbench:
        canReviewHandoffs(route) &&
        initial.tab !== "design-team" &&
        route === sections.find(canReviewHandoffs)
          ? renderCoordination
          : (content, ctx) => renderWorkbench(content, ctx, readMode),
      agenda: renderAgenda,
      stories: renderStories,
      schedule: renderSchedule,
      "release-risks": renderReleaseRisks,
    }[route.view ?? id];
    const ctx = viewContext(page.signal, true, requested ?? route.role);
    if (route.roleId === "FB") ctx.feedbackId = initial.feedbackId;
    if (id === "release-risks") ctx.flatTeamNavigation = true;
    activityScope = session.scope(page.signal, ctx.role);
    currentView = ctx;
    showDataStatus();
    void runView(renderer, workspace, ctx, initial).finally(() => {
      if (!ctx.current()) return;
      const timer = setTimeout(() => void checkActivity(), 3_000);
      ctx.signal.addEventListener("abort", () => clearTimeout(timer), {
        once: true,
      });
    });
  }

  function openTool(tool, initial = {}, options = {}) {
    const targetRole = options.role ?? currentView?.role ?? session.role;
    if (!targetRole?.actions.includes(tool)) return;
    if (session.identity?.readOnly && Object.hasOwn(writes, tool)) {
      shell.toast?.(
        "当前为集中只读模式，正式操作请在禅道按本人权限办理。",
        "warning",
      );
      return;
    }
    const action = reads[tool] ?? writes[tool];
    if (!action) return;
    const fromStory = activeStory;
    if (fromStory) pendingReturnStory = fromStory;
    closeOverlay({ preserveReturn: true });
    const overlayOptions = options.role
      ? {
          createContext: (signal) => viewContext(signal, false, options.role),
        }
      : {};
    openOverlay(
      tool === "create_story"
        ? targetRole.id === "FB"
          ? "提诉求"
          : "提需求"
        : tool === "handoff_story"
          ? "需求移交"
          : (accountNavigation([targetRole]).find(
              (entry) => entry.tool === tool,
            )?.label ?? action.label),
      false,
      async (body, ctx) => {
        if (Object.hasOwn(writes, tool)) {
          body.classList.add("neon-write-body");
          let catalog = ctx.intakeCatalog;
          const intake = tool === "create_story" || tool === "import_stories";
          if (intake && ctx.loadIntakeCatalog) {
            const loading = make(
              "p",
              "正在读取可用产品和模块…",
              "neon-catalog-status",
            );
            body.append(loading);
            try {
              catalog = await ctx.loadIntakeCatalog();
              if (!ctx.current()) return;
              if (catalog.completeness !== "partial") loading.remove();
              else
                loading.textContent = "产品目录未读全，可手动填写产品和模块。";
            } catch (error) {
              if (!ctx.current() || error.status === 401) return;
              if (
                ["PERMISSION_DENIED", "NOT_FOUND"].includes(error.code) ||
                error.status === 403
              ) {
                loading.textContent = "当前没有可用的提需入口。";
                return;
              }
              catalog = undefined;
              loading.textContent = "产品目录读取失败，可手动填写产品和模块。";
            }
          }
          const { mode, rawText, ...fields } = initial;
          if (tool === "create_story" && rawText && !fields.spec?.background)
            fields.spec = { ...fields.spec, background: rawText };
          return ctx.renderWrite(
            body,
            tool,
            tool === "create_story" ? fields : initial,
            {
              ...options,
              modal: true,
              inModal: true,
              intakeMode: mode === "backfill" ? "backfilled" : mode,
              intakeCatalog: catalog,
              renderSources:
                tool === "create_story" &&
                ["DS", "DM"].includes(targetRole.id) &&
                targetRole.actions.includes("query_stories")
                  ? (container, prefill) =>
                      renderIntakeSources(container, ctx, prefill)
                  : undefined,
              closeModal: () => closeOverlay(),
              onClose: () => closeOverlay(),
              openIntake:
                targetRole.id === "FB" && ctx.openStory
                  ? (intakeId) =>
                      ctx.openTool("get_story_progress", {
                        intakeId,
                        format: "card",
                      })
                  : undefined,
              openCreated: ctx.openStory
                ? (id) => {
                    pendingReturnStory = undefined;
                    closeOverlay();
                    openStory(id, "full", targetRole);
                  }
                : undefined,
              onReceipt: (receipt) => {
                options.onReceipt?.(receipt);
                if (receipt?.status === "confirmed") {
                  if (tool === "handoff_story") pendingReturnStory = undefined;
                  needsSectionRefresh = true;
                  shell.toast?.("操作已完成", "success");
                }
              },
            },
          );
        }
        renderQuery(body, ctx, tool, initial);
      },
      overlayOptions,
    );
  }

  function renderQuery(body, ctx, tool, initial) {
    const { role, call } = ctx;
    const values = { ...initial, ...initial.scope, ...initial.newTask };
    if (Array.isArray(initial.members))
      values.members = initial.members.join(", ");
    if (initial.requirementId) values.lookup = "requirementId";
    if (initial.intakeId) values.lookup = "intakeId";
    const preset =
      tool === "get_member_schedule" &&
      schedulePreset(role.id, ctx.developmentTeams, values.members);
    if (preset) values.members = preset.members.join(", ");
    const { form, submit } = queryForm(tool, role.id, values);
    if (
      tool === "get_member_schedule" &&
      form.elements.namedItem("estimateHours")
    ) {
      form.prepend(
        make(
          "p",
          (preset ? "已带出" + preset.name + "的可见成员，可修改。" : "") +
            "只查排期时，工时和日期都留空。试算新增任务时，先填工时，再选日期。",
          "panel-sub",
        ),
      );
    }
    if (
      tool === "get_team_work" &&
      ["PJ", "PM", "DM", "RM"].includes(role.id)
    ) {
      const field = form.elements.namedItem("team");
      const choices =
        ctx.developmentTeams?.filter((item) => item.members.length) ?? [];
      if (field && choices.length) {
        const list = make("datalist");
        list.id = "query-visible-teams";
        for (const choice of choices) {
          const item = make("option");
          item.value = choice.id;
          item.label = choice.name;
          list.append(item);
        }
        field.setAttribute("list", list.id);
        field.placeholder = "输入或选择团队";
        form.append(list);
        if (
          ["PJ", "PM"].includes(role.id) &&
          choices.length === 1 &&
          !field.value &&
          !values.members
        ) {
          field.value = choices[0].id;
          const people = form.elements.namedItem("members");
          people?.addEventListener(
            "input",
            () => {
              if (people.value.trim() && field.value === choices[0].id)
                field.value = "";
            },
            { once: true },
          );
        }
      }
    }
    if (tool === "get_plan_progress") {
      const version = form.elements.namedItem("version");
      const versions = new Set(
        (ctx.releaseCalendar ?? []).map((item) => item.version).filter(Boolean),
      );
      const list = make("datalist");
      list.id = "plan-release-versions";
      for (const name of versions) {
        const item = make("option");
        item.value = name;
        list.append(item);
      }
      version.setAttribute("list", list.id);
      version.placeholder = versions.size
        ? "输入或选择本月发布版本"
        : "请输入发布版本，如 V1.0.0";
      if (!version.value && versions.size === 1)
        version.value = [...versions][0];
      version.addEventListener("input", () => version.setCustomValidity(""));
      version.addEventListener("invalid", () =>
        version.setCustomValidity(
          "请填写要核对的发布版本，可在团队进展中查看版本发布。",
        ),
      );
      form.append(list);
    }
    if (tool === "query_stories" && Array.isArray(role.products)) {
      const product = form.elements.namedItem("product");
      const list = make("select");
      list.name = "product";
      list.required = true;
      for (const id of role.products) {
        const item = make("option", "产品 #" + id);
        item.value = String(id);
        list.append(item);
      }
      if (role.products.includes(Number(initial.product)))
        list.value = String(initial.product);
      product.replaceWith(list);
    }
    const refresh = make("button", "刷新结果", "btn-secondary btn-sm");
    refresh.type = "button";
    refresh.disabled = true;
    form.querySelector(".filter-actions").append(refresh);
    if (
      tool === "get_my_work" &&
      role.id === "QA" &&
      role.actions.includes("scan_workflow_risks")
    ) {
      const gaps = make(
        "button",
        "核对我负责的漏测和等待项",
        "btn-secondary btn-sm",
      );
      gaps.type = "button";
      gaps.addEventListener("click", () => {
        if (ctx.current())
          ctx.openTool("scan_workflow_risks", {
            scope: { mine: true },
            rules: ["R02"],
          });
      });
      form.querySelector(".filter-actions").append(gaps);
    }
    const results = make("section", undefined, "view-results");
    results.setAttribute("aria-label", "查询结果");
    body.append(form, results);
    let lastInput;
    let busy = false;
    async function run(input, mode) {
      if (busy || !ctx.current()) return;
      lastInput = input;
      busy = true;
      submit.disabled = true;
      refresh.disabled = true;
      const finish = beginSkeleton(
        results,
        (doc) => querySkeleton(doc, tool, input),
        ctx,
      );
      try {
        const result = await call(tool, input, mode);
        if (!ctx.current()) return;
        results.replaceChildren();
        renderRead(results, tool, result);
        if (result.snapshot?.retained)
          results.prepend(notice("同步失败，仍显示上次保存的数据。"));
      } catch (error) {
        if (ctx.current()) results.replaceChildren(queryError(tool, error));
      } finally {
        finish();
        if (ctx.current()) {
          busy = false;
          submit.disabled = false;
          refresh.disabled = false;
        }
      }
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = buildReadInput(
        tool,
        role.id,
        Object.fromEntries(new FormData(form)),
      );
      if (input) void run(input);
      else
        results.replaceChildren(
          notice(
            tool === "get_member_schedule"
              ? "试算需填写大于 0 的拟增工时。只查现有排期时请清空工时和日期。"
              : "请核对编号、工时或日期筛选后再查询。",
            true,
          ),
        );
    });
    refresh.addEventListener("click", () => {
      if (lastInput) void run(lastInput, "sync");
    });
    if (Object.keys(initial).length || tool === "get_my_work" || preset)
      form.requestSubmit();
  }

  roleSettings.addEventListener("click", () => {
    closeAccountMenu();
    showRoleSetup();
  });
  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loginButton.disabled) return;
    loginButton.disabled = true;
    loginStatus.textContent = "";
    const finish = beginSkeleton(loginStatus, (doc) =>
      skeletonBlock(doc, "short"),
    );
    try {
      await session.login(accountInput.value.trim(), passwordInput.value, {
        instanceId:
          instanceInput && !instanceInput.disabled
            ? instanceInput.value
            : undefined,
        baseUrl: baseUrlInput.disabled ? undefined : baseUrlInput.value.trim(),
        launch,
      });
      showSession("", { signedIn: true });
      sessionUpdates?.postMessage("changed");
      workspace.querySelector("h1")?.focus();
    } catch (error) {
      if (error.name === "StalePortalRequest") return;
      passwordInput.value = "";
      if (launch && launchDenied(error)) {
        launch = undefined;
        await showLogin("启动链接已失效，请双击本机启动器打开新页面。");
      } else {
        loginStatus.textContent = error.status
          ? error.message
          : "无法连接本机服务，请稍后重试。";
      }
      passwordInput.focus();
    } finally {
      finish();
      loginButton.disabled = false;
      openPendingLaunch();
    }
  });
  byId("logout-button").addEventListener("click", async () => {
    clearFeedback();
    closeAccountMenu();
    discardPage();
    portal.hidden = true;
    startup.hidden = false;
    try {
      await session.logout();
      sessionUpdates?.postMessage("changed");
      await showLogin();
      accountInput.focus();
    } catch (error) {
      if (error.status === 401) await showLogin();
      else
        await restore(
          accountChanged(error)
            ? "登录账号已切换，已刷新工作台。"
            : "退出未完成，请重试。",
        );
    }
  });
  sessionUpdates?.addEventListener("message", (event) => {
    if (event.data === "changed") void syncSession();
  });
  window.addEventListener("focus", () => {
    if (!sessionUpdates) void syncSession();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void syncSession();
  });
  watchLaunchFragment(window, (next) => {
    if (session.identity) return;
    pendingLaunch = next;
    openPendingLaunch();
  });
  window.addEventListener("hashchange", openDeadlineFromLocation);
  window.addEventListener("hashchange", openPreviewFromLocation);
  notificationPreview?.addEventListener("click", openNotificationPreview);
  window.addEventListener("hashchange", () => {
    const id = notificationSectionFromLocation();
    if (session.identity && id) openSection(id);
  });
  notificationAdmin?.addEventListener("click", () =>
    openSection(managementSectionsFor(session.identity)[0]?.id),
  );
  void restore("", true);
}

if (typeof document !== "undefined") {
  const launch = takeLaunchFragment(window.location, window.history);
  Promise.all([
    import("./read-views.js"),
    import("./write-views.js"),
    import("./workbench-page.js"),
    import("./daily-pages.js"),
    import("./management-pages.js"),
    import("./task-deadline.js"),
  ])
    .then((modules) =>
      mountPortal(
        Object.assign({}, ...modules),
        takeLaunchFragment(window.location, window.history) ?? launch,
      ),
    )
    .catch(() => {
      const startup = document.getElementById("startup");
      startup.removeAttribute("aria-label");
      startup.setAttribute("role", "alert");
      startup.textContent = "无法加载工作台。请重新构建并启动本机服务。";
    });
}
