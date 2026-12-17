const el = (id) => document.getElementById(id);

const KIND_LABELS = { story: "需求", task: "任务", bug: "Bug" };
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
let view = "work"; // "work" | "stories"
let page = 1;
let stamp;
let loadedItems = [];
let totalCount = 0;
let epoch = 0;
let activeQueryController = null;
let activeDetailController = null;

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
      return `请填写有效的禅道账号与密码${suffix}。`;
    case "RESULT_CHANGED":
      return `列表在翻页期间发生变化（RESULT_CHANGED），已丢弃旧页数据，请从第 1 页重新查询${suffix}。`;
    case "CROSS_SITE_FORBIDDEN":
      return `请求来源不被允许，请直接从正式入口页面访问${suffix}。`;
    case "READ_ONLY":
      return `当前正式环境为只读模式，真实写入已关闭${suffix}。`;
    default:
      return `服务暂不可用或请求未完成（${code || "UNAVAILABLE"}）${suffix}，请稍后重试。`;
  }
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
  addBadge("此页面只读", "ok");
  if(serviceCaps?.actions?.some(a=>a.access==="confirmation_required"))
    addBadge("另有授权动作，需在独立终端确认");
  const channel = serviceCaps?.channel;
  if (channel === "disabled") {
    addBadge("企微通知未启用");
  } else if (channel) {
    addBadge(`通知状态：${channel}`, "warn");
  } else {
    addBadge("仅本人授权范围");
  }
}

function clearDetail() {
  el("detailPanel").hidden = true;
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
  page = 1;
  stamp = undefined;
  clearList();
  clearDetail();
  el("productFilter").replaceChildren(new Option("全部可见产品", ""));
  el("kindFilter").value = "";
  el("login").hidden = false;
  el("explain").hidden = false;
  el("authBar").hidden = true;
  el("controls").hidden = true;
  el("sessionActions").hidden = true;
  el("logout").hidden = true;
  el("next").hidden = true;
  el("title").textContent = "查看我的工作";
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

function handleAuthRevoked(err) {
  showLogin(false);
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
      handleAuthRevoked(res.reason);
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
    const select = el("productFilter");
    const prev = select.value;
    select.replaceChildren(new Option("全部可见产品", ""));
    for (const prod of prodRes.value.data.items) {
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
      handleAuthRevoked(err);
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

    if (result.completeness === "partial" || allGaps.size > 0) {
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
        view === "work"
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
      handleAuthRevoked(err);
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

el("login").onsubmit = async (event) => {
  event.preventDefault();
  el("enter").disabled = true;
  el("status").textContent = "正在核对本人禅道身份与授权范围…";
  const enteredAccount = el("account").value.trim();
  const enteredPassword = el("password").value;
  el("password").value = "";

  try {
    const result = await post("/session/login", { account: enteredAccount, password: enteredPassword }, { auth: undefined });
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
    el("login").hidden = true;
    el("explain").hidden = true;
    el("sessionActions").hidden = false;
    el("logout").hidden = false;
    el("controls").hidden = false;
    renderAuthBar();

    const ok = await loadIdentityAndProducts(currentEpoch);
    if (ok && epoch === currentEpoch) {
      await query(true);
    }
  } catch (err) {
    el("status").textContent = formatErrorHint(err.code, err.opId);
  } finally {
    el("enter").disabled = false;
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
      await query(true);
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

window.addEventListener("pagehide", () => showLogin(true));
