const el = (id) => document.getElementById(id);

const KIND_LABELS = { story: "需求", task: "任务", bug: "Bug" };
const NOTICE_EVENT_LABELS = {
  task_digest: "个人任务日报",
  task_today: "今日到期",
  task_due: "即将到期",
  task_overdue: "已逾期",
  task_assigned: "新任务指派",
  task_rescheduled: "本人改期回执",
  manager_rescheduled: "管理范围改期",
  design_handoff: "设计移交",
  bug_accepted: "Bug 已受理",
  bug_release_check: "Bug 已发布",
};
const PROGRESS_PARTIAL_GAPS = new Set([
  "TASK_PROGRESS_PARTIAL",
  "TASK_CLOSE_REASON_UNKNOWN",
  "TASK_STATUS_UNKNOWN",
  "STORY_IDS_HIDDEN",
  "TRUNCATED",
]);

let token;
let account = "";
let expiresAt = null;
let serviceCaps = null;
let productCatalog = new Map();
let noticeStatus = null;
let noticeFeature = "idle"; // idle | loading | ready | unsupported | error
let noticeFeatureError = "";
let noticeBeginInfo = null;
let noticeMessage = "";
let noticeMessageKind = "info";
let noticeBusy = false;
let incomingCallback = null;
let view = "work"; // "work" | "stories"
let page = 1;
let stamp;
let loadedItems = [];
let totalCount = 0;
let epoch = 0;
let activeQueryController = null;
let activeDetailController = null;

function captureIncomingCallback() {
  if (typeof location === "undefined") return null;
  const search = location.search || "";
  if (!search || search === "?") return null;
  const params = new URLSearchParams(search);
  if (!params.has("code") && !params.has("state")) return null;
  const code = params.get("code");
  const state = params.get("state");
  const originalUrl = location.href;
  try {
    const clean = (location.pathname || "/") + (location.hash || "");
    history.replaceState(null, "", clean);
  } catch {
    // The in-memory copy is still discarded; keep the page usable.
  }
  if (
    typeof code === "string" && code.length > 0 && code.length <= 512 &&
    typeof state === "string" && state.length > 0 && state.length <= 128
  ) {
    return { code, state, url: originalUrl };
  }
  return null;
}



function formatTime(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "待核实";
  return new Date(ms).toLocaleString();
}

function formatRemaining(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const diff = ms - Date.now();
  if (diff <= 0) return "已到期";
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return hours > 0 ? `剩余约 ${hours} 小时 ${remMins} 分钟` : `剩余约 ${Math.max(1, remMins)} 分钟`;
}

function normalizeNonNegInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function summarizeLeafProgress(row, extraGaps = []) {
  const rec = row && typeof row === "object" ? row : {};
  const merged = new Set([
    ...(Array.isArray(rec.gaps) ? rec.gaps.filter((g) => typeof g === "string") : []),
    ...(Array.isArray(extraGaps) ? extraGaps.filter((g) => typeof g === "string") : []),
  ]);
  const hasAny =
    Object.hasOwn(rec, "leafTaskCount") ||
    Object.hasOwn(rec, "doneLeafTaskCount") ||
    Object.hasOwn(rec, "openLeafTaskCount");
  const leaf = normalizeNonNegInt(rec.leafTaskCount);
  const done = normalizeNonNegInt(rec.doneLeafTaskCount);
  const open = normalizeNonNegInt(rec.openLeafTaskCount);
  const hasUnavailable = merged.has("TASK_PROGRESS_UNAVAILABLE");
  let hasPartial = false;
  for (const g of merged) {
    if (PROGRESS_PARTIAL_GAPS.has(g)) {
      hasPartial = true;
      break;
    }
  }
  if (!hasAny && !hasUnavailable) return "叶子进度：待核实（接口未返回）";
  if (hasUnavailable || leaf === null || done === null || open === null || done + open !== leaf) {
    return "叶子进度：待核实（任务进度不可用或计数异常）";
  }
  if (hasPartial) return `叶子进度：可见 ${done}/${leaf}（未完 ${open}，部分可见/含缺口，不可判完成）`;
  if (leaf === 0) return "叶子进度：无有效叶子任务（0/0，不可判完成）";
  if (open > 0) return `叶子进度：${done}/${leaf}（未完 ${open}）`;
  return `叶子进度：${done}/${leaf}（有效叶子已完成，验收仍需独立证据）`;
}

function abortInFlight() {
  if (activeQueryController) {
    try { activeQueryController.abort(); } catch { /* ignore */ }
    activeQueryController = null;
  }
  if (activeDetailController) {
    try { activeDetailController.abort(); } catch { /* ignore */ }
    activeDetailController = null;
  }
}

async function post(path, body, { auth = token, signal } = {}) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
    throw Object.assign(new Error("INVALID_PATH"), { code: "INVALID_PATH" });
  }
  const response = await fetch(path, {
    method: "POST",
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(auth ? { Authorization: "Bearer " + auth } : {}),
    },
    body: JSON.stringify(body),
  });
  if (response.status === 429) {
    const err = new Error("RATE_LIMITED");
    err.code = "RATE_LIMITED";
    err.status = 429;
    throw err;
  }
  let result;
  try {
    result = await response.json();
  } catch {
    const err = new Error("UPSTREAM_UNAVAILABLE");
    err.code = "UPSTREAM_UNAVAILABLE";
    err.status = response.status;
    throw err;
  }
  if (!response.ok || !result?.ok) {
    const code = result?.error?.code ?? "UNAVAILABLE";
    const err = new Error(code);
    err.code = code;
    err.status = response.status;
    err.opId = typeof result?.opId === "string" ? result.opId : null;
    err.detailMessage = typeof result?.error?.message === "string" ? result.error.message : "";
    throw err;
  }
  return result;
}

function formatErrorHint(code, opId) {
  const suffix = opId ? `（opId: ${opId}）` : "";
  switch (code) {
    case "RATE_LIMITED":
      return `请求过于频繁，请稍候重试${suffix}。`;
    case "UNAUTHORIZED":
      return `未能核实本人账号和授权，请检查登录信息或重新登录${suffix}。`;
    case "AUTH_CHANGED":
      return `授权状态已变更或会话已被撤权，请重新登录${suffix}。`;
    case "NOT_VISIBLE":
      return `当前账号暂无获准读取的产品或该对象不可见${suffix}。`;
    case "FORBIDDEN":
      return `当前账号无权访问该范围，请核对产品授权${suffix}。`;
    case "INVALID_INPUT":
      return `请检查填写内容（账号、密码或所选范围）是否符合要求${suffix}。`;
    case "RESULT_CHANGED":
      return `列表在翻页期间发生变化（RESULT_CHANGED），已丢弃旧页数据，请从第 1 页重新查询${suffix}。`;
    case "CROSS_SITE_FORBIDDEN":
      return `请求来源不被允许，请直接从正式入口页面访问${suffix}。`;
    case "READ_ONLY":
      return `当前账号缺少该操作的变更授权（READ_ONLY），真实写入未开启${suffix}。`;
    case "UNSUPPORTED":
      return `当前服务未开放此操作${suffix}。`;
    case "CHANNEL_DISABLED":
      return `个人通知渠道未启用或已停发${suffix}。`;
    case "WECOM_STATE_INVALID":
      return `企微验证已失效或与当前登录会话不匹配，请重新发起本人验证${suffix}。`;
    case "WECOM_BINDING_CONFLICT":
      return `企微身份与现有绑定或可信映射冲突，请联系管理员核对${suffix}。`;
    case "WECOM_MEMBER_UNVERIFIED":
      return `尚未完成本人企微身份验证或未核实为本企业成员${suffix}。`;
    case "WECOM_VERIFY_UNAVAILABLE":
      return `企微身份验证暂不可用，请稍后重试${suffix}。`;
    default:
      return `服务暂不可用或请求未完成（${code || "UNAVAILABLE"}）${suffix}，请稍后重试。`;
  }
}

function permissionInfo(caps) {
  const tools = Array.isArray(caps?.tools) ? caps.tools.filter((item) => item && typeof item === "object") : [];
  const actions = Array.isArray(caps?.actions) ? caps.actions.filter((item) => item && typeof item === "object") : [];
  const usableTools = tools.filter((item) => typeof item.access === "string" && item.access !== "restricted" && item.access !== "unsupported");
  const writeActions = actions.filter((item) => typeof item.access === "string" && item.access !== "restricted" && item.access !== "unsupported");
  return { tools, usableTools, actions, writeActions };
}

function renderPermissionSummary() {
  const summary = el("permissionSummary");
  if (!summary) return;
  if (!serviceCaps) {
    summary.textContent = "";
    return;
  }
  const info = permissionInfo(serviceCaps);
  const writeText = info.writeActions.length
    ? `已授权变更 ${info.writeActions.map((item) => item.kind).join("、")}（须在独立终端签名确认）`
    : "无写入授权";
  summary.textContent =
    `当前账号实际权限：查询工具 ${info.usableTools.length}/${info.tools.length} 可用；${writeText}。` +
    "数据与操作仅按原生禅道与 Core 的实际授权处理。";
}

function renderAuthBar() {
  if (!token) {
    el("authBar").hidden = true;
    return;
  }
  el("authBar").hidden = false;
  const rem = formatRemaining(expiresAt);
  el("authIdentity").textContent =
    `当前授权账号：${account || "已登录"}　·　有效期至 ${formatTime(expiresAt)}${rem ? `（${rem}）` : ""}`;

  const badges = el("authBadges");
  badges.replaceChildren();
  const addBadge = (text, cls = "") => {
    const span = document.createElement("span");
    span.className = cls ? `badge ${cls}` : "badge";
    span.textContent = text;
    badges.append(span);
  };
  const permissions = permissionInfo(serviceCaps);
  if (permissions.tools.length > 0) {
    const usable = permissions.usableTools.length;
    const all = permissions.tools.length;
    addBadge(`查询工具 ${usable}/${all} 可用`, usable === all ? "ok" : "warn");
  }
  if (permissions.writeActions.length > 0) {
    addBadge(`变更授权 ${permissions.writeActions.length} 项（需独立终端确认）`, "warn");
  } else if (serviceCaps) {
    addBadge("当前账号无写入授权");
  }
  if (noticeFeature === "ready" && noticeStatus) {
    if (!noticeStatus.channelEnabled) addBadge("个人通知渠道未启用", "warn");
    else if (noticeStatus.subscribed) addBadge("个人通知已订阅", "ok");
    else if (noticeStatus.bound) addBadge("个人通知未订阅");
    else addBadge("个人通知未验证");
  } else if (noticeFeature === "unsupported") {
    addBadge("个人通知未开放");
  } else if (noticeFeature === "error") {
    addBadge("通知状态待核实", "warn");
  } else {
    const channel = serviceCaps?.channel;
    if (channel === "disabled") addBadge("通知渠道未启用", "warn");
    else if (channel) addBadge(`通知渠道：${channel}`, "warn");
  }
  renderPermissionSummary();
}

function clearDetail() {
  el("detailPanel").hidden = true;
  el("detailTitle").textContent = "";
  el("detailGrid").replaceChildren();
  el("detailStatus").textContent = "";
}

function clearList() {
  loadedItems = [];
  totalCount = 0;
  el("items").replaceChildren();
  el("gapAlert").hidden = true;
  el("gapAlert").textContent = "";
}

function showLogin(clearAccountInput = false) {
  epoch += 1;
  abortInFlight();
  token = undefined;
  account = "";
  expiresAt = null;
  serviceCaps = null;
  productCatalog = new Map();
  noticeStatus = null;
  noticeFeature = "idle";
  noticeFeatureError = "";
  noticeBeginInfo = null;
  noticeMessage = "";
  noticeMessageKind = "info";
  noticeBusy = false;
  incomingCallback = null;
  page = 1;
  stamp = undefined;
  clearList();
  clearDetail();
  el("productFilter").replaceChildren(new Option("全部可见产品", ""));
  el("kindFilter").value = "";
  showStep(1);
  el("login").hidden = false;
  el("explain").hidden = false;
  el("authBar").hidden = true;
  el("controls").hidden = true;
  el("sessionActions").hidden = true;
  el("recheck").hidden = false;
  el("logout").hidden = true;
  el("next").hidden = true;
  el("title").textContent = "查看我的工作";
  el("noticeSection").hidden = true;
  el("noticeState").textContent = "";
  el("noticeMessage").hidden = true;
  el("noticeMessage").textContent = "";
  el("noticeBadges").replaceChildren();
  el("noticeAuthPanel").hidden = true;
  el("noticeAuthLink").removeAttribute("href");
  el("noticeProducts").replaceChildren();
  el("eventScopeHint").textContent = "";
  el("noticeEvents").replaceChildren();

  el("noticeCallbackInput").value = "";
  el("callbackCopyPanel").hidden = true;
  el("callbackFallbackWrap").hidden = true;
  el("callbackFallbackInput").value = "";
  el("callbackCopyStatus").textContent = "";
  el("permissionSummary").textContent = "";
  el("authIdentity").textContent = "";
  el("authBadges").replaceChildren();
  el("noticeAuthExpiry").textContent = "";
  el("status").textContent = "";
  totalCount = 0;
  if (clearAccountInput) {
    el("account").value = "";
  }
}

function updateViewTabs() {
  const isWork = view === "work";
  el("tabWork").className = isWork ? "tab active" : "tab";
  el("tabWork").setAttribute("aria-selected", String(isWork));
  el("tabStories").className = !isWork ? "tab active" : "tab";
  el("tabStories").setAttribute("aria-selected", String(!isWork));
  el("kindWrap").hidden = !isWork;
}

async function handleAuthRevoked(err) {
  const prior = token;
  showLogin(true);
  const clearedEpoch = epoch;
  if (prior) {
    el("login").hidden = true;
    const local = await post("/v1/notice_session", {}, { auth: prior }).catch(() => null);
    if (epoch !== clearedEpoch) return;
    el("login").hidden = false;
    if (local?.data?.canStop === true) {
      token = prior;
      el("login").hidden = true;
      el("explain").hidden = true;
      el("sessionActions").hidden = false;
      el("logout").hidden = false;
      el("recheck").hidden = true;
      el("status").textContent = "禅道授权无法核实，已清除业务数据。仍可停止通知或退出，退出后可重新登录。";
      noticeFeature = "error";
      noticeFeatureError = "仅保留停发和退出功能。";
      renderNotice();
      return;
    }
  }
  el("status").textContent =
    err.code === "AUTH_CHANGED"
      ? `授权已变更或已被撤权（AUTH_CHANGED${err.opId ? `，opId: ${err.opId}` : ""}），已清除本页全部数据，请重新登录。`
      : `会话已过期或已被撤权（UNAUTHORIZED${err.opId ? `，opId: ${err.opId}` : ""}），已清除本页全部数据，请重新登录。`;
}

async function loadIdentityAndProducts(expectedEpoch) {
  const signal = activeQueryController?.signal;
  const [whoRes, capRes, prodRes] = await Promise.allSettled([
    post("/v1/whoami", {}, { signal }),
    post("/v1/capabilities", {}, { signal }),
    post("/v1/query_products", { page: 1, limit: 100 }, { signal }),
  ]);
  if (epoch !== expectedEpoch) return false;

  for (const res of [whoRes, capRes, prodRes]) {
    if (res.status === "rejected" && (res.reason?.code === "UNAUTHORIZED" || res.reason?.code === "AUTH_CHANGED")) {
      await handleAuthRevoked(res.reason);
      return false;
    }
  }
  if (whoRes.status === "fulfilled" && whoRes.value?.data) {
    if (typeof whoRes.value.data.account === "string") account = whoRes.value.data.account;
    if (typeof whoRes.value.data.expiresAt === "number") expiresAt = whoRes.value.data.expiresAt;
  }
  if (capRes.status === "fulfilled" && capRes.value?.data) {
    serviceCaps = capRes.value.data;
  }
  renderAuthBar();

  if (prodRes.status === "fulfilled" && Array.isArray(prodRes.value?.data?.items)) {
    const items = prodRes.value.data.items;
    productCatalog = new Map(
      items
        .filter((prod) => prod && Number.isSafeInteger(prod.id))
        .map((prod) => [prod.id, typeof prod.title === "string" ? prod.title : "产品"]),
    );
    const select = el("productFilter");
    const prev = select.value;
    select.replaceChildren(new Option("全部可见产品", ""));
    for (const prod of items) {
      const label = `#${prod.id} ${typeof prod.title === "string" ? prod.title : "产品"}`;
      select.append(new Option(label, String(prod.id)));
    }
    if (prev && Array.from(select.options).some((opt) => opt.value === prev)) {
      select.value = prev;
    }
  }
  return true;
}

function appendDetailField(container, label, value, emptyLabel = "待核实") {
  const wrap = document.createElement("div");
  wrap.className = "detail-kv";
  const k = document.createElement("span");
  k.className = "detail-k";
  k.textContent = label;
  const v = document.createElement("span");
  v.className = "detail-v";
  v.textContent = value === null || value === undefined || value === "" ? emptyLabel : String(value);
  wrap.append(k, v);
  container.append(wrap);
}

async function openItemDetail(kind, id, productId) {
  if (!token) return;
  if (activeDetailController) {
    try { activeDetailController.abort(); } catch { /* ignore */ }
  }
  const ac = new AbortController();
  activeDetailController = ac;
  const currentEpoch = epoch;

  el("detailPanel").hidden = false;
  el("detailTitle").textContent = `${KIND_LABELS[kind] ?? kind} #${id} 详情`;
  el("detailStatus").textContent = "正在实时复核当前权限并读取对象详情…";
  el("detailGrid").replaceChildren();

  try {
    const input = { kind, id };
    if (Number.isInteger(productId) && productId > 0) input.productId = productId;
    const result = await post("/v1/get_detail", input, { signal: ac.signal });
    if (epoch !== currentEpoch || activeDetailController !== ac) return;

    const d = result.data;
    const gaps = [...new Set([
      ...(Array.isArray(result.gaps) ? result.gaps : []),
      ...(Array.isArray(d?.gaps) ? d.gaps : []),
    ])];
    el("detailStatus").textContent =
      `完整性：${result.completeness === "partial" || gaps.length > 0 ? "部分可见/含缺口" : "完整"}　·　opId: ${result.opId ?? "-"}`;

    const grid = el("detailGrid");
    grid.replaceChildren();
    appendDetailField(grid, "对象", `${KIND_LABELS[d.kind] ?? d.kind} #${d.id}`);
    appendDetailField(grid, "产品编号", d.productId);
    appendDetailField(grid, "标题（业务文本）", d.title, "（空）");
    appendDetailField(grid, "状态", d.status);
    if ("stage" in d || d.kind === "story") appendDetailField(grid, "当前环节 (stage)", d.stage, "待核实");
    if ("openedBy" in d) appendDetailField(grid, d.kind === "bug" ? "录入人" : "提出人", d.openedBy, "待核实");
    if ("assignedTo" in d) appendDetailField(grid, "当前责任人", d.assignedTo, "待核实");
    if (d.kind === "story") appendDetailField(grid, "有效叶子进度", summarizeLeafProgress(d, gaps));
    if (d.kind === "task") {
      appendDetailField(grid, "截止日期", d.deadline, "未设置");
      if (Array.isArray(d.responsibleAccounts)) {
        appendDetailField(grid, "实际责任人", d.responsibleAccounts.length ? d.responsibleAccounts.join(", ") : "无");
      }
    }
    if (d.kind === "bug") {
      appendDetailField(grid, "解决状态", d.resolved ? (d.resolution || "已解决") : "尚未解决");
      appendDetailField(grid, "修复构建", d.resolvedBuildId, "待核实");
      appendDetailField(grid, "正式发布核实", d.officiallyReleased === true ? "已核实" : "未核实");
      appendDetailField(grid, "反馈人验收", "未核实");
    }
    appendDetailField(grid, "证据缺口", gaps.length > 0 ? gaps.join(", ") : "无");
  } catch (err) {
    if (err?.name === "AbortError" || epoch !== currentEpoch) return;
    if (err.code === "UNAUTHORIZED" || err.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    el("detailStatus").textContent = formatErrorHint(err.code, err.opId);
  } finally {
    if (activeDetailController === ac) activeDetailController = null;
  }
}

function renderItemRow(item, topGaps) {
  const li = document.createElement("li");
  const main = document.createElement("div");
  main.className = "item-main";

  const title = document.createElement("div");
  title.className = "item-title";
  const kind = view === "stories" ? "story" : item.kind;
  title.textContent = `${KIND_LABELS[kind] ?? kind} #${item.id}　${item.title ?? "（无标题）"}`;
  main.append(title);

  const meta = document.createElement("div");
  meta.className = "item-meta";
  if (view === "stories") {
    const rowGaps = Array.isArray(item.gaps) ? item.gaps : [];
    const parts = [
      `产品 #${item.productId ?? "-"}`,
      `状态：${item.status ?? "待核实"}`,
      `环节：${item.stage || "待核实"}`,
      `责任人：${item.assignedTo || "待核实"}`,
      summarizeLeafProgress(item, topGaps),
    ];
    if (rowGaps.length > 0) parts.push(`缺口：${rowGaps.join(", ")}`);
    meta.textContent = parts.join(" · ");
  } else {
    const parts = [
      item.productId ? `产品 #${item.productId}` : null,
      `状态：${item.status ?? "待核实"}`,
      item.stage ? `环节：${item.stage}` : null,
      item.deadline ? `截止 ${item.deadline}` : null,
    ].filter(Boolean);
    meta.textContent = parts.join(" · ");
  }
  main.append(meta);

  const detailBtn = document.createElement("button");
  detailBtn.type = "button";
  detailBtn.className = "secondary";
  detailBtn.textContent = "查看详情";
  detailBtn.addEventListener("click", () => {
    void openItemDetail(kind, item.id, item.productId);
  });

  li.append(main, detailBtn);
  return li;
}

async function query(reset = false) {
  if (!token) return;
  if (activeQueryController) {
    try { activeQueryController.abort(); } catch { /* ignore */ }
  }
  const ac = new AbortController();
  activeQueryController = ac;
  const currentEpoch = epoch;

  if (reset) {
    page = 1;
    stamp = undefined;
    clearList();
    clearDetail();
  }

  el("next").disabled = true;
  el("refresh").disabled = true;
  el("status").textContent = "正在实时核对本人权限并查询…";

  try {
    const selectedProduct = Number(el("productFilter").value);
    const body = { openOnly: true, limit: 20, page };
    if (page > 1 && stamp) body.pageStamp = stamp;
    if (Number.isInteger(selectedProduct) && selectedProduct > 0) body.productId = selectedProduct;

    let endpoint = "/v1/my_work";
    if (view === "work") {
      const selectedKind = el("kindFilter").value;
      if (selectedKind) body.kind = selectedKind;
    } else {
      endpoint = "/v1/query_stories";
      body.openedByMe = true;
    }

    const result = await post(endpoint, body, { signal: ac.signal });
    if (epoch !== currentEpoch || activeQueryController !== ac) return;

    const data = result.data;
    if (!data || !Array.isArray(data.items) || typeof data.pageStamp !== "string" || !/^[a-f0-9]{64}$/.test(data.pageStamp)) {
      throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE", opId: result.opId });
    }
    if (page > 1 && stamp && data.pageStamp !== stamp) {
      throw Object.assign(new Error("RESULT_CHANGED"), { code: "RESULT_CHANGED", opId: result.opId });
    }

    stamp = data.pageStamp;
    totalCount = typeof data.total === "number" ? data.total : data.items.length;
    loadedItems = reset ? data.items : [...loadedItems, ...data.items];

    const topGaps = Array.isArray(result.gaps) ? result.gaps.filter((g) => typeof g === "string") : [];
    const allGaps = new Set(topGaps);
    for (const row of loadedItems) {
      if (Array.isArray(row.gaps)) {
        for (const g of row.gaps) if (typeof g === "string") allGaps.add(g);
      }
    }

    el("title").textContent = (view === "work" ? "我的工作 · " : "我提出的未关闭需求 · ") + totalCount + " 项";
    el("items").replaceChildren(...loadedItems.map((item) => renderItemRow(item, topGaps)));

    const stalled = Boolean(data.hasMore) && data.items.length === 0;
    if (stalled) allGaps.add("PAGINATION_STALLED");

    const partial = result.completeness === "partial" || allGaps.size > 0;
    if (partial) {
      el("gapAlert").hidden = false;
      el("gapAlert").textContent =
        `部分字段、进度或关联未能完整核实（缺口：${[...allGaps].join(", ") || "PARTIAL"}），未核实字段保持“待核实”，不可据此判完成。`;
    } else {
      el("gapAlert").hidden = true;
      el("gapAlert").textContent = "";
    }

    el("next").hidden = !data.hasMore || stalled;
    el("next").textContent = "加载下一页";

    if (loadedItems.length === 0 && totalCount === 0 && !data.hasMore) {
      el("status").textContent =
        partial ? "当前可见结果为 0 项。查询仍有缺口，无法确认当前筛选下是否还有记录。"
          : view === "work"
          ? "已核实：当前筛选下暂无指派给本人的未关闭工作（total=0）。"
          : "已核实：当前筛选下暂无本人提出且未关闭的需求（total=0）。";
    } else {
      el("status").textContent =
        `第 ${page} 页（已加载 ${loadedItems.length} / ${totalCount} 项，opId: ${result.opId ?? "-"}）` +
        (result.completeness === "partial" ? " · 部分数据待核实，请对照原生禅道。" : "");
    }
    renderAuthBar();
  } catch (err) {
    if (err?.name === "AbortError" || epoch !== currentEpoch) return;
    if (err.code === "UNAUTHORIZED" || err.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    clearList();
    clearDetail();
    el("title").textContent = view === "work" ? "我的工作" : "我提出的未关闭需求";
    page = 0;
    stamp = undefined;
    el("status").textContent = formatErrorHint(err.code, err.opId);
    el("next").hidden = false;
    el("next").textContent = "从第 1 页重查";
  } finally {
    if (activeQueryController === ac) activeQueryController = null;
    el("next").disabled = false;
    el("refresh").disabled = false;
  }
}

function isNoticeStatus(data) {
  return Boolean(data) && typeof data === "object" && !Array.isArray(data);
}

function safeAuthorizationUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096) return null;
  try {
    const url = new URL(raw, location.origin);
    if (url.protocol === "https:") return url.toString();
    if (url.protocol === "http:" && url.origin === location.origin) return url.toString();
    return null;
  } catch {
    return null;
  }
}

function parseCallbackAddress(raw, origin = location.origin) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { error: "请粘贴完整回调地址。" };
  if (text.length > 4096) return { error: "回调地址过长，请核对后重试。" };
  let url;
  try {
    url = new URL(text, origin + "/");
  } catch {
    return { error: "回调地址格式无效，请复制完整的本服务回调地址。" };
  }
  if (url.origin !== origin) return { error: "请粘贴本服务的同源回调地址。" };
  if (url.pathname !== "/") return { error: "回调地址必须是本服务根路径。" };
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || code.length > 512 || state.length > 128) {
    return { error: "回调地址缺少有效的 code 或 state。" };
  }
  return { code, state };
}

function renderCallbackPanel() {
  const panel = el("callbackCopyPanel");
  if (!panel) return;
  const show = Boolean(incomingCallback && !token);
  panel.hidden = !show;
  if (!show) {
    el("callbackFallbackWrap").hidden = true;
    el("callbackFallbackInput").value = "";
    el("callbackCopyStatus").textContent = "";
  }
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to an explicit selection copy without persisting the value.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    if (typeof area.select === "function") area.select();
    const copied = typeof document.execCommand === "function" && document.execCommand("copy");
    area.remove();
    return Boolean(copied);
  } catch {
    return false;
  }
}

function renderCheckGroup(container, entries) {
  container.replaceChildren();
  if (entries.length === 0) {
    const empty = document.createElement("span");
    empty.className = "item-meta";
    empty.textContent = "当前没有可授权项";
    container.append(empty);
    return;
  }
  if (container === el("noticeProducts")) {
    const primary = entries.filter(e => [42,43,44].includes(Number(e.value)));
    const other = entries.filter(e => !primary.includes(e));
    if (primary.length && other.length) {
      const more = document.createElement("details");
      more.className = "extra-products";
      more.open = other.some(e => e.checked);
      const label = document.createElement("summary");
      label.className = "more-products";
      label.textContent = "其他产品（" + other.length + "）";
      const grid = document.createElement("div");
      grid.className = "check-grid";
      renderCheckGroup(grid, other);
      more.append(label, grid);
      entries = primary;
      appendChecks(container, entries);
      container.append(more);
      return;
    }
  }
  appendChecks(container, entries);
}

function appendChecks(container, entries) {
  for (const entry of entries) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = String(entry.value);
    input.checked = Boolean(entry.checked);
    const text = document.createElement("span");
    text.textContent = entry.label;
    label.append(input, text);
    container.append(label);
  }
}

function updateAllEvents() {
  const inputs = Array.from(el("noticeEvents").querySelectorAll("input"));
  const all = inputs.length && inputs.every(i => i.checked);
  el("allEvents").textContent = all ? "取消全选" : "全选";
  el("allEvents").disabled = noticeBusy || !inputs.length;
  return !all;
}
el("noticeEvents").onchange = updateAllEvents;
el("allEvents").onclick = () => {
  const checked = updateAllEvents();
  for (const input of el("noticeEvents").querySelectorAll("input")) input.checked = checked;
  updateAllEvents();
};

function renderNoticeMessage() {
  const messageEl = el("noticeMessage");
  if (!messageEl) return;
  if (!noticeMessage) {
    messageEl.hidden = true;
    messageEl.textContent = "";
    messageEl.className = "alert";
    return;
  }
  messageEl.hidden = false;
  messageEl.className = "alert" + (noticeMessageKind === "error" ? " error" : noticeMessageKind === "warn" ? " warn" : "");
  messageEl.textContent = noticeMessage;
}

function renderNotice() {
  const section = el("noticeSection");
  if (!section) return;
  if (!token) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const stateEl = el("noticeState");
  const badges = el("noticeBadges");
  badges.replaceChildren();
  const addBadge = (text, cls = "") => {
    const span = document.createElement("span");
    span.className = cls ? `badge ${cls}` : "badge";
    span.textContent = text;
    badges.append(span);
  };

  const normalizeIds = (value) => Array.isArray(value)
    ? [...new Set(value.filter((item) => typeof item === "number" && Number.isSafeInteger(item) && item > 0))]
    : [];
  const normalizeEvents = (value) => Array.isArray(value)
    ? [...new Set(value.filter((item) => typeof item === "string" && item.length > 0 && item.length <= 80))]
    : [];

  let bound = false;
  let subscribed = false;
  let channelEnabled = false;
  let currentProducts = [];
  let currentEvents = [];
  let availableProducts = [];
  let availableEvents = [];

  if (noticeFeature === "ready" && noticeStatus) {
    bound = noticeStatus.bound === true;
    subscribed = noticeStatus.subscribed === true;
    channelEnabled = noticeStatus.channelEnabled !== false;
    currentProducts = normalizeIds(noticeStatus.productIds);
    currentEvents = normalizeEvents(noticeStatus.events);
    availableProducts = normalizeIds(noticeStatus.availableProductIds);
    availableEvents = normalizeEvents(noticeStatus.availableEvents);

    addBadge(channelEnabled ? "通知渠道已启用" : "通知渠道未启用或停发", channelEnabled ? "ok" : "warn");
    addBadge(bound ? "企微身份已验证" : "企微身份未验证", bound ? "ok" : "");
    addBadge(subscribed ? "独立通知已授权" : "独立通知未订阅", subscribed ? "ok" : "");

    if (!channelEnabled) {
      stateEl.className = "alert warn";
      stateEl.textContent = "个人通知渠道当前未启用或已停发，暂时无法新发起验证或保存订阅。";
    } else if (!bound) {
      stateEl.className = "alert warn";
      stateEl.textContent = "尚未完成本人企微身份验证。请先点击「开始企微身份验证」，在企微中打开链接并提交回调地址。";
    } else if (!subscribed) {
      stateEl.className = "alert warn";
      stateEl.textContent = "企微身份已验证，尚未授权通知。请选择产品与事件后确认开通。";
    } else {
      const productText = currentProducts.length
        ? currentProducts.map((id) => {
          const title = productCatalog.get(id);
          return title ? `#${id} ${title}` : `#${id}`;
        }).join("、")
        : "无";
      const eventText = currentEvents.length
        ? currentEvents.map((event) => NOTICE_EVENT_LABELS[event] ?? event).join("、")
        : "无";
      stateEl.className = "alert";
      stateEl.textContent = `独立后台通知已授权：产品 ${productText}；事件 ${eventText}。`;
    }
  } else if (noticeFeature === "unsupported") {
    addBadge("个人通知未开放");
    stateEl.className = "alert warn";
    stateEl.textContent = "当前服务未开放本人通知接口。";
  } else if (noticeFeature === "error") {
    addBadge("通知状态待核实", "warn");
    stateEl.className = "alert error";
    stateEl.textContent = `通知状态暂不可用：${noticeFeatureError || "请稍后重试"}`;
  } else {
    addBadge("通知状态读取中");
    stateEl.className = "alert";
    stateEl.textContent = "正在读取本人通知授权状态…";
  }

  const ready = noticeFeature === "ready";
  const beginBtn = el("noticeBegin");
  beginBtn.disabled = noticeBusy || !ready || !channelEnabled;
  beginBtn.textContent = bound ? "重新验证企微身份" : "开始企微身份验证";
  el("noticeStop").disabled = noticeBusy || (noticeFeature !== "ready" && noticeFeature !== "error");
  const complete = ready && subscribed && bound && channelEnabled;
  const configuring = ready && bound && !noticeBeginInfo;
  showStep(complete && !editing ? 4 : configuring ? 3 : 2);
  el("stepTitle").textContent = configuring ? "通知配置" : "关联企业微信";
  el("cancelEdit").hidden = !complete || !editing;
  el("cancelEdit").disabled = noticeBusy;
  beginBtn.hidden = configuring || !ready || !channelEnabled;
  el("noticeStop").hidden = ready && !subscribed;
  el("noticeState").hidden = configuring && !subscribed && channelEnabled;
  el("noticeCompleteForm").hidden = !ready || !noticeBeginInfo;
  el("noticeSubscribeForm").hidden = !configuring || !channelEnabled;
  el("noticeComplete").disabled = noticeBusy;
  el("noticeSubscribe").disabled = noticeBusy || !ready || !bound || !channelEnabled;

  const authPanel = el("noticeAuthPanel");
  const authLink = el("noticeAuthLink");
  if (!noticeBeginInfo) {
    authPanel.hidden = true;
    authLink.removeAttribute("href");
    el("noticeCopyAuth").disabled = true;
  } else {
    authPanel.hidden = false;
    const validUrl = safeAuthorizationUrl(noticeBeginInfo.authorizationUrl);
    const expired = typeof noticeBeginInfo.expiresAt !== "number" || !Number.isFinite(noticeBeginInfo.expiresAt) ||
      noticeBeginInfo.expiresAt <= Date.now();
    const remaining = formatRemaining(noticeBeginInfo.expiresAt);
    el("noticeAuthExpiry").textContent =
      `授权链接有效期至 ${formatTime(noticeBeginInfo.expiresAt)}${remaining ? `（${remaining}）` : ""}` +
      (expired ? "，已过期，请重新发起验证。" : "。");
    if (validUrl) {
      authLink.setAttribute("href", validUrl);
      authLink.hidden = false;
      el("noticeCopyAuth").disabled = false;
    } else {
      authLink.removeAttribute("href");
      authLink.hidden = true;
      el("noticeCopyAuth").disabled = true;
    }
  }

  if (ready && noticeStatus) {
    renderCheckGroup(
      el("noticeProducts"),
      availableProducts.map((id) => {
        const title = productCatalog.get(id);
        return { value: id, label: title ? `#${id} ${title}` : `#${id}`, checked: currentProducts.includes(id) };
      }),
    );
    renderCheckGroup(
      el("noticeEvents"),
      availableEvents.map((event) => ({
        value: event,
        label: NOTICE_EVENT_LABELS[event] ?? event,
        checked: currentEvents.includes(event),
      })),
    );
    const hints = [];
    if (availableEvents.includes("task_due")) hints.push("临期按未来 3 个工作日计算，日报已覆盖的同一提醒不重复发送。");
    else hints.push("临期提醒暂未开放或当前任务数据不可用。");
    if (!availableEvents.includes("bug_accepted")) hints.push("Bug 受理提醒仅对已核验的反馈人及授权产品开放。");
    if (!availableEvents.includes("manager_rescheduled")) hints.push("主管改期提醒需明确的管理范围。");
    hints.push("发布反馈和设计移交暂缺核准依据，未开放。");
    el("eventScopeHint").textContent = hints.join(" ");
    updateAllEvents();
  } else {
    el("noticeProducts").replaceChildren();
    el("eventScopeHint").textContent = "";
    el("noticeEvents").replaceChildren();
  }
  renderNoticeMessage();
  renderCallbackPanel();
}

async function fetchNoticeStatus(expectedEpoch) {
  try {
    return await post("/v1/notice_status", {});
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED") {
      const verified = await post("/v1/whoami", {}).catch(() => null);
      if (epoch !== expectedEpoch) return;
      if (verified?.data?.account === account && account) {
        err = { code: "UPSTREAM_UNAVAILABLE", opId: err.opId };
      }
    }
    throw err;
  }
}

async function loadNoticeStatus(expectedEpoch) {
  if (!token) return;
  if (noticeFeature === "idle") {
    noticeFeature = "loading";
    renderNotice();
  }
  try {
    const result = await fetchNoticeStatus(expectedEpoch);
    if (epoch !== expectedEpoch) return;
    if (!isNoticeStatus(result?.data)) {
      throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE", opId: result?.opId });
    }
    noticeStatus = result.data;
    noticeFeature = "ready";
    noticeFeatureError = "";
    renderNotice();
    renderAuthBar();
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    if (err?.code === "UNSUPPORTED") {
      noticeFeature = "unsupported";
      noticeStatus = null;
    } else {
      noticeFeature = "error";
      noticeStatus = null;
      noticeFeatureError = formatErrorHint(err?.code, err?.opId);
    }
    renderNotice();
    renderAuthBar();
  }
}

async function submitNoticeCallbackData(code, state, expectedEpoch) {
  const result = await post("/v1/notice_complete", { code, state });
  if (epoch !== expectedEpoch) return false;
  if (!isNoticeStatus(result?.data)) {
    throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE", opId: result?.opId });
  }
  noticeStatus = result.data;
  noticeFeature = "ready";
  noticeFeatureError = "";
  noticeBeginInfo = null;
  incomingCallback = null;
  noticeMessage = "企微身份验证已完成。";
  noticeMessageKind = "info";
  return true;
}

async function handleIncomingCallback() {
  if (!incomingCallback) return;
  if (!token) {
    renderCallbackPanel();
    return;
  }
  const expectedEpoch = epoch;
  const callback = incomingCallback;
  noticeBusy = true;
  noticeMessage = "正在提交企微验证回调…";
  noticeMessageKind = "info";
  renderNotice();
  try {
    await submitNoticeCallbackData(callback.code, callback.state, expectedEpoch);
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    noticeMessage = formatErrorHint(err?.code, err?.opId);
    noticeMessageKind = "error";
  } finally {
    if (epoch === expectedEpoch) {
      noticeBusy = false;
      renderNotice();
      renderAuthBar();
    }
  }
}

el("copyCallbackUrl").onclick = async () => {
  if (!incomingCallback) {
    el("callbackCopyStatus").textContent = "当前没有待复制的回调地址。";
    return;
  }
  const expectedEpoch = epoch;
  const callbackUrl = incomingCallback.url;
  const copied = await copyText(callbackUrl);
  if (epoch !== expectedEpoch || !incomingCallback || incomingCallback.url !== callbackUrl) return;
  if (copied) {
    el("callbackFallbackWrap").hidden = true;
    el("callbackFallbackInput").value = "";
    el("callbackCopyStatus").textContent = "已复制完整回调地址，请粘贴到本人 CLI 或已登录的原网页交互输入中完成验证。";
  } else {
    el("callbackFallbackInput").value = callbackUrl;
    el("callbackFallbackWrap").hidden = false;
    el("callbackCopyStatus").textContent = "无法自动复制，请手动选中并复制下方回调地址，不要发送给他人。";
  }
};

el("noticeBegin").onclick = async () => {
  if (!token || noticeBusy) return;
  const expectedEpoch = epoch;
  noticeBusy = true;
  noticeMessage = "正在生成企微身份验证链接…";
  noticeMessageKind = "info";
  renderNotice();
  try {
    const result = await post("/v1/notice_begin", {});
    if (epoch !== expectedEpoch) return;
    const url = safeAuthorizationUrl(result?.data?.authorizationUrl);
    const expiresAt = result?.data?.expiresAt;
    if (!url || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) {
      throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE", opId: result?.opId });
    }
    noticeBeginInfo = { authorizationUrl: url, expiresAt };
    noticeMessage = "已生成企微身份验证链接，请在有效期内用本人企微打开并完成验证。";
    noticeMessageKind = "info";
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    noticeMessage = formatErrorHint(err?.code, err?.opId);
    noticeMessageKind = "error";
  } finally {
    if (epoch === expectedEpoch) {
      noticeBusy = false;
      renderNotice();
      renderAuthBar();
    }
  }
};

el("noticeCopyAuth").onclick = async () => {
  if (!noticeBeginInfo) return;
  const expectedEpoch = epoch;
  const beginInfo = noticeBeginInfo;
  const copied = await copyText(beginInfo.authorizationUrl);
  if (epoch !== expectedEpoch || noticeBeginInfo !== beginInfo) return;
  noticeMessage = copied ? "已复制企微授权链接，请在本人企微中打开。" : "复制失败，请允许浏览器剪贴板权限后重试。";
  noticeMessageKind = copied ? "info" : "warn";
  renderNoticeMessage();
};

el("noticeCompleteForm").onsubmit = async (event) => {
  event.preventDefault();
  if (!token || noticeBusy) return;
  const expectedEpoch = epoch;
  const raw = el("noticeCallbackInput").value;
  el("noticeCallbackInput").value = "";
  const parsed = parseCallbackAddress(raw);
  if (parsed.error) {
    noticeMessage = parsed.error;
    noticeMessageKind = "warn";
    renderNoticeMessage();
    return;
  }
  noticeBusy = true;
  noticeMessage = "正在提交企微验证回调…";
  noticeMessageKind = "info";
  renderNotice();
  try {
    await submitNoticeCallbackData(parsed.code, parsed.state, expectedEpoch);
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    noticeMessage = formatErrorHint(err?.code, err?.opId);
    noticeMessageKind = "error";
  } finally {
    if (epoch === expectedEpoch) {
      noticeBusy = false;
      renderNotice();
      renderAuthBar();
    }
  }
};

el("noticeSubscribeForm").onsubmit = async (event) => {
  event.preventDefault();
  if (!token || noticeBusy) return;
  const expectedEpoch = epoch;

  if (noticeFeature !== "ready" || noticeStatus?.bound !== true || noticeStatus?.channelEnabled === false) {
    noticeMessage = "请先完成本人企微身份验证并确认通知渠道已启用。";
    noticeMessageKind = "warn";
    renderNoticeMessage();
    return;
  }
  const selected = (container) => Array.from(container.querySelectorAll("input"))
    .filter((input) => input.type === "checkbox" && input.checked)
    .map((input) => input.value);
  const productIds = selected(el("noticeProducts"))
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value > 0);
  const events = selected(el("noticeEvents"))
    .filter((value) => typeof value === "string" && value.length > 0);
  if (productIds.length === 0) {
    noticeMessage = "请至少选择一个可授权通知的产品。";
    noticeMessageKind = "warn";
    renderNoticeMessage();
    return;
  }
  if (events.length === 0) {
    noticeMessage = "请至少选择一个可授权通知的事件。";
    noticeMessageKind = "warn";
    renderNoticeMessage();
    return;
  }
  noticeBusy = true;
  noticeMessage = "正在提交显式通知授权…";
  noticeMessageKind = "info";
  renderNotice();
  try {
    const result = await post("/v1/notice_subscribe", { productIds, events });
    if (epoch !== expectedEpoch) return;
    if (!isNoticeStatus(result?.data)) {
      throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE", opId: result?.opId });
    }
    noticeStatus = result.data;
    noticeFeature = "ready";
    noticeFeatureError = "";
    editing = false;
    noticeMessage = "已保存独立后台通知授权。";
    noticeMessageKind = "info";
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    noticeMessage = err?.code === "INVALID_INPUT" ? "请重新登录，在 15 分钟内确认开通。" : formatErrorHint(err?.code, err?.opId);
    noticeMessageKind = "error";
  } finally {
    if (epoch === expectedEpoch) {

      noticeBusy = false;
      renderNotice();
      renderAuthBar();
    }
  }
};

el("noticeStop").onclick = async () => {
  if (!token || noticeBusy) return;
  const expectedEpoch = epoch;
  noticeBusy = true;
  noticeMessage = "正在停止发送通知…";
  noticeMessageKind = "info";
  renderNotice();
  try {
    const result = await post("/v1/notice_stop", {});
    if (epoch !== expectedEpoch) return;
    if (result?.data?.stopped !== true) {
      throw Object.assign(new Error("INVALID_RESPONSE"), { code: "INVALID_RESPONSE", opId: result?.opId });
    }
    noticeBeginInfo = null;
    if (!account) {
      noticeMessage = "已停止发送通知。";
      noticeMessageKind = "info";
      return;
    }
    try {
      const refreshed = await fetchNoticeStatus(expectedEpoch);
      if (epoch !== expectedEpoch) return;
      if (isNoticeStatus(refreshed?.data)) {
        noticeStatus = refreshed.data;
        noticeFeature = "ready";
        noticeFeatureError = "";
      } else if (noticeStatus) {
        noticeStatus = { ...noticeStatus, subscribed: false, productIds: [], events: [] };
        noticeFeature = "ready";
        noticeFeatureError = "";
      } else {
        noticeFeature = "error";
        noticeFeatureError = "服务暂不可用，请稍后重试。";
      }
    } catch (refreshErr) {
      if (epoch !== expectedEpoch) return;
      if (refreshErr?.code === "UNAUTHORIZED" || refreshErr?.code === "AUTH_CHANGED") throw refreshErr;
      if (noticeStatus) {
        noticeStatus = { ...noticeStatus, subscribed: false, productIds: [], events: [] };
        noticeFeature = "ready";
        noticeFeatureError = "";
      } else {
        noticeFeature = "error";
        noticeFeatureError = formatErrorHint(refreshErr?.code, refreshErr?.opId);
      }
    }
    noticeMessage = "已停止发送通知。";
    noticeMessageKind = "info";
  } catch (err) {
    if (epoch !== expectedEpoch) return;
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      await handleAuthRevoked(err);
      return;
    }
    noticeMessage = formatErrorHint(err?.code, err?.opId);
    noticeMessageKind = "error";
  } finally {
    if (epoch === expectedEpoch) {
      noticeBusy = false;
      renderNotice();
      renderAuthBar();
    }
  }
};

el("login").onsubmit = async (event) => {
  event.preventDefault();
  el("enter").disabled = true;
  el("enter").textContent = "正在登录并核对权限…";
  el("status").textContent = "";
  const enteredAccount = el("account").value.trim();
  const enteredPassword = el("password").value;
  el("password").value = "";

  try {
    const result = await post("/session/login", { account: enteredAccount, password: enteredPassword, noticeSetup: true }, { auth: undefined });
    const data = result.data;
    if (!data || typeof data.token !== "string" || data.account !== enteredAccount) {
      throw Object.assign(new Error("AUTH_CHANGED"), { code: "AUTH_CHANGED", opId: result.opId });
    }
    epoch += 1;
    const currentEpoch = epoch;
    token = data.token;
    account = data.account;
    expiresAt = data.expiresAt;
    view = "work";
    updateViewTabs();
    noticeStatus = null;
    noticeFeature = "loading";
    noticeFeatureError = "";
    noticeBeginInfo = null;
    noticeMessage = "";
    noticeMessageKind = "info";
    noticeBusy = false;
    incomingCallback = null;
    el("login").hidden = true;
    el("explain").hidden = true;
    el("sessionActions").hidden = false;
    el("logout").hidden = false;
    el("controls").hidden = false;
    renderAuthBar();
    renderNotice();

    const ok = await loadIdentityAndProducts(currentEpoch);
    if (ok && epoch === currentEpoch) {
      await Promise.all([loadNoticeStatus(currentEpoch), query(true)]);
    }
  } catch (err) {
    el("status").textContent = formatErrorHint(err.code, err.opId);
  } finally {
    el("enter").disabled = false;
    el("enter").textContent = "登录并继续 →";
  }
};

el("recheck").onclick = async () => {
  if (!token) return;
  const currentEpoch = epoch;
  el("recheck").disabled = true;
  el("status").textContent = "正在实时复核本人授权与可见产品…";
  try {
    const ok = await loadIdentityAndProducts(currentEpoch);
    if (ok && epoch === currentEpoch) {
      await Promise.all([loadNoticeStatus(currentEpoch), query(true)]);
    }
  } finally {
    el("recheck").disabled = false;
  }
};

el("tabWork").onclick = () => {
  if (view === "work") return;
  view = "work";
  updateViewTabs();
  void query(true);
};

el("tabStories").onclick = () => {
  if (view === "stories") return;
  view = "stories";
  updateViewTabs();
  void query(true);
};

el("kindFilter").onchange = () => void query(true);
el("productFilter").onchange = () => void query(true);
el("refresh").onclick = () => void query(true);
el("closeDetail").onclick = () => clearDetail();

el("next").onclick = () => {
  if (page === 0) {
    void query(true);
  } else {
    page += 1;
    void query(false);
  }
};

el("logout").onclick = async () => {
  const currentToken = token;
  el("logout").disabled = true;
  const pending = currentToken ? post("/session/logout", {}, { auth: currentToken }) : Promise.resolve({ ok: true });
  showLogin(true);
  try {
    await pending;
    el("status").textContent = "已退出并撤销当前 Core 会话，本页凭据与数据已清除。";
  } catch (err) {
    if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
      el("status").textContent = "服务端会话已过期或已被撤权，本页凭据与数据已清除。";
    } else {
      el("status").textContent = "已清除本页凭据与数据，但服务端退出未确认（请检查网络或重新登录后再次退出）。";
    }
  } finally {
    el("logout").disabled = false;
  }
};

const scenes = [
  ["今天先做什么？", "帮我整理今天的待办和逾期任务，按优先级排序，附上禅道链接。"],
  ["跟进我提出的需求", "列出我提出但尚未关闭的需求，按产品分组，标明当前阶段、负责人、关联任务和禅道链接。把缺少负责人或进度无法核实的需求单独列出。"],
  ["排查延期风险", "帮我查看本周到期的任务，找出已逾期、临近截止仍未开始和依赖未完成的事项。列出判断依据、协调对象和原文链接，区分已知事实与推测。"],
  ["准备团队晨会", "先问我关注哪个项目和执行，再按成员整理今天到期的工作、当前阻塞与需要协商的改期事项。输出一份三分钟能讲完的晨会提纲。"],
  ["跟踪 Bug 反馈", "查询我有权查看的 Bug，优先整理我反馈且仍未关闭的条目。按状态分组，标出当前负责人、下一步和禅道链接。没有发布证据时不要判断已经上线。"],
  ["创建关联任务", "先问我需要关联的研发需求、执行、任务内容、负责人和截止日期。核对需求与执行的归属后，生成任务创建预览。等我本人独立确认后再执行，并回读结果。"],
  ["调整任务排期", "先询问任务编号、新截止日期和改期原因。核对当前排期，展示调整前后的差异并生成预览。等我独立确认后再提交，回读截止日期和备注结果。"],
  ["制作个人日报 Skill", "请阅读 OpenZenTao 开发者 Skill，帮我创建本地日报 Skill。按今日完成、进行中、需要协调三类汇总真实记录，附禅道链接。先展示一份示例，再按我的反馈安装。"],
  ["接入现有工作台", "阅读 OpenZenTao 开发者 Skill 和接口契约，询问我的工作台目录和需要接入的模块。在保留现有界面的前提下复用 Core 的个人授权，先接入我的任务，再验证分页、空结果与退出清理。"],
  ["从零搭建个人工作台", "请先了解我的岗位、常用产品和每天最关注的三个问题，再基于 OpenZenTao Core 为我设计个人工作台。支持按产品筛选、查看需求进度、识别延期风险、直达禅道。先给我看原型，确认后在本地实现，复用已有服务。"],
];
let editing = false;
let selectedScene = 0;
let deck = [];
let drawGeneration = 0;
const sceneGroups = {0: "日常工作", 5: "业务操作", 7: "个性化工具"};
function setDirectory(open) {
  el("directory").hidden = !open;
  el("deck").hidden = open;
  const target = el(open ? "returnDeck" : "moreScenes");
  target.focus?.({ preventScroll: true });
  el(open ? "directory" : "deck").scrollIntoView?.({ block: "nearest" });
}
el("moreScenes").onclick = () => setDirectory(true);
el("returnDeck").onclick = () => setDirectory(false);

el("drawNext").onclick = async () => {
  const button = el("drawNext");
  if (button.disabled) return;
  const generation = ++drawGeneration;
  const card = el("drawCard");
  const animate = card.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  button.disabled = el("drawCopy").disabled = el("moreScenes").disabled = true;
  try {
    if (animate) {
      await card.animate([
        { transform: "none", opacity: 1 },
        { transform: "translate(-9%, -12px) rotate(-5deg) rotateY(18deg)", opacity: 0 },
      ], { duration: 190, easing: "ease-in" }).finished.catch(() => {});
    }
    if (generation !== drawGeneration) return;
    if (!deck.length) deck = scenes.map((_, i) => i).filter(i => i !== selectedScene);
    const [next] = deck.splice(Math.floor(Math.random() * deck.length), 1);
    sceneButtons[next].onclick();
    if (animate) {
      await card.animate([
        { transform: "translate(8%, 12px) rotate(4deg) rotateY(-30deg) scale(.91)", opacity: 0 },
        { transform: "translateY(-4px) scale(1.01)", opacity: 1, offset: .78 },
        { transform: "none", opacity: 1 },
      ], { duration: 380, easing: "cubic-bezier(.2,.7,.3,1)" }).finished.catch(() => {});
    }
  } finally {
    if (generation === drawGeneration) button.disabled = el("drawCopy").disabled = el("moreScenes").disabled = false;
  }
};
el("drawCopy").onclick = async () => {
  const index = selectedScene;
  const copied = await copyText(scenes[index][1]);
  if (index === selectedScene) el("drawStatus").textContent = copied
    ? "已复制，粘贴到本地 AI 助手即可。" : "请选中提示词手动复制。";
};
const sceneButtons = scenes.map(([title, prompt], index) => {
  const group = sceneGroups[index];
  if (group) {
    const heading = document.createElement("h3");
    heading.textContent = group;
    el("sceneList").append(heading);
  }
  const button = document.createElement("button");
  button.textContent = title;
  button.onclick = () => {
    selectedScene = index;
    deck = deck.filter(i => i !== index);
    const groupIndex = Object.keys(sceneGroups).filter(key => Number(key) <= index).pop();
    el("drawLabel").textContent = sceneGroups[groupIndex] + "　" + String(index + 1).padStart(2, "0") + " / " + scenes.length;
    el("drawTitle").textContent = title;
    el("drawPrompt").textContent = prompt;
    el("drawStatus").textContent = "";
    sceneButtons.forEach((item, i) => item.setAttribute("aria-pressed", String(i === index)));
    el("sceneTitle").textContent = title;
    el("prompt").textContent = prompt;
    el("copyStatus").textContent = "";
  };
  el("sceneList").append(button);
  return button;
});
sceneButtons[0].onclick();
el("copy").onclick = async () => {
  const index = selectedScene;
  const copied = await copyText(scenes[index][1]);
  if (index === selectedScene) el("copyStatus").textContent = copied
    ? "已复制，粘贴到本地 AI 助手即可。" : "请选中提示词手动复制。";
};
el("manage").onclick = () => {
  editing = true;
  renderNotice();
};
el("cancelEdit").onclick = () => {
  editing = false;

  renderNotice();
};

function showStep(step) {
  el("loginPanel").hidden = step !== 1;
  el("wizard").hidden = step === 4;
  el("workPanel").hidden = !token;
  const statusHost = el(token ? "workStatus" : "loginStatus");
  if (el("status").parentElement !== statusHost) statusHost.append(el("status"));
  if (step === 4 && el("finish").hidden) window.scrollTo?.(0, 0);
  if (!token) {
    editing = false;
    el("workPanel").open = false;
    drawGeneration++;
    deck = [];
    el("drawNext").disabled = el("drawCopy").disabled = el("moreScenes").disabled = false;
    el("deck").hidden = false;
    el("directory").hidden = true;
    sceneButtons[0].onclick();
  }
  for (let i = 1; i <= 4; i++) {
    const label = el("step" + i);
    label.className = i === step ? "current" : i < step ? "done" : "";
    label.setAttribute("aria-current", i === step ? "step" : "false");
    el("number" + i).textContent = i < step ? "✓" : String(i);
  }
  if (step === 4 && el("finish").hidden && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    for (let i = 0; i < 32; i++) {
      const piece = document.createElement("i");
      piece.style.background = ["#7757ff","#589dff","#ef9afa","#ffba56"][i % 4];
      piece.style.setProperty?.("--x", (i % 2 ? 1 : -1) * (65 + Math.random()*205) + "px");
      piece.style.setProperty?.("--y", (-75 + Math.random()*190) + "px");
      piece.onanimationend = () => piece.remove();
      el("hero").append(piece);
    }
  }
  el("welcomeStatus").textContent = noticeStatus?.welcome === "accepted"
    ? "企微已受理开通消息，请到企业微信「禅道应用」确认是否收到。"
    : noticeStatus?.welcome ? "订阅已保存，开通消息暂未确认送达。无需重复开通。"
    : "企微通知已开通，关闭网页后也能收到你订阅的提醒。";
  el("finish").hidden = step !== 4;
}
showStep(1);

incomingCallback = captureIncomingCallback();
renderCallbackPanel();
void handleIncomingCallback();

window.addEventListener("pagehide", () => showLogin(true));
