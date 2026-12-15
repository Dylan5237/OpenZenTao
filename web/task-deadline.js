import { formatDateTime } from "./notification-admin-shared.js";
import { icon } from "./meridian-icons.js";

export const deadlineTiming = {
  overdue: "已逾期",
  due_today: "今日到期",
  due_soon: "即将到期",
  normal: "排期正常",
  unscheduled: "未排期",
};

const managerWarnings = {
  manager_not_configured: "未配置任务主管，请联系管理员。",
  manager_ambiguous: "主管配置存在冲突，请联系管理员。",
  manager_mapping_missing: "有主管的企微账号映射尚未审批。",
  notification_disabled: "主管通知未启用。",
  manager_notify_not_live:
    "试运行仅核对范围，不会发送企微消息。如需协调请直接联系主管。",
  manager_acl_denied: "主管在禅道无权查看该任务。",
  manager_authorization_unverified: "主管的任务查看权限须在发送前核验。",
  manager_authorization_unavailable: "暂时无法核验主管在禅道的任务权限。",
  not_visible: "主管不在企微应用可见范围内。",
  invalid_user: "主管的企微成员状态不可用。",
};

export function taskLocationLabel(task) {
  return (
    "产品 " +
    (task.productName ??
      (task.product != null ? "#" + task.product : "未指定")) +
    " · 模块 " +
    (task.moduleName ?? (task.module != null ? "#" + task.module : "未指定"))
  );
}

export function deadlineManagerHint(task) {
  const names =
    task.managers
      ?.map(({ managerName, managerAccount }) => managerName || managerAccount)
      .join("、") ||
    task.managerName ||
    task.managerAccount;
  return [
    names && "匹配主管 " + names,
    task.managerReasonCode
      ? (managerWarnings[task.managerReasonCode] ?? "主管通知条件待核验。")
      : names && "发送前将核验主管权限。",
  ]
    .filter(Boolean)
    .join(" · ");
}

const terminalHttpStatuses = new Set([400, 403, 404, 409, 422]);
const terminalWriteState = (state) =>
  state === "failed" || state === "confirmed";

function add(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function newRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function button(parent, label, action, style = "btn-secondary") {
  const node = add(parent, "button", label, style);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function fact(parent, label, value) {
  const cell = add(parent, "div");
  add(cell, "dt", label);
  return add(cell, "dd", value);
}

async function showStory(parent, summary, scope, taskId) {
  const note = add(parent, "p", "正在读取关联需求…", "task-deadline-muted");
  try {
    const result = await scope.context(taskId);
    if (!scope.current()) return;
    if (result.taskId !== taskId) throw new Error();
    const { story } = result;
    if (story === null) {
      note.textContent = "此任务未关联需求。";
      return;
    }
    parent.replaceChildren();
    const label = "#" + story.id + " " + story.title;
    const link = fact(summary, "关联需求");
    if (scope.openStory) {
      button(
        link,
        label,
        () => {
          if (scope.current()) scope.openStory(story.id);
        },
        "task-deadline-link",
      );
    } else link.textContent = label;
    add(parent, "h3").append(icon("BookOpen"), "需求范围");
    add(parent, "p", story.spec || "暂无需求正文。");
    add(parent, "h3").append(icon("CircleCheck"), "验收条件");
    if (story.verify) {
      const checks = add(parent, "ul", undefined, "task-deadline-checks");
      for (const line of story.verify.split(/\r?\n/u)) {
        if (line.trim()) add(checks, "li", line);
      }
    } else add(parent, "p", "暂无验收条件。");
    if (story.truncated)
      add(parent, "p", "内容较长，已截取部分文字。", "task-deadline-muted");
  } catch (error) {
    if (!scope.current()) return;
    if (
      [401, 403, 404].includes(error.status) ||
      ["PERMISSION_DENIED", "NOT_FOUND", "AUTH_FAILED"].includes(error.code)
    ) {
      parent.replaceChildren();
      return;
    }
    note.textContent = "暂时无法读取关联需求，可刷新任务后重试。";
  }
}

export function deadlineReceiptMessage(receipt) {
  if (receipt.writeState === "failed") return "禅道拒绝了本次修改。";
  if (receipt.writeState !== "confirmed")
    return (
      "禅道结果待核对，请使用同一次提交核对，避免重复改期。" +
      (receipt.requestId ? " 提交编号 " + receipt.requestId : "")
    );
  const notification =
    {
      accepted: "企微已接受主管通知请求，实际收件待确认。",
      pending: "主管通知正在等待发送。",
      unknown: "主管通知结果待人工核对。",
      failed: "部分或全部主管通知待管理员处理。",
      cancelled: "主管通知已取消。",
      simulated: "主管通知已完成模拟，实际投递为零。",
      skipped: "主管通知未发送。",
    }[receipt.notifyState] ?? "主管通知状态待核对。";
  const comment =
    {
      confirmed: "改期原因已写入禅道历史。",
      skipped: "改期原因尚未写入禅道历史，可在近期记录中补写一次。",
      failed: "改期原因写入禅道历史失败，不影响已确认的截止日期。",
      unknown: "改期原因写入结果待核对，不影响已确认的截止日期。",
    }[receipt.commentState] ?? "";
  const update = receipt.newDeadline
    ? "禅道截止日期已更新至 " + receipt.newDeadline + "。"
    : "禅道截止日期已更新。";
  return update + notification + comment;
}

const needsCommentReplay = (row) =>
  row.writeState === "confirmed" &&
  row.commentState === "skipped" &&
  Boolean(row.requestId);

export async function renderTaskDeadline(
  root,
  scope,
  preferredTaskId,
  options = {},
) {
  const heading = add(root, "header", undefined, "task-deadline-header");
  heading.append(icon("CalendarClock", 18));
  const title = add(heading, "h1", "任务详情", "task-deadline-heading");
  title.tabIndex = -1;
  if (options.onClose) {
    const close = button(heading, "×", options.onClose, "btn-ghost");
    close.setAttribute("aria-label", "关闭弹窗");
  }
  const status = add(root, "p", "正在读取本人任务…", "task-deadline-status");
  status.setAttribute("role", "status");
  const body = add(root, "div", undefined, "task-deadline-scroll");
  const content = add(body, "div");
  const footer = add(root, "footer", undefined, "task-deadline-actions");
  let submitted;

  function screen(label, panel) {
    title.textContent = label;
    body.replaceChildren(panel);
    body.scrollTop = 0;
    footer.replaceChildren();
    title.focus?.();
  }

  function detailActions() {
    if (options.onClose) button(footer, "关闭", options.onClose);
  }

  function announce(message, tone = "info") {
    status.textContent = message;
    status.dataset.tone = tone;
    status.hidden = !message;
  }

  function confirmed(receipt) {
    submitted = undefined;
    if (!options.onClose) return options.onAdjusted(receipt);
    const panel = document.createElement("div");
    screen("改期回执", panel);
    announce(
      deadlineReceiptMessage(receipt),
      receipt.notifyState === "accepted" ? "success" : "warning",
    );
    if (["skipped", "simulated", "cancelled"].includes(receipt.notifyState))
      add(
        panel,
        "p",
        "如需同步改期安排，请直接联系主管及相关同事。",
        "task-deadline-muted",
      );
    button(
      footer,
      "完成并返回",
      () => {
        if (scope.current()) options.onAdjusted(receipt);
      },
      "btn-primary",
    );
  }

  async function showReceipt(receipt, requestId) {
    const message = deadlineReceiptMessage({
      ...receipt,
      requestId: receipt.requestId ?? requestId,
    });
    if (receipt.writeState === "confirmed") scope.onDeadlineChanged?.(receipt);
    if (
      receipt.writeState === "confirmed" &&
      receipt.commentState !== "skipped" &&
      options.onAdjusted
    ) {
      confirmed(receipt);
      return;
    }
    if (!terminalWriteState(receipt.writeState)) {
      announce(message, "warning");
      return;
    }
    if (submitted?.requestId === requestId) submitted = undefined;
    const refreshed = await refreshData(requestId);
    if (scope.current())
      announce(
        refreshed ? message : message + " 刷新失败，请重新读取任务。",
        receipt.writeState === "failed"
          ? "danger"
          : receipt.commentState !== "skipped" &&
              ["accepted", "simulated"].includes(receipt.notifyState)
            ? "success"
            : "warning",
      );
  }

  function showSubmitError(error, requestId) {
    const terminal = terminalHttpStatuses.has(error.status);
    if (terminal && submitted?.requestId === requestId) submitted = undefined;
    const message =
      error.code === "PLAN_STALE"
        ? "任务已变化，请刷新后重新提交。"
        : error.status
          ? error.message
          : "本次请求结果待核对，请使用同一次提交重试核对。";
    announce(
      message + (terminal ? "" : " 提交编号 " + requestId),
      terminal ? "danger" : "warning",
    );
  }

  function addReplayAction(line, row, label, pendingText) {
    const check = add(line, "button", label, "btn-secondary");
    check.type = "button";
    check.addEventListener("click", async () => {
      if (check.disabled || !scope.current()) return;
      check.disabled = true;
      announce(pendingText);
      try {
        const receipt = await scope.submit({
          requestId: row.requestId,
          taskId: row.taskId,
          expectedOldDeadline: row.oldDeadline || null,
          newDeadline: row.newDeadline,
          reason: row.reason,
        });
        if (scope.current()) await showReceipt(receipt, row.requestId);
      } catch (error) {
        if (scope.current()) showSubmitError(error, row.requestId);
      } finally {
        if (scope.current()) check.disabled = false;
      }
    });
  }

  async function load(announcedId) {
    const data = await scope.candidates();
    if (!scope.current()) return;
    const recent = data.recent.filter(
      ({ taskId }) => preferredTaskId == null || taskId === preferredTaskId,
    );
    const resolved =
      submitted &&
      recent.find(
        (row) =>
          row.requestId === submitted.requestId &&
          terminalWriteState(row.writeState),
      );
    if (resolved) {
      submitted = undefined;
      if (resolved.writeState === "confirmed")
        scope.onDeadlineChanged?.(resolved);
      if (
        resolved.writeState === "confirmed" &&
        resolved.commentState !== "skipped" &&
        options.onAdjusted
      ) {
        confirmed(resolved);
        return;
      }
    }

    const preferredTask = data.tasks.find(({ id }) => id === preferredTaskId);
    const seenConfirmedTasks = new Set();
    const replayableIds = new Set();
    for (const row of recent) {
      const isLatestConfirmedForTask =
        row.writeState === "confirmed" && !seenConfirmedTasks.has(row.taskId);
      if (row.writeState === "confirmed") seenConfirmedTasks.add(row.taskId);
      const matchedTask = data.tasks.find((t) => t.id === row.taskId);
      if (
        needsCommentReplay(row) &&
        isLatestConfirmedForTask &&
        Boolean(
          matchedTask &&
          !matchedTask.blockedReason &&
          matchedTask.deadline === row.newDeadline,
        ) &&
        row.requestId
      ) {
        replayableIds.add(row.requestId);
      }
    }
    const canOfferCommentReplay = (row) =>
      Boolean(row?.requestId && replayableIds.has(row.requestId));

    content.replaceChildren();
    screen("任务详情", content);
    detailActions();
    announce(
      [
        data.completeness === "partial" &&
          "部分执行暂不可读，以下仅展示已核对的任务。",
        preferredTaskId != null &&
          !preferredTask &&
          "该任务不在当前可调整的本人任务范围内。",
        canOfferCommentReplay(resolved) &&
          "本次截止日期已确认，请在近期改期中点击“补写禅道备注”记录原因。",
        submitted && deadlineReceiptMessage(submitted),
      ]
        .filter(Boolean)
        .join(" "),
      "warning",
    );
    const formAvailable =
      preferredTask || (preferredTaskId == null && data.tasks.length);
    if (formAvailable) renderDetails(data, preferredTask);
    else if (preferredTaskId == null)
      add(content, "p", "当前没有可调整的本人任务。", "task-deadline-muted");

    if (recent.length) {
      add(content, "h2", "近期改期");
      const history = add(content, "ul", undefined, "task-deadline-history");
      for (const row of recent) {
        const line = add(history, "li");
        add(
          line,
          "strong",
          "任务 #" +
            row.taskId +
            " · " +
            (row.oldDeadline || "未设置") +
            " → " +
            row.newDeadline,
        );
        if (row.changedAt != null)
          add(
            line,
            "div",
            formatDateTime(row.changedAt),
            "task-deadline-muted",
          );
        if (!announcedId || row.requestId !== announcedId)
          add(line, "div", deadlineReceiptMessage(row), "task-deadline-muted");
        add(line, "div", row.reason, "task-deadline-muted");
        if (
          row.writeState === "unknown" &&
          row.requestId &&
          (!formAvailable || row.requestId !== submitted?.requestId)
        ) {
          addReplayAction(
            line,
            row,
            "核对状态",
            "正在反查禅道… 提交编号 " + row.requestId,
          );
        } else if (canOfferCommentReplay(row)) {
          addReplayAction(
            line,
            row,
            "补写禅道备注",
            "正在补写禅道历史备注… 提交编号 " + row.requestId,
          );
        }
      }
    }
  }

  function renderDetails(data, preferredTask) {
    let picker;
    if (!preferredTask) {
      picker = add(
        add(content, "label", "任务", "task-deadline-picker"),
        "select",
      );
      for (const task of data.tasks) {
        const option = add(picker, "option", "#" + task.id + " " + task.name);
        option.value = String(task.id);
      }
      picker.value = String(submitted?.taskId ?? data.tasks[0].id);
      picker.disabled = Boolean(submitted);
      picker.addEventListener("change", describe);
    }
    const panel = add(content, "section", undefined, "task-deadline-info");

    function describe() {
      const task =
        preferredTask ??
        data.tasks.find(({ id }) => id === Number(picker.value));
      // 每次选中都替换容器，迟到的需求响应只能写入已移除的节点。
      panel.replaceChildren();
      screen(task ? "任务 #" + task.id : "任务详情", content);
      detailActions();
      if (!task) return;
      const hero = add(panel, "div", undefined, "task-deadline-hero");
      add(hero, "h2", task.name);
      const badge = add(
        hero,
        "span",
        deadlineTiming[task.timeState] ?? task.status,
        "task-deadline-badge",
      );
      badge.dataset.tone = task.timeState;
      add(hero, "div", taskLocationLabel(task), "task-deadline-muted");
      const summary = add(panel, "dl", undefined, "task-deadline-summary");
      if (!task.blockedReason)
        fact(summary, "任务负责人", scope.ownerName || "本人");
      fact(summary, "当前截止日期", task.deadline || "未设置").dataset.tone =
        task.timeState;
      if (scope.context && !task.blockedReason)
        void showStory(
          add(panel, "div", undefined, "task-deadline-story"),
          summary,
          scope,
          task.id,
        );

      const blockedMessages = {
        multi_person_blocked: "多人任务请在禅道页面调整。",
        parent_task_blocked: "父任务请在禅道页面调整。",
      };
      const warning =
        task.blockedMessage ||
        (task.blockedReason &&
          (blockedMessages[task.blockedReason] ??
            "当前任务暂不支持自助改期。")) ||
        (!data.writeAvailable ? "当前改期写入不可用。" : "");
      if (warning) add(panel, "p", warning, "task-deadline-muted");
      else if (submitted) preview(task, submitted, describe);
      else {
        add(
          panel,
          "p",
          "改期前请核对需求范围和验收条件，确认提交后将回读禅道核对结果。",
          "task-deadline-note",
        );
        const adjust = button(
          footer,
          "调整截止日期",
          () => edit(task, describe),
          "btn-primary",
        );
        adjust.append(icon("CalendarClock"));
      }
      if (warning || !submitted) refreshAction();
    }

    describe();
  }

  async function refreshData(announcedId) {
    content.replaceChildren();
    screen("任务详情", content);
    announce("正在刷新本人任务…");
    try {
      await load(announcedId);
      return true;
    } catch {
      if (scope.current()) {
        announce(
          "刷新失败，请稍后重试。" +
            (submitted ? " 提交编号 " + submitted.requestId : ""),
          "danger",
        );
        detailActions();
        refreshAction();
      }
      return false;
    }
  }

  function refreshAction() {
    return button(
      footer,
      "刷新任务",
      () => {
        if (scope.current()) void refreshData();
      },
      "btn-ghost task-deadline-refresh",
    );
  }

  function edit(task, back, draft) {
    const form = document.createElement("form");
    form.className = "task-deadline-form";
    form.noValidate = true;
    screen("调整截止日期 · 第 1/2 步", form);
    const summary = add(form, "div");
    add(summary, "strong", "#" + task.id + " " + task.name);
    add(
      summary,
      "div",
      "当前截止日期：" + (task.deadline || "未设置"),
      "task-deadline-muted",
    );
    const dateLabel = add(form, "label", "新的截止日期");
    const date = add(dateLabel, "input");
    date.type = "date";
    date.required = true;
    const dateHint = add(dateLabel, "span", undefined, "task-deadline-muted");
    dateHint.id = "task-deadline-date-hint";
    date.setAttribute("aria-describedby", dateHint.id);
    const reasonLabel = add(form, "label", "调整原因（2–500 字）");
    const reason = add(reasonLabel, "textarea");
    reason.rows = 3;
    reason.required = true;
    const counter = add(
      reasonLabel,
      "span",
      "0 / 500",
      "task-deadline-counter",
    );
    counter.id = "task-deadline-reason-count";
    const validation = add(form, "p", undefined, "task-deadline-validation");
    validation.id = "task-deadline-validation";
    validation.setAttribute("role", "alert");
    validation.hidden = true;
    date.value = draft?.newDeadline ?? "";
    date.min = task.estStarted || "";
    dateHint.textContent = task.estStarted
      ? "最早可选日期为 " + task.estStarted + "。"
      : "";
    dateHint.hidden = !task.estStarted;
    reason.value = draft?.reason ?? "";
    reason.placeholder = "例如，评审人时间冲突，改到本周五。无需重复填写日期。";
    add(
      form,
      "p",
      "下一步仅生成预览。确认后将提交改期，原因用于禅道备注及主管知会。",
      "task-deadline-note",
    );
    button(footer, "返回任务", back);
    button(footer, "生成改期预览", () => form.requestSubmit(), "btn-primary");

    function clearError() {
      validation.hidden = true;
      date.setAttribute("aria-invalid", "false");
      reason.setAttribute("aria-invalid", "false");
      date.setAttribute("aria-describedby", dateHint.id);
      reason.setAttribute("aria-describedby", counter.id);
    }

    function showError(field, message) {
      validation.textContent = message;
      validation.hidden = false;
      field.setAttribute("aria-invalid", "true");
      field.setAttribute(
        "aria-describedby",
        (field === date ? dateHint.id : counter.id) + " " + validation.id,
      );
      field.focus?.();
    }

    function countReason() {
      const length = [...reason.value.trim()].length;
      counter.textContent = length + " / 500";
      counter.dataset.overLimit = String(length > 500);
    }

    clearError();
    countReason();
    date.addEventListener("input", () => {
      announce("");
      clearError();
    });
    reason.addEventListener("input", () => {
      announce("");
      clearError();
      countReason();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!scope.current() || submitted) return;
      clearError();
      const newDeadline = date.value;
      const trimmed = reason.value.trim();
      const reasonLength = [...trimmed].length;
      if (!newDeadline) return showError(date, "请选择新的截止日期。");
      if (newDeadline === task.deadline)
        return showError(date, "新截止日期须与原日期不同。");
      if (task.estStarted && newDeadline < task.estStarted)
        return showError(
          date,
          "新截止日期不得早于预计开始日期（" + task.estStarted + "）。",
        );
      if (
        reasonLength < 2 ||
        reasonLength > 500 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(trimmed)
      )
        return showError(
          reason,
          "请输入 2 到 500 字的调整原因，避免使用控制字符。",
        );
      // 只排版与所选截止日完全一致的独立日期。相邻的长数字、链接等仍由隐私校验拒绝。
      const formatted = trimmed.replace(/(?:\d[\s-]*){6,}\d/gu, (digits) =>
        digits === newDeadline
          ? digits.replace(/^(\d{4})-(\d{2})-(\d{2})$/u, "$1年$2月$3日")
          : digits,
      );
      if (
        /(?:\d[\s-]*){7,}|https?:|@|患者|病历|病人|诊疗|诊断|病例|身份证|医保|手机号|住院号|门诊号|姓名|patient|medical\.record/iu.test(
          formatted.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, ""),
        )
      )
        return showError(
          reason,
          "调整原因中请移除长数字、联系方式、个人资料和链接。其他日期请写作“12月18日”。",
        );
      if ([...formatted].length > 500)
        return showError(
          reason,
          "调整原因中的日期排版后超过 500 字，请精简后再预览。",
        );
      announce("");
      preview(
        task,
        {
          taskId: task.id,
          expectedOldDeadline: task.deadline,
          expectedLastEditedDate: task.lastEditedDate,
          newDeadline,
          reason: formatted,
        },
        back,
        trimmed,
      );
    });
  }

  function preview(task, draft, back, original = draft.reason) {
    const panel = document.createElement("section");
    screen("核对改期预览 · 第 2/2 步", panel);
    add(
      panel,
      "p",
      "请核对任务、截止日期和调整原因。主管通知结果以提交后的回执为准。",
      "task-deadline-note",
    );
    const review = add(panel, "dl", undefined, "task-deadline-review");
    fact(review, "目标任务", "#" + task.id + " " + task.name);
    const dates = fact(
      review,
      "截止日期变化",
      (draft.expectedOldDeadline || "未设置") + " → ",
    );
    add(dates, "strong", draft.newDeadline);
    fact(review, "调整原因", draft.reason);
    if (original !== draft.reason)
      add(
        panel,
        "p",
        "已将原因中相同的截止日写成年月日格式，确认后按上方文字提交。",
        "task-deadline-note",
      );
    const routing = deadlineManagerHint(task);
    if (routing) fact(review, "主管知会", routing);
    const editButton =
      !submitted &&
      button(footer, "返回修改", () =>
        edit(task, back, { ...draft, reason: original }),
      );
    const confirm = button(
      footer,
      "确认调整至 " + draft.newDeadline,
      commit,
      "btn-primary",
    );
    const refresh = refreshAction();

    function setControls(busy) {
      if (editButton) {
        editButton.hidden = Boolean(submitted);
        editButton.disabled = busy || Boolean(submitted);
      }
      refresh.disabled = busy;
      confirm.disabled = busy;
      confirm.textContent = busy
        ? "正在核对…"
        : submitted
          ? "核对本次提交"
          : "确认调整至 " + draft.newDeadline;
    }
    setControls(false);

    async function commit() {
      if (confirm.disabled || !scope.current()) return;
      submitted ??= { ...draft, requestId: newRequestId() };
      const { requestId } = submitted;
      setControls(true);
      announce("正在提交并回读禅道…");
      try {
        const receipt = await scope.submit(submitted);
        if (scope.current()) await showReceipt(receipt, requestId);
      } catch (error) {
        if (scope.current()) {
          showSubmitError(error, requestId);
          if (!submitted && back)
            edit(task, back, { ...draft, reason: original });
        }
      } finally {
        if (scope.current()) setControls(false);
      }
    }
  }

  await load();
}
