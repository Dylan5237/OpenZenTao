import { icon } from "./meridian-icons.js";
import { filterText } from "./read-views.js";
import { storyRow } from "./neon-today.js";
import {
  displayProgress,
  preparation,
  transferHint,
} from "./meridian-home-controls.js";
import {
  boardStackSkeleton,
  drawerSkeleton,
  fillLedgerSkeleton,
  intakeListSkeleton,
} from "./daily-skeleton.js";
import { beginSkeleton, skeletonBlock } from "./skeleton.js";

const designColumns = [
  ["设计中", ["未就绪", "设计中"]],
  ["评审与传递中", ["待评审", "待传递"]],
  ["已完待移交 / 已移交", ["待移交", "已移交"]],
];
const progressOptions = [
  "未就绪",
  "设计中",
  "待评审",
  "待传递",
  "待移交",
  "已移交",
  "待接收",
  "研发中",
  "待测试",
  "测试中",
  "待验收",
  "待交付",
  "可关闭",
  "已完成",
  "已取消",
  "已关闭·证据缺失",
  "无法判断",
];
const stageNames = {
  design: "设计",
  review: "评审",
  handoff: "传递",
  dev: "研发",
  interface: "接口",
  test: "测试",
  acceptance: "验收",
  delivery: "交付",
};
const stageStates = {
  missing: ["缺失", "danger"],
  not_started: ["未开始"],
  doing: ["进行中", "primary"],
  done: ["已完成", "success"],
  waived: ["已豁免"],
  cancelled: ["已取消"],
};
const taskStates = {
  wait: "未开始",
  doing: "进行中",
  done: "已完成",
  closed: "已关闭",
  cancel: "已取消",
  pause: "已暂停",
};
const lifecycleStepNames = {
  raised: "提报",
  handoff: "移交或接收",
  decompose: "拆解",
  finish: "实际完工",
  acceptance: "验收",
  close: "关闭",
};
const lifecycleStateLabels = {
  done: ["已核实", "success"],
  pending: ["未完成", "warn"],
  unverified: ["待核实", "warn"],
  not_required: ["无需", "muted"],
  cancelled: ["已取消", "danger"],
};
const recordStates = {
  draft: "草稿",
  active: "激活",
  reviewing: "待审核",
  closed: "已关闭",
  changing: "变更中",
};
const bizLabels = ["已受理", "设计方案", "研发测试", "验收上线"];
const bizStage = {
  用户诉求: 0,
  未就绪: 0,
  设计中: 1,
  待评审: 1,
  待传递: 1,
  待移交: 1,
  研发中: 2,
  待测试: 2,
  测试中: 2,
  待验收: 3,
  待交付: 3,
  可关闭: 3,
  已完成: 3,
};
const activeStage = {
  设计中: "design",
  待评审: "review",
  待传递: "handoff",
  研发中: "dev",
  待测试: "test",
  测试中: "test",
  待验收: "acceptance",
  待交付: "delivery",
};
const writeTools = new Set([
  "create_story",
  "import_stories",
  "assign_story",
  "decompose_stories",
  "handoff_story",
  "reschedule_story",
  "close_stories",
  "set_story_meta",
]);
const can = (ctx, tool) =>
  !(ctx.readOnly && writeTools.has(tool)) && ctx.role.actions.includes(tool);
const person = (value) => value?.realname || value?.account;
const total = (result) =>
  Object.values(result.data.countsByProgress).reduce(
    (sum, count) => sum + count,
    0,
  );

function put(parent, tag, text, classes) {
  const node = parent.ownerDocument.createElement(tag);
  if (text != null) node.textContent = String(text);
  if (classes) node.className = classes;
  parent.append(node);
  return node;
}

function svg(parent, name, size = 14) {
  const doc = parent.ownerDocument;
  if (!doc.createElementNS) return;
  const element = icon(name, size, doc);
  parent.append(element);
  return element;
}

function button(
  parent,
  label,
  click,
  classes = "btn-secondary btn-sm",
  graphic,
) {
  const node = put(parent, "button", label, classes);
  node.type = "button";
  node.addEventListener("click", click);
  if (graphic) svg(node, graphic, 13);
  return node;
}

function pill(parent, label, state) {
  return put(
    parent,
    "span",
    label,
    state ? `bzt-badge tone-${state}` : "bzt-badge",
  );
}

function progress(parent, value) {
  const stage = value?.value || "待核对";
  const complete = ["已移交", "已完成", "可关闭"].includes(stage);
  const type = complete
    ? "success"
    : stage === "已取消"
      ? "danger"
      : value?.level === "inferred" || stage === "待移交"
        ? "warn"
        : ["未就绪", "无法判断", "待核对"].includes(stage)
          ? "muted"
          : "primary";
  return pill(
    parent,
    `${stage}${value?.level === "inferred" ? " · 推测" : ""}`,
    type,
  );
}

function notice(parent, text, type = "info") {
  const node = put(parent, "p", text, `bzt-alert tone-${type}`);
  node.setAttribute("role", type === "danger" ? "alert" : "status");
  return node;
}

function pageHeading(parent, title, line, permission, editable) {
  const head = put(parent, "header", undefined, "page-head");
  const intro = put(head, "div");
  const titleRow = put(intro, "div", undefined, "page-title-row");
  put(titleRow, "h1", title, "page-title").tabIndex = -1;
  put(
    titleRow,
    "span",
    permission,
    editable ? "perm-badge-edit" : "perm-badge-ro",
  );
  if (line) put(intro, "p", line, "page-sub");
  return head;
}

function tabs(parent, name, entries, selected, choose, drawer = false) {
  const bar = put(
    parent,
    "div",
    undefined,
    drawer ? "drawer-tabs" : "segmented-tabs",
  );
  bar.setAttribute("role", drawer ? "tablist" : "group");
  bar.setAttribute("aria-label", name);
  const classes = drawer ? "drawer-tab" : "seg-tab";
  const controls = entries.map(([value, text, graphic]) => {
    const node = button(bar, text, () => choose(value), classes, graphic);
    if (drawer) node.setAttribute("role", "tab");
    return [value, node];
  });
  function select(active) {
    for (const [value, control] of controls) {
      const activeTab = active === value;
      control.className = activeTab ? `${classes} is-active` : classes;
      control.setAttribute(
        drawer ? "aria-selected" : "aria-pressed",
        String(activeTab),
      );
    }
  }
  select(selected);
  select.controls = new Map(controls);
  return select;
}

function safeLink(parent, label, href) {
  try {
    const url = new URL(href);
    if (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    ) {
      const link = put(parent, "a", label);
      link.setAttribute("href", url.href);
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
      return link;
    }
  } catch {
    // References without a safe URL still identify the object.
  }
  return put(parent, "span", label);
}

// query_stories 也用 truncated 表示仍有下一页。已有翻页控件时不把正常分页报成读取上限。
function cutOff(result, paged = true) {
  return result.truncated && !(paged && result.data?.hasMore);
}
function taskGaps(result) {
  const ids = new Set();
  for (const { source } of result.gaps ?? []) {
    const match = /^story:(\d+):tasks$/u.exec(source);
    if (match) ids.add(Number(match[1]));
  }
  return ids;
}

function statusOf(parent, result, paged = false) {
  if (result.completeness === "partial") {
    const box = put(parent, "div", undefined, "bzt-alert tone-warn daily-gap");
    box.setAttribute("role", "status");
    const count = taskGaps(result).size;
    const details = count ? put(box, "details") : box;
    if (count)
      put(
        details,
        "summary",
        `部分数据未读取 · 已查范围内 ${count} 条需求的任务待核对，进度可能不准确`,
      );
    else put(box, "strong", "部分数据未读取");
    const list = put(details, "ul");
    const groups = new Map();
    for (const { source, reason } of result.gaps ?? []) {
      const match = /^story:(\d+):tasks$/u.exec(source);
      if (!match) {
        put(
          list,
          "li",
          `${source === "executions" ? "关联迭代" : source === "tasks" ? "关联任务" : source} · ${reason}`,
        );
        continue;
      }
      const ids = groups.get(reason) ?? [];
      ids.push("#" + match[1]);
      groups.set(reason, ids);
    }
    for (const [reason, ids] of groups)
      put(list, "li", `${reason} ${ids.join("、")}`);
  }
  if (cutOff(result, paged))
    notice(parent, "当前只显示部分结果，请缩小查询范围后核对。", "warn");
}

function panelHeading(panel, title, subtitle) {
  const head = put(panel, "div", undefined, "panel-head");
  const intro = put(head, "div");
  put(intro, "h2", title, "panel-title");
  if (subtitle) put(intro, "p", subtitle, "panel-sub");
  return head;
}

function ownerChip(parent, name, tone = "accent", role = "") {
  const chip = put(parent, "span", undefined, "owner-chip is-compact");
  const label = name || "待核对";
  put(chip, "span", [...label][0], `owner-avatar is-${tone}`).setAttribute(
    "aria-hidden",
    "true",
  );
  put(chip, "span", label, "owner-name");
  if (role) put(chip, "span", role, "owner-role");
  return chip;
}

function bizProgress(item) {
  const key = item.progress?.value;
  const handoff = transferHint(key);
  if (handoff)
    return {
      title: item.progress?.level === "inferred" ? `${key} · 推测` : key,
      tone: "warn",
      handoff,
    };
  const step = bizStage[key] ?? -1;
  const done = key === "已完成";
  const cancelled = key === "已取消";
  const inferred = item.progress?.level === "inferred";
  const title = done
    ? "已完成"
    : cancelled
      ? "已取消"
      : key === "已关闭·证据缺失"
        ? "已结束，完成情况待核实"
        : key === "用户诉求"
          ? "已登记"
          : key === "未就绪"
            ? (preparation(item)?.label ?? "准备中")
            : (bizLabels[step] ?? "进展待确认");
  return {
    title: inferred ? `${title} · 推测` : title,
    tone: done
      ? "success"
      : cancelled
        ? "danger"
        : inferred || step < 0
          ? "warn"
          : "primary",
    step,
    done,
    cancelled,
  };
}

function bizStepper(
  parent,
  { step, done, cancelled, handoff },
  compact = false,
) {
  if (handoff) {
    put(parent, "p", handoff, "page-sub");
    return;
  }
  const cls = (index) =>
    done || index < step ? " is-done" : index === step ? " is-current" : "";
  if (compact) {
    const wrapper = put(parent, "div", undefined, "viz-mini-prog");
    const segments = put(wrapper, "div", undefined, "viz-mini-segs");
    segments.setAttribute("aria-hidden", "true");
    const labels = put(wrapper, "div", undefined, "viz-mini-labels");
    for (const [index, label] of bizLabels.entries()) {
      put(segments, "span", label, `viz-mini-seg${cls(index)}`);
      const node = put(labels, "span", label, cls(index).trim());
      if (!done && index === step) node.setAttribute("aria-current", "step");
    }
    return;
  }
  const wrapper = put(
    parent,
    "div",
    undefined,
    `viz-stepper${done ? " is-done" : cancelled ? " is-cancelled" : ""}`,
  );
  const rail = put(wrapper, "div", undefined, "viz-stepper-rail");
  const fill = put(rail, "div", undefined, "viz-stepper-fill");
  fill.style?.setProperty(
    "width",
    `${done ? 100 : (Math.max(step, 0) * 100) / 3}%`,
  );
  const nodes = put(wrapper, "div", undefined, "viz-stepper-nodes");
  for (const [index, label] of bizLabels.entries()) {
    const node = put(nodes, "div", undefined, `viz-step-node${cls(index)}`);
    if (!done && index === step) node.setAttribute("aria-current", "step");
    put(node, "div", done || index < step ? "✓" : index + 1, "viz-step-dot");
    put(node, "span", label, "viz-step-label");
  }
}

function evidence(parent, result) {
  const { scope, inferences, hints, links } = result;
  if (!scope && !inferences?.length && !hints?.length && !links?.length) return;
  const detail = put(parent, "details", undefined, "daily-evidence");
  put(detail, "summary", "查询范围与数据依据");
  if (scope?.asOf) put(detail, "p", `数据时间 ${scope.asOf}`);
  if (scope?.timeBasis) put(detail, "p", scope.timeBasis);
  const filters = filterText(scope?.filters);
  if (filters) put(detail, "p", filters);
  for (const { field, level, basis } of inferences ?? []) {
    const storyId = /^story:(\d+):progress$/u.exec(field)?.[1];
    const subject = storyId ? `需求 #${storyId} 的进展 · ` : "";
    put(
      detail,
      "p",
      `${subject}${level === "inferred" ? "推测" : "记录"} · ${basis}`,
    );
  }
  for (const hint of hints ?? []) put(detail, "p", hint);
  for (const { label, url } of links ?? [])
    safeLink(put(detail, "p"), label, url);
}

function outcome(parent, message, retry) {
  notice(parent, message, "danger");
  button(parent, "重新读取", retry);
}

function accepted(result) {
  if (!result?.ok)
    throw Object.assign(new Error(result?.message || "查询未返回可用结果。"), {
      code: result?.code,
    });
  return result;
}

// 集中只读的输入始终留在此页。查重、创建与确认沿用各自独立的授权流程。
export function renderLocalDraft(editor, ctx) {
  panelHeading(
    editor,
    "先说说遇到了什么",
    "集中只读模式 · 查重后再点「起草需求」可继续写。刷新或退出前请先复制。",
  );
  const box = put(editor, "div", undefined, "local-draft");
  const field = (tag, label, example, max) => {
    const wrapper = put(box, "label", undefined, "local-draft-field");
    put(wrapper, "span", label);
    const control = put(wrapper, tag, undefined, "bzt-input");
    control.maxLength = max;
    control.placeholder = example;
    control.autocomplete = "off";
    control.spellcheck = false;
    return control;
  };
  const problem = field(
    "textarea",
    "发生了什么，希望有什么变化？",
    "比如，查看另一条需求再返回，筛选条件会清空。希望返回时能继续处理原来的列表。",
    6000,
  );
  const product = field(
    "input",
    "涉及产品或页面（选填）",
    "例如，工作台的需求列表",
    160,
  );
  const acceptance = field(
    "input",
    "怎样才算解决（选填）",
    "例如，重新打开列表后，筛选条件和页码仍然保留",
    600,
  );
  const draft = ctx.localDraft;
  problem.value = draft?.problem ?? "";
  product.value = draft?.product ?? "";
  acceptance.value = draft?.acceptance ?? "";
  const preview = put(box, "pre", undefined, "local-draft-preview");
  const actions = put(box, "div", undefined, "row-actions");
  const message = put(box, "p", undefined, "local-draft-status");
  message.setAttribute("role", "status");
  const update = () => {
    if (draft && ctx.current()) {
      draft.problem = problem.value;
      draft.product = product.value;
      draft.acceptance = acceptance.value;
    }
    message.textContent = "";
    preview.hidden = !problem.value.trim();
    preview.textContent = preview.hidden
      ? ""
      : [
          "需求草稿 · 未提交，请人工核对是否重复",
          "涉及范围：" + (product.value.trim() || "待确认"),
          "原始诉求：" + problem.value.trim(),
          "验收条件：" + (acceptance.value.trim() || "待确认"),
        ].join("\n");
  };
  for (const field of [problem, product, acceptance])
    field.addEventListener("input", update);
  update();
  button(
    actions,
    "复制草稿",
    async () => {
      if (!ctx.current() || !editor.isConnected) return;
      update();
      const text = preview.textContent;
      if (!text) {
        message.textContent = "先写下你遇到的问题。";
        problem.focus?.();
        return;
      }
      const current = () =>
        ctx.current() && editor.isConnected && preview.textContent === text;
      try {
        await navigator.clipboard.writeText(text);
        if (current())
          message.textContent =
            "已复制草稿，未提交。请在禅道对应产品下提需求，或粘贴给已连接禅道的本地 Agent，请它先查重再生成提交预览。";
      } catch {
        if (current())
          message.textContent = "浏览器未能复制。请选中上方草稿，手动复制。";
      }
    },
    "btn-primary",
    "Copy",
  );
  if (can(ctx, "query_stories"))
    button(actions, "查看已有需求", () => ctx.navigate("stories"));
  if (draft)
    button(actions, "清空草稿", () => {
      if (!ctx.current() || !editor.isConnected) return;
      if (
        (problem.value || product.value || acceptance.value) &&
        globalThis.confirm &&
        !globalThis.confirm("清空当前草稿？尚未复制的内容将丢失。")
      )
        return;
      problem.value = product.value = acceptance.value = "";
      update();
      problem.focus?.();
    });
  put(
    box,
    "p",
    "在「需求协作」搜索产品名和关键字，确认没有相同诉求后再提交。草稿不会生成受理回执。",
    "panel-sub",
  );
}

export async function renderIntake(container, ctx, initial = {}) {
  container.replaceChildren();
  const page = put(container, "div", undefined, "bzt-page daily-page");
  const fb = ctx.role.id === "FB";
  const mayCreate = can(ctx, "create_story");
  const mayQuery = can(ctx, "query_stories");
  const design = ["DM", "DS"].includes(ctx.role.id) && mayCreate && mayQuery;
  const head = pageHeading(
    page,
    fb ? "极简提诉求" : "提需求",
    ctx.readOnly
      ? "先记录问题和期望，再交给负责的同事跟进。"
      : fb
        ? "用自然语言说清业务诉求，提交前核对补充内容。"
        : mayCreate
          ? "选择提需方式，分步填写，预览确认后才会创建草稿。"
          : "",
    ctx.readOnly
      ? "只读 · 本页草稿"
      : fb && mayCreate
        ? "业务反馈入口"
        : mayCreate
          ? "可提需求"
          : "只读查看",
    mayCreate,
  );
  const routeStrip =
    fb || !mayCreate ? undefined : put(page, "div", undefined, "routing-strip");
  const columns = put(page, "div", undefined, "intake-split vp-fill");
  const editor = put(
    columns,
    "section",
    undefined,
    "panel-card vp-card daily-intake-editor",
  );
  if (fb && !ctx.readOnly)
    panelHeading(
      editor,
      "填写我的新诉求",
      "预览核对并提交后，可查看系统返回的受理回执。",
    );
  const side = put(columns, "aside", undefined, "panel-card intake-req-panel");
  const sideHeading = panelHeading(
    side,
    fb ? "我反馈的诉求与进展" : "待关联的用户需求",
    ctx.readOnly
      ? "这里仅列出当前职责可查看的记录，不能代替产品内完整查重。"
      : fb
        ? "可打开业务进度卡片并复制转发。"
        : design
          ? "带入后根据预览建立追溯关系。"
          : "查看当前职责可见的用户需求。",
  );
  const { mode, rawText, ...fields } = initial;
  if (rawText && !fields.spec?.background)
    fields.spec = { ...fields.spec, background: rawText };
  let intakeCatalog = ctx.intakeCatalog;
  if (mayCreate && !ctx.readOnly && ctx.loadIntakeCatalog) {
    const message = put(
      editor,
      "p",
      "正在读取可选产品和模块…",
      "readonly-muted-note",
    );
    message.setAttribute("role", "status");
    try {
      intakeCatalog = await ctx.loadIntakeCatalog();
      if (!ctx.current()) return;
      message.hidden = intakeCatalog.completeness !== "partial";
    } catch (error) {
      if (!ctx.current() || error.status === 401) return;
      if (["PERMISSION_DENIED", "NOT_FOUND"].includes(error.code)) {
        page.replaceChildren();
        put(page, "p", "当前没有可用的提需入口。", "empty-inline");
        return;
      }
      intakeCatalog = undefined;
    }
    message.textContent = "产品目录未读全，可手动填写产品和模块。";
  }
  let batch;
  const options = {
    modeBar: head,
    routeStrip,
    intakePage: true,
    intakeMode: mode === "backfill" ? "backfilled" : mode,
    intakeCatalog,
    openIntake:
      fb && can(ctx, "get_story_progress")
        ? (intakeId) =>
            ctx.openTool("get_story_progress", { intakeId, format: "card" })
        : undefined,
    onReceipt(receipt) {
      if (receipt.status === "confirmed") void load();
    },
    ...(can(ctx, "import_stories") && !fb && { showBatch }),
  };
  function showBatch(show) {
    if (show && !batch) {
      batch = put(
        columns,
        "section",
        undefined,
        "panel-card vp-card daily-intake-editor daily-import-editor",
      );
      ctx.renderWrite(
        batch,
        "import_stories",
        {},
        {
          intakePage: true,
          intakeCatalog,
          onReceipt: options.onReceipt,
        },
      );
    }
    editor.hidden = show;
    if (batch) batch.hidden = !show;
  }
  // The editor itself owns the scroll area. The FB heading stays visible above it.
  const form =
    fb && !ctx.readOnly
      ? put(editor, "div", undefined, "daily-intake-form-host")
      : editor;
  const writer =
    mayCreate && ctx.renderWrite(form, "create_story", fields, options);
  function showList(visible) {
    side.hidden = !visible;
    columns.className = visible
      ? "intake-split vp-fill"
      : "intake-split vp-fill is-draft-only";
  }
  showList(mayQuery);
  if (ctx.readOnly) {
    renderLocalDraft(editor, ctx);
  } else if (!mayCreate) {
    const box = put(editor, "div", undefined, "empty-state-action");
    put(box, "p", "当前职责没有提需求权限，可联系设计侧登记。", "empty-inline");
    if (mayQuery)
      button(
        box,
        "前往需求流转",
        () => ctx.navigate("stories"),
        "btn-secondary btn-sm",
        "ArrowRight",
      );
  }
  if (mode === "batchImport" && options.showBatch)
    writer?.selectIntakeMode?.(mode);
  const load = intakeList(side, sideHeading, ctx, {
    fb,
    design,
    writer,
    showList,
  });
  if (mayQuery) {
    ctx.onSync?.(load);
    return load();
  }
}

export function renderIntakeSources(container, ctx, prefill) {
  if (
    !["DS", "DM"].includes(ctx.role.id) ||
    !can(ctx, "query_stories") ||
    !can(ctx, "create_story") ||
    ctx.readOnly
  )
    return;
  const head = put(container, "div", undefined, "neon-source-head");
  put(
    head,
    "span",
    "带入会替换产品、模块、标题和提出人，保留已写的范围与验收条件。",
  );
  return intakeList(container, head, ctx, {
    fb: false,
    design: true,
    writer: { prefill },
    showList(visible) {
      if (!visible) container.remove();
    },
  })();
}

function intakeList(side, sideHeading, ctx, { fb, design, writer, showList }) {
  const count = put(sideHeading, "span", undefined, "daily-count");
  const list = put(side, "div", undefined, "item-list intake-req-list");
  const feedback = put(
    side,
    "p",
    "",
    "readonly-muted-note daily-intake-feedback",
  );
  feedback.setAttribute("role", "status");
  let request = 0;
  let currentPage = 1;
  const fbPages = [1, 1];
  const pageSize = 20;
  const isDs = ctx.role.id === "DS";
  const pendingInput = {
    type: "requirement",
    unlinked: true,
    ...(isDs ? { role: "assigned" } : {}),
    limit: pageSize,
  };
  async function load() {
    if (!ctx.current() || !side.isConnected || !can(ctx, "query_stories"))
      return;
    const pending = ++request;
    const current = () =>
      ctx.current() && side.isConnected && pending === request;
    count.replaceChildren();
    list.replaceChildren();
    feedback.textContent = "";
    const options = { signal: ctx.signal, current };
    const finishCount = beginSkeleton(count, countSkeleton, options);
    const finishList = beginSkeleton(
      list,
      (doc) =>
        intakeListSkeleton(doc, {
          business: fb,
          mayAct: fb ? can(ctx, "get_story_progress") : design,
        }),
      options,
    );
    try {
      const raised = {
        role: "raised",
        who: ctx.account,
      };
      const queries = fb
        ? [
            {
              type: "requirement",
              unlinked: true,
              ...raised,
              limit: 100,
              page: fbPages[0] ?? 1,
            },
            {
              ...raised,
              type: "story",
              status: ["all"],
              limit: 100,
              page: fbPages[1] ?? 1,
            },
          ]
        : [{ ...pendingInput, page: currentPage }];
      // 每次翻页或重试都独立取证：两个清单同批重读，不复用上批结果。
      const results = await Promise.allSettled(
        queries.map(async (query) =>
          accepted(await ctx.call("query_stories", query)),
        ),
      );
      if (!current()) return;
      // 仅在整个附属清单均不可访问时收起，保留混合结果中的数据与缺口。
      const unavailable = results.every(
        (answer) =>
          answer.status === "rejected" &&
          ["PERMISSION_DENIED", "NOT_FOUND"].includes(answer.reason?.code),
      );
      showList(!unavailable);
      if (unavailable) return;
      if (!fb && results[0]?.status === "fulfilled") {
        const first = results[0].value;
        const totalItems = first.data.total ?? total(first);
        const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
        if (currentPage > totalPages && !first.data.items.length) {
          currentPage = totalPages;
          return load();
        }
      }
      list.replaceChildren();
      let resultCount = 0;
      let partial = false;
      let shown = 0;
      for (const [index, answer] of results.entries()) {
        if (answer.status === "rejected") {
          partial = true;
          const topic = index === 0 ? "诉求" : "需求进展";
          const message = answer.reason?.message || "查询失败";
          outcome(
            list,
            fb ? `部分数据未读取 · ${topic}：${message}` : message,
            () => void load(),
          );
          continue;
        }
        const result = answer.value;
        statusOf(list, result, true);
        partial ||= result.completeness === "partial";
        const unknown = result.data.total == null && result.data.hasMore;
        partial ||= unknown;
        const listPage = fb ? (fbPages[index] ?? 1) : currentPage;
        const listLimit = fb ? 100 : pageSize;
        const totalItems = result.data.total ?? total(result);
        const totalPages = unknown
          ? listPage + 1
          : Math.max(1, Math.ceil(totalItems / listLimit));
        if (!unknown && listPage > totalPages && !result.data.items.length) {
          if (fb) {
            fbPages[index] = totalPages;
            return load();
          }
          currentPage = totalPages;
          return load();
        }
        resultCount += totalItems;
        for (const item of result.data.items) {
          shown++;
          intakeCard(list, ctx, item, {
            fb,
            requirement: index === 0,
            design,
            prefill,
          });
        }
        if (totalPages > 1 || listPage > 1) {
          const pager = put(list, "div", undefined, "daily-pager");
          const prev = button(pager, "上一页", () => {
            if (listPage <= 1) return;
            if (fb) {
              fbPages[index] = listPage - 1;
              void load();
            } else {
              currentPage = listPage - 1;
              void load();
            }
          });
          prev.disabled = listPage <= 1;
          put(
            pager,
            "span",
            unknown
              ? `第 ${listPage} 页`
              : result.completeness === "partial"
                ? `第 ${listPage} / ${totalPages} 页（已读取 ${totalItems} 条，数据不完整）`
                : `第 ${listPage} / ${totalPages} 页（共 ${totalItems} 条）`,
            "daily-pager-info",
          );
          const next = button(pager, "下一页", () => {
            if (!unknown && listPage >= totalPages) return;
            if (fb) {
              fbPages[index] = listPage + 1;
              void load();
            } else {
              currentPage = listPage + 1;
              void load();
            }
          });
          next.disabled = !unknown && listPage >= totalPages;
        }
        if (!fb) evidence(list, result);
      }
      if (!partial) {
        count.replaceChildren();
        pill(
          count,
          `${resultCount} ${fb ? "项" : "条"}`,
          fb ? "primary" : "warn",
        );
        if (!fb) ctx.setBadge?.("intake", resultCount);
      }
      if (!shown && !partial) {
        const message = fb
          ? "还没有读取到本人反馈或提出的诉求。"
          : "当前范围内没有待关联的用户需求。";
        svg(put(list, "div", message, "empty-inline"), "CircleCheck");
      }

      function prefill(item) {
        if (!current()) return;
        const changed = writer?.prefill({
          requirementId: item.id,
          product: String(item.product.id),
          module: item.module ? String(item.module.id) : "",
          title: item.title,
          feedbackBy: item.feedbackBy ?? "",
        });
        const msg =
          changed === false
            ? "请先核对当前操作回执，再带入新的用户需求。"
            : `已带入用户需求 #${item.id}，创建时按预览关联。`;
        feedback.textContent = msg;
        ctx.toast?.(msg, changed === false ? "warning" : "success");
      }
    } catch (error) {
      if (current()) {
        list.replaceChildren();
        outcome(
          list,
          error.message || "无法读取待关联的用户需求。",
          () => void load(),
        );
      }
    } finally {
      finishCount();
      finishList();
    }
  }
  return load;
}

function intakeCard(parent, ctx, item, { fb, requirement, design, prefill }) {
  const card = put(parent, "div", undefined, "req-intake-card");
  const top = put(card, "div", undefined, "req-intake-top");
  put(
    top,
    "span",
    `${fb && requirement ? "受理单 " : ""}#${item.id}`,
    "mono req-id",
  );
  const business = fb && bizProgress(item);
  if (business) pill(top, business.title, business.tone);
  else if (item.feedbackBy) pill(top, item.feedbackBy);
  put(card, "div", item.title, "req-intake-title");
  if (business) bizStepper(card, business, true);
  const foot = put(card, "div", undefined, "req-intake-foot");
  if (fb && !requirement) {
    ownerChip(
      foot,
      person(item.currentOwner) || person(item.maintainer),
      "accent",
      "跟进",
    );
    if (can(ctx, "get_story_progress"))
      button(
        foot,
        "查看进度卡片",
        () => ctx.openStory(item.id, "card"),
        "btn-secondary btn-xs",
        "ArrowRight",
      );
  } else {
    put(
      foot,
      "span",
      [item.product.name, item.module?.path].filter(Boolean).join(" · "),
    );
    if (fb) {
      const recipient = person(item.currentOwner) || person(item.maintainer);
      if (recipient)
        put(foot, "span", `受理人：${recipient}`, "readonly-muted-note");
    } else if (design) {
      button(
        foot,
        "一键带入并关联",
        () => prefill(item),
        "btn-primary btn-xs",
        "ArrowRight",
      );
    } else put(foot, "span", "仅设计侧可带入建需求", "readonly-muted-note");
  }
}

function openStoryButton(parent, ctx, id, text, classes = "title-link-btn") {
  if (!can(ctx, "get_story_progress")) return put(parent, "span", text);
  return button(
    parent,
    text,
    (event) => {
      event.stopPropagation();
      ctx.openStory(id);
    },
    classes,
  );
}

function storyActions(
  parent,
  ctx,
  item,
  {
    board = false,
    drawer = false,
    designEmpty = false,
    handoffReady = false,
  } = {},
) {
  const { id, category, status, progress: stage } = item;
  const designPermission = ["DM", "DS"].includes(ctx.role.id);
  function action(tool, label, data, preview = true, style = "primary") {
    if (can(ctx, tool))
      button(
        parent,
        label,
        (event) => {
          event.stopPropagation();
          ctx.openTool(tool, data, { preview });
        },
        `btn-${style} ${drawer ? "btn-sm" : "btn-xs"}`,
      );
  }
  if (designPermission && category === "design" && status === "draft" && board)
    put(parent, "span", "先在禅道激活", "page-sub");
  if (
    designPermission &&
    category === "design" &&
    status === "active" &&
    designEmpty
  )
    action(
      "decompose_stories",
      drawer ? "生成【设计/评审/传递】三段任务" : "生成三段任务",
      {
        storyIds: [id],
        template: "design",
      },
    );
  if (handoffReady)
    action(
      "handoff_story",
      "准备移交研发",
      { storyId: id, mode: "from_design" },
      true,
      "success",
    );
  if (category === "feature" && status === "draft")
    action("handoff_story", "激活移交", { storyId: id, mode: "activate" });
  if (stage?.value === "可关闭")
    action(
      "close_stories",
      drawer ? "关闭需求并联动收尾" : "关闭收尾",
      { mode: "story", storyIds: [id] },
      false,
      "success",
    );
}

function countSkeleton(doc) {
  return skeletonBlock(doc, "chip");
}

function designBoardColumns(grid) {
  return designColumns.map(([title, values]) => {
    const column = put(grid, "section", undefined, "board-col-card");
    const head = put(column, "div", undefined, "board-col-head");
    put(head, "h2", title);
    const count = put(head, "span", undefined, "daily-count");
    const stack = put(column, "div", undefined, "board-col-stack");
    return { values, count, stack };
  });
}

function designBoard(other, ctx, columns, items, complete) {
  const unclassified = items.filter(
    ({ progress }) =>
      !designColumns.some(([, values]) => values.includes(progress?.value)),
  );
  for (const { values, count, stack } of columns) {
    const rows = items.filter((item) => values.includes(item.progress?.value));
    count.replaceChildren();
    pill(count, rows.length);
    stack.replaceChildren();
    if (!rows.length)
      put(
        stack,
        "p",
        complete ? "该阶段暂无设计需求" : "当前未读到该阶段需求",
        "empty-inline",
      );
    designRows(stack, ctx, rows);
  }
  if (unclassified.length) {
    const card = put(other, "section", undefined, "panel-card");
    put(card, "h2", "阶段待核对", "panel-title");
    designRows(card, ctx, unclassified);
  }
}

function designRows(column, ctx, rows) {
  for (const item of rows) {
    const row = put(column, "div", undefined, "story-board-card");
    const top = put(row, "div", undefined, "story-card-top");
    put(top, "span", `#${item.id}`, "mono req-id");
    progress(top, item.progress);
    const title = openStoryButton(
      row,
      ctx,
      item.id,
      item.title,
      "story-card-title title-link-btn",
    );
    title.setAttribute("aria-label", `#${item.id} ${item.title}`);
    const foot = put(row, "div", undefined, "story-card-foot");
    put(
      foot,
      "span",
      `维护人：${person(item.maintainer) || "待核对"}`,
      "story-owner",
    );
    storyActions(put(foot, "div", undefined, "row-actions"), ctx, item, {
      board: true,
    });
    if (can(ctx, "get_story_progress"))
      row.addEventListener("click", () => ctx.openStory(item.id));
  }
}

function compactStages(parent, item) {
  const pipeline = put(parent, "div", undefined, "stage-pipeline is-compact");
  const stage = activeStage[item.progress?.value];
  const codes =
    item.category === "design"
      ? ["design", "review", "handoff"]
      : ["dev", "interface", "test", "acceptance", "delivery"];
  for (const code of codes) {
    const current = stage === code;
    const chip = put(
      pipeline,
      "span",
      stageNames[code].slice(0, 1),
      `stage-pill${current ? " is-doing" : ""}`,
    );
    chip.title = current
      ? item.progress.value
      : `${stageNames[code]} · 状态见详情`;
  }
}

function ledgerBody(parent) {
  const table = put(parent, "table", undefined, "bzt-table");
  const head = put(put(table, "thead"), "tr");
  for (const label of [
    "需求标题与归属",
    "阶段管线与业务进展",
    "当前负责 / 状态维护人",
    "操作",
  ])
    put(head, "th", label).setAttribute("scope", "col");
  return put(table, "tbody");
}

function ledger(parent, ctx, items, complete, incompleteTasks, onClear) {
  const body = ledgerBody(parent);
  if (!items.length) {
    const cell = put(put(body, "tr"), "td", undefined, "empty-inline");
    cell.colSpan = 4;
    const msg = complete
      ? "当前筛选范围内暂无需求。"
      : "当前未读到符合筛选条件的需求。";
    if (onClear) {
      const box = put(cell, "div", undefined, "empty-state-action");
      put(box, "span", msg);
      button(box, "清空筛选", onClear, "btn-secondary btn-xs");
    } else {
      cell.textContent = msg;
    }
    return;
  }
  for (const item of items) {
    const mayOpen = can(ctx, "get_story_progress");
    const row = put(body, "tr", undefined, mayOpen ? "is-clickable" : "");
    const main = put(row, "td");
    const title = put(main, "div", undefined, "ledger-title-row");
    put(title, "span", `#${item.id}`, "mono req-id");
    const storyLink = openStoryButton(
      title,
      ctx,
      item.id,
      item.title,
      "ledger-title title-link-btn",
    );
    storyLink.setAttribute("aria-label", `#${item.id} ${item.title}`);
    if (incompleteTasks.has(item.id)) pill(title, "任务待核对", "warn");
    if (item.version) pill(title, item.version);
    put(
      main,
      "div",
      [
        item.product.name,
        item.module?.path,
        item.feedbackBy && `来源：${item.feedbackBy}`,
      ]
        .filter(Boolean)
        .join(" · "),
      "ledger-sub",
    );
    const stage = put(put(row, "td"), "div", undefined, "ledger-stage-cell");
    progress(stage, displayProgress(item));
    if (ctx.serverMode) {
      const next = [
        stageNames[item.nextStage],
        item.nextDeadline,
        item.nextTimeState === "overdue" && "已逾期",
      ].filter(Boolean);
      if (next.length)
        put(
          stage,
          "span",
          next.join(" · "),
          item.nextTimeState === "overdue" ? "neon-late" : "ledger-sub",
        );
    } else if (item.category !== "other") compactStages(stage, item);
    const owners = put(row, "td");
    put(
      owners,
      "div",
      (ctx.serverMode ? "处理人 " : "") +
        (person(item.currentOwner) || "待核对"),
      "ledger-owner",
    );
    put(
      owners,
      "div",
      `维护：${person(item.maintainer) || "待核对"}`,
      "ledger-sub",
    );
    const actions = put(put(row, "td"), "div", undefined, "row-actions is-end");
    storyActions(actions, ctx, item);
    if (mayOpen) {
      row.addEventListener("click", () => ctx.openStory(item.id));
      openStoryButton(actions, ctx, item.id, "详情", "btn-secondary btn-xs");
    }
  }
}

const flow = [
  [
    "登记诉求",
    "设计/业务",
    "—",
    "—",
    "记录反馈者与渠道，关联结果以操作回执为准。",
    "intake",
  ],
  [
    "建草稿需求",
    "设计人员",
    "草稿",
    "状态维护人",
    "判断设计或研发类，写清本次实现范围并挂本月计划。",
    "intake",
  ],
  [
    "设计三段",
    "设计人员",
    "草稿/激活",
    "状态维护人",
    "按规范生成设计、评审和传递任务。",
    "stories",
  ],
  [
    "激活移交",
    "设计人员",
    "激活",
    "研发主管",
    "评审通过后生成或激活研发需求并指派研发主管。",
    "stories",
  ],
  [
    "接收与拆解",
    "研发主管",
    "激活",
    "研发主管",
    "3 个工作日内按阶段生成任务。",
    "schedule",
  ],
  [
    "研发协作",
    "研发人员",
    "激活",
    "研发主管",
    "按研发范围卡片开发，多人拆子任务协作。",
    "workbench",
  ],
  [
    "测试与 Bug",
    "测试人员",
    "激活",
    "研发主管",
    "研发完成后接续测试，Bug 关联需求与迭代。",
    "release-risks",
  ],
  [
    "验收交付",
    "设计人员",
    "激活",
    "状态维护人",
    "测试通过后转由状态维护人验收和交付。",
    "workbench",
  ],
  [
    "关闭收尾",
    "设计/研发主管",
    "已关闭",
    "—",
    "关闭需求时联动已完成任务，月底挪月记录原因。",
    "stories",
  ],
];

function flowChart(parent, ctx) {
  const section = put(
    parent,
    "section",
    undefined,
    "panel-card vp-card daily-flow-panel",
  );
  panelHeading(
    section,
    "better-zentao 九步标准协作流转图",
    "点击节点查看禅道状态和指派人规则。",
  );
  const grid = put(
    put(section, "div", undefined, "vp-scroll"),
    "div",
    undefined,
    "flow-grid",
  );
  const banner = put(section, "div", undefined, "flow-detail-banner");
  const filters = {
    intake: ["create_story"],
    schedule: [
      "get_monthly_dev_queue",
      "get_member_schedule",
      "get_team_work",
      "decompose_stories",
    ],
    stories: ["query_stories"],
    "release-risks": ["get_plan_progress", "scan_workflow_risks"],
    workbench: ["get_my_work"],
  };
  const nodes = flow.map(([title, actor, state], index) => {
    const node = button(grid, undefined, () => show(index), "flow-node-card");
    put(node, "div", `${index + 1}. ${title}`, "flow-node-title");
    put(node, "div", `负责：${actor}`, "flow-node-actor");
    pill(put(node, "div", undefined, "flow-node-meta"), state);
    return node;
  });
  function show(index) {
    for (const [i, node] of nodes.entries()) {
      node.className =
        i === index ? "flow-node-card is-active" : "flow-node-card";
      node.setAttribute("aria-pressed", String(i === index));
    }
    const [title, , state, owner, desc, view] = flow[index];
    banner.replaceChildren();
    const content = put(banner, "div");
    put(
      content,
      "div",
      `${index + 1}. ${title} · 禅道状态「${state}」 · 指派给「${owner}」`,
      "flow-detail-title",
    );
    put(content, "p", desc, "flow-detail-desc");
    if (filters[view].some((tool) => can(ctx, tool)))
      button(
        banner,
        "前往对应视图",
        () => ctx.navigate(view),
        "btn-primary btn-sm",
        "ArrowRight",
      );
    else put(banner, "span", "当前职责没有此入口", "readonly-muted-note");
  }
  show(0);
}

// 交接和评审只按服务端阶段分组。是否满足移交条件由本人打开需求后重新核验。
export function renderCoordination(container, ctx) {
  container.replaceChildren();
  if (!can(ctx, "query_stories") || !can(ctx, "get_story_progress")) return;
  const page = put(container, "div", undefined, "bzt-page neon-coordination");
  pageHeading(
    page,
    "团队进展",
    "查看未关闭需求的评审、移交和接收情况，打开需求核对下一步。",
    "本人可见范围",
    false,
  );
  const groups = [
    ["评审与传递", ["待评审", "待传递"]],
    ["设计交接", ["待移交", "已移交"]],
    ["研发接收", ["待接收"]],
    ["产品验收", ["待验收"]],
  ];
  const panel = put(page, "section", undefined, "neon-card");
  const head = put(panel, "div", undefined, "neon-card-head");
  const controls = put(head, "div", undefined, "neon-quick-filters");
  const tally = put(head, "span", undefined, "neon-pill");
  const body = put(panel, "div");
  const limit = 20;
  let selected = "全部",
    pageNo = 1,
    reviewPage = 1,
    seq = 0;
  const reviewPageSize = 20;
  const filters = new Map();
  for (const name of ["全部", ...groups.map(([name]) => name)]) {
    filters.set(
      name,
      button(
        controls,
        name,
        () => {
          selected = name;
          pageNo = 1;
          reviewPage = 1;
          return load();
        },
        "neon-filter",
      ),
    );
  }
  async function load() {
    const version = ++seq;
    const current = () => version === seq && ctx.current() && body.isConnected;
    for (const [key, control] of filters)
      control.setAttribute("aria-pressed", String(key === selected));
    tally.textContent = "核对中…";
    body.replaceChildren();
    try {
      const progress = groups
        .filter(([key]) => selected === "全部" || key === selected)
        .flatMap(([, values]) => values);
      // 禅道的审核指派可发生在设计阶段建立之前，不能从“待评审”阶段反推。
      const checkReviews =
        pageNo === 1 &&
        ["全部", "评审与传递"].includes(selected) &&
        ["DM", "DS"].includes(ctx.role.id) &&
        can(ctx, "get_my_work");
      const input = {
        type: "story",
        status: ["unclosed"],
        progress,
        page: pageNo,
        limit,
      };
      const [stages, inbox] = await Promise.all([
        ctx.call("query_stories", input),
        checkReviews
          ? ctx
              .call("get_my_work", { groups: ["action"], markSeen: false })
              .catch(() => null)
          : null,
      ]);
      const result = accepted(stages);
      if (!current()) return;
      body.replaceChildren();
      const { items } = result.data;
      const size = result.data.total ?? total(result);
      const unknown = result.data.total == null && result.data.hasMore;
      const pages = unknown ? pageNo + 1 : Math.max(1, Math.ceil(size / limit));
      if (pageNo > pages && !items.length) {
        pageNo = pages;
        return load();
      }
      const partial = result.completeness === "partial" || cutOff(result, true);
      const listed = new Set(items.map(({ id }) => id));
      const reviews = (
        inbox?.ok ? (inbox.data?.action?.toReview ?? []) : []
      ).filter(
        (story) =>
          story.status === "reviewing" &&
          !listed.has(story.id) &&
          !progress.includes(story.progress?.value),
      );
      const missingReviews =
        checkReviews &&
        (!inbox?.ok ||
          inbox.completeness === "partial" ||
          inbox.truncated ||
          Boolean(inbox.gaps?.length) ||
          inbox.snapshot?.retained);
      tally.textContent =
        (unknown ? "本页 " + items.length : (partial ? "≥" : "") + size) +
        " 条阶段事项" +
        (reviews.length ? " · 另有 " + reviews.length + " 条待我审核" : "");
      statusOf(body, result, true);
      if (missingReviews)
        notice(body, "本人待审核需求未完整读取，请同步后再核对。", "warn");
      if (reviews.length) {
        const reviewTotalPages = Math.max(
          1,
          Math.ceil(reviews.length / reviewPageSize),
        );
        if (reviewPage > reviewTotalPages) reviewPage = reviewTotalPages;
        if (reviewPage < 1) reviewPage = 1;
        const reviewHost = put(body, "div", undefined, "daily-review-list");
        const renderReviews = () => {
          reviewHost.replaceChildren();
          const start = (reviewPage - 1) * reviewPageSize;
          for (const story of reviews.slice(start, start + reviewPageSize))
            storyRow(reviewHost, ctx, {
              story,
              label: "待审核",
              hint: "核对范围与验收条件后，在禅道审核。",
            });
          if (reviewTotalPages > 1) {
            const pager = put(
              reviewHost,
              "div",
              undefined,
              "daily-pager review-pager",
            );
            const prev = button(pager, "上一页", () => {
              if (reviewPage <= 1) return;
              reviewPage--;
              renderReviews();
            });
            prev.disabled = reviewPage <= 1;
            put(
              pager,
              "span",
              `待我审核 第 ${reviewPage} / ${reviewTotalPages} 页（共 ${reviews.length} 条）`,
              "daily-pager-info",
            );
            const next = button(pager, "下一页", () => {
              if (reviewPage >= reviewTotalPages) return;
              reviewPage++;
              renderReviews();
            });
            next.disabled = reviewPage >= reviewTotalPages;
          }
        };
        renderReviews();
      }
      if (result.snapshot?.retained)
        notice(body, "本次同步未完成，当前仅显示上次读取的进展。", "warn");
      if (!items.length && !reviews.length && !missingReviews)
        put(
          body,
          "p",
          partial
            ? "已读取的范围内暂无匹配需求。"
            : "暂无需要跟进的交接或评审。",
          "neon-empty",
        );
      for (const story of items) {
        const transfer =
          story.progress?.value === "待移交" &&
          story.progress.level === "recorded" &&
          can(ctx, "handoff_story");
        storyRow(body, ctx, {
          story,
          transfer,
          hint:
            story.progress?.value === "已移交"
              ? "核对关联研发需求的接收与拆解"
              : undefined,
        });
      }
      if (pages > 1) {
        const pager = put(body, "div", undefined, "daily-pager");
        button(pager, "上一页", () => {
          pageNo--;
          return load();
        }).disabled = pageNo === 1;
        put(
          pager,
          "span",
          unknown
            ? "第 " + pageNo + " 页"
            : "第 " + pageNo + " / " + pages + " 页",
        );
        button(pager, "下一页", () => {
          pageNo++;
          return load();
        }).disabled = pageNo === pages;
      }
      evidence(body, result);
    } catch (error) {
      if (!current()) return;
      tally.textContent = "待核对";
      body.replaceChildren();
      if (["NOT_FOUND", "PERMISSION_DENIED"].includes(error.code)) {
        put(body, "p", "当前范围无法核对协作进展。", "neon-empty");
      } else outcome(body, error.message || "协作进展未读到。", load);
    }
  }
  ctx.onSync?.(load);
  return load();
}

export async function renderStories(container, ctx, initial = {}) {
  container.replaceChildren();
  const page = put(container, "div", undefined, "bzt-page daily-page");
  const designEditable =
    can(ctx, "handoff_story") ||
    (["DM", "DS"].includes(ctx.role.id) && can(ctx, "decompose_stories"));
  const editable = designEditable || can(ctx, "close_stories");
  const head = pageHeading(
    page,
    "需求协作",
    "打开需求查看实现范围、验收条件和阶段进展，核对后办理交接。",
    editable
      ? designEditable
        ? "可操作（设计流转）"
        : "可操作（关闭收尾）"
      : "只读查看",
    editable,
  );
  const entries = [
    ["design-board", "设计阶段看板"],
    ["all-stories", "全部需求台账"],
    ["flow", "9 步标准流转图", "GitBranch"],
  ];
  const stateKey = `bzt.portal.stories/${ctx.account ?? ""}/${ctx.role.id}`;
  let saved = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(stateKey) || "{}") || {};
  } catch {
    saved = {};
  }
  const saveState = () => {
    try {
      sessionStorage.setItem(
        stateKey,
        JSON.stringify({
          tab: active,
          progress: filter,
          role: roleFilter,
          status: statusFilter,
          keyword,
        }),
      );
    } catch {
      /* ignore */
    }
  };
  let active = entries.some(([key]) => key === initial.tab)
    ? initial.tab
    : entries.some(([key]) => key === saved.tab)
      ? saved.tab
      : ctx.serverMode
        ? "all-stories"
        : "design-board";
  let filter =
    typeof initial.progress === "string"
      ? initial.progress
      : (initial.progress?.[0] ??
        (typeof saved.progress === "string" ? saved.progress : ""));
  let roleFilter =
    typeof initial.role === "string"
      ? initial.role
      : typeof saved.role === "string"
        ? saved.role
        : "";
  let statusFilter =
    typeof initial.status === "string"
      ? initial.status
      : typeof saved.status === "string"
        ? saved.status
        : "all";
  let keyword =
    typeof initial.keyword === "string"
      ? initial.keyword
      : typeof saved.keyword === "string"
        ? saved.keyword
        : "";
  let request = 0;
  const choose = tabs(head, "需求流转视图", entries, active, (value) => {
    if (value === active) return;
    active = value;
    saveState();
    choose(active);
    return load();
  });
  if (!editable) {
    const banner = put(page, "div", undefined, "perm-mode-banner");
    const message = put(banner, "div", undefined, "perm-mode-banner-left");
    svg(message, "ShieldCheck");
    put(
      message,
      "span",
      ctx.readOnly
        ? "集中只读模式下可以核对进度和研发范围。流转与拆解请在禅道按本人权限办理。"
        : "当前职责可以查看需求进度、研发范围及业务进度卡。",
    );
    put(banner, "span", "只读查看", "perm-badge-ro");
  }
  const body = put(page, "div", undefined, "daily-story-results");
  const boardBody = put(
    body,
    "div",
    undefined,
    "daily-stack daily-board-results",
  );
  const boardStatus = put(boardBody, "div", undefined, "daily-board-status");
  const boardGrid = put(
    boardBody,
    "div",
    undefined,
    "vp-grid-3 daily-design-board",
  );
  const columns = designBoardColumns(boardGrid);
  const boardOther = put(boardBody, "div", undefined, "daily-board-other");
  const boardPager = put(boardBody, "div", undefined, "daily-pager");
  boardPager.hidden = true;
  const ledgerPanel = put(
    body,
    "section",
    undefined,
    "panel-card vp-card daily-ledger",
  );
  const quick = new Map();
  if (ctx.serverMode && ctx.role.id !== "FB") {
    const bar = put(ledgerPanel, "div", undefined, "neon-quick-filters");
    for (const [key, name] of [
      ["", "全部"],
      ["maintainer", "我维护的"],
      ["raised", "我提出的"],
      ["transfer", "待移交"],
    ]) {
      quick.set(
        key,
        button(
          bar,
          name,
          () => {
            filter = select.value = key === "transfer" ? "待移交" : "";
            roleFilter = roleSelect.value = key === "transfer" ? "" : key;
            statusFilter = statusSelect.value = "all";
            ledgerPage = 1;
            saveState();
            return load();
          },
          "neon-filter",
        ),
      );
    }
  }
  const toolbar = put(ledgerPanel, "div", undefined, "ledger-toolbar");
  const searchWrap = put(toolbar, "div", undefined, "ledger-search-wrap");
  svg(searchWrap, "Search")?.classList.add("ledger-search-icon");
  const search = put(
    searchWrap,
    "input",
    undefined,
    "bzt-input ledger-search-input",
  );
  search.type = "search";
  search.setAttribute("aria-label", "检索当前台账结果");
  search.placeholder = "检索需求编号、标题、模块或反馈方…";
  search.value = keyword;
  const clear = button(
    searchWrap,
    "",
    () => {
      clearTimeout(searchTimer);
      search.value = "";
      commitKeyword(true);
      search.focus?.();
    },
    "ledger-clear-btn",
    "X",
  );
  clear.setAttribute("aria-label", "清空搜索");
  clear.hidden = !keyword;
  const extra = ctx.serverMode
    ? put(toolbar, "details", undefined, "neon-advanced")
    : undefined;
  const summary = extra && put(extra, "summary", "更多筛选");
  const filterRow = extra
    ? put(extra, "div", undefined, "neon-advanced-fields")
    : toolbar;
  const label = put(filterRow, "label", undefined, "ledger-filter-right");
  put(label, "span", "当前阶段：", "filter-label");
  const select = put(label, "select", undefined, "bzt-select");
  const all = put(select, "option", "全部阶段");
  all.value = "";
  const known = new Set([...progressOptions, ...(filter ? [filter] : [])]);
  for (const name of known) put(select, "option", name).value = name;
  select.value = filter;
  const roleLabel = put(filterRow, "label", undefined, "ledger-filter-right");
  put(roleLabel, "span", "归属关系：", "filter-label");
  const roleSelect = put(roleLabel, "select", undefined, "bzt-select");
  roleSelect.setAttribute("aria-label", "按归属关系筛选");
  for (const [val, text] of [
    ["", "全部可见"],
    ["created", "我创建的"],
    ["assigned", "指派给我"],
    ["maintainer", "我维护的"],
    ["raised", "我提出的"],
  ]) {
    put(roleSelect, "option", text).value = val;
  }
  roleSelect.value = roleFilter;
  const statusLabel = put(filterRow, "label", undefined, "ledger-filter-right");
  put(statusLabel, "span", "原生状态：", "filter-label");
  const statusSelect = put(statusLabel, "select", undefined, "bzt-select");
  statusSelect.setAttribute("aria-label", "按原生状态筛选");
  for (const [val, text] of [
    ["all", "全部状态"],
    ["unclosed", "未关闭"],
    ["reviewing", "待审核"],
    ["draft", "草稿"],
    ["active", "激活"],
    ["changing", "变更中"],
    ["closed", "已关闭"],
  ]) {
    put(statusSelect, "option", text).value = val;
  }
  statusSelect.value = statusFilter;
  let ledgerPage = 1;
  let boardPage = 1;
  const ledgerPageSize = 20;
  const boardPageSize = 100;
  select.addEventListener("change", () => {
    filter = select.value;
    ledgerPage = 1;
    saveState();
    return load();
  });
  roleSelect.addEventListener("change", () => {
    roleFilter = roleSelect.value;
    ledgerPage = 1;
    saveState();
    return load();
  });
  statusSelect.addEventListener("change", () => {
    statusFilter = statusSelect.value || "all";
    ledgerPage = 1;
    saveState();
    return load();
  });
  const ledgerStatus = put(
    ledgerPanel,
    "div",
    undefined,
    "daily-ledger-status",
  );
  const tableWrap = put(
    ledgerPanel,
    "div",
    undefined,
    "table-wrap vp-table-scroll",
  );
  const ledgerPager = put(ledgerPanel, "div", undefined, "daily-pager");
  ledgerPager.hidden = true;
  const workflow = put(body, "div", undefined, "daily-flow");
  flowChart(workflow, ctx);
  let ledgerResult;
  let finishPending;
  let searchTimer;
  ctx.signal?.addEventListener("abort", () => clearTimeout(searchTimer), {
    once: true,
  });

  function commitKeyword(immediate = false) {
    clearTimeout(searchTimer);
    const nextKeyword = search.value.trim();
    clear.hidden = !search.value;
    const run = () => {
      if (nextKeyword === keyword) return;
      keyword = nextKeyword;
      ledgerPage = 1;
      saveState();
      if (active === "all-stories") void load();
    };
    if (immediate) run();
    else searchTimer = setTimeout(run, 260);
  }
  search.addEventListener("input", () => commitKeyword(false));
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault?.();
      commitKeyword(true);
    }
  });

  function showLedger() {
    const { items } = ledgerResult.data;
    tableWrap.replaceChildren();
    ledger(
      tableWrap,
      ctx,
      items,
      ledgerResult.completeness !== "partial" && !cutOff(ledgerResult),
      taskGaps(ledgerResult),
      keyword || filter || roleFilter || statusFilter !== "all"
        ? () => {
            clearTimeout(searchTimer);
            search.value = "";
            keyword = "";
            clear.hidden = true;
            filter = "";
            select.value = "";
            roleFilter = "";
            roleSelect.value = "";
            statusFilter = "all";
            statusSelect.value = "all";
            ledgerPage = 1;
            saveState();
            void load();
          }
        : undefined,
    );
  }

  async function load() {
    finishPending?.();
    const pending = ++request;
    const current = () =>
      ctx.current() && body.isConnected && request === pending;
    const board = active === "design-board";
    if (summary) {
      const criteria = [
        filter,
        roleFilter && roleSelect.selectedOptions?.[0]?.textContent,
        statusFilter !== "all" &&
          statusSelect.selectedOptions?.[0]?.textContent,
      ].filter(Boolean);
      summary.textContent = criteria.length
        ? "筛选 · " + criteria.join("、")
        : "更多筛选";
    }
    const activeQuick = filter
      ? filter === "待移交" && !roleFilter
        ? "transfer"
        : undefined
      : roleFilter;
    for (const [key, control] of quick)
      control.setAttribute("aria-pressed", String(key === activeQuick));
    if (!current()) return;
    boardBody.hidden = !board;
    ledgerPanel.hidden = active !== "all-stories";
    workflow.hidden = active !== "flow";
    ctx.onSync?.(
      active === "flow" || !can(ctx, "query_stories") ? undefined : load,
    );
    if (active === "flow") return;
    const status = board ? boardStatus : ledgerStatus;
    status.replaceChildren();
    if (board) {
      boardOther.replaceChildren();
      boardPager.replaceChildren();
      boardPager.hidden = true;
      boardGrid.hidden = !can(ctx, "query_stories");
      for (const { count, stack } of columns) {
        count.replaceChildren();
        stack.replaceChildren();
      }
    } else {
      ledgerResult = undefined;
      ledgerPager.hidden = true;
      tableWrap.replaceChildren();
    }
    if (!can(ctx, "query_stories")) {
      put(status, "p", "当前职责没有查询需求的权限。", "empty-inline");
      return;
    }
    const options = { signal: ctx.signal, current };
    const mayAct = designEditable || can(ctx, "close_stories");
    const finishers = [];
    if (board) {
      for (const { count, stack } of columns) {
        finishers.push(beginSkeleton(count, countSkeleton, options));
        finishers.push(
          beginSkeleton(
            stack,
            (doc) => boardStackSkeleton(doc, mayAct),
            options,
          ),
        );
      }
    } else {
      ledgerBody(tableWrap);
      finishers.push(
        beginSkeleton(
          tableWrap,
          (doc) => {
            const scene = doc.createElement("div");
            fillLedgerSkeleton(ledgerBody(scene));
            return scene;
          },
          options,
        ),
      );
    }
    const finish = () => finishers.forEach((stop) => stop());
    finishPending = finish;
    try {
      const input = {
        status: [board ? "all" : statusFilter || "all"],
        ...(board
          ? {
              category: "design",
              page: boardPage,
              limit: boardPageSize,
            }
          : {
              ...(filter && { progress: [filter] }),
              ...(roleFilter && { role: roleFilter }),
              ...(keyword && { keyword }),
              page: ledgerPage,
              limit: ledgerPageSize,
            }),
      };
      const result = accepted(await ctx.call("query_stories", input));
      if (!current()) return;
      const totalItems = result.data.total ?? total(result);
      const unknownTotal = result.data.total == null && result.data.hasMore;
      if (board) {
        const totalPages = unknownTotal
          ? boardPage + 1
          : Math.max(1, Math.ceil(totalItems / boardPageSize));
        if (boardPage > totalPages && !result.data.items.length) {
          boardPage = totalPages;
          return load();
        }
      } else {
        const totalPages = Math.max(1, Math.ceil(totalItems / ledgerPageSize));
        if (ledgerPage > totalPages && !result.data.items.length) {
          ledgerPage = totalPages;
          return load();
        }
      }
      status.replaceChildren();
      statusOf(status, result, true);
      const { items, countsByProgress } = result.data;
      if (board) {
        boardOther.replaceChildren();
        boardPager.replaceChildren();
        boardPager.hidden = true;
        if (result.completeness !== "partial" && result.data.total != null)
          ctx.setBadge?.("stories", countsByProgress.待移交 ?? 0);
        evidence(status, result);
        designBoard(
          boardOther,
          ctx,
          columns,
          items,
          result.completeness !== "partial" && !cutOff(result),
        );
        const totalPages = unknownTotal
          ? boardPage + 1
          : Math.max(1, Math.ceil(totalItems / boardPageSize));
        const hasNext = unknownTotal || boardPage < totalPages;
        if (hasNext || boardPage > 1) {
          boardPager.hidden = false;
          const prev = button(boardPager, "上一页", () => {
            if (boardPage <= 1) return;
            boardPage -= 1;
            void load();
          });
          prev.disabled = boardPage <= 1;
          put(
            boardPager,
            "span",
            unknownTotal
              ? `第 ${boardPage} 页 · 本页 ${items.length} 条`
              : result.completeness === "partial"
                ? `第 ${boardPage} / ${totalPages} 页（已读取 ${totalItems} 条，数据不完整）`
                : `第 ${boardPage} / ${totalPages} 页（共 ${totalItems} 条）`,
            "daily-pager-info",
          );
          const next = button(boardPager, "下一页", () => {
            if (!hasNext) return;
            boardPage += 1;
            void load();
          });
          next.disabled = !hasNext;
        }
      } else {
        if (!filter && !keyword && !roleFilter && statusFilter === "all") {
          const allCount =
            result.completeness === "partial" || unknownTotal
              ? undefined
              : (result.data.total ?? total(result));
          choose.controls.get("all-stories").textContent =
            allCount === undefined
              ? "全部需求台账"
              : `全部需求台账 (${allCount})`;
          all.textContent =
            allCount === undefined ? "全部阶段" : `全部阶段 (${allCount})`;
        }
        for (const name of Object.keys(countsByProgress)) {
          if (known.has(name)) continue;
          known.add(name);
          put(select, "option", name).value = name;
        }
        ledgerResult = result;
        showLedger();
        ledgerPager.replaceChildren();
        const totalPages = Math.max(1, Math.ceil(totalItems / ledgerPageSize));
        const hasNext = unknownTotal || ledgerPage < totalPages;
        if (hasNext || ledgerPage > 1) {
          ledgerPager.hidden = false;
          const prev = button(ledgerPager, "上一页", () => {
            if (ledgerPage <= 1) return;
            ledgerPage -= 1;
            void load();
          });
          prev.disabled = ledgerPage <= 1;
          put(
            ledgerPager,
            "span",
            unknownTotal
              ? `第 ${ledgerPage} 页 · 本页 ${items.length} 条`
              : result.completeness === "partial"
                ? `第 ${ledgerPage} / ${totalPages} 页（已读取 ${totalItems} 条，数据不完整）`
                : `第 ${ledgerPage} / ${totalPages} 页（共 ${totalItems} 条）`,
            "daily-pager-info",
          );
          const next = button(ledgerPager, "下一页", () => {
            if (!hasNext) return;
            ledgerPage += 1;
            void load();
          });
          next.disabled = !hasNext;
        } else {
          ledgerPager.hidden = true;
        }
        evidence(status, result);
      }
    } catch (error) {
      if (current()) {
        if (board) {
          boardGrid.hidden = true;
          boardOther.replaceChildren();
          boardPager.replaceChildren();
          boardPager.hidden = true;
        } else {
          tableWrap.replaceChildren();
          ledgerResult = undefined;
        }
        status.replaceChildren();
        if (["NOT_FOUND", "PERMISSION_DENIED"].includes(error?.code)) {
          put(status, "p", "当前范围内没有可显示的需求。", "empty-inline");
        } else outcome(status, error.message || "无法读取需求。", load);
      }
    } finally {
      finish();
      if (finishPending === finish) finishPending = undefined;
    }
  }
  return load();
}

function tasks(parent, items) {
  const list = put(parent, "ul", undefined, "drawer-task-list");
  for (const task of items) {
    const state = task.cancelled
      ? "cancel"
      : Object.hasOwn(taskStates, task.status)
        ? task.status
        : "wait";
    const row = put(list, "li", undefined, `drawer-task-row is-${state}`);
    const name = put(row, "div", undefined, "drawer-task-name");
    safeLink(name, `#${task.id} ${task.name}`, task.url);
    if (task.isParent) pill(name, "父任务不重复统计", "warn");
    const meta = put(row, "div", undefined, "drawer-task-right");
    pill(
      meta,
      task.cancelled && task.status === "closed"
        ? "取消关闭"
        : (taskStates[task.status] ?? task.status),
      state === "done" || state === "closed"
        ? "success"
        : state === "doing"
          ? "primary"
          : "muted",
    );
    if (task.deadline)
      pill(
        meta,
        task.deadline,
        task.timeState === "overdue"
          ? "danger"
          : task.timeState === "due_today"
            ? "warn"
            : "muted",
      );
    if (person(task.assignedTo)) put(meta, "span", person(task.assignedTo));
  }
}

function scopeCard(parent, title, value) {
  const card = put(parent, "section", undefined, "scope-card daily-spec-card");
  put(card, "h4", title, "scope-card-head");
  if (value) put(card, "p", value);
  return card;
}

function devView(parent, data) {
  put(
    parent,
    "p",
    "研发按以下范围、排除项与设计章节开展实现。",
    "card-tab-hint",
  );
  const [scope, exclusions] = (data.scope ?? "").split(
    /\s*不做\s*\/\s*已实现\s*[:：]\s*/u,
    2,
  );
  const work = scopeCard(parent, "本次做什么（N03 必填范围）", scope);
  if (!scope)
    notice(work, "尚未填写本次实现范围，请与状态维护人确认。", "warn");
  scopeCard(
    parent,
    "本次不做什么（排除边界）",
    exclusions || "暂无排除项记录。",
  );
  const design = scopeCard(parent, "设计文档章节 & 验收标准");
  for (const [label, value] of [
    ["设计参考", data.designRef],
    ["验收标准", data.verify],
  ]) {
    const line = put(design, "div", undefined, "scope-ref-line");
    put(line, "strong", `${label}：`);
    put(line, "span", value || "暂无记录");
  }
  if (data.tasks.length) tasks(scopeCard(parent, "关联任务"), data.tasks);
}

function ring(parent, percentage) {
  const wrapper = put(parent, "div", undefined, "viz-ring daily-progress-ring");
  const doc = wrapper.ownerDocument;
  if (doc.createElementNS) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(ns, "svg");
    for (const [key, value] of Object.entries({
      viewBox: "0 0 52 52",
      width: 52,
      height: 52,
      "aria-hidden": "true",
    }))
      svg.setAttribute(key, value);
    for (const foreground of [false, true]) {
      if (foreground && !(percentage > 0)) continue;
      const track = doc.createElementNS(ns, "circle");
      for (const [key, value] of Object.entries({
        cx: 26,
        cy: 26,
        r: 23,
        fill: "none",
        "stroke-width": 5,
        stroke: foreground ? "var(--accent)" : "var(--border-hairline)",
      }))
        track.setAttribute(key, value);
      if (foreground) {
        track.setAttribute("pathLength", "100");
        track.setAttribute("stroke-dasharray", `${percentage} 100`);
        track.setAttribute("stroke-linecap", "round");
        track.setAttribute("transform", "rotate(-90 26 26)");
      }
      svg.append(track);
    }
    wrapper.append(svg);
  }
  put(
    wrapper,
    "span",
    percentage == null ? "—" : `${percentage}%`,
    "viz-ring-label",
  );
}

function stagePipeline(parent, stages) {
  const flow = put(parent, "div", undefined, "viz-stage-flow");
  const glyphs = { done: "✓", doing: "●", missing: "!", waived: "–" };
  for (const [index, entry] of stages.entries()) {
    const { stage, state, tasks, required } = entry;
    const step = put(flow, "div", undefined, "viz-stage-step");
    if (index > 0)
      put(
        step,
        "span",
        undefined,
        `viz-stage-line${stages[index - 1].state === "done" ? " is-done" : ""}`,
      );
    const name = stageNames[stage] ?? stage;
    const [label] = stageStates[state] ?? [state];
    const node = put(step, "div", undefined, `viz-stage-node is-${state}`);
    node.title = `${name} · ${label}${required ? "（必需）" : "（可选）"}`;
    const count = new Set(
      tasks.filter(({ isParent }) => !isParent).map(({ id }) => id),
    ).size;
    put(node, "span", glyphs[state] ?? "○", "viz-stage-dot").setAttribute(
      "aria-hidden",
      "true",
    );
    put(node, "span", name, "viz-stage-name");
    put(node, "span", count ? `${label} (${count})` : label, "viz-stage-state");
  }
}

function lifecycle(parent, data) {
  const steps = data.lifecycle;
  if (!Array.isArray(steps) || !steps.length) return;
  const section = put(
    parent,
    "section",
    undefined,
    "drawer-section lifecycle-section",
  );
  put(section, "h4", "生命周期核对");
  const list = put(section, "ul", undefined, "lifecycle-list");
  for (const entry of steps) {
    const row = put(list, "li", undefined, `lifecycle-row is-${entry.state}`);
    const head = put(row, "div", undefined, "lifecycle-row-head");
    put(
      head,
      "span",
      lifecycleStepNames[entry.step] ?? entry.step,
      "lifecycle-step",
    );
    const [text, tone] = lifecycleStateLabels[entry.state] ?? [
      entry.state,
      "muted",
    ];
    pill(head, text, tone);
    put(row, "span", entry.fact, "lifecycle-fact");
    if (entry.reason) put(row, "span", entry.reason, "lifecycle-reason");
  }
}

function overview(parent, ctx, data, result) {
  const { story, progress: stage, people, stages, related, risks } = data;
  const items = [
    ...new Map(
      stages.flatMap(({ tasks }) => tasks.map((task) => [task.id, task])),
    ).values(),
  ];
  const unclassified = data.unclassifiedTasks ?? [];
  const leaves = [
    ...new Map(
      [...items, ...unclassified].map((task) => [task.id, task]),
    ).values(),
  ].filter(
    ({ isParent, status, cancelled }) =>
      !isParent && status !== "cancel" && !cancelled,
  );
  const finishState = data.lifecycle?.find(
    (entry) => entry.step === "finish",
  )?.state;
  const done = leaves.filter(
    ({ status }) => status === "done" || status === "closed",
  ).length;
  const complete =
    result.completeness === "complete" &&
    !result.truncated &&
    !result.snapshot?.retained &&
    !result.gaps?.length;
  const features = new Set(related.features ?? []);
  const handoffReady =
    complete &&
    ["DS", "DM"].includes(ctx.role.id) &&
    story.category === "design" &&
    story.status === "active" &&
    !features.size &&
    ["待传递", "待移交"].includes(stage?.value) &&
    stage.level === "recorded" &&
    stages.some(({ stage, state }) => stage === "review" && state === "done");
  const hero = put(parent, "div", undefined, "drawer-progress-hero");
  const main = put(hero, "div", undefined, "drawer-progress-hero-main");
  const missing = stages
    .filter((entry) => entry.required && entry.state === "missing")
    .map((entry) => stageNames[entry.stage] ?? entry.stage);
  ring(
    main,
    complete &&
      leaves.length &&
      !(
        done === leaves.length &&
        (missing.length || (finishState && finishState !== "done"))
      )
      ? Math.round((100 * done) / leaves.length)
      : undefined,
  );
  const text = put(main, "div", undefined, "drawer-progress-text");
  const title = put(text, "div", undefined, "drawer-progress-title");
  progress(title, displayProgress(story, stage));
  const step = preparation(story, stage);
  if (step)
    put(text, "div", step.next + "。研发阶段未就绪。", "drawer-progress-sub");
  if (complete && missing.length && leaves.length && done === leaves.length)
    notice(
      text,
      "已建任务已完成，仍缺" + missing.join("、") + "任务。请先核对阶段安排。",
      "warn",
    );
  if (
    complete &&
    stage?.value === "研发中" &&
    leaves.length &&
    leaves.every((t) => t.status === "wait")
  )
    pill(title, "已拆解，任务尚未开工", "warn");
  put(
    title,
    "span",
    complete
      ? leaves.length
        ? `已完成 ${done} / ${leaves.length} 项任务`
        : items.length || unclassified.length
          ? "没有有效叶子任务"
          : "尚未读到任务"
      : `当前已读取 ${leaves.length} 项任务`,
  );
  if (stage?.basis) put(text, "div", stage.basis, "drawer-progress-sub");
  if (complete && story.category === "feature") {
    const currentStage =
      stage?.value === "研发中"
        ? "dev"
        : stage?.value === "测试中"
          ? "test"
          : undefined;
    const currentTasks =
      currentStage &&
      stages
        .find(
          (entry) =>
            entry.stage === currentStage && entry.state === "not_started",
        )
        ?.tasks.filter((task) => !task.isParent && task.status !== "cancel");
    if (
      currentTasks?.length &&
      currentTasks.every((task) => task.status === "wait")
    )
      put(
        text,
        "div",
        `当前是需求的业务阶段。${currentStage === "dev" ? "研发" : "测试"}任务已建，尚未开始。`,
        "drawer-progress-sub",
      );
  }
  if (handoffReady)
    put(
      text,
      "div",
      stage.value === "待传递"
        ? "评审任务已完成。核对范围和接收人后可移交研发，传递任务请在实际交接后由本人完成。"
        : "请核对本次实现范围和接收人，再移交研发。",
      "drawer-progress-sub",
    );
  if (features.size)
    put(
      text,
      "div",
      stage?.value === "待传递"
        ? "已有相关研发需求，请先核对下游进展。实际交接后记得完成传递任务。"
        : "打开关联研发需求，查看研发、测试和验收进展。",
      "drawer-progress-sub",
    );
  if (story.category === "design" && story.status === "draft")
    put(
      text,
      "div",
      "请先在禅道激活设计需求，再拆分设计、评审和传递任务。",
      "drawer-progress-sub",
    );
  if (story.version) pill(hero, story.version);
  const peopleRows = [
    [
      "当前处理人（指派给）",
      person(story.currentOwner) || people.currentOwner,
      "accent",
    ],
    ["状态维护人", person(story.maintainer) || people.maintainer, "purple"],
    ["接收研发主管", person(story.receiver) || people.receiver, "success"],
    ["提出人", people.raisedBy, "warn"],
  ];
  const grid = put(parent, "div", undefined, "drawer-meta-card");
  for (const [label, value, tone] of peopleRows) {
    const cell = put(grid, "div", undefined, "drawer-meta-cell");
    put(cell, "span", label);
    ownerChip(put(cell, "div"), value, tone);
  }
  lifecycle(parent, data);
  const phase = put(parent, "section", undefined, "drawer-section");
  put(phase, "h4", `阶段进度（${leaves.length} 项有效叶子任务）`);
  if (stages.length) stagePipeline(phase, stages);
  if (items.length) tasks(phase, items);
  if (unclassified.length) {
    put(phase, "h4", "阶段待核实");
    tasks(phase, unclassified);
  } else if (!items.length)
    put(phase, "p", "当前可读阶段内暂无关联任务。", "empty-inline");
  const referenceIds = (ids = []) => [
    ...new Set(
      ids
        .filter(
          (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0,
        )
        .map(Number),
    ),
  ];
  const reqIds = referenceIds(related.requirements ?? [related.requirement]);
  const pairIds = referenceIds(related.pairs ?? [related.pair]).filter(
    (id) => !features.has(id),
  );
  const derivesIds = referenceIds([related.derivesFrom]);
  if (
    reqIds.length ||
    features.size ||
    pairIds.length ||
    derivesIds.length ||
    related.bugs.length ||
    risks.length
  ) {
    const more = scopeCard(parent, "关联与风险");
    if (reqIds.length)
      put(more, "p", `关联用户需求 ${reqIds.map((id) => `#${id}`).join("、")}`);
    for (const [label, ids] of [
      ["关联研发需求", referenceIds([...features])],
      ["配对需求", pairIds],
      ["派生来源", derivesIds],
    ]) {
      if (!ids.length) continue;
      const line = put(more, "p", undefined, "drawer-link-row");
      put(line, "span", `${label} `);
      ids.forEach((relatedId, index) => {
        if (index > 0) put(line, "span", "、");
        openStoryButton(
          line,
          ctx,
          relatedId,
          `#${relatedId}`,
          "title-link-btn mono",
        );
      });
    }
    for (const bug of related.bugs) {
      const line = put(more, "p");
      safeLink(line, `缺陷 #${bug.id} ${bug.title}`, bug.url);
      const state =
        { active: "待处理", resolved: "已解决", closed: "已关闭" }[
          bug.status
        ] || "状态待核对";
      put(
        line,
        "span",
        ` · ${bug.severity} 级 · ${state} · ${bug.assignedTo ? "处理人 " + person(bug.assignedTo) : "请在禅道核对处理人"}`,
      );
    }
    for (const { rule, reason, suggestion, level, waived } of risks) {
      put(
        more,
        "p",
        [
          rule,
          reason,
          suggestion,
          level === "inferred" && "推测",
          waived && `已豁免 ${waived.reason}`,
        ]
          .filter(Boolean)
          .join(" · "),
        "page-sub",
      );
    }
  }
  const actions = put(parent, "div", undefined, "drawer-cta-bar");
  if (complete)
    storyActions(
      actions,
      ctx,
      { ...story, progress: stage },
      {
        drawer: true,
        designEmpty: !items.length && stage?.value === "设计中",
        handoffReady,
      },
    );
  if (handoffReady && ctx.readOnly) {
    const hint = put(actions, "span", "", "page-sub");
    hint.setAttribute("role", "status");
    const prompt = `请用 better-zentao 核查设计需求 #${story.id} 的评审记录、实现范围、已有研发关联和接收人。若可以移交，先给我预览，等我确认再执行。不要替我完成传递任务。`;
    button(
      actions,
      "复制给本地 Agent",
      async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          hint.textContent = "已复制移交提问，粘贴到本地 Agent 后核对预览。";
        } catch {
          hint.textContent = prompt;
        }
      },
      "btn-secondary btn-sm",
    );
  }
  if (
    complete &&
    ctx.role.id === "RM" &&
    story.category === "feature" &&
    story.status === "active" &&
    can(ctx, "decompose_stories")
  ) {
    if (
      stage?.value === "待接收" &&
      stage.level === "recorded" &&
      ctx.account &&
      story.currentOwner?.account === ctx.account &&
      !leaves.length &&
      stages.some(
        ({ stage, required, state }) =>
          stage === "dev" && required && state === "missing",
      )
    )
      button(
        actions,
        "拆解任务并接收",
        () =>
          ctx.openTool(
            "decompose_stories",
            { storyIds: [story.id], template: "feature" },
            { preview: false },
          ),
        "btn-primary btn-sm",
      );
    const next = stages.find(
      ({ stage, required, state }) =>
        ["test", "acceptance", "delivery"].includes(stage) &&
        required &&
        state === "missing",
    );
    if (next && next.stage === story.nextStage)
      button(
        actions,
        `补建【${stageNames[next.stage]}】任务`,
        () =>
          ctx.openTool(
            "decompose_stories",
            { storyIds: [story.id], template: "next_stage" },
            { preview: true },
          ),
        "btn-primary btn-sm",
      );
  }
  const link = safeLink(actions, "在禅道查看原需求", story.url);
  link.className = "link-inline";
}

function businessCard(parent, result, current, ctx) {
  const { story, card, people, progress: stage } = result.data;
  if (
    result.completeness !== "complete" ||
    result.gaps?.length ||
    result.truncated ||
    result.snapshot?.retained
  ) {
    notice(parent, "进度未核实完整，请先同步详情再转发。", "warn");
    return;
  }
  if (!card) {
    notice(parent, "当前未读到可转发的进度卡片。", "warn");
    return;
  }
  const business = bizProgress({ ...story, progress: stage });
  const visual = put(
    parent,
    "div",
    undefined,
    `biz-card-visual tone-${business.tone}`,
  );
  const hero = put(visual, "div", undefined, "biz-card-hero");
  const title = put(hero, "div", undefined, "biz-card-hero-left");
  const badges = put(title, "div", undefined, "biz-card-badges");
  pill(badges, business.title, business.tone);
  put(badges, "span", `#${story.id}`, "mono req-id");
  if (story.version) pill(badges, story.version);
  put(title, "div", story.title, "biz-card-title");
  put(
    title,
    "div",
    [story.product?.name, story.module?.path].filter(Boolean).join(" · "),
    "biz-card-meta",
  );
  const steps = put(visual, "div", undefined, "biz-card-stepband");
  bizStepper(steps, business);
  const tiles = put(visual, "div", undefined, "biz-card-tiles");
  const next =
    story.nextStage === "handoff"
      ? "交接设计方案"
      : (stageNames[story.nextStage] ?? preparation(story, stage)?.next);
  for (const [label, value] of [
    ["当前负责人", person(story.currentOwner) || people.currentOwner],
    ["进度联系人", person(story.maintainer) || people.maintainer],
    ["下一步里程碑", next],
  ]) {
    const tile = put(tiles, "div", undefined, "biz-card-tile");
    put(tile, "span", label, "biz-card-tile-label");
    put(tile, "div", value || "待确认", "biz-card-tile-value");
  }
  if (result.scope?.asOf)
    put(visual, "div", `数据时间 ${result.scope.asOf}`, "biz-card-foot mono");
  const actions = put(parent, "div", undefined, "row-actions");
  const feedback = put(parent, "p", "", "page-sub daily-card-feedback");
  feedback.setAttribute("role", "status");
  const rawCard = put(parent, "pre", card, "card-preview-box");
  rawCard.hidden = true;
  button(
    actions,
    "一键复制企微进度卡",
    async () => {
      if (!current()) return;
      try {
        await navigator.clipboard.writeText(card);
        if (current()) {
          feedback.textContent = "进度卡片已复制。";
          ctx?.toast?.("进度卡片已复制", "success");
        }
      } catch {
        if (!current()) return;
        if (rawCard.hidden) toggle.click?.();
        feedback.textContent = "浏览器未能复制，请选中卡片内容手动复制。";
      }
    },
    "btn-primary",
    "Copy",
  );
  const toggle = button(
    actions,
    "查看企微纯文本",
    () => {
      rawCard.hidden = !rawCard.hidden;
      toggle.textContent = rawCard.hidden ? "查看企微纯文本" : "收起企微纯文本";
      toggle.setAttribute("aria-expanded", String(!rawCard.hidden));
    },
    "btn-secondary btn-sm",
  );
  toggle.setAttribute("aria-expanded", "false");
}

export async function renderStoryDrawer(container, ctx, id, tab = "full") {
  container.replaceChildren();
  const fb = ctx.role.id === "FB";
  const head = put(container, "header", undefined, "drawer-head");
  const chip = put(head, "div", undefined, "drawer-head-left");
  put(chip, "span", `#${id}`, "mono drawer-code");
  const marks = put(chip, "div", undefined, "daily-story-meta");
  const actions = put(head, "div", undefined, "row-actions");
  const sync = button(actions, "同步详情", async () => {
    sync.disabled = true;
    try {
      await show(true);
    } finally {
      sync.disabled = false;
    }
  });
  const close = button(actions, "", () => ctx.close(), "icon-btn-subtle", "X");
  close.setAttribute("aria-label", "关闭需求详情");
  const title = put(container, "div", undefined, "drawer-title-block");
  const label = put(title, "h3", `需求 #${id}`);
  const meta = put(title, "p", "", "drawer-sub-meta");
  const entries = fb
    ? [["card", "业务进度卡片"]]
    : [
        ["full", "进度概览"],
        ["dev", "范围与验收"],
        ["card", "转发给业务"],
      ];
  let active = fb
    ? "card"
    : entries.some(([key]) => key === tab)
      ? tab
      : "full";
  const choices = tabs(
    container,
    "需求详情视图",
    entries,
    active,
    (key) => {
      if (active === key) return;
      active = key;
      choices(active);
      return show();
    },
    true,
  );
  const syncStatus = put(container, "div", undefined, "drawer-sync-status");
  const content = put(
    container,
    "div",
    undefined,
    "drawer-scroll daily-drawer-content",
  );
  const requests = new Map();
  let request = 0;
  let hasLoaded = false;
  let header;
  function showHeader({ text, subtitle, stage, version }) {
    label.textContent = text;
    meta.textContent = subtitle;
    marks.replaceChildren();
    if (!fb) progress(marks, stage);
    if (version) pill(marks, version);
  }

  function clearDetails() {
    requests.clear();
    hasLoaded = false;
    label.textContent = `需求 #${id}`;
    meta.textContent = "";
    marks.replaceChildren();
    syncStatus.replaceChildren();
    content.replaceChildren();
  }

  function get(view, fresh) {
    if (fresh || !requests.has(view)) {
      const input =
        view === "dev"
          ? { storyId: id, view: "dev" }
          : { storyId: id, format: "card" };
      const job = (
        fresh
          ? ctx.call("get_story_progress", input, "sync")
          : ctx.call("get_story_progress", input)
      )
        .then(accepted)
        .catch((error) => {
          if (requests.get(view) === job) requests.delete(view);
          throw error;
        });
      requests.set(view, job);
    }
    return requests.get(view);
  }

  async function show(fresh = false) {
    const panel = active;
    const pending = ++request;
    const current = () =>
      ctx.current() && content.isConnected && pending === request;
    if (!current()) return;
    // 集中服务每次切换视图重新校验当前身份。同步时也先撤下旧内容和操作。
    if (ctx.serverMode) clearDetails();
    if (!fresh) syncStatus.replaceChildren();
    if (ctx.serverMode) {
      put(
        syncStatus,
        "span",
        panel === "dev" ? "正在核对范围与验收条件…" : "正在核对需求进度…",
        "page-sub",
      );
    }
    const finish =
      fresh && !ctx.serverMode
        ? () => {}
        : beginSkeleton(content, (doc) => drawerSkeleton(doc, panel), {
            signal: ctx.signal,
            current,
          });
    try {
      const result = await get(panel === "dev" ? "dev" : "full", fresh);
      if (!current()) return;
      if (ctx.serverMode && result.snapshot?.retained)
        throw new Error("未获取到当前详情，请重新读取。");
      syncStatus.replaceChildren();
      content.replaceChildren();
      if (result.snapshot?.retained)
        notice(content, "同步失败，仍显示上次保存的详情。", "warn");
      statusOf(content, result);
      const { data } = result;
      if (data.story) {
        const { story } = data;
        header = {
          text: story.title,
          stage: displayProgress(story, data.progress),
          version: story.version,
          subtitle: [
            story.product?.name,
            story.module?.path,
            story.feedbackBy && `来源：${story.feedbackBy}`,
            !fb && (recordStates[story.status] ?? story.status),
          ]
            .filter(Boolean)
            .join(" · "),
        };
        showHeader(header);
      } else if (panel === "dev" && header && !data.candidates) {
        // dev 契约仅含正文。同一需求重新通过权限核验后才恢复概览标题。
        showHeader(header);
        if (fresh)
          put(
            syncStatus,
            "span",
            "已同步范围与验收。阶段与版本来自本次打开的进度概览。",
            "page-sub",
          );
      }
      if (data.candidates) {
        if (!data.candidates.length)
          put(content, "p", "当前范围内未读到需求。", "page-sub");
        for (const item of data.candidates)
          openStoryButton(
            content,
            ctx,
            item.id,
            `#${item.id} ${item.title || "需求"}`,
          );
      } else if (panel === "dev") devView(content, data);
      else if (panel === "card") businessCard(content, result, current, ctx);
      else overview(content, ctx, data, result);
      if (!fb) evidence(content, result);
      hasLoaded = true;
    } catch (error) {
      if (current()) {
        if (
          ctx.serverMode ||
          ["PERMISSION_DENIED", "AUTH_FAILED", "NOT_FOUND"].includes(
            error?.code,
          )
        ) {
          header = undefined;
          clearDetails();
        }
        if (["NOT_FOUND", "PERMISSION_DENIED"].includes(error?.code)) {
          // 深链和手动输入的编号都可能已经撤权。此处不暴露对象是否存在。
          container.replaceChildren();
          const bar = put(container, "header", undefined, "drawer-head");
          put(bar, "h3", "需求详情");
          const close = button(
            bar,
            "关闭",
            () => ctx.close(),
            "btn-secondary btn-sm",
          );
          put(container, "p", "当前范围内没有可显示的需求。", "empty-inline");
          close.focus?.();
          return;
        }
        if (fresh && hasLoaded) {
          syncStatus.replaceChildren();
          const alert = put(
            syncStatus,
            "div",
            undefined,
            "bzt-alert tone-danger drawer-sync-alert",
          );
          alert.setAttribute("role", "alert");
          put(
            alert,
            "span",
            `同步失败，仍显示上次已加载的详情（${error?.message || "请稍后重试"}）。`,
          );
          button(alert, "重试", () => show(true), "btn-secondary btn-xs");
        } else {
          content.replaceChildren();
          outcome(content, error.message || "无法读取需求详情。", () =>
            show(true),
          );
        }
      }
    } finally {
      finish();
    }
  }
  return show();
}
