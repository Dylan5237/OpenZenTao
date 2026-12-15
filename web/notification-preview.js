import { digestSummary } from "./neon-today.js";
import {
  badge,
  collectorStateLabel,
  deliveryStateMeta,
  el,
  formatDateTime,
  renderWecomMessagePreview,
} from "./notification-admin-shared.js";
import {
  deadlineManagerHint,
  deadlineReceiptMessage,
  deadlineTiming,
  taskLocationLabel,
} from "./task-deadline.js";

const policyFields = {
  digestRunAt: "汇总时间",
  workdaysOnly: "仅工作日",
  dueSoonWorkdays: "临期范围",
  quietHours: "静默时段",
  quietHoursPolicy: "静默期间处理",
  emptyDigestBehavior: "空汇总",
  firstOverdue: "首次逾期",
  dueToday: "今日到期",
  taskAssigned: "任务指派",
};

const muted = { class: "task-deadline-muted" };

function section(title, ...content) {
  return el(
    "section",
    { class: "notification-preview-card" },
    el("h2", {}, title),
    ...content,
  );
}

function stats(values) {
  return el(
    "dl",
    { class: "notification-preview-stats" },
    values.map(([label, value]) =>
      el("div", {}, el("dt", {}, label), el("dd", {}, value)),
    ),
  );
}

function status(message, tone = "warning") {
  return el("p", { class: "task-deadline-status", "data-tone": tone }, message);
}

function gaps(value) {
  if (value.completeness !== "partial") return;
  return el(
    "div",
    {},
    status("读取不完整，以下仅展示已核对的范围。"),
    value.gaps?.length
      ? el(
          "ul",
          {},
          value.gaps.map(({ reason }) => el("li", {}, reason)),
        )
      : null,
  );
}

function policyValue(value, labels = ["是", "否"]) {
  if (typeof value === "boolean") return labels[value ? 0 : 1];
  if (Array.isArray(value))
    return value.map((item) => policyValue(item)).join(" – ");
  if (value && typeof value === "object") {
    if ("digestRunAt" in value && "quietHours" in value)
      return (
        "汇总 " +
        policyValue(value.digestRunAt) +
        " · 静默 " +
        policyValue(value.quietHours)
      );
    return Object.entries(value)
      .map(
        ([key, item]) => (policyFields[key] ?? key) + " " + policyValue(item),
      )
      .join(" · ");
  }
  if (value === "defer") return "静默结束后发送";
  if (value === "skip") return "跳过";
  if (value === "send") return "发送";
  return value ?? "未设置";
}

function effectivePolicy(policy, deadline) {
  const card = section("我的任务通知策略");
  if (!policy) {
    card.append(el("p", muted, "当前没有可展示的个人策略。"));
    return card;
  }
  if (policy.grantStatus === "revoked") {
    card.append(
      status("你的企微通知接收授权已被管理员撤销，当前不会推送通知", "danger"),
    );
  } else if (["pending", "missing"].includes(policy.grantStatus)) {
    card.append(status("尚未完成企微接收授权"));
  } else if (policy.grantStatus === "approved") {
    card.append(badge("接收授权已审批", "success"));
  }

  if (policy.conflicted === true) {
    card.append(
      status(
        "你的个人任务通知策略存在冲突，当前已安全暂停投递，请联系管理员统一",
        "danger",
      ),
    );
    if (policy.conflictReasons?.length)
      card.append(
        el(
          "ul",
          {},
          policy.conflictReasons.map((reason) => el("li", {}, reason)),
        ),
      );
    for (const { field, values } of policy.conflictValues ?? []) {
      const label = policyFields[field.replace(/^keyEvents\./u, "")] ?? field;
      card.append(
        el(
          "p",
          muted,
          label +
            " · " +
            Object.values(values)
              .map((value) => policyValue(value))
              .join(" / "),
        ),
      );
    }
  } else {
    card.append(
      el(
        "p",
        muted,
        policy.enabled ? "任务通知策略已启用" : "任务通知策略未启用",
      ),
      stats([
        ["汇总时间", policyValue(policy.digestRunAt)],
        ["仅工作日", policyValue(policy.workdaysOnly)],
        [
          "临期范围",
          policy.dueSoonWorkdays == null
            ? "未设置"
            : policy.dueSoonWorkdays + " 个工作日",
        ],
        ["静默时段", policyValue(policy.quietHours)],
        ["静默期间处理", policyValue(policy.quietHoursPolicy)],
        ["空汇总", policyValue(policy.emptyDigestBehavior)],
      ]),
      el("h3", {}, "即时提醒"),
      stats(
        ["firstOverdue", "dueToday", "taskAssigned"].map((key) => [
          policyFields[key],
          policyValue(policy.keyEvents?.[key], ["启用", "停用"]),
        ]),
      ),
    );
  }
  if (policy.scenarioGrants) {
    const grants = [
      ["任务到期", "taskNotifyAuthorized"],
      ["Bug 受理", "bugNotifyAuthorized"],
      ["Bug 最小披露", "bugMinimalDisclosureApproved"],
      ["主管改期通知", "managerNotifyAuthorized"],
      ["改期专项授权", "taskDeadlineAdjustAuthorized"],
    ];
    card.append(
      el("h3", {}, "场景授权"),
      el(
        "p",
        muted,
        deadline?.writeAvailable
          ? "当前账号可在工作台申请改期，具体以每项任务的权限和状态为准。"
          : "当前账号无法在工作台改期。",
      ),
      stats(
        grants.map(([label, key]) => [
          label,
          policyValue(policy.scenarioGrants[key], ["已授权", "未授权"]),
        ]),
      ),
    );
  }
  return card;
}

function outboxCounts(counts) {
  const values = [
    "pending",
    "sending",
    "simulated",
    "accepted",
    "failed",
    "unknown",
    "cancelled",
  ]
    .filter((state) => typeof counts?.[state] === "number")
    .map((state) => [
      state === "sending" ? "发送中" : deliveryStateMeta(state).label,
      counts[state],
    ]);
  return values.length ? stats(values) : el("p", muted, "暂无投递统计。");
}

function personalSummary(summary) {
  const rows = summary?.ownDeadlineChanges ?? [];
  return section(
    "我的通知记录",
    el("h3", {}, "发送给我的通知"),
    outboxCounts(summary?.personalOutboxCounts),
    el("h3", {}, "我提交的改期"),
    rows.length
      ? el(
          "ul",
          { class: "task-deadline-history" },
          rows.map((row) =>
            el(
              "li",
              {},
              el(
                "strong",
                {},
                "#" +
                  row.taskId +
                  " · " +
                  (row.oldDeadline || "未设置") +
                  " → " +
                  row.newDeadline,
              ),
              el("div", muted, formatDateTime(row.changedAt)),
              el(
                "div",
                {},
                deadlineReceiptMessage({
                  writeState: row.writeState,
                  notifyState: row.notifyState,
                }),
              ),
            ),
          ),
        )
      : el("p", muted, "暂无本人改期记录。"),
  );
}

function taskPreview(value, scope) {
  if (value.statusNote)
    return section("我的任务到期提醒", el("p", muted, value.statusNote));
  const { summary, items } = value;
  const order = {
    overdue: 0,
    due_today: 1,
    due_soon: 2,
    unscheduled: 3,
    normal: 4,
  };
  const sorted = [...items].sort(
    (a, b) =>
      (order[a.timeState] ?? 5) - (order[b.timeState] ?? 5) ||
      (a.deadline ?? "").localeCompare(b.deadline ?? "") ||
      a.id - b.id,
  );
  const digestMessage = value.digest?.message ?? value.digest?.previewMessage;
  return section(
    "我的任务到期提醒",
    value.mode === "dry-run"
      ? el("p", muted, "模拟预览，不会发送企微任务提醒。")
      : value.mode === "off"
        ? el("p", muted, "任务提醒未开启，以下仅供核对。")
        : el("p", muted, "按当前由你负责的任务展示。提醒以实际投递记录为准。"),
    gaps(value),
    stats([
      ["已逾期", summary.overdue],
      ["今日到期", summary.dueToday],
      ["即将到期", summary.dueSoon],
      ["排期正常", summary.normal],
      ["未排期", summary.unscheduled],
    ]),
    !scope.page &&
      digestMessage &&
      el(
        "details",
        {},
        el("summary", {}, "每日汇总预览"),
        renderWecomMessagePreview(digestMessage),
      ),
    items.length
      ? el(
          "ul",
          { class: "notification-preview-list" },
          sorted.map((task) => {
            const timing = el(
              "span",
              {
                class: "task-deadline-badge",
                "data-tone": task.timeState,
              },
              deadlineTiming[task.timeState] ?? "状态待核对",
            );
            return el(
              "li",
              {},
              el(
                "div",
                { class: "task-deadline-title" },
                el("strong", {}, "#" + task.id + " " + task.name),
                timing,
              ),
              el(
                "p",
                muted,
                taskLocationLabel(task) +
                  " · 截止 " +
                  (task.deadline || "未设置"),
              ),
              scope.digest?.ids &&
                el(
                  "p",
                  {
                    class: scope.digest.ids.has(task.id)
                      ? "neon-included"
                      : "task-deadline-muted",
                  },
                  scope.digest.ids.has(task.id)
                    ? "列入汇总 · " +
                        (deadlineTiming[task.timeState] ?? "当前任务时效")
                    : scope.digest.partial
                      ? "本轮未核实"
                      : "未列入汇总 · 当前不在提醒范围内",
                ),
              task.canAdjust && value.writeAvailable && scope.openDeadline
                ? el(
                    "button",
                    {
                      type: "button",
                      class: "btn-secondary btn-sm",
                      "aria-label": "调整截止日期 #" + task.id,
                      onclick: () => {
                        if (scope.current()) scope.openDeadline(task.id);
                      },
                    },
                    "调整截止日期",
                  )
                : null,
              task.previewMessage || deadlineManagerHint(task)
                ? el(
                    "details",
                    {},
                    el(
                      "summary",
                      {},
                      task.previewMessage ? "查看企微文案" : "查看主管通知范围",
                    ),
                    task.previewMessage &&
                      renderWecomMessagePreview(task.previewMessage),
                    deadlineManagerHint(task) &&
                      el("p", muted, deadlineManagerHint(task)),
                  )
                : null,
            );
          }),
        )
      : el("p", muted, "当前没有可预览的本人任务。"),
  );
}

function bugPreview(value, admin) {
  const card = section("Bug 受理通知");
  if (value.statusNote) {
    card.append(el("p", muted, value.statusNote));
  } else if (Array.isArray(value.items)) {
    card.append(gaps(value) ?? "");
    if (!value.items.length)
      card.append(el("p", muted, "暂无可预览的本人 Bug 受理通知。"));
    for (const item of value.items)
      card.append(
        el(
          "details",
          {},
          el("summary", {}, "Bug #" + item.bugId + " · 受理通知"),
          renderWecomMessagePreview(item.previewMessage),
        ),
      );
  } else if (admin && Array.isArray(value.productsPreview)) {
    card.append(gaps(value) ?? "");
    for (const product of value.productsPreview)
      card.append(
        el(
          "details",
          {},
          el(
            "summary",
            {},
            product.productName ?? "产品 #" + product.productId,
          ),
          stats([
            ["Bug 总数", product.totalBugs],
            ["已确认反馈人", product.structuredResolvedCount],
            ["缺少反馈人", product.missingFeedbackCount],
          ]),
          product.sampleAcceptedMessage
            ? renderWecomMessagePreview({
                type: "markdown",
                content: product.sampleAcceptedMessage,
              })
            : null,
          product.sampleReleasedMessage
            ? renderWecomMessagePreview({
                type: "markdown",
                content: product.sampleReleasedMessage,
              })
            : null,
        ),
      );
  }
  return card;
}

function personalPage(container, result, scope) {
  const value = result.taskDeadline;
  const digest = digestSummary(result);
  const action = (text, click) =>
    click
      ? el(
          "button",
          { type: "button", class: "btn-secondary btn-sm", onClick: click },
          text,
        )
      : null;
  const content = el("div", { class: "neon-notice-panels" });
  const entries = [
    [
      "任务提醒",
      () =>
        el(
          "div",
          { class: "neon-grid" },
          taskPreview(value, { ...scope, digest }),
          el(
            "div",
            { class: "neon-stack" },
            section(
              "企微卡片预览",
              el(
                "p",
                muted,
                digest.ids
                  ? [digest.note, (digest.number ?? "—") + " 项"].join(" · ")
                  : digest.note,
              ),
              digest.message
                ? el(
                    "div",
                    { class: "neon-wecom" },
                    el(
                      "div",
                      { class: "neon-app-label" },
                      "禅道 · " +
                        (value.mode === "dry-run" ? "仅模拟" : "消息预览"),
                    ),
                    renderWecomMessagePreview(digest.message),
                  )
                : digest.ids && !digest.partial
                  ? el("p", muted, "本轮没有列入汇总的任务。")
                  : null,
              digest.excerpt &&
                el("p", null, digest.excerpt + "。完整清单见下方任务明细。"),
              digest.partial && status("部分任务尚未核对，预览可能不完整。"),
              el(
                "p",
                muted,
                "按本人当前负责的任务核对，实际发送情况见通知记录。",
              ),
            ),
            section(
              "下一步怎么做",
              el(
                "p",
                muted,
                "优先核对已逾期和今天到期的任务。" +
                  (value.writeAvailable && scope.openDeadline
                    ? "如需调整时间，打开任务，填写新日期和原因，核对预览后再确认。"
                    : "进入今日工作，打开对应需求查看详情。"),
              ),
            ),
          ),
        ),
    ],
    ...(result.bugLifecycle?.mode !== "off" && result.bugLifecycle?.items
      ? [["Bug 受理", () => bugPreview(result.bugLifecycle, false)]]
      : []),
    ["通知记录", () => personalSummary(result.personalSummary)],
    [
      "接收条件",
      () =>
        el(
          "div",
          {},
          effectivePolicy(result.effectivePolicy, value),
          el("p", muted, result.sessionBoundaryNote),
        ),
    ],
  ];
  const nav = el("nav", { class: "neon-tabs", "aria-label": "个人提醒内容" });
  function activate(index) {
    controls.forEach((control, i) =>
      control.setAttribute("aria-pressed", String(i === index)),
    );
    content.replaceChildren(entries[index][1]());
  }
  const controls = entries.map(([label], index) =>
    el(
      "button",
      { type: "button", class: "neon-tab", onClick: () => activate(index) },
      label,
    ),
  );
  nav.append(...controls);
  activate(0);
  const page = el(
    "div",
    { class: "bzt-page neon-notification-page" },
    el(
      "header",
      { class: "page-head" },
      el(
        "div",
        {},
        el("h1", { class: "page-title" }, "我的企微提醒"),
        el(
          "p",
          { class: "page-sub" },
          "查看哪些工作会提醒你、原因是什么，以及下一步能做什么。",
        ),
      ),
      el(
        "div",
        { class: "row-actions" },
        action("通知管理", scope.openAdmin),
        action("刷新提醒", scope.reload),
      ),
    ),
    nav,
    result.effectivePolicy?.conflicted &&
      status("任务提醒策略冲突，投递已暂停。请联系管理员。", "danger"),
    content,
  );
  container.replaceChildren(page);
}

export async function renderNotificationPreview(container, scope) {
  const loading = el(
    "p",
    { ...muted, role: "status" },
    "正在读取个人通知预览…",
  );
  container.replaceChildren(loading);
  try {
    const result = await scope.preview();
    if (!scope.current()) return;
    if (scope.page) return personalPage(container, result, scope);
    const admin =
      scope.notificationAdmin === true &&
      Boolean(result.collector && result.taskPolicy);
    container.replaceChildren(
      ...(result.effectivePolicy?.conflicted
        ? [status("任务提醒策略冲突，投递已暂停。请联系管理员。", "danger")]
        : []),
      taskPreview(result.taskDeadline, scope),
      bugPreview(result.bugLifecycle, admin),
      personalSummary(result.personalSummary),
      effectivePolicy(result.effectivePolicy, result.taskDeadline),
      el("p", muted, result.sessionBoundaryNote),
      ...(admin
        ? [
            section(
              "管理员通知概况",
              el(
                "p",
                muted,
                "后台采集 " + collectorStateLabel(result.collector.state),
              ),
              el(
                "p",
                muted,
                result.taskPolicy.enabled
                  ? "全局汇总时间 " + policyValue(result.taskPolicy.digestRunAt)
                  : "全局任务策略已停用",
              ),
              el("h3", {}, "当前实例投递统计"),
              outboxCounts(result.recentOutbox),
            ),
          ]
        : []),
    );
  } catch (error) {
    if (!scope.page) throw error;
    if (scope.current())
      container.replaceChildren(
        el(
          "div",
          { class: "bzt-page neon-notification-page" },
          el("h1", { class: "page-title" }, "我的企微提醒"),
          status("暂时无法核对提醒，请重新读取。"),
          el(
            "button",
            { type: "button", class: "btn-secondary", onClick: scope.reload },
            "重新读取",
          ),
        ),
      );
  } finally {
    loading.remove();
  }
}
