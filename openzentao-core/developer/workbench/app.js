import {
  createWorkbenchController,
  formatNotificationMeta,
  summarizeLeafProgress,
} from "./controller.mjs";

const csrfMeta = document.querySelector('meta[name="ozt-csrf"]');
const csrfToken = csrfMeta ? csrfMeta.getAttribute("content") || "" : "";

const baseUrlEl = document.getElementById("baseUrl");
const tokenInputEl = document.getElementById("tokenInput");
const saveTokenBtnEl = document.getElementById("saveTokenBtn");
const clearTokenBtnEl = document.getElementById("clearTokenBtn");
const connectBtnEl = document.getElementById("connectBtn");
const connStatusEl = document.getElementById("connStatus");

const pendingRefBannerEl = document.getElementById("pendingRefBanner");
const pendingRefTextEl = document.getElementById("pendingRefText");
const openPendingRefBtnEl = document.getElementById("openPendingRefBtn");
const dismissPendingRefBtnEl = document.getElementById("dismissPendingRefBtn");

const productSelectEl = document.getElementById("productSelect");
const loadProductsBtnEl = document.getElementById("loadProductsBtn");
const storyProductIdEl = document.getElementById("storyProductId");
const storyLimitEl = document.getElementById("storyLimit");
const queryStoriesBtnEl = document.getElementById("queryStoriesBtn");
const loadNextStoriesBtnEl = document.getElementById("loadNextStoriesBtn");
const storiesSummaryEl = document.getElementById("storiesSummary");
const storiesAlertEl = document.getElementById("storiesAlert");
const storiesAlertTextEl = document.getElementById("storiesAlertText");
const requeryStoriesBtnEl = document.getElementById("requeryStoriesBtn");
const storiesTbodyEl = document.getElementById("storiesTbody");

const loadNotificationsBtnEl = document.getElementById("loadNotificationsBtn");
const loadNextNotificationsBtnEl = document.getElementById("loadNextNotificationsBtn");
const manualRefInputEl = document.getElementById("manualRefInput");
const openManualRefBtnEl = document.getElementById("openManualRefBtn");
const notificationsStatusEl = document.getElementById("notificationsStatus");
const notificationsAlertEl = document.getElementById("notificationsAlert");
const notificationsAlertTextEl = document.getElementById("notificationsAlertText");
const notificationsTbodyEl = document.getElementById("notificationsTbody");

const openLinkAlertEl = document.getElementById("openLinkAlert");
const openLinkAlertTextEl = document.getElementById("openLinkAlertText");
const openLinkDetailEl = document.getElementById("openLinkDetail");
const openLinkDetailGridEl = document.getElementById("openLinkDetailGrid");
const openLinkOutputEl = document.getElementById("openLinkOutput");

async function postWorkbench(endpoint, body, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    "X-Workbench-Csrf": csrfToken,
  };
  if (options.includeToken) {
    headers["X-Ozt-Token"] = typeof options.token === "string" ? options.token : "";
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });
  let json;
  try {
    json = await res.json();
  } catch {
    json = {
      ok: false,
      opId: null,
      completeness: "partial",
      gaps: ["INVALID_RESPONSE"],
      untrusted: true,
      error: { code: "INVALID_RESPONSE", message: `HTTP ${res.status} 返回非 JSON 内容` },
    };
  }
  return { status: res.status, json };
}

const locationApi = {
  getHash: () => window.location.hash || "",
  clearHash: () => {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    if (window.history && typeof window.history.replaceState === "function") {
      window.history.replaceState(null, "", cleanUrl);
    } else if (window.location.hash) {
      window.location.hash = "";
    }
  },
};

function makeTextCell(value, emptyLabel = "待核实") {
  const td = document.createElement("td");
  td.textContent = value === null || value === undefined || value === "" ? emptyLabel : String(value);
  return td;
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
  wrap.appendChild(k);
  wrap.appendChild(v);
  container.appendChild(wrap);
}

function renderConnectionAndAuth(state) {
  const parts = [];
  if (state.connection.status === "checking") {
    parts.push("连接检查中...");
  } else if (state.connection.status === "ready") {
    const ver = state.connection.health?.version ?? "unknown";
    const rCount = state.connection.readTools.length;
    const wCount = state.connection.blockedWriteTools.length;
    parts.push(baseUrlEl.dataset.bound === "true"
      ? `服务正常 (${ver})｜个人只读工具 ${rCount} 个`
      : `健康=ok (${ver})｜只读工具 ${rCount} 个｜已屏蔽写入工具 ${wCount} 个`);
  } else if (state.connection.status === "error") {
    parts.push(`连接失败：${state.connection.error?.code ?? "ERROR"} - ${state.connection.error?.message ?? ""}`);
  } else {
    parts.push("尚未检查服务健康");
  }

  if (!state.auth.hasToken) {
    parts.push("内存令牌：未设置");
  } else if (state.auth.status === "verifying") {
    parts.push("内存令牌：已存入，正在核验 whoami...");
  } else if (state.auth.status === "authenticated") {
    const exp = state.auth.expiresAt ? new Date(state.auth.expiresAt).toLocaleString() : "未知";
    parts.push(`已授权 ${state.auth.account ?? "未知"}　${state.auth.mode ?? "unknown"}　有效期至 ${exp}`);
  } else if (state.auth.status === "error") {
    parts.push(`内存令牌：已存入，whoami 失败（${state.auth.error?.code ?? "ERROR"}）`);
  } else {
    parts.push("内存令牌：已存入");
  }

  connStatusEl.textContent = parts.join("｜");
}

function renderPendingLink(state) {
  const p = state.pendingLink;
  if (p.status === "none") {
    pendingRefBannerEl.hidden = true;
    return;
  }
  pendingRefBannerEl.hidden = false;
  pendingRefBannerEl.className = p.status === "invalid" ? "alert error" : "alert info";
  const preview = p.refPreview ? ` [${p.refPreview}]` : "";
  pendingRefTextEl.textContent = `${p.message}${preview}`;
  openPendingRefBtnEl.hidden = !p.hasPendingRef;
  openPendingRefBtnEl.disabled = p.status === "opening";
}

function renderProducts(state) {
  const currentProductId = String(storyProductIdEl.value || "");
  productSelectEl.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  if (state.products.status === "loading") {
    placeholder.textContent = "正在拉取可见产品...";
  } else if (state.products.status === "error") {
    placeholder.textContent = `产品拉取失败：${state.products.error?.code ?? "ERROR"}`;
  } else if (state.products.items.length === 0) {
    placeholder.textContent = state.products.status === "empty" ? "无可见产品" : "选择产品或输入编号";
  } else {
    placeholder.textContent = `请选择产品（共 ${state.products.items.length} 个）`;
  }
  productSelectEl.appendChild(placeholder);

  for (const prod of state.products.items) {
    const opt = document.createElement("option");
    opt.value = String(prod.id);
    opt.textContent = `#${prod.id} ${prod.title}${prod.status ? ` [${prod.status}]` : ""}`;
    if (opt.value === currentProductId) {
      opt.selected = true;
    }
    productSelectEl.appendChild(opt);
  }
}

function renderStories(state) {
  const s = state.stories;
  const loaded = s.items.length;
  const totalText = s.total === null ? "-" : String(s.total);
  const gapsText = s.gaps.length > 0 ? s.gaps.join(", ") : "无";
  const opsText = s.opIds.length > 0 ? s.opIds.join(",") : "-";

  storiesSummaryEl.textContent =
    s.status==="idle" ? "选择产品后查询" : s.status==="loading" ? "查询中…" :
    `产品 #${s.productId}　已加载 ${loaded} / ${totalText} 条　共 ${s.pagesFetched} 批`;
  storiesSummaryEl.title="操作编号 "+opsText;

  loadNextStoriesBtnEl.disabled = s.status === "loading" || !s.hasMore || s.requeryRequired;
  queryStoriesBtnEl.disabled = s.status === "loading";

  if (s.status === "stale") {
    storiesAlertEl.hidden = false;
    storiesAlertEl.className = "alert warn";
    storiesAlertTextEl.textContent =
      `[${s.error?.code ?? "RESULT_CHANGED"}] ${s.error?.message ?? "翻页期间快照已变化，已丢弃旧数据，请重新从第 1 页查询"}（opId=${s.error?.opId ?? "none"}）`;
    requeryStoriesBtnEl.hidden = false;
  } else if (s.status === "error") {
    storiesAlertEl.hidden = false;
    storiesAlertEl.className = "alert error";
    storiesAlertTextEl.textContent =
      `查询出错 (${s.error?.httpStatus ?? "-"} / ${s.error?.code ?? "ERROR"}): ${s.error?.message ?? ""}（opId=${s.error?.opId ?? "none"}）`;
    requeryStoriesBtnEl.hidden = true;
  } else if (s.status === "empty") {
    storiesAlertEl.hidden = false;
    storiesAlertEl.className = "alert info";
    storiesAlertTextEl.textContent = s.notice;
    requeryStoriesBtnEl.hidden = true;
  } else if (s.completeness === "partial" && s.pagesFetched > 0) {
    storiesAlertEl.hidden = false;
    storiesAlertEl.className = "alert warn";
    storiesAlertTextEl.textContent = `有字段待核实，统计可能不完整。缺口代码 ${gapsText}`;
    requeryStoriesBtnEl.hidden = true;
  } else {
    storiesAlertEl.hidden = true;
    requeryStoriesBtnEl.hidden = true;
  }

  storiesTbodyEl.replaceChildren();
  for (const row of s.items) {
    const tr = document.createElement("tr");
    tr.appendChild(makeTextCell(row.id, "-"));
    const titleTd = makeTextCell(row.title, "（无标题）");
    titleTd.className = "title-col";
    tr.appendChild(titleTd);
    tr.appendChild(makeTextCell(row.status, "待核实"));
    tr.appendChild(makeTextCell(row.stage, "待核实"));
    tr.appendChild(makeTextCell(row.assignedTo, "待核实"));
    const progressLabel = row.leafProgress?.label ?? summarizeLeafProgress(row, s.gaps).label;
    const progressTd = makeTextCell(progressLabel, "待核实");
    progressTd.title = `leaf=${row.leafTaskCount ?? "null"} / done=${row.doneLeafTaskCount ?? "null"} / open=${row.openLeafTaskCount ?? "null"}`;
    tr.appendChild(progressTd);
    tr.appendChild(makeTextCell(row.gaps.length > 0 ? row.gaps.join(", ") : "无"));
    storiesTbodyEl.appendChild(tr);
  }
}

function renderNotifications(state) {
  const n = state.notifications;
  const totalText = n.total === null ? "-" : String(n.total);
  const gapsText = n.gaps.length > 0 ? n.gaps.join(", ") : "无";
  notificationsStatusEl.textContent =
    n.status==="idle" ? "连接后可查看个人通知" : n.status==="loading" ? "查询中…" :
    `已加载 ${n.items.length} / ${totalText} 条${n.gaps.length ? "　缺口 "+gapsText:""}`;
  notificationsStatusEl.title="操作编号 "+n.opIds.join(", ");

  loadNotificationsBtnEl.disabled = n.status === "loading";
  loadNextNotificationsBtnEl.disabled = n.status === "loading" || !n.hasMore;

  if (n.status === "error") {
    notificationsAlertEl.hidden = false;
    notificationsAlertEl.className = "alert error";
    notificationsAlertTextEl.textContent =
      `拉取通知失败 (${n.error?.httpStatus ?? "-"} / ${n.error?.code ?? "ERROR"}): ${n.error?.message ?? ""}（opId=${n.error?.opId ?? "none"}）`;
  } else if (n.status === "empty") {
    notificationsAlertEl.hidden = false;
    notificationsAlertEl.className = "alert info";
    notificationsAlertTextEl.textContent = "当前账号暂无个人企微通知（total=0）。";
  } else {
    notificationsAlertEl.hidden = true;
  }

  notificationsTbodyEl.replaceChildren();
  for (const item of n.items) {
    const tr = document.createElement("tr");
    const objLabel =
      item.kind === "digest"
        ? "任务摘要 (digest)"
        : item.kind && item.objectId !== null
          ? `${item.kind}#${item.objectId}`
          : item.id ?? "-";
    tr.appendChild(makeTextCell(objLabel, "-"));

    const eventTag = item.eventLabel || item.event || "";
    const titleText = eventTag ? `[${eventTag}] ${item.title ?? ""}` : item.title ?? "";
    const titleTd = makeTextCell(titleText.trim(), "（无标题）");
    titleTd.className = "title-col";
    if (item.event) {
      titleTd.title = `event=${item.event}`;
    }
    tr.appendChild(titleTd);

    tr.appendChild(makeTextCell(formatNotificationMeta(item), "-"));

    const receiptLabel = item.receipt?.status ? ` / 回执:${item.receipt.status}` : "";
    tr.appendChild(makeTextCell(`${item.status ?? "待核实"}${receiptLabel}`, "待核实"));

    const actionTd = document.createElement("td");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "鉴权打开";
    btn.disabled = !item.ref;
    btn.addEventListener("click", () => {
      void controller.openLinkByRef(item.ref, { source: "notification" });
    });
    actionTd.appendChild(btn);
    tr.appendChild(actionTd);

    notificationsTbodyEl.appendChild(tr);
  }
}

function renderOpenLink(state) {
  const o = state.openLink;
  if (o.status === "loading") {
    openLinkAlertEl.hidden = false;
    openLinkAlertEl.className = "alert info";
    openLinkAlertTextEl.textContent = "正在以当前个人令牌向服务端重新鉴权打开引用...";
    openLinkDetailEl.hidden = true;
    openLinkOutputEl.textContent = "请求中...";
    return;
  }

  if (o.status === "error") {
    openLinkAlertEl.hidden = false;
    openLinkAlertEl.className = "alert error";
    openLinkAlertTextEl.textContent =
      `open_link 失败 (${o.httpStatus ?? "-"} / ${o.error?.code ?? "ERROR"}): ${o.error?.message ?? ""}（opId=${o.error?.opId ?? o.opId ?? "none"}）`;
    openLinkDetailEl.hidden = true;
    openLinkOutputEl.textContent = JSON.stringify(
      { httpStatus: o.httpStatus, error: o.error, envelope: o.rawEnvelope },
      null,
      2,
    );
    return;
  }

  if (o.status === "ready" && o.detail) {
    const d = o.detail;
    if (o.completeness === "partial") {
      openLinkAlertEl.hidden = false;
      openLinkAlertEl.className = "alert warn";
      openLinkAlertTextEl.textContent = `对象详情存在证据缺口：[${o.gaps.join(", ")}]，未核实字段保持“待核实”。`;
    } else {
      openLinkAlertEl.hidden = true;
    }

    openLinkDetailEl.hidden = false;
    openLinkDetailGridEl.replaceChildren();
    if (d.kind === "digest") {
      appendDetailField(openLinkDetailGridEl, "对象类型", "个人任务摘要 (digest)");
      appendDetailField(openLinkDetailGridEl, "统计日期 (day)", d.day);
      appendDetailField(openLinkDetailGridEl, "已逾期 (overdue)", d.overdue);
      appendDetailField(openLinkDetailGridEl, "今日到期 (today)", d.today);
      appendDetailField(openLinkDetailGridEl, "即将到期 (soon)", d.soon);
      appendDetailField(openLinkDetailGridEl, "证据缺口", o.gaps.length > 0 ? o.gaps.join(", ") : "无");
      appendDetailField(openLinkDetailGridEl, "opId / 完整性", `${o.opId ?? "-"} (${o.completeness ?? "-"})`);
    } else {
      appendDetailField(openLinkDetailGridEl, "对象类型 / ID", `${d.kind ?? "unknown"} #${d.id ?? "-"}`);
      appendDetailField(openLinkDetailGridEl, "产品 ID", d.productId);
      appendDetailField(openLinkDetailGridEl, "标题 (untrusted)", d.title, "（空）");
      appendDetailField(openLinkDetailGridEl, "状态", d.status);
      if ("stage" in d || d.kind === "story") {
        appendDetailField(openLinkDetailGridEl, "原生环节 (stage)", d.stage, "待核实");
      }
      if ("openedBy" in d) {
        appendDetailField(openLinkDetailGridEl, d.kind === "bug" ? "录入人 (openedBy)" : "提出人 (openedBy)", d.openedBy, "待核实");
      }
      if ("assignedTo" in d) {
        appendDetailField(openLinkDetailGridEl, "责任人 (assignedTo)", d.assignedTo, "待核实");
      }
      if (
        d.kind === "story" ||
        Object.hasOwn(d, "leafTaskCount") ||
        Object.hasOwn(d, "doneLeafTaskCount") ||
        Object.hasOwn(d, "openLeafTaskCount")
      ) {
        appendDetailField(openLinkDetailGridEl, "有效叶子进度", summarizeLeafProgress(d, o.gaps).label, "待核实");
      }
      if (d.kind === "task") {
        appendDetailField(openLinkDetailGridEl, "截止日期 (deadline)", d.deadline, "未设置");
        if (Array.isArray(d.responsibleAccounts)) {
          appendDetailField(
            openLinkDetailGridEl,
            "当前实际责任人",
            d.responsibleAccounts.length > 0 ? d.responsibleAccounts.join(", ") : "无",
          );
        }
      }
      if (d.kind === "bug") {
        appendDetailField(openLinkDetailGridEl, "解决结果", d.resolved ? d.resolution : "尚未解决", "待核实");
        appendDetailField(openLinkDetailGridEl, "解决人", d.resolvedBy, "待核实");
        appendDetailField(openLinkDetailGridEl, "修复构建", d.resolvedBuildId, "待核实");
        appendDetailField(openLinkDetailGridEl, "正式发布证据", d.officiallyReleased === true ? "已核实" : "未核实");
        appendDetailField(openLinkDetailGridEl, "反馈人验收", "未核实");
      }
      appendDetailField(openLinkDetailGridEl, "证据缺口", o.gaps.length > 0 ? o.gaps.join(", ") : "无");
      appendDetailField(openLinkDetailGridEl, "opId / 完整性", `${o.opId ?? "-"} (${o.completeness ?? "-"})`);
    }

    openLinkOutputEl.textContent = JSON.stringify(
      { httpStatus: o.httpStatus, envelope: o.rawEnvelope },
      null,
      2,
    );
    return;
  }

  openLinkAlertEl.hidden = true;
  openLinkDetailEl.hidden = true;
  openLinkOutputEl.textContent = "等待 open_link 鉴权回执...";
}

function render(state) {
  renderConnectionAndAuth(state);
  renderPendingLink(state);
  renderProducts(state);
  renderStories(state);
  renderNotifications(state);
  renderOpenLink(state);
}

const controller = createWorkbenchController({
  postWorkbench,
  locationApi,
  onChange: render,
  initialBaseUrl: baseUrlEl.value,
});

baseUrlEl.addEventListener("input", () => {
  tokenInputEl.value = "";
  controller.setBaseUrl(baseUrlEl.value);
});

saveTokenBtnEl.addEventListener("click", async () => {
  const raw = tokenInputEl.value || "";
  tokenInputEl.value = "";
  const res = await controller.saveToken(raw);
  if (!res.ok && res.error) {
    connStatusEl.textContent = `凭据无效：${res.error.message}`;
  }
});

clearTokenBtnEl.addEventListener("click", () => {
  tokenInputEl.value = "";
  controller.clearToken();
});

connectBtnEl.addEventListener("click", () => {
  controller.setBaseUrl(baseUrlEl.value);
  void controller.checkConnection();
});

openPendingRefBtnEl.addEventListener("click", () => {
  void controller.openPendingRef();
});

dismissPendingRefBtnEl.addEventListener("click", () => {
  controller.dismissPendingRef();
});

loadProductsBtnEl.addEventListener("click", () => {
  controller.setBaseUrl(baseUrlEl.value);
  void controller.loadProducts();
});

productSelectEl.addEventListener("change", () => {
  if (productSelectEl.value) {
    storyProductIdEl.value = productSelectEl.value;
  }
});

storyProductIdEl.addEventListener("input", () => {
  const val = storyProductIdEl.value;
  const hasOption = Array.from(productSelectEl.options).some((opt) => opt.value === val);
  productSelectEl.value = hasOption ? val : "";
});

queryStoriesBtnEl.addEventListener("click", () => {
  controller.setBaseUrl(baseUrlEl.value);
  void controller.queryStoriesFirstPage({
    productId: Number(storyProductIdEl.value),
    limit: Number(storyLimitEl.value),
  });
});

requeryStoriesBtnEl.addEventListener("click", () => {
  controller.setBaseUrl(baseUrlEl.value);
  void controller.queryStoriesFirstPage({
    productId: Number(storyProductIdEl.value),
    limit: Number(storyLimitEl.value),
  });
});

loadNextStoriesBtnEl.addEventListener("click", () => {
  void controller.loadNextStoriesBatch();
});

loadNotificationsBtnEl.addEventListener("click", () => {
  controller.setBaseUrl(baseUrlEl.value);
  void controller.loadNotificationsFirstPage({ limit: 20 });
});

loadNextNotificationsBtnEl.addEventListener("click", () => {
  void controller.loadNextNotificationsBatch();
});

openManualRefBtnEl.addEventListener("click", () => {
  const refVal = (manualRefInputEl.value || "").trim();
  manualRefInputEl.value = "";
  void controller.openLinkByRef(refVal, { source: "manual" });
});

window.addEventListener("hashchange", () => {
  void controller.captureHashRef();
});

void controller.init().then(async()=>{
  if(baseUrlEl.dataset.bound!=="true")return;
  tokenInputEl.closest("label").hidden=true;
  clearTokenBtnEl.hidden=saveTokenBtnEl.hidden=true;
  baseUrlEl.closest("section").querySelector(".muted-note").textContent="已绑定本机个人会话，退出时请关闭本地进程并运行 logout。";
  await controller.checkConnection();
  const result=await controller.saveToken("bound-session");
  if(result.ok)await controller.loadProducts();
});
