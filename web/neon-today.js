import {
  add,
  addIcon,
  button,
  count,
  externalLink,
  person,
  progressTitle,
  displayProgress,
  preparation,
  stageLabels,
} from "./meridian-home-controls.js";
import {
  digestExcerpt,
  renderWecomMessagePreview,
} from "./notification-admin-shared.js";

// 消息卡可能受长度限制。数量来自同一次预览的分组，不能当成投递记录。
export function digestSummary(result) {
  const value = result?.taskDeadline;
  const policy = result?.effectivePolicy;
  if (!value) return { note: "提醒暂时无法核对" };
  if (value.statusNote) return { note: value.statusNote };
  if (policy?.conflicted) return { note: "提醒策略冲突，投递已暂停" };
  if (value.mode === "off") return { note: "任务提醒未开启" };
  const groups = value.digest?.segments;
  if (!groups) return { note: "暂无可核对的汇总" };
  const ids = new Set(
    ["overdue", "due_today", "due_soon"].flatMap((k) => groups[k] ?? []),
  );
  const partial =
    value.completeness !== "complete" || Boolean(value.gaps?.length);
  return {
    ids,
    partial,
    excerpt: digestExcerpt(ids, value.digest.includedTaskIds, partial),
    number: count(
      { data: value, completeness: partial ? "partial" : "complete" },
      ids.size,
    ),
    note: [
      policy?.digestRunAt,
      "汇总候选",
      value.mode === "dry-run" ? "仅模拟" : "预览",
    ]
      .filter(Boolean)
      .join(" · "),
    message: ids.size
      ? (value.digest.previewMessage ?? value.digest.message)
      : undefined,
  };
}

function heading(card, title, symbol, total) {
  const head = add(card, "div", undefined, "neon-card-head");
  const group = add(head, "div", undefined, "neon-card-title");
  addIcon(group, symbol, 17);
  add(group, "h2", title);
  if (total !== undefined) add(group, "span", total, "neon-pill");
  return head;
}
function link(parent, label, go) {
  return button(parent, label, go, "neon-link");
}
function rowMain(row, kind, tone, item, title, detail, open) {
  const main = open
    ? button(row, undefined, open, "neon-row-main")
    : add(row, "div", undefined, "neon-row-main");
  const line = add(main, "span", undefined, "neon-row-line");
  add(line, "span", kind, "neon-pill " + tone);
  add(line, "span", "#" + item.id, "neon-number");
  const name = add(line, "strong", title, "neon-row-title");
  name.title = title;
  const caption = add(main, "span", detail, "neon-meta");
  caption.title = detail;
}
export function taskRow(list, ctx, task, timing, todo = false) {
  const row = add(
    list,
    "div",
    undefined,
    "neon-task-row neon-row" + (todo ? " neon-todo-row" : ""),
  );
  const urgent = task.timeState === "overdue";
  const adjust = ctx.openDeadlineAdjust
    ? () => ctx.openDeadlineAdjust(task.id)
    : undefined;
  const detail =
    ctx.openStory && task.story?.id
      ? () => ctx.openStory(task.story.id)
      : undefined;
  const hint = [
    task.deadline ? "截止 " + task.deadline : "尚未排期",
    task.phase?.label === "即将开测"
      ? "等研发完成，先准备用例"
      : (task.phase?.label ??
        (task.stage === "review" && task.status === "wait"
          ? "评审前先核对设计是否完成"
          : undefined)),
    task.story?.id
      ? "需求 #" +
        task.story.id +
        (task.story.title && !task.name?.includes(task.story.title)
          ? " " + task.story.title
          : "")
      : task.execution?.name,
  ]
    .filter(Boolean)
    .join(" · ");
  rowMain(
    row,
    timing.label,
    timing.tone,
    task,
    task.name || "未命名任务",
    hint,
    adjust ?? detail,
  );
  const action = adjust
    ? urgent
      ? "核对与改期"
      : task.stage === "acceptance"
        ? "核对验收"
        : "查看任务"
    : "查看需求";
  const go = adjust ?? detail;
  if (go)
    button(row, action, go, urgent ? "neon-action primary" : "neon-action");
  else if (task.url) externalLink(row, "查看任务", task.url, "neon-action");
}

export function storyRow(list, ctx, entry, followUps, todo = false) {
  const { story, label, hint, transfer } = entry;
  const row = add(
    list,
    "div",
    undefined,
    "neon-row" + (todo ? " neon-todo-row" : ""),
  );
  const go = ctx.openStory && (() => ctx.openStory(story.id));
  const owner =
    transfer && story.receiver
      ? "待移交给 " + person(story.receiver)
      : story.currentOwner
        ? "当前处理人 " + person(story.currentOwner)
        : story.nextTimeState === "overdue"
          ? "待指派 · 请联系" +
            (story.receiver ? person(story.receiver) : "主管") +
            "核实"
          : "";
  const follow = followUps?.get("story:" + story.id + ":followUp");
  const next = [stageLabels[story.nextStage], story.nextDeadline]
    .filter(Boolean)
    .join(" ");
  const text = [
    owner,
    preparation(story)?.next || follow || hint || next || story.product?.name,
    story.nextTimeState === "overdue" ? "已逾期" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  rowMain(
    row,
    label === "未就绪"
      ? (preparation(story)?.label ?? label)
      : label || progressTitle(displayProgress(story)),
    transfer
      ? "teal"
      : story.nextTimeState === "overdue"
        ? "danger"
        : "primary",
    story,
    story.title || "未命名需求",
    text,
    go,
  );
  if (go)
    button(
      row,
      transfer ? "核对移交" : todo ? "查看需求" : "查看进展",
      go,
      transfer ? "neon-action teal" : "neon-action",
    );
  else if (story.url) externalLink(row, "查看需求", story.url, "neon-action");
}

function region(target, id, label) {
  target.setAttribute("id", id);
  target.setAttribute("tabindex", "-1");
  target.setAttribute("aria-label", label);
  return { id, label, target };
}
function more(list, length, expanded, toggle) {
  if (length > 0)
    button(
      list,
      expanded ? "收起" : "查看其余 " + length + " 项",
      toggle,
      "neon-more",
    );
}
function empty(card, label) {
  add(card, "p", label, "neon-empty");
}

export function createToday(host, ctx, { details, navigationCard, timingFor }) {
  const metrics = add(host, "div", undefined, "neon-metrics");
  const grid = add(host, "div", undefined, "neon-grid");
  const left = add(grid, "div", undefined, "neon-stack");
  const todos = add(left, "section", undefined, "neon-card neon-todos");
  const follow = add(left, "section", undefined, "neon-card neon-follow");
  const right = add(grid, "div", undefined, "neon-stack");
  const notice = ctx.readNotificationPreview
    ? add(right, "section", undefined, "neon-card neon-notice")
    : undefined;
  const next = add(right, "section", undefined, "neon-card neon-next");
  const sections = [
    region(todos, "today-todos", "待我处理"),
    region(follow, "today-follow", "我在跟进"),
  ];
  if (notice) sections.push(region(notice, "today-message", "企微提醒"));
  sections.push(
    region(details, "today-details", "全部明细"),
    region(navigationCard, "ph-tools", "工作入口"),
  );
  const jump = ctx.bindHomeSections?.(sections, ctx.signal);
  function showAll() {
    details.open = true;
    jump?.(sections.at(-2));
  }
  let overdueOnly = false,
    expanded = false,
    followingExpanded = false;
  let noticeResult,
    noticePending = Boolean(notice);
  let messageValue, messageNote;
  function updateNotice(result, pending = false) {
    const unchanged = result === noticeResult && noticePending === pending;
    if (!notice) return;
    noticeResult = result;
    noticePending = pending;
    const summary = pending ? { note: "正在核对提醒…" } : digestSummary(result);
    if (messageValue) {
      messageValue.textContent = summary.number ?? "—";
      messageNote.textContent = summary.partial
        ? "部分任务待核对"
        : summary.note;
    }
    if (unchanged && notice.childElementCount) return;
    notice.replaceChildren();
    const head = heading(notice, "企微提醒", "Bell");
    link(head, "展开明细", ctx.openNotificationPreview);
    if (summary.message) {
      const preview = button(
        notice,
        undefined,
        ctx.openNotificationPreview,
        "neon-message",
      );
      preview.setAttribute("aria-label", "查看我的企微提醒明细");
      const title = add(preview, "span", undefined, "neon-app-label");
      addIcon(title, "Send", 15);
      add(
        title,
        "span",
        "禅道 · " +
          (result.taskDeadline.mode === "dry-run" ? "模拟预览" : "消息预览"),
      );
      preview.append(renderWecomMessagePreview(summary.message));
    } else {
      empty(
        notice,
        summary.ids
          ? summary.partial
            ? "读取不完整，暂时无法判断是否有提醒。"
            : summary.ids.size
              ? summary.note
              : "本次汇总暂无待提醒的任务。"
          : summary.note,
      );
    }
    if (summary.partial)
      add(notice, "p", "部分任务未核实，请打开明细查看缺口。", "neon-warning");
    else if (summary.message)
      add(
        notice,
        "p",
        summary.excerpt
          ? summary.excerpt + "，可展开明细。"
          : "根据当前截止日期生成，改期后会重新核对。",
        "neon-note",
      );
  }
  function metric(label, icon, value, note, run, type = "", id) {
    const card = button(metrics, undefined, run, "neon-metric " + type);
    if (id) card.setAttribute("aria-controls", id);
    const line = add(card, "span", undefined, "neon-metric-label");
    addIcon(line, icon, 16);
    add(line, "span", label);
    const number = add(card, "strong", value, "neon-metric-value");
    const foot = add(card, "span", note, "neon-metric-note");
    return { card, number, foot };
  }
  function render({
    tasks,
    queue,
    following,
    followUps,
    first,
    complete,
    partial,
    failed,
    maintenanceHint,
    risks,
  }) {
    const overdue = tasks.filter((t) => t.timeState === "overdue");
    const due = tasks.filter((t) => t.timeState === "due_today");
    const later = tasks.filter(
      (t) => !["overdue", "due_today"].includes(t.timeState),
    );
    const pending = failed ? "待重新核对" : "正在核对…";
    const emptyNote = !complete
      ? pending
      : partial
        ? "仅显示核实范围内的工作"
        : "";
    const actionable = queue.filter((x) => x.label !== "未就绪");
    const tracking = [
      ...following,
      ...queue.filter((x) => x.label === "未就绪"),
    ];
    const awaiting = actionable.filter((x) => x.transfer);
    const allTodo = overdue.length + due.length + actionable.length;
    const total = (num, uncertain = false) =>
      first
        ? count(
            {
              data: true,
              completeness:
                partial || !complete || uncertain ? "partial" : "complete",
            },
            num,
          )
        : "—";
    const byTime = () => ctx.navigate("agenda");
    function filter(flag) {
      overdueOnly = flag;
      expanded = false;
      paint();
      jump?.(sections[0]);
    }
    function paint() {
      metrics.replaceChildren();
      const a = metric(
        "我的已逾期任务",
        "TriangleAlert",
        total(overdue.length),
        risks
          ? "另有 " + risks + " 项父任务风险，单独核对"
          : overdue.length
            ? "优先核对 #" + overdue[0].id
            : emptyNote || "本人暂无逾期子项或独立任务",
        () => filter(!overdueOnly),
        overdue.length ? "urgent" : "",
        "today-todos",
      );
      const b = metric(
        ctx.isCurrentMonth === false ? "待我处理" : "今日待处理",
        "Clock",
        total(allTodo),
        awaiting.length
          ? "含 " + awaiting.length + " 条待移交设计需求"
          : !complete
            ? pending
            : "逾期、今日到期与待办需求",
        () => filter(false),
        "",
        "today-todos",
      );
      a.card.setAttribute("aria-pressed", String(overdueOnly));
      b.card.setAttribute("aria-pressed", String(!overdueOnly));
      metric(
        "我在跟进",
        "GitBranch",
        total(tracking.length, Boolean(maintenanceHint)),
        !complete
          ? pending
          : maintenanceHint
            ? "部分维护人待核对"
            : "跟踪接收、研发与测试进度",
        () => jump?.(sections[1]),
        "",
        "today-follow",
      );
      if (notice) {
        const m = metric(
          ctx.isCurrentMonth === false ? "当前企微提醒" : "今日企微提醒",
          "Bell",
          "—",
          "正在核对提醒…",
          ctx.openNotificationPreview,
        );
        messageValue = m.number;
        messageNote = m.foot;
        updateNotice(noticeResult, noticePending);
      } else
        metric(
          "后续排期",
          "CalendarClock",
          total(later.length),
          "临期与其他个人任务",
          byTime,
        );
      todos.replaceChildren();
      const head = heading(
        todos,
        "待我处理",
        "SquareCheckBig",
        total(overdueOnly ? overdue.length : allTodo),
      );
      const filters = add(head, "div", undefined, "neon-segment");
      for (const [name, flag] of [
        ["全部待办", false],
        ["只看逾期", true],
      ]) {
        const pick = button(filters, name, () => filter(flag), "neon-option");
        pick.setAttribute("aria-pressed", String(overdueOnly === flag));
      }
      const rows = overdue.map((task) => ({ task }));
      if (!overdueOnly) {
        rows.push(...due.map((task) => ({ task })), ...actionable);
      }
      for (const item of rows.slice(0, expanded ? rows.length : 4)) {
        if (item.task)
          taskRow(todos, ctx, item.task, timingFor(item.task), true);
        else storyRow(todos, ctx, item, followUps, true);
      }
      if (!rows.length)
        empty(
          todos,
          emptyNote ||
            (overdueOnly ? "暂无逾期任务" : "今天没有到期任务或待办需求。"),
        );
      more(todos, rows.length - 4, expanded, () => {
        expanded = !expanded;
        paint();
      });
      if (risks) link(todos, risks + " 项父任务风险，查看明细", showAll);
      if (
        ctx.role?.id === "PJ" &&
        ctx.role.actions?.includes("scan_workflow_risks")
      )
        link(todos, "以上仅为本人待办，查看项目阻塞与风险", () =>
          ctx.navigate("release-risks", { tab: "risks" }),
        );
    }
    paint();
    function drawFollow() {
      follow.replaceChildren();
      const h = heading(
        follow,
        "我在跟进",
        "GitBranch",
        total(tracking.length, Boolean(maintenanceHint)),
      );
      link(h, "我的需求", showAll);
      for (const entry of tracking.slice(
        0,
        followingExpanded ? tracking.length : 3,
      ))
        storyRow(follow, ctx, entry, followUps);
      if (!tracking.length)
        empty(
          follow,
          emptyNote ||
            (maintenanceHint
              ? "还有需求待核对维护人。"
              : "暂无等待协作的需求。"),
        );
      more(follow, tracking.length - 3, followingExpanded, () => {
        followingExpanded = !followingExpanded;
        drawFollow();
      });
    }
    drawFollow();
    next.replaceChildren();
    const h = heading(next, "后续排期", "CalendarClock");
    link(h, "查看排期", byTime);
    const reviews = later.filter((t) => t.stage === "review");
    if (reviews.length)
      add(
        next,
        "p",
        "另有 " + reviews.length + " 项评审任务排在后续，不计入今日待办。",
        "neon-note",
      );
    for (const task of later.slice(0, 3))
      taskRow(next, ctx, task, timingFor(task));
    if (!later.length) empty(next, emptyNote || "当前待办中暂无后续任务。");
    if (later.length > 3)
      link(next, "查看另外 " + (later.length - 3) + " 项", byTime);
  }
  return { render, updateNotice };
}
