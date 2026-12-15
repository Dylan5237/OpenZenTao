import {
  badge,
  createMemberNameResolver,
  createSearchablePicker,
  digestExcerpt,
  el,
  openConfirmModal,
  openDrawer,
  renderWecomMessagePreview,
  productNameOf,
  scopeSummaryText,
} from "./notification-admin-shared.js";

import { createSimulation } from "./notification-admin-overview.js";

const scenes = [
  [
    "每日任务汇总",
    "按生效时间汇总逾期、今日到期和临期任务。人员或项目覆盖规则可能改变汇总安排。",
  ],
  [
    "关键节点提醒",
    "新获指派、首次逾期、今日到期按各自开关判定。新指派首次扫描只建基线，临期任务仅进入每日汇总。",
  ],
  [
    "主管改期通知",
    "改期回读成功后，按主管规则与授权核对接收人。改期成功和通知送达分别记录，主管范围不授予业务查看权。",
  ],
  [
    "Bug 受理提醒",
    "仅当新增 Bug 的原始反馈人唯一匹配且具备最小披露授权时，才可进入候选。历史 Bug 建立基线后静默。",
  ],
];

const groups = [
  [
    "工作日与汇总",
    [
      ["workdaysOnly", "仅工作日发送", "boolean"],
      ["digestRunAt", "每日汇总时间", "time"],
      ["dueSoonWorkdays", "临期工作日数", "number", 0],
      [
        "emptyDigestBehavior",
        "无待提醒任务时",
        [
          ["skip", "跳过汇总"],
          ["send", "发送空汇总"],
        ],
      ],
    ],
  ],
  [
    "关键节点提醒",
    [
      ["keyEvents.firstOverdue", "首次逾期", "boolean"],
      ["keyEvents.dueToday", "今日到期", "boolean"],
      ["keyEvents.taskAssigned", "任务指派", "boolean"],
      [
        "ongoingOverdueMode",
        "持续逾期提醒",
        [
          ["digest_only", "仅纳入汇总"],
          ["every_n_workdays", "每隔若干工作日提醒"],
        ],
      ],
      ["overdueEveryNWorkdays", "提醒间隔（工作日）", "number", 1],
    ],
  ],
  [
    "免打扰与静默窗口",
    [
      ["quietHours", "静默时段", "range"],
      [
        "quietHoursPolicy",
        "静默期间的提醒",
        [
          ["defer", "延后发送"],
          ["skip", "跳过"],
        ],
      ],
    ],
  ],
];
const fields = new Map(
  groups.flatMap(([, entries]) => entries.map((entry) => [entry[0], entry])),
);
function equal(left, right) {
  if (left === right) return true;
  if (
    left == null ||
    right == null ||
    typeof left !== "object" ||
    typeof right !== "object"
  )
    return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && equal(left[key], right[key]),
    )
  );
}
const button = (label, onclick, primary = false) =>
  el(
    "button",
    {
      type: "button",
      class: primary ? "btn-primary" : "btn-secondary",
      onclick,
    },
    label,
  );

function getValue(policy, field) {
  const [key, nested] = field.split(".");
  return nested ? policy[key]?.[nested] : policy[key];
}

function setValue(policy, field, value) {
  const [key, nested] = field.split(".");
  if (nested) {
    const children = { ...policy[key] };
    if (value === undefined) delete children[nested];
    else children[nested] = value;
    value = Object.keys(children).length ? children : undefined;
  }
  if (value === undefined) delete policy[key];
  else policy[key] = structuredClone(value);
}

function fieldName(field) {
  return (
    fields.get(field)?.[1] ??
    (field === "digestRunAt_quiet_hours" ? "汇总时间与静默时段" : field)
  );
}

function valueText(field, value) {
  if (value === undefined) return "沿用全局";
  if (value === null) return "—";
  if (field === "digestRunAt_quiet_hours") {
    return (
      "汇总 " +
      valueText("digestRunAt", value.digestRunAt) +
      "，静默 " +
      valueText("quietHours", value.quietHours)
    );
  }
  if (Array.isArray(value)) return value.join(" – ");
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  const options = fields.get(field)?.[2];
  return Array.isArray(options)
    ? (options.find(([key]) => key === value)?.[1] ?? value)
    : String(value);
}

function controlsFor(policy, global, onChange) {
  const refresh = [];
  const isOverride = Boolean(global);
  const effective = (field) =>
    getValue(policy, field) ??
    (isOverride ? getValue(global, field) : undefined);
  const groupNodes = groups.map(([title, entries]) => {
    const rows = entries.map(([field, label, kind, min]) => {
      const custom = isOverride
        ? el(
            "select",
            {
              class: "bzt-input",
              "aria-label": label + "的取值方式",
            },
            el("option", { value: "inherit" }, "沿用全局"),
            el("option", { value: "custom" }, "自定义覆盖"),
          )
        : null;
      const value = effective(field);
      const inputs =
        kind === "range"
          ? ["开始", "结束"].map((edge, i) =>
              el("input", {
                type: "time",
                class: "bzt-input",
                required: true,
                value: value[i],
                "aria-label": label + edge,
              }),
            )
          : [
              Array.isArray(kind)
                ? el(
                    "select",
                    { class: "bzt-input", "aria-label": label },
                    kind.map(([key, text]) =>
                      el(
                        "option",
                        { value: key, selected: value === key },
                        text,
                      ),
                    ),
                  )
                : el("input", {
                    type: kind === "boolean" ? "checkbox" : kind,
                    class: kind === "boolean" ? undefined : "bzt-input",
                    checked: kind === "boolean" && value,
                    value: kind === "boolean" ? undefined : value,
                    required: kind !== "boolean",
                    min,
                    max:
                      kind === "number" ? Number.MAX_SAFE_INTEGER : undefined,
                    step: kind === "number" ? 1 : undefined,
                    "aria-label": label,
                  }),
            ];
      const [input] = inputs;
      const row = el(
        "div",
        { class: "na-field" },
        el("span", null, label),
        custom,
        el("div", { class: "na-actions" }, inputs),
      );
      if (custom)
        custom.value =
          getValue(policy, field) === undefined ? "inherit" : "custom";
      function sync() {
        const inactiveInterval =
          field === "overdueEveryNWorkdays" &&
          effective("ongoingOverdueMode") !== "every_n_workdays";
        row.hidden = !isOverride && inactiveInterval;
        for (const control of inputs) {
          control.disabled =
            custom?.value === "inherit" || (!isOverride && inactiveInterval);
        }
      }
      refresh.push(sync);
      function update() {
        const next =
          custom?.value === "inherit"
            ? undefined
            : kind === "range"
              ? inputs.map((control) => control.value)
              : kind === "boolean"
                ? input.checked
                : kind === "number"
                  ? input.valueAsNumber
                  : input.value;
        if (
          kind !== "number" ||
          custom?.value === "inherit" ||
          input.validity.valid
        )
          setValue(policy, field, next);
        refresh.forEach((syncRow) => syncRow());
        onChange?.();
      }
      for (const control of inputs) control.addEventListener("input", update);
      custom?.addEventListener("change", () => {
        if (custom.value === "inherit") {
          const inherited = getValue(global, field);
          if (kind === "range")
            inputs.forEach((control, index) => {
              control.value = inherited[index];
            });
          else if (kind === "boolean") input.checked = inherited;
          else input.value = inherited;
        }
        update();
      });
      return row;
    });
    return el(
      "fieldset",
      { class: "na-card" },
      el("legend", null, title),
      rows,
    );
  });
  refresh.forEach((syncRow) => syncRow());
  return groupNodes;
}

function scopeEditor(catalog, current) {
  const types = [
    ["product", "产品"],
    ["project_or_execution", "项目或执行"],
    ["team_or_department", "团队或部门"],
  ];
  const type = el(
    "select",
    { class: "bzt-input", "aria-label": "覆盖范围类型" },
    types.map(([value, label]) =>
      el("option", { value, selected: value === current?.type }, label),
    ),
  );
  const panel = el("div", { class: "na-form" });
  let readScope;
  function draw(initial) {
    const selected = type.value;
    const pick = (label, items, value, multiple = false) => {
      const options = items.map((item) => ({
        value: item.id ?? item.key,
        label: item.name,
        description: item.projectId
          ? catalog.projects?.find((project) => project.id === item.projectId)
              ?.name
          : undefined,
      }));
      // Keep saved scope selections editable when a directory read is incomplete.
      for (const key of multiple ? (value ?? []) : [value]) {
        if (key != null && !options.some((item) => item.value === key)) {
          options.push({ value: key, label: label + "名称未读取" });
        }
      }
      const picker = createSearchablePicker({
        label,
        items: options,
        value,
        multiple,
      });
      panel.append(picker.element);
      return picker.getValue;
    };
    panel.replaceChildren();
    if (selected === "product") {
      const product = pick("产品", catalog.products ?? [], initial?.productId);
      readScope = () =>
        product() == null ? null : { type: selected, productId: product() };
    } else if (selected === "project_or_execution") {
      const project = pick("项目", catalog.projects ?? [], initial?.projectId);
      const execution = pick(
        "执行",
        catalog.executions ?? [],
        initial?.executionId,
      );
      readScope = () => {
        const projectId = project();
        const executionId = execution();
        if (projectId == null && executionId == null) return null;
        return {
          type: selected,
          ...(projectId == null ? {} : { projectId }),
          ...(executionId == null ? {} : { executionId }),
        };
      };
    } else {
      const teams = pick("团队", catalog.teams ?? [], initial?.teamKeys, true);
      const departments = pick(
        "部门",
        catalog.departments ?? [],
        initial?.deptIds,
        true,
      );
      readScope = () => {
        const teamKeys = teams();
        const deptIds = departments();
        if (!teamKeys.length && !deptIds.length) return null;
        return {
          type: selected,
          ...(teamKeys.length ? { teamKeys } : {}),
          ...(deptIds.length ? { deptIds } : {}),
        };
      };
    }
  }
  type.addEventListener("change", () => draw());
  draw(current);
  return {
    element: el(
      "div",
      { class: "na-form" },
      el("label", { class: "na-field" }, "范围类型", type),
      panel,
    ),
    read: () => readScope(),
  };
}

function fieldPolicy(config, id) {
  return id === "global"
    ? config.global
    : config.scopedOverrides.find((rule) => rule.id === id)?.policy;
}

function outsideQuietHours(time, [start, end]) {
  return start <= end
    ? time < start || time >= end
    : time < start && time >= end;
}

function proposalFor(config, conflict) {
  const { ruleIds, field, values } = conflict;
  const proposed = structuredClone(config);
  const changedField =
    field === "digestRunAt_quiet_hours" ? "digestRunAt" : field;
  if (!fields.has(changedField)) return null;
  let next =
    values.global ??
    ruleIds.map((id) => values[id]).find((value) => value !== undefined);
  if (field === "digestRunAt_quiet_hours") {
    const windows = ruleIds.map(
      (id) => fieldPolicy(config, id)?.quietHours ?? config.global.quietHours,
    );
    for (const value of Object.values(values)) {
      if (value?.quietHours) windows.push(value.quietHours);
    }
    // Quiet windows are inclusive at the start and exclusive at the end.
    next = windows
      .map(([, end]) => end)
      .sort()
      .find((time) =>
        windows.every((window) => outsideQuietHours(time, window)),
      );
  }
  if (next === undefined) return null;
  const changes = [];
  for (const id of ruleIds) {
    const policy = fieldPolicy(proposed, id);
    if (!policy) continue;
    const previous = getValue(policy, changedField);
    if (equal(next, previous ?? getValue(config.global, changedField)))
      continue;
    if (id !== "global" && previous === undefined && ruleIds.includes("global"))
      continue;
    changes.push({ id, previous, next });
    setValue(policy, changedField, next);
  }
  return changes.length ? { proposed, changedField, changes, next } : null;
}

function policyChanges(saved, proposed, labelFor) {
  const rows = [];
  if (saved.enabled !== proposed.enabled)
    rows.push(
      "启用通知：" +
        valueText("", saved.enabled) +
        " → " +
        valueText("", proposed.enabled),
    );
  const before = new Map(saved.scopedOverrides.map((rule) => [rule.id, rule]));
  const after = new Map(
    proposed.scopedOverrides.map((rule) => [rule.id, rule]),
  );
  for (const id of new Set(["global", ...before.keys(), ...after.keys()])) {
    const previous = before.get(id);
    const next = after.get(id);
    const name = labelFor(id, next ? proposed : saved);
    if (id !== "global" && !next) {
      rows.push("移除范围覆盖：" + name);
      continue;
    }
    if (id !== "global" && (!previous || !equal(previous.scope, next.scope))) {
      rows.push(
        previous
          ? "覆盖范围：" + labelFor(id, saved) + " → " + name
          : "新增范围覆盖：" + name,
      );
    }
    for (const field of fields.keys()) {
      const oldValue = getValue(fieldPolicy(saved, id) ?? {}, field);
      const newValue = getValue(fieldPolicy(proposed, id) ?? {}, field);
      if (!equal(oldValue, newValue)) {
        rows.push(
          name +
            " · " +
            fieldName(field) +
            "：" +
            valueText(field, oldValue) +
            " → " +
            valueText(field, newValue),
        );
      }
    }
  }
  return rows;
}

export async function renderPolicyPage(container, ctx) {
  let saved = structuredClone(ctx.state.policy);
  let draftPolicy = structuredClone(saved);
  let savedConflicts = ctx.state.conflicts ?? [];
  let result = { conflicts: savedConflicts };
  let preview = null;
  let blocked = false;
  let busy = false;
  const nameOf = createMemberNameResolver(ctx.catalog.users);
  const labelFor = (id, config = draftPolicy) => {
    if (id === "global") return "全局默认";
    const index = config.scopedOverrides.findIndex((rule) => rule.id === id);
    return index < 0
      ? "范围覆盖（未读取）"
      : scopeSummaryText(config.scopedOverrides[index], ctx.catalog) +
          "（覆盖 " +
          (index + 1) +
          "）";
  };
  const status = el("p", { class: "na-muted", role: "status" });
  const errors = el("p", {
    class: "na-form-error",
    role: "alert",
    hidden: true,
  });
  const dirtyBadge = badge("已保存", "success");
  const globalCard = el("form", {
    class: "na-card",
    onsubmit: (event) => event.preventDefault(),
  });
  const scopes = el("section", { class: "na-card" });
  const issues = el("section", { class: "na-card", hidden: true });
  const previews = el("section", { class: "na-card" });
  let scene = 0;
  const grants = new Map((ctx.state.grants ?? []).map((g) => [g.account, g]));
  let account =
    ctx.initial?.account ??
    grants.keys().next().value ??
    ctx.catalog.users?.[0]?.account;
  const { simulate, simulationResult } = createSimulation(ctx);
  const reset = button("还原为当前生效配置", () => {
    draftPolicy = structuredClone(saved);
    result = { conflicts: savedConflicts };
    preview = null;
    blocked = false;
    status.textContent = "已还原为当前生效配置。";
    errors.hidden = true;
    drawGlobal();
    drawScopes();
    drawResults();
    syncActions();
  });
  const previewButton = button("预览生效结果", () =>
    run(async () => {
      const response = await ctx.request("policy/preview", {
        policy: draftPolicy,
      });
      if (!ctx.current()) return;
      preview = result = response;
      blocked = false;
      drawResults();
      status.textContent =
        scene === 0
          ? "已更新预览。"
          : "已校验任务策略，切换至「每日任务汇总」查看成员汇总卡片。";
    }),
  );
  const saveButton = button(
    "保存并启用",
    () =>
      openConfirmModal({
        title: draftPolicy.enabled
          ? "保存并启用任务通知？"
          : "保存并停用任务通知？",
        description:
          "将修改实际生效的任务策略。启用后，服务端会按当前投递模式和接收授权处理通知。",
        confirmLabel: "确认保存",
        onConfirm: () => run(() => save(draftPolicy), true),
      }),
    true,
  );
  const page = el(
    "div",
    { class: "na-page" },
    el("div", { class: "na-policy-grid" }, globalCard, previews),
    el(
      "section",
      { class: "na-card" },
      el(
        "div",
        { class: "na-head" },
        dirtyBadge,
        el("div", { class: "na-actions" }, reset, simulate, saveButton),
      ),
      el(
        "p",
        { class: "na-muted" },
        "预览使用当前草稿。安全试跑读取已保存规则，即使停用也可能模拟，不发送企微消息。保存只修改任务策略。",
      ),
      status,
      errors,
      simulationResult,
    ),
    issues,
    scopes,
  );
  simulate.className = "btn-secondary";
  container.replaceChildren(page);

  function syncActions() {
    const dirty = !equal(draftPolicy, saved);
    dirtyBadge.textContent = dirty ? "有未保存草稿" : "已保存";
    dirtyBadge.dataset.tone = dirty ? "warn" : "success";
    reset.disabled = busy || !dirty;
    previewButton.disabled = saveButton.disabled = busy;
    saveButton.textContent = draftPolicy.enabled ? "保存并启用" : "保存并停用";
  }

  function edited() {
    result = preview = null;
    blocked = false;
    status.textContent = "";
    errors.hidden = true;
    drawResults();
    syncActions();
  }

  function drawGlobal() {
    const enabled = el("input", {
      type: "checkbox",
      checked: draftPolicy.enabled,
      oninput: (event) => {
        draftPolicy.enabled = event.target.checked;
        edited();
      },
    });
    const fields = controlsFor(draftPolicy.global, null, edited);
    globalCard.replaceChildren(
      ...[
        el(
          "div",
          { class: "na-head" },
          el("h2", null, "1. 提醒场景与时间配置"),
          el("label", null, enabled, " 启用任务通知"),
        ),
        el(
          "div",
          { class: "na-scenes" },
          scenes.map(([label], index) =>
            el(
              "button",
              {
                type: "button",
                "aria-pressed": index === scene,
                onclick: () => {
                  if (scene === index || !globalCard.reportValidity()) return;
                  scene = index;
                  drawGlobal();
                  drawResults();
                  globalCard.querySelector('[aria-pressed="true"]')?.focus();
                },
              },
              label,
            ),
          ),
        ),
        el("p", { class: "na-muted" }, scenes[scene][1]),
        scene === 2
          ? button("配置主管规则与模拟命中", () =>
              ctx.navigatePage("notify-scopes"),
            )
          : null,
        scene === 3
          ? button("查看 Bug 基线与受理记录", () =>
              ctx.navigatePage("notify-bugs"),
            )
          : null,
        ...fields.map((field, index) => {
          field.hidden = index === 2 ? scene > 1 : index !== scene;
          return field;
        }),
      ].filter(Boolean),
    );
  }

  function memberPreview() {
    const accounts = new Set([
      ...grants.keys(),
      ...(ctx.catalog.users ?? []).map((row) => row.account),
      ...(preview?.digest ?? []).map((row) => row.account),
    ]);
    if (!accounts.has(account)) account = accounts.values().next().value;
    const select = el(
      "select",
      {
        class: "bzt-input",
        "aria-label": "预览成员",
        onchange: (event) => {
          account = event.target.value;
          drawResults();
          previews.querySelector("select")?.focus();
        },
      },
      Array.from(accounts, (key) =>
        el(
          "option",
          { value: key, selected: key === account },
          grants.get(key)?.principalType === "wecom_only"
            ? grants.get(key).displayName + "（纯企微）"
            : nameOf(key),
        ),
      ),
    );
    if (!account)
      return {
        node: el("p", { class: "na-muted" }, "未读取到可预览成员。"),
        reason: "empty",
      };
    const grant = grants.get(account);
    const pilot = ctx.state.pilotScope;
    const outside = pilot?.enabled && !pilot.accounts.includes(account);
    const ids =
      grant?.allowedProducts === "*"
        ? pilot?.enabled
          ? pilot.products
          : "*"
        : (grant?.allowedProducts ?? []).filter(
            (id) => !pilot?.enabled || pilot.products.includes(id),
          );
    const scope =
      ids === "*"
        ? "全部纳管产品"
        : ids.map((id) => productNameOf(id, ctx.catalog)).join("、") ||
          "无交集";
    const authorized =
      scene === 3
        ? grant?.bugNotifyAuthorized && grant.bugMinimalDisclosureApproved
        : scene === 2
          ? grant?.managerNotifyAuthorized
          : grant?.taskNotifyAuthorized;
    const rules = (ctx.state.managerScopes ?? []).filter(
      (r) => r.enabled && !r.revokedAt && r.managerAccount === account,
    );
    const user = ctx.catalog.users?.find((row) => row.account === account);
    function rangeWarning() {
      if (!grant) return "未读取到接收授权";
      if (grant.principalType === "wecom_only") {
        if (scene !== 3) return "纯企微成员仅支持 Bug 提醒";
      } else {
        if (!user) return "未读取到在职状态";
        if (user.deleted || user.enabled === false) return "成员已停用";
      }
      if (
        grant.mappingStatus !== "approved" ||
        grant.matchState !== "matched" ||
        !grant.wecomUserId
      )
        return "接收映射未确认";
      if (!authorized) return "未获当前场景授权";
      if (!ids.length) return "产品范围无交集";
      if (scene === 2 && !rules.length) return "未匹配启用的主管规则";
      if (scene < 2) {
        if (!draftPolicy.enabled) return "草稿已停用任务通知";
        if (preview?.digest?.find((row) => row.account === account)?.conflicted)
          return "策略冲突，已隔离";
      }
      return null;
    }
    const reason =
      [outside && "不在试点成员范围", rangeWarning()]
        .filter(Boolean)
        .join(" · ") || null;
    const keyEvents = draftPolicy.global.keyEvents ?? {};
    return {
      reason,
      node: el(
        "div",
        { class: "na-form" },
        el("label", { class: "na-field" }, "预览成员", select),
        el(
          "div",
          { class: "na-actions" },
          badge(reason ?? "已通过授权与范围初筛", reason ? "warn" : "success"),
          badge(pilot?.enabled ? "试点限制已开启" : "未限制试点范围"),
        ),
        el("p", null, "授权与试点产品交集 · ", grant ? scope : "未确认"),
        ctx.catalog.gaps?.length
          ? el(
              "p",
              { class: "na-muted" },
              "目录存在读取缺口，请在运行概览核对范围。",
            )
          : null,
        scene === 0 && !preview && !reason
          ? el(
              "div",
              { class: "na-wecom-bubble" },
              el("strong", null, "任务汇总 · 全局规则示例"),
              el(
                "p",
                null,
                draftPolicy.global.workdaysOnly ? "每个工作日 " : "每天 ",
                draftPolicy.global.digestRunAt,
                " 汇总逾期和今日到期任务",
                draftPolicy.global.dueSoonWorkdays > 0
                  ? "，并纳入未来 " +
                      draftPolicy.global.dueSoonWorkdays +
                      " 个工作日内到期的任务。"
                  : "。",
              ),
              el(
                "p",
                null,
                "静默时段 ",
                valueText("quietHours", draftPolicy.global.quietHours),
              ),
            )
          : null,
        scene === 2
          ? el(
              "p",
              null,
              "主管授权 · ",
              authorized ? "已授权" : "未授权",
              " ｜ 生效规则 ",
              rules.length,
              " 条",
            )
          : null,
        scene === 1
          ? el(
              "p",
              null,
              "全局开关 · ",
              groups[1][1]
                .slice(0, 3)
                .map(
                  ([field, label]) =>
                    label + (keyEvents[field.split(".")[1]] ? "开启" : "关闭"),
                )
                .join("、"),
            )
          : null,
        scene > 0 && !reason
          ? el(
              "div",
              { class: "na-wecom-bubble" },
              el("strong", null, scenes[scene][0], " · 卡片示例"),
              el(
                "p",
                null,
                [
                  "",
                  "这里是规则示例，是否触发取决于任务变化。当天汇总已列出且截止日和风险不变的任务，不再单发同类到期或逾期提醒。新指派单独判断。",
                  "所管理的任务已调整截止日期，请核对改期记录。",
                  "您反馈的 Bug 已受理，请关注后续处理进度。",
                ][scene],
              ),
            )
          : null,
        el(
          "p",
          { class: "na-muted" },
          "仅供核对规则与授权。预览不代表实际投递，仍需核对事件、数据可见性与发送模式。",
        ),
      ),
    };
  }

  function editOverride(existing) {
    const patch = structuredClone(existing?.policy ?? {});
    const scope = scopeEditor(ctx.catalog, existing?.scope);
    const form = el(
      "form",
      { class: "na-form", onsubmit: (event) => event.preventDefault() },
      scope.element,
      controlsFor(patch, draftPolicy.global),
    );
    openDrawer({
      title: existing ? "编辑范围覆盖" : "添加范围覆盖",
      buildContent: () => form,
      buildFooter: (footer, drawer) => {
        footer.append(
          button("取消", drawer.close),
          button(
            "应用到草稿",
            () =>
              drawer.run(
                () => {
                  if (!form.reportValidity()) return false;
                  const selected = scope.read();
                  if (!selected) throw new Error("请选择至少一个对应范围。");
                  const rule = {
                    id:
                      existing?.id ??
                      "rule-" +
                        Date.now()
                          .toString(36)
                          .replace(/[0-9]/gu, (digit) =>
                            String.fromCharCode(97 + Number(digit)),
                          ) +
                        "-" +
                        Array.from(
                          crypto.getRandomValues(new Uint8Array(6)),
                          (byte) => String.fromCharCode(97 + (byte % 26)),
                        ).join(""),
                    instanceId: ctx.state.instanceId,
                    scope: selected,
                    policy: patch,
                  };
                  if (existing) {
                    draftPolicy.scopedOverrides =
                      draftPolicy.scopedOverrides.map((row) =>
                        row.id === rule.id ? rule : row,
                      );
                  } else draftPolicy.scopedOverrides.push(rule);
                  drawScopes();
                  edited();
                },
                { closeOnSuccess: true },
              ),
            true,
          ),
        );
      },
    });
  }

  function drawScopes() {
    scopes.replaceChildren(
      el(
        "div",
        { class: "na-head" },
        el("h2", null, "范围覆盖"),
        button("添加覆盖", () => editOverride()),
      ),
      draftPolicy.scopedOverrides.length
        ? el(
            "div",
            { class: "na-card-grid" },
            draftPolicy.scopedOverrides.map((rule) => {
              const overrides = [...fields.keys()].filter(
                (field) => getValue(rule.policy, field) !== undefined,
              );
              return el(
                "article",
                { class: "na-card" },
                el("h3", null, labelFor(rule.id)),
                el(
                  "p",
                  { class: "na-muted" },
                  overrides.length
                    ? overrides
                        .map(
                          (field) =>
                            fieldName(field) +
                            "：" +
                            valueText(field, getValue(rule.policy, field)),
                        )
                        .join(" · ")
                    : "全部沿用全局",
                ),
                el(
                  "div",
                  { class: "na-actions" },
                  button("编辑", () => editOverride(rule)),
                  button("移除", () => {
                    draftPolicy.scopedOverrides =
                      draftPolicy.scopedOverrides.filter(
                        ({ id }) => id !== rule.id,
                      );
                    drawScopes();
                    edited();
                  }),
                ),
              );
            }),
          )
        : el("p", { class: "na-muted" }, "当前没有范围覆盖。"),
    );
  }

  function conflictValues(field, values) {
    return el(
      "ul",
      null,
      Object.entries(values ?? {}).map(([id, value]) =>
        el(
          "li",
          null,
          labelFor(id),
          " · ",
          fieldName(field),
          "：",
          valueText(field, value),
        ),
      ),
    );
  }

  function drawResults() {
    const conflicts = result?.conflicts ?? [];
    issues.hidden = !(
      blocked ||
      result?.incomplete ||
      result?.departmentUnavailable ||
      conflicts.length
    );
    issues.replaceChildren(
      ...[
        el("h2", null, blocked ? "策略保存被拦截" : "策略校验"),
        blocked
          ? el(
              "p",
              { role: "alert" },
              "先前已保存的有效策略保持不变。草稿已保留，可继续编辑。",
            )
          : null,
        result?.incomplete
          ? el(
              "p",
              null,
              "任务或人员数据读取不完整，服务端暂无法完成覆盖校验。",
            )
          : null,
        result?.departmentUnavailable
          ? el(
              "p",
              null,
              "部门目录不可用或读取不完整，服务端暂无法核对部门覆盖。",
            )
          : null,
        conflicts.map((conflict) => {
          const proposal = proposalFor(draftPolicy, conflict);
          const label =
            conflict.field === "digestRunAt_quiet_hours"
              ? "调整汇总时间避开静默窗口"
              : "一键统一为 " + valueText(conflict.field, proposal?.next);
          return el(
            "article",
            { class: "na-card" },
            el(
              "h3",
              null,
              badge(fieldName(conflict.field), "danger"),
              " ",
              conflict.reason,
            ),
            el(
              "p",
              null,
              "受冲突影响：",
              conflict.accounts?.map(nameOf).join("、") || "服务端未列出人员",
            ),
            conflictValues(
              conflict.field,
              Object.fromEntries(
                conflict.ruleIds.map((id) => [id, conflict.values?.[id]]),
              ),
            ),
            proposal
              ? button(label, () =>
                  run(() => confirmResolution(conflict, proposal), true),
                )
              : null,
          );
        }),
      ]
        .flat()
        .filter(Boolean),
    );
    const member = memberPreview();
    previews.replaceChildren(
      ...[
        el(
          "div",
          { class: "na-head" },
          el("h2", null, "2. 消息卡片预览"),
          previewButton,
        ),
        member.node,
        scene === 0 && !member.reason
          ? el("h3", null, "员工生效预览 · 任务汇总模板")
          : null,
        scene === 0 && !member.reason && !preview
          ? el(
              "p",
              { class: "na-muted" },
              "点击「预览生效结果」，核对草稿对每位员工的汇总安排。",
            )
          : null,
        scene === 0 &&
        !member.reason &&
        preview &&
        !preview.digest?.some((row) => row.account === account)
          ? el("p", { class: "na-muted" }, "服务端未返回员工预览。")
          : null,
        el(
          "div",
          { class: "na-card-grid" },
          (preview?.digest ?? [])
            .filter(
              (row) =>
                scene === 0 &&
                row.account === account &&
                (!member.reason || row.conflicted),
            )
            .map((row) => {
              const counts = row.segments ?? {};
              const groups = [
                ["已逾期", counts.overdue],
                ["今日到期", counts.due_today],
                ["即将到期", counts.due_soon],
              ];
              const ids = new Set(
                groups.flatMap(([, items]) =>
                  Array.isArray(items) ? items : [],
                ),
              );
              const excerpt = digestExcerpt(
                ids,
                row.includedTaskIds,
                preview.incomplete,
              );
              return el(
                "article",
                { class: "na-card" },
                el("h3", null, nameOf(row.account)),
                row.conflicted === true
                  ? el(
                      "div",
                      { role: "alert" },
                      badge("策略冲突 · 该员工通知已隔离", "danger"),
                      el(
                        "ul",
                        null,
                        (row.conflictReasons ?? []).map((reason) =>
                          el("li", null, reason),
                        ),
                      ),
                      (row.conflictValues ?? []).map(({ field, values }) =>
                        conflictValues(field, values),
                      ),
                    )
                  : [
                      el(
                        "p",
                        null,
                        "汇总 ",
                        row.digestRunAt ?? "—",
                        " · 静默 ",
                        valueText("quietHours", row.quietHours),
                      ),
                      el(
                        "p",
                        { class: "na-chip-list" },
                        groups.map(([label, count]) =>
                          badge(
                            label +
                              " " +
                              (Array.isArray(count)
                                ? count.length
                                : (count ?? "—")),
                          ),
                        ),
                      ),
                      row.emptyDigestBehavior === "skip" &&
                      row.segments &&
                      Object.values(row.segments).every(
                        (ids) => Array.isArray(ids) && ids.length === 0,
                      )
                        ? el(
                            "p",
                            { class: "na-muted" },
                            "当前没有需汇总的任务，按设置跳过。",
                          )
                        : renderWecomMessagePreview(
                            row.message ?? row.previewMessage,
                          ),
                      ids.size
                        ? el(
                            "details",
                            null,
                            el(
                              "summary",
                              null,
                              excerpt ?? "核对任务明细（" + ids.size + " 项）",
                            ),
                            el(
                              "ul",
                              null,
                              groups.flatMap(([label, items]) =>
                                Array.isArray(items)
                                  ? items.map((id) =>
                                      el(
                                        "li",
                                        null,
                                        label + " · #" + id,
                                        Array.isArray(row.includedTaskIds) &&
                                          !row.includedTaskIds.includes(id)
                                          ? "（卡片未列出）"
                                          : "",
                                        " ",
                                        row.taskLabels?.[id] ?? "",
                                      ),
                                    )
                                  : [],
                              ),
                            ),
                          )
                        : null,
                    ],
              );
            }),
        ),
      ].filter(Boolean),
    );
  }

  async function run(action, saving = false) {
    if (busy || !ctx.current() || !globalCard.reportValidity()) return;
    busy = true;
    errors.hidden = true;
    status.textContent = saving ? "正在校验策略…" : "正在预览…";
    const controls = [
      ...page.querySelectorAll("input:enabled, select:enabled, button:enabled"),
    ];
    controls.forEach((control) => {
      control.disabled = true;
    });
    syncActions();
    try {
      await action();
    } catch (error) {
      if (ctx.current()) {
        errors.textContent = error.message || "策略操作失败。";
        errors.hidden = false;
        status.textContent = "";
      }
    } finally {
      busy = false;
      controls.forEach((control) => {
        control.disabled = false;
      });
      syncActions();
    }
  }

  async function save(candidate) {
    const response = await ctx.request("policy", { policy: candidate });
    if (!ctx.current()) return;
    if (response.saved !== true) {
      if (!response.blocked) throw new Error("服务端未确认策略已保存。");
      if (!equal(draftPolicy, candidate)) preview = null;
      draftPolicy = structuredClone(candidate);
      result = response;
      blocked = true;
      status.textContent = "";
      drawGlobal();
      drawScopes();
      drawResults();
      syncActions();
      ctx.toast?.("存在策略冲突，已保留上次生效配置", "warning");
      return;
    }
    saved = structuredClone(candidate);
    draftPolicy = structuredClone(saved);
    savedConflicts = response.conflicts ?? [];
    result = response;
    blocked = false;
    preview = null;
    status.textContent = draftPolicy.enabled
      ? "策略已保存并启用。"
      : "策略已保存，任务通知已停用。";
    drawGlobal();
    drawScopes();
    drawResults();
    syncActions();
    ctx.toast?.(
      draftPolicy.enabled
        ? "通知策略已保存并启用"
        : "通知策略已保存，任务通知已停用",
      "success",
    );
    try {
      const latest = await ctx.refresh({ render: false });
      if (latest?.state) savedConflicts = latest.state.conflicts ?? [];
    } catch {
      if (ctx.current()) status.textContent += " 管理员侧栏状态暂未刷新。";
    }
  }

  async function confirmResolution(
    conflict,
    { proposed, changedField, changes },
  ) {
    const beforeRequest = preview
      ? Promise.resolve(preview)
      : ctx.request("policy/preview", { policy: draftPolicy });
    const [before, after, live] = await Promise.all([
      beforeRequest,
      ctx.request("policy/preview", { policy: proposed }),
      equal(saved, draftPolicy)
        ? beforeRequest
        : ctx.request("policy/preview", { policy: saved }),
    ]);
    if (!ctx.current()) return;
    status.textContent = "";
    if (
      [before, after, live].some(
        (row) =>
          row.incomplete ||
          row.departmentUnavailable ||
          !Array.isArray(row.digest),
      )
    ) {
      throw new Error(
        "服务端预览数据不完整，暂时无法核对一键修改会影响哪些员工。",
      );
    }
    const affected = new Set(conflict.accounts ?? []);
    const afterByAccount = new Map(
      after.digest.map((row) => [row.account, row]),
    );
    for (const comparison of [
      { preview: before, policy: draftPolicy },
      { preview: live, policy: saved },
    ]) {
      const previousByAccount = new Map(
        comparison.preview.digest.map((row) => [row.account, row]),
      );
      for (const account of new Set([
        ...previousByAccount.keys(),
        ...afterByAccount.keys(),
      ])) {
        if (
          comparison.policy.enabled !== proposed.enabled ||
          !equal(previousByAccount.get(account), afterByAccount.get(account))
        ) {
          affected.add(account);
        }
      }
    }
    const pendingChanges = equal(saved, draftPolicy)
      ? []
      : policyChanges(saved, proposed, labelFor);
    openConfirmModal({
      title: "确认调整通知策略",
      description: "确认后会提交以下策略。是否生效以服务端校验为准。",
      confirmLabel: "确认并保存",
      buildContent: () =>
        el(
          "div",
          { class: "na-form" },
          el(
            "ul",
            null,
            changes.map(({ id, previous, next }) =>
              el(
                "li",
                null,
                labelFor(id),
                " · ",
                fieldName(changedField),
                "：",
                previous === undefined
                  ? "沿用全局（" +
                      valueText(
                        changedField,
                        getValue(draftPolicy.global, changedField),
                      ) +
                      "）"
                  : valueText(changedField, previous),
                " → ",
                valueText(changedField, next),
              ),
            ),
          ),
          pendingChanges.length
            ? el(
                "details",
                { open: "" },
                el("summary", null, "相对当前生效配置的全部保存变更"),
                el(
                  "ul",
                  null,
                  pendingChanges.map((change) => el("li", null, change)),
                ),
              )
            : null,
          el("p", null, "服务端预览确认受影响员工（", affected.size, " 位）"),
          affected.size
            ? el(
                "ul",
                null,
                [...affected]
                  .sort()
                  .map((account) => el("li", null, nameOf(account))),
              )
            : el("p", null, "当前未发现受影响员工。"),
        ),
      onConfirm: () => save(proposed),
    });
  }

  drawGlobal();
  drawScopes();
  drawResults();
  syncActions();
}
