import {
  badge,
  createFilterToolbar,
  createMemberNameResolver,
  createSearchablePicker,
  deliveryStateMeta,
  el,
  escapeSearch,
  formatDateTime,
  productNameOf,
  reasonCodeLabel,
  renderWecomMessagePreview,
} from "./notification-admin-shared.js";

const bugStates = { active: "待处理", resolved: "已解决", closed: "已关闭" };
const tokenStates = {
  resolved: "已识别",
  ambiguous: "同名待核对",
  unresolved: "未识别",
  missing: "缺少有效反馈人",
};
const mappingStates = {
  approved: "已确认",
  revoked: "已撤销",
  pending: "待确认",
  missing: "缺少映射",
};
const checks = [
  ["grantApproved", "BUG 通知授权"],
  ["minimalDisclosureApproved", "最小披露授权"],
  ["productAllowed", "产品权限"],
];
const releaseCheckStates = {
  verified: "已核实",
  unlinked: "未关联",
  pending: "待核实",
};
const releaseCheckTones = {
  verified: "success",
  unlinked: "muted",
  pending: "warn",
};
const releaseCheckReasons = {
  bug_list_incomplete: "Bug 列表不完整，无法完成核对",
  bug_detail_unavailable: "无法读取 Bug 详情",
  bug_detail_mismatch: "Bug 详情与列表不一致",
  bug_deleted: "Bug 已删除",
  bug_not_fixed: "Bug 未标记为已修复",
  missing_resolved_build: "缺少正整数修复构建",
  release_list_unavailable: "无法读取正式发布列表",
  release_list_incomplete: "正式发布列表不完整",
  release_list_mismatch: "发布列表包含其他产品记录",
  release_detail_unavailable: "无法读取发布详情",
  release_detail_mismatch: "发布明细与列表不一致",
  release_not_found: "未找到包含该构建的发布",
  release_not_published: "没有有效的正式发布记录",
  release_verified: "正式发布记录已核对",
};

function releaseCheckLabel(check) {
  return releaseCheckStates[check?.status] ?? "待核实";
}

function releaseCheckCell(bug) {
  const check = bug.releaseCheck;
  const state = releaseCheckStates[check?.status] ? check.status : "pending";
  return el(
    "td",
    { class: "na-cell-wrap" },
    badge(releaseCheckLabel(check), releaseCheckTones[state] ?? "warn"),
    check?.reasonCode && releaseCheckReasons[check.reasonCode]
      ? el("p", { class: "na-muted" }, releaseCheckReasons[check.reasonCode])
      : null,
    state === "verified" && typeof check.releaseId === "number"
      ? el(
          "p",
          { class: "na-muted" },
          typeof check.resolvedBuildId === "number"
            ? "修复构建 #" + check.resolvedBuildId + " · "
            : "",
          "正式发布 #" + check.releaseId,
          check.releaseName ? " · " + check.releaseName : "",
        )
      : null,
  );
}

function table(headings, body) {
  return el(
    "div",
    { class: "na-table-wrap" },
    el(
      "table",
      { class: "na-table" },
      el(
        "thead",
        null,
        el(
          "tr",
          null,
          headings.map((heading) => el("th", { scope: "col" }, heading)),
        ),
      ),
      body,
    ),
  );
}

function tokenDiagnostic(token, nameOf) {
  const state = token.deliveryState
    ? deliveryStateMeta(token.deliveryState)
    : null;
  const resolvedLabel = token.resolvedAccount
    ? nameOf(token.resolvedAccount)
    : null;
  return el(
    "li",
    null,
    el(
      "p",
      null,
      token.status === "resolved" && resolvedLabel
        ? el("strong", null, resolvedLabel, " ")
        : token.rawToken
          ? el("strong", null, "填写内容：", token.rawToken, " ")
          : null,
      badge(
        tokenStates[token.status] ?? "状态未读取",
        token.status === "resolved" ? "success" : "warn",
      ),
    ),
    token.status !== "resolved" && resolvedLabel
      ? el("p", null, "反馈人 ", resolvedLabel)
      : null,
    token.candidates?.length
      ? el("p", null, "候选人 ", token.candidates.map(nameOf).join("、"))
      : null,
    token.status === "resolved"
      ? el(
          "p",
          { class: "na-muted" },
          "企微映射 ",
          mappingStates[token.mappingStatus] ?? "未读取",
          " · ",
          checks
            .map(
              ([key, label]) =>
                label +
                " " +
                (token[key] === true
                  ? "已批准"
                  : token[key] === false
                    ? "未批准"
                    : "未读取"),
            )
            .join(" · "),
        )
      : null,
    state
      ? badge(state.label, state.tone)
      : token.status === "resolved"
        ? badge("暂无发送记录")
        : null,
    token.reasonCode
      ? el(
          "p",
          { class: "na-muted" },
          "原因：",
          reasonCodeLabel(token.reasonCode),
        )
      : null,
  );
}

function privacyTester(ctx) {
  const { catalog } = ctx;
  const title = el("textarea", {
    class: "bzt-input",
    required: true,
    maxlength: 1000,
    rows: 3,
  });
  const output = el("div", { class: "na-form", role: "status" });
  const submit = el(
    "button",
    { type: "submit", class: "btn-primary" },
    "运行脱敏测试",
  );
  const moduleItems = (productId) =>
    (catalog.modules ?? [])
      .filter((module) => module.productId === productId)
      .map((module) => ({ value: module.id, label: module.name }));
  const module = createSearchablePicker({
    label: "模块（可选）",
    emptyText: "请先选择有模块目录的产品",
  });
  const product = createSearchablePicker({
    label: "产品（可选）",
    items: (catalog.products ?? []).map(({ id, name }) => ({
      value: id,
      label: name,
    })),
    onChange: (id) => {
      module.setValue(null);
      module.setItems(moduleItems(id));
    },
  });
  const form = el(
    "form",
    { class: "na-form" },
    el("label", { class: "na-field" }, "待测试的 BUG 标题", title),
    el("div", { class: "na-card-grid" }, product.element, module.element),
    el("div", { class: "na-actions" }, submit),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled || !ctx.current()) return;
    const text = title.value.trim();
    const productId = product.getValue();
    const moduleId = module.getValue();
    if (!text) {
      output.replaceChildren(
        el("p", { role: "alert" }, "请输入待测试的标题。"),
      );
      return;
    }
    submit.disabled = true;
    form.inert = true;
    output.replaceChildren(el("p", null, "正在运行服务端脱敏测试…"));
    try {
      const result = await ctx.request("bugs/test-title", {
        title: text,
        ...(productId == null ? {} : { productId }),
        ...(moduleId == null ? {} : { moduleId }),
      });
      if (!ctx.current()) return;
      output.replaceChildren(
        el(
          "div",
          { class: "na-form" },
          el(
            "p",
            null,
            badge(
              result.redacted ? "已脱敏" : "无需脱敏",
              result.redacted ? "info" : "success",
            ),
          ),
          result.directoryAvailable === false ||
            result.completeness === "partial" ||
            result.warning
            ? el(
                "p",
                { role: "alert" },
                badge(
                  result.warning ||
                    "员工目录不可用，标题开头括号内的姓名尚未核验。",
                  "warn",
                ),
              )
            : null,
          el("p", null, "脱敏后标题 ", result.sanitizedTitle ?? "已省略"),
          result.hintWarning
            ? el("p", { class: "na-muted" }, result.hintWarning)
            : null,
          renderWecomMessagePreview(result.previewMessage),
        ),
      );
    } catch (error) {
      if (ctx.current())
        output.replaceChildren(
          el("p", { role: "alert" }, error.message || "脱敏测试失败。"),
        );
    } finally {
      form.inert = false;
      submit.disabled = false;
    }
  });
  return el(
    "section",
    { class: "na-card" },
    el("h2", null, "标题脱敏测试"),
    form,
    output,
  );
}

export async function renderBugsPage(container, ctx) {
  const page = el(
    "div",
    { class: "na-page" },
    el("header", { class: "na-head" }, el("h1", null, "BUG 反馈")),
  );
  const content = el(
    "div",
    { class: "na-page" },
    el("p", { role: "status" }, "正在读取 BUG 反馈诊断…"),
  );
  page.append(content);
  container.replaceChildren(page);
  const data = await ctx.request("bugs");
  if (!ctx.current()) return;
  const { catalog } = ctx;
  const nameOf = createMemberNameResolver(catalog.users);
  const products = new Map(
    (data.products ?? []).map((product) => [product.id, product.name]),
  );
  const releaseSummary = data.releaseSummary ?? {
    total: (data.bugs ?? []).length,
    verified: (data.bugs ?? []).filter(
      (bug) => bug.releaseCheck?.status === "verified",
    ).length,
    unlinked: (data.bugs ?? []).filter(
      (bug) => bug.releaseCheck?.status === "unlinked",
    ).length,
    pending: (data.bugs ?? []).filter(
      (bug) =>
        bug.releaseCheck?.status !== "verified" &&
        bug.releaseCheck?.status !== "unlinked",
    ).length,
  };
  const releaseSummaryCard = el(
    "section",
    { class: "na-card" },
    el("h2", null, "发布核对"),
    el(
      "p",
      null,
      "已核实 " + (releaseSummary.verified ?? 0),
      " · 未关联 " + (releaseSummary.unlinked ?? 0),
      " · 待核实 " + (releaseSummary.pending ?? 0),
      (data.completeness === "partial" ? "（已读取 " : "（共 ") +
        (releaseSummary.total ?? 0) +
        " 条）",
    ),
    el(
      "p",
      { class: "na-muted" },
      "仅按禅道正式发布记录与修复构建逐条核对，发布验收通知保持停发。",
    ),
  );
  const launches = (data.launches ?? []).map((launch) =>
    el(
      "tr",
      null,
      el(
        "td",
        null,
        launch.productName ??
          products.get(launch.productId) ??
          productNameOf(launch.productId, catalog),
      ),
      el("td", null, formatDateTime(launch.enabledAt)),
      el("td", null, formatDateTime(launch.baselineCompletedAt)),
      el(
        "td",
        null,
        launch.maxHistoricalBugId == null
          ? "—"
          : "#" + launch.maxHistoricalBugId,
      ),
      el("td", null, launch.permanentlySilentCount ?? "—"),
    ),
  );
  const baseline = el(
    "section",
    { class: "na-card" },
    el("h2", null, "上线前历史静默基线"),
    launches.length
      ? table(
          [
            "产品",
            "启用时间",
            "基线完成时间",
            "历史最大 BUG 编号",
            "永久静默数",
          ],
          el("tbody", null, launches),
        )
      : el("p", { class: "na-muted" }, "暂无上线基线记录。"),
  );
  const body = el("tbody");
  const pager = el("div", { class: "na-actions" });
  const toolbar = createFilterToolbar({
    placeholder: "搜索 BUG、产品、模块、反馈人、发布或构建编号",
    chips: [
      { value: "all", label: "全部" },
      { value: "missing", label: "未填写反馈人" },
      { value: "historical", label: "历史静默" },
      { value: "verified", label: "发布已核实" },
      { value: "pending", label: "发布待核实" },
      { value: "unlinked", label: "发布未关联" },
    ],
    onFilterChange: (filters) => draw(filters),
  });
  function draw({ query, chip }, pageNo = 1) {
    const needle = escapeSearch(query);
    const matches = (data.bugs ?? []).filter((bug) => {
      if (chip === "missing" && bug.hasStructuredFeedback !== false)
        return false;
      if (chip === "historical" && !bug.preLaunchExcluded) return false;
      if (
        Object.hasOwn(releaseCheckStates, chip) &&
        (bug.releaseCheck?.status ?? "pending") !== chip
      )
        return false;
      const tokens = bug.hasStructuredFeedback
        ? (bug.feedbackByTokens ?? [])
        : [];
      return escapeSearch(
        [
          "#" + bug.bugId,
          bug.productName,
          bug.moduleName,
          bug.title,
          bug.releaseCheck?.releaseName,
          bug.releaseCheck?.releaseId,
          bug.releaseCheck?.resolvedBuildId,
          ...tokens.flatMap((token) => [
            token.rawToken,
            token.resolvedAccount,
            token.resolvedAccount ? nameOf(token.resolvedAccount) : null,
          ]),
        ].join(" "),
      ).includes(needle);
    });
    const size = 20;
    const pages = Math.max(1, Math.ceil(matches.length / size));
    const showPage = (label, target) =>
      el(
        "button",
        {
          type: "button",
          class: "btn-secondary btn-sm",
          disabled: target < 1 || target > pages,
          onclick: () => {
            if (ctx.current() && target >= 1 && target <= pages)
              draw({ query, chip }, target);
          },
        },
        label,
      );
    pager.replaceChildren(
      ...(pages > 1
        ? [
            showPage("上一页", pageNo - 1),
            el(
              "span",
              { role: "status" },
              `第 ${pageNo} / ${pages} 页，匹配 ${matches.length} 条`,
            ),
            showPage("下一页", pageNo + 1),
          ]
        : []),
    );
    body.replaceChildren(
      ...(matches.length
        ? matches.slice((pageNo - 1) * size, pageNo * size).map((bug) =>
            el(
              "tr",
              null,
              el("th", { scope: "row" }, "#" + bug.bugId),
              el(
                "td",
                null,
                bug.productName ?? productNameOf(bug.productId, catalog),
              ),
              el("td", null, bug.moduleName ?? "—"),
              el("td", { class: "na-cell-wrap" }, bug.title ?? "标题已省略"),
              el(
                "td",
                null,
                badge(bugStates[bug.status] ?? "状态未读取"),
                bug.preLaunchExcluded
                  ? el("p", null, badge("上线前永久静默", "warn"))
                  : null,
              ),
              releaseCheckCell(bug),
              el(
                "td",
                { class: "na-cell-wrap" },
                bug.hasStructuredFeedback === false
                  ? el(
                      "p",
                      { class: "na-muted" },
                      bug.titleHint || "请在禅道补录原生反馈人字段。",
                    )
                  : el(
                      "ul",
                      null,
                      (bug.feedbackByTokens ?? []).map((token) =>
                        tokenDiagnostic(token, nameOf),
                      ),
                    ),
              ),
            ),
          )
        : [el("tr", null, el("td", { colspan: 7 }, "没有符合条件的 BUG。"))]),
    );
  }
  draw(toolbar.getFilters());
  content.replaceChildren(
    ...[
      data.releaseDisabled === true
        ? el(
            "aside",
            { class: "na-card", role: "status" },
            el(
              "p",
              null,
              badge("D1 待确认", "warn"),
              " 发布验收通知暂停发送，等待 D1 确认。",
            ),
          )
        : null,
      data.gaps?.length
        ? el(
            "aside",
            { class: "na-card", role: "status" },
            el("h2", null, "读取不完整"),
            el(
              "ul",
              null,
              data.gaps.map((gap) =>
                el(
                  "li",
                  null,
                  gap.reason ?? reasonCodeLabel(gap.reasonCode),
                  "（",
                  gap.source,
                  "）",
                ),
              ),
            ),
          )
        : null,
      releaseSummaryCard,
      baseline,
      el(
        "section",
        { class: "na-card" },
        el("h2", null, "BUG 反馈人识别诊断"),
        toolbar.element,
        pager,
        table(
          [
            "BUG 编号",
            "产品",
            "模块",
            "脱敏标题",
            "状态",
            "发布核对",
            "逐位反馈人诊断",
          ],
          body,
        ),
      ),
      el(
        "section",
        { class: "na-card" },
        el("h2", null, "禅道 22.6 反馈人填写格式"),
        el(
          "p",
          null,
          "请在禅道 BUG 的「反馈人」字段填写准确的禅道账号或目录中唯一的姓名。多人用逗号、顿号、分号、斜线或换行分隔。",
        ),
        el(
          "p",
          { class: "na-muted" },
          "字段上限为 100 字符。接近上限时请核对末尾人员，同名时请改用准确账号。",
        ),
      ),
      privacyTester(ctx),
    ].filter(Boolean),
  );
}
