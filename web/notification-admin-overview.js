import {
  badge,
  collectorStateLabel,
  createMemberNameResolver,
  deliveryStateMeta,
  el,
  formatDateTime,
  openConfirmModal,
  openDrawer,
  productNameOf,
  reasonCodeLabel,
} from "./notification-admin-shared.js";

import { scenarios } from "./notification-admin-records.js";

const outboxStates = [
  "pending",
  "sending",
  "simulated",
  "accepted",
  "failed",
  "unknown",
  "cancelled",
];

const collectorStates = {
  ready: ["连接正常", "success"],
  recovering: ["正在恢复连接", "info"],
  auth_failed: ["认证失败", "danger"],
  suspended: ["认证已暂停", "warn"],
  revoked: ["会话已撤销", "warn"],
  unconfigured: ["尚未建立会话", "muted"],
};

function outboxMeta(state) {
  return state === "sending"
    ? { label: "发送中", tone: "info" }
    : deliveryStateMeta(state);
}

function outboxSummary(counts, onSelect) {
  return el(
    "div",
    { class: "na-table-wrap" },
    el(
      "table",
      { class: "na-table", "aria-label": "出箱状态" },
      el(
        "thead",
        null,
        el(
          "tr",
          null,
          outboxStates.map((state) => {
            const { label, tone, description } = outboxMeta(state);
            return el(
              "th",
              { scope: "col", title: description },
              badge(label, tone),
            );
          }),
        ),
      ),
      el(
        "tbody",
        null,
        el(
          "tr",
          null,
          outboxStates.map((state) => {
            const count = counts?.[state] ?? "—";
            return el(
              "td",
              null,
              onSelect
                ? el(
                    "button",
                    {
                      type: "button",
                      class: "btn-secondary btn-sm",
                      "aria-label":
                        "查看" +
                        outboxMeta(state).label +
                        "记录，数量 " +
                        count,
                      onclick: () => onSelect(state),
                    },
                    count,
                  )
                : count,
            );
          }),
        ),
      ),
    ),
  );
}

function list(items, empty) {
  return items.length
    ? el(
        "ul",
        null,
        items.map((item) => el("li", null, item)),
      )
    : el("p", { class: "na-muted" }, empty);
}

export function createSimulation(ctx) {
  const { request, toast } = ctx;
  const simulationResult = el("div", {
    class: "na-form",
    role: "status",
    hidden: true,
  });
  const simulate = el(
    "button",
    {
      type: "button",
      class: "btn-primary",
      onclick: async () => {
        simulate.disabled = true;
        simulationResult.hidden = false;
        simulationResult.textContent = "正在执行沙箱模拟…";
        try {
          const result = await request("simulate", {});
          if (!ctx.current()) return;
          if (result.mode !== "dry-run")
            throw new Error("未取得沙箱试跑回执。");
          const nameOf = createMemberNameResolver(ctx.catalog.users);
          const gaps = [
            ...(result.taskGaps ?? []),
            ...(result.bugs?.gaps ?? []),
          ];
          const lines = (result.details ?? []).map((row) => {
            const tasks = row.digestTasks
              ?.map(
                ({ id, covered }) =>
                  "#" + id + (covered ? "" : "（卡片未列出）"),
              )
              .join("、");
            return [
              nameOf(row.recipientAccount),
              scenarios[row.scenario] ?? "通知",
              outboxMeta(row.state).label,
              tasks,
            ]
              .filter(Boolean)
              .join(" · ");
          });
          const summary = [
            "仅模拟 · 真实企微发送 0 条",
            "模拟接收人 " +
              result.recipients +
              " 位 · 读取缺口 " +
              gaps.length +
              " 项 · 策略冲突 " +
              (result.conflicts?.length ?? 0) +
              " 项",
            "本轮明细（最多 100 条）",
            ...lines,
          ].join("\n");
          const copy = el(
            "button",
            {
              type: "button",
              class: "btn-secondary",
              onclick: async () => {
                try {
                  await navigator.clipboard.writeText(summary);
                  copy.textContent = "已复制模拟摘要";
                } catch {
                  const text = el("textarea", {
                    "aria-label": "手动复制模拟摘要",
                    rows: 5,
                  });
                  text.value = summary;
                  text.readOnly = true;
                  copy.replaceWith(text);
                  text.select();
                }
              },
            },
            "复制模拟摘要",
          );
          simulationResult.replaceChildren(
            el("strong", null, "本轮模拟完成，真实企微发送 0 条"),
            el(
              "p",
              null,
              "读取任务 " +
                result.tasks +
                " 项 · 模拟接收人 " +
                result.recipients +
                " 位",
            ),
            el(
              "p",
              { class: "na-muted" },
              "读取来源：" +
                (result.reader === "collector"
                  ? "只读采集器"
                  : "管理员只读会话") +
                " · 读取缺口 " +
                gaps.length +
                " 项 · 策略冲突 " +
                (result.conflicts?.length ?? 0) +
                " 项",
            ),
            outboxSummary(result.outbox),
            el(
              "ul",
              null,
              gaps.map((gap) =>
                el(
                  "li",
                  null,
                  gap.source ?? "读取缺口",
                  " · ",
                  gap.reasonCode
                    ? reasonCodeLabel(gap.reasonCode)
                    : (gap.reason ?? "数据不完整"),
                ),
              ),
            ),
            el(
              "details",
              null,
              el("summary", null, "本轮模拟明细（最多显示 100 条）"),
              result.details?.length
                ? el(
                    "ul",
                    null,
                    lines.map((line) => el("li", null, line)),
                  )
                : el("p", null, "本轮未返回模拟投递明细。"),
            ),
            "本轮结果仅在当前页面显示，不写入通知记录。摘要含成员和任务编号，请仅在授权范围内使用。",
            copy,
          );
          toast?.("安全模拟试跑已完成（真实发送 0 条）", "success");
        } catch (error) {
          simulationResult.textContent =
            error instanceof Error ? error.message : "安全模拟失败，请重试。";
        } finally {
          simulate.disabled = false;
        }
      },
    },
    "执行安全模拟试跑",
  );

  return { simulate, simulationResult };
}

export async function renderOverviewPage(container, ctx) {
  const { state, catalog, request, navigatePage, refresh, toast } = ctx;
  const {
    collector,
    capabilities = {},
    grants = [],
    conflicts = [],
    outbox,
  } = state;
  const configured = capabilities.collectorConfigured === true;
  const collectorStatus = configured
    ? (collectorStates[collector?.state] ?? ["连接状态未读取", "muted"])
    : ["未配置只读采集器", "muted"];
  const [connectionLabel, connectionTone] = collectorStatus;
  const managedProducts = (catalog.products ?? []).filter(
    (entry) => entry.managed,
  );
  const managedProjects = (catalog.projects ?? []).filter(
    (entry) => entry.managed,
  );
  const catalogGaps = catalog.gaps ?? [];
  const collectionGaps = state.gaps ?? [];
  const remediationOnly = (state.deadlineRemediation ?? []).filter(
    (row) => !row.outboxId || !["failed", "unknown"].includes(row.state),
  ).length;
  const recordIssues =
    (outbox?.failed ?? 0) + (outbox?.unknown ?? 0) + remediationOnly;
  const approved = new Set(
    grants
      .filter((grant) => grant.mappingStatus === "approved")
      .map((grant) => grant.account),
  );
  const peopleWaiting = (catalog.users ?? []).filter(
    (user) =>
      !user.deleted && user.enabled !== false && !approved.has(user.account),
  ).length;

  function collectorAction(label, action, enabled, reason, description) {
    return el(
      "div",
      { class: "na-field" },
      el(
        "button",
        {
          type: "button",
          class: "btn-secondary",
          disabled: !enabled,
          onclick: () =>
            openConfirmModal({
              title: label,
              description,
              confirmLabel: label,
              tone: action === "collector/revoke" ? "danger" : undefined,
              onConfirm: async () => {
                await request(action, {});
                await refresh();
                toast?.(
                  action === "collector/revoke"
                    ? "采集会话已撤销"
                    : "采集凭据轮换已完成",
                  "success",
                );
              },
            }),
        },
        label,
      ),
      enabled ? null : el("small", { class: "na-muted" }, reason),
    );
  }

  function showDiagnostics() {
    openDrawer({
      title: "技术诊断详情",
      buildContent: () =>
        el(
          "div",
          { class: "na-form" },
          el("h3", null, "采集器"),
          el(
            "p",
            null,
            collector?.state &&
              collectorStateLabel(collector.state) !== connectionLabel
              ? connectionLabel + " · " + collectorStateLabel(collector.state)
              : connectionLabel,
          ),
          el(
            "p",
            null,
            "最近认证 " + formatDateTime(collector?.lastAuthenticatedAt),
          ),
          el(
            "p",
            null,
            "认证状态说明 " +
              (collector?.errorCode
                ? reasonCodeLabel(collector.errorCode)
                : "—"),
          ),
          el(
            "p",
            null,
            "采集产品编号 " + (collector?.scope?.products?.join("、") || "—"),
          ),
          el(
            "p",
            null,
            "采集项目编号 " + (collector?.scope?.projects?.join("、") || "—"),
          ),
          el("h3", null, "最近采集事件"),
          list(
            [...(state.recentCollectorEvents ?? [])]
              .reverse()
              .map((event) =>
                [
                  collectorStateLabel(event.state),
                  formatDateTime(event.lastAuthenticatedAt),
                  event.errorCode ? reasonCodeLabel(event.errorCode) : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
            "暂无采集事件。",
          ),
          el("h3", null, "读取缺口"),
          list(
            [...catalogGaps, ...collectionGaps].map((gap) =>
              [
                gap.source,
                gap.reason ||
                  (gap.reasonCode ? reasonCodeLabel(gap.reasonCode) : null),
              ]
                .filter(Boolean)
                .join(" · "),
            ),
            "当前未报告读取缺口。",
          ),
        ),
    });
  }

  const { simulate, simulationResult } = createSimulation(ctx);
  function attentionCard(title, count, description, page) {
    return el(
      "article",
      { class: "panel-card na-card" },
      el("h3", null, title),
      el("strong", { class: "na-kpi" }, count),
      el("p", { class: "na-muted" }, description),
      el(
        "button",
        {
          type: "button",
          class: "btn-secondary btn-sm",
          onclick: () => navigatePage(page),
        },
        "查看" + title,
      ),
    );
  }

  container.replaceChildren(
    el(
      "section",
      { class: "na-page" },
      el("header", { class: "na-head" }, el("h1", null, "运行概览"), simulate),
      el(
        "p",
        { class: "na-muted" },
        "试跑读取已保存的规则，在临时账本模拟任务与 Bug 通知。停用的规则也可能参与模拟，不会外发。",
      ),
      simulationResult,
      el(
        "div",
        { class: "na-kpi-grid" },
        attentionCard(
          "人员与授权",
          peopleWaiting,
          "已读取的在职成员中，尚未确认接收授权的人数。",
          "notify-people",
        ),
        attentionCard(
          "通知策略",
          conflicts.length,
          "当前检测到的策略冲突。",
          "notify-policy",
        ),
        attentionCard(
          "通知记录",
          recordIssues,
          "发送失败、结果未知或待处理的改期通知。",
          "notify-records",
        ),
      ),
      el(
        "section",
        { class: "panel-card na-card" },
        el(
          "header",
          { class: "na-head" },
          el("h2", null, "只读采集器"),
          badge(connectionLabel, connectionTone),
        ),
        el(
          "p",
          null,
          "最近认证 " + formatDateTime(collector?.lastAuthenticatedAt),
        ),
        el(
          "p",
          { class: "na-muted" },
          "采集凭据由服务端管理。轮换能力取决于操作系统托管配置。",
        ),
        el(
          "div",
          { class: "na-actions" },
          collectorAction(
            "轮换采集凭据",
            "collector/rotate",
            capabilities.collectorCanRotate === true,
            configured ? "当前未启用 OS 托管可轮换凭据" : "未配置只读采集器",
            "轮换会重新读取操作系统托管的只读凭据，并重新建立采集连接。",
          ),
          collectorAction(
            "撤销采集会话",
            "collector/revoke",
            capabilities.collectorCanRevoke === true,
            "未配置只读采集器",
            "撤销后，当前只读采集会话立即失效。",
          ),
        ),
      ),
      el(
        "section",
        { class: "panel-card na-card" },
        el(
          "header",
          { class: "na-head" },
          el("h2", null, "纳管范围"),
          el(
            "button",
            {
              type: "button",
              class: "btn-secondary btn-sm",
              onclick: showDiagnostics,
            },
            "查看技术诊断详情",
          ),
        ),
        el(
          "p",
          null,
          "已读取纳管产品（" +
            managedProducts.length +
            "） " +
            (managedProducts
              .map(({ id }) => productNameOf(id, catalog))
              .join("、") || "暂无可展示产品"),
        ),
        el(
          "p",
          null,
          "已读取纳管项目（" +
            managedProjects.length +
            "） " +
            (managedProjects.map(({ name }) => name).join("、") ||
              "暂无可展示项目"),
        ),
        catalogGaps.length || collectionGaps.length
          ? el(
              "div",
              { class: "na-form", role: "status" },
              el(
                "p",
                null,
                "目录读取缺口 " +
                  catalogGaps.length +
                  " 项 · 后台采集缺口 " +
                  collectionGaps.length +
                  " 项",
              ),
              catalogGaps.length
                ? list([
                    ...new Set(
                      catalogGaps.map(
                        (gap) => gap.reason || "部分业务目录暂时无法读取。",
                      ),
                    ),
                  ])
                : null,
            )
          : el("p", { class: "na-muted" }, "当前未报告读取缺口。"),
      ),
      el(
        "section",
        { class: "panel-card na-card" },
        el("h2", null, "当前实例出箱"),
        outboxSummary(outbox, (deliveryState) =>
          navigatePage("notify-records", { state: deliveryState }),
        ),
        el(
          "p",
          { class: "na-muted" },
          "接口已接受表示企微网关受理成功，实际收件需人工确认。",
        ),
      ),
    ),
  );
}
