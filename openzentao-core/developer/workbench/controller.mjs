export const OPAQUE_REF_REGEX = /^[A-Za-z0-9_-]{24,128}$/;

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const WRITE_TOOL_NAMES = new Set(["preview_operation", "confirm_operation"]);

export function isValidOpaqueRef(value) {
  return typeof value === "string" && OPAQUE_REF_REGEX.test(value);
}

/**
 * 严格解析 URL hash 中的 #ref=<不透明ref> 参数。
 * 不做宽松 URL 解码，拒绝外链、空白与过短/含特殊字符的引用。
 */
export function extractRefFromHash(rawHash) {
  if (typeof rawHash !== "string") {
    return { present: false, valid: false, ref: null, reason: null };
  }
  const trimmed = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (trimmed.length === 0) {
    return { present: false, valid: false, ref: null, reason: null };
  }

  const segments = trimmed.split("&");
  const refValues = [];
  for (const seg of segments) {
    if (seg === "ref" || seg.startsWith("ref=")) {
      const value = seg === "ref" ? "" : seg.slice(4);
      refValues.push(value);
    }
  }

  if (refValues.length === 0) {
    return { present: false, valid: false, ref: null, reason: null };
  }
  if (refValues.length > 1) {
    return { present: true, valid: false, ref: null, reason: "DUPLICATE_REF_PARAM" };
  }

  const candidate = refValues[0];
  if (!isValidOpaqueRef(candidate)) {
    return { present: true, valid: false, ref: null, reason: "INVALID_REF_FORMAT" };
  }

  return { present: true, valid: true, ref: candidate, reason: null };
}

export const NOTIFICATION_EVENTS = Object.freeze([
  "task_due",
  "task_rescheduled",
  "design_handoff",
  "bug_release_check",
  "bug_accepted",
  "task_digest",
  "task_today",
  "task_overdue",
  "task_assigned",
  "manager_rescheduled",
]);

export const NOTIFICATION_EVENT_LABELS = Object.freeze({
  task_due: "任务临期提醒",
  task_rescheduled: "任务排期变更",
  design_handoff: "设计交接待处理",
  bug_release_check: "缺陷发布核对",
  bug_accepted: "新增缺陷已受理",
  task_digest: "任务摘要提醒",
  task_today: "今日到期提醒",
  task_overdue: "任务逾期提醒",
  task_assigned: "任务指派提醒",
  manager_rescheduled: "管理排期调整",
});

const PROGRESS_PARTIAL_GAPS = new Set([
  "TASK_PROGRESS_PARTIAL",
  "TASK_CLOSE_REASON_UNKNOWN",
  "TASK_STATUS_UNKNOWN",
  "STORY_IDS_HIDDEN",
  "TRUNCATED",
]);

function normalizeNonNegInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizePositiveInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export function summarizeLeafProgress(rawRow, extraGaps = []) {
  const rec = rawRow && typeof rawRow === "object" ? rawRow : {};
  const rowGaps = Array.isArray(rec.gaps) ? rec.gaps.filter((g) => typeof g === "string") : [];
  const mergedGaps = new Set([
    ...rowGaps,
    ...(Array.isArray(extraGaps) ? extraGaps.filter((g) => typeof g === "string") : []),
  ]);

  const hasAnyProgressKey =
    Object.hasOwn(rec, "leafTaskCount") ||
    Object.hasOwn(rec, "doneLeafTaskCount") ||
    Object.hasOwn(rec, "openLeafTaskCount");
  const leafTaskCount = normalizeNonNegInt(rec.leafTaskCount);
  const doneLeafTaskCount = normalizeNonNegInt(rec.doneLeafTaskCount);
  const openLeafTaskCount = normalizeNonNegInt(rec.openLeafTaskCount);

  const hasUnavailableGap = mergedGaps.has("TASK_PROGRESS_UNAVAILABLE");
  let hasPartialGap = false;
  for (const g of mergedGaps) {
    if (PROGRESS_PARTIAL_GAPS.has(g)) {
      hasPartialGap = true;
      break;
    }
  }

  if (!hasAnyProgressKey && !hasUnavailableGap) {
    return {
      leafTaskCount: null,
      doneLeafTaskCount: null,
      openLeafTaskCount: null,
      state: "unavailable",
      partial: true,
      legacyMissing: true,
      hasExplicitInvalidOrNull: false,
      canClaimLeafComplete: false,
      label: "待核实（旧接口未返回进度）",
    };
  }

  const countMismatch =
    leafTaskCount === null ||
    doneLeafTaskCount === null ||
    openLeafTaskCount === null ||
    doneLeafTaskCount + openLeafTaskCount !== leafTaskCount;

  if (hasUnavailableGap || countMismatch) {
    return {
      leafTaskCount,
      doneLeafTaskCount,
      openLeafTaskCount,
      state: "unavailable",
      partial: true,
      legacyMissing: false,
      hasExplicitInvalidOrNull: true,
      canClaimLeafComplete: false,
      label: hasUnavailableGap || leafTaskCount === null ? "待核实（任务进度不可用）" : "待核实（进度计数异常）",
    };
  }

  if (hasPartialGap) {
    return {
      leafTaskCount,
      doneLeafTaskCount,
      openLeafTaskCount,
      state: "partial",
      partial: true,
      legacyMissing: false,
      hasExplicitInvalidOrNull: false,
      canClaimLeafComplete: false,
      label: `可见 ${doneLeafTaskCount}/${leafTaskCount}（未完 ${openLeafTaskCount}，部分可见/含缺口，不可判完成）`,
    };
  }

  if (leafTaskCount === 0) {
    return {
      leafTaskCount: 0,
      doneLeafTaskCount: 0,
      openLeafTaskCount: 0,
      state: "no_tasks",
      partial: false,
      legacyMissing: false,
      hasExplicitInvalidOrNull: false,
      canClaimLeafComplete: false,
      label: "无有效叶子任务（0/0，不可判完成）",
    };
  }

  if (openLeafTaskCount > 0) {
    return {
      leafTaskCount,
      doneLeafTaskCount,
      openLeafTaskCount,
      state: "in_progress",
      partial: false,
      legacyMissing: false,
      hasExplicitInvalidOrNull: false,
      canClaimLeafComplete: false,
      label: `${doneLeafTaskCount}/${leafTaskCount}（未完 ${openLeafTaskCount}）`,
    };
  }

  return {
    leafTaskCount,
    doneLeafTaskCount,
    openLeafTaskCount,
    state: "leaf_done",
    partial: false,
    legacyMissing: false,
    hasExplicitInvalidOrNull: false,
    canClaimLeafComplete: true,
    label: `${doneLeafTaskCount}/${leafTaskCount}（有效叶子已完成，未完 0）`,
  };
}

export function formatNotificationMeta(item) {
  const rec = item && typeof item === "object" ? item : {};
  if (rec.event === "manager_rescheduled") {
    const prev = rec.previousDeadline ?? "待核实";
    const next = rec.deadline ?? "待核实";
    const dir =
      rec.direction === "earlier"
        ? "提前(earlier)"
        : rec.direction === "later"
          ? "延后(later)"
          : "待核实";
    const reason = rec.reason ?? "待核实";
    const actionText = rec.actionId !== null && rec.actionId !== undefined ? `动作 #${rec.actionId}` : "动作 待核实";
    return `原截止 ${prev} -> 新截止 ${next}｜方向 ${dir}｜原因 ${reason}｜${actionText}`;
  }
  if (rec.kind === "digest" || rec.event === "task_digest") {
    return "个人任务摘要（无单一对象/产品，点击鉴权打开核对计数）";
  }
  if (typeof rec.deadline === "string" && rec.deadline.length > 0) {
    return `截止日 ${rec.deadline}`;
  }
  return "-";
}

function maskRefPreview(refValue) {
  if (typeof refValue !== "string" || refValue.length < 12) {
    return "ref_***";
  }
  return `${refValue.slice(0, 8)}…${refValue.slice(-4)} (长度 ${refValue.length})`;
}

function normalizeStoryRow(row, extraGaps = []) {
  const rec = row && typeof row === "object" ? row : {};
  const gaps = Array.isArray(rec.gaps) ? rec.gaps.filter((g) => typeof g === "string") : [];
  const progress = summarizeLeafProgress(rec, extraGaps);
  return {
    id: rec.id ?? null,
    title: typeof rec.title === "string" ? rec.title : null,
    productId: rec.productId ?? null,
    openedBy: typeof rec.openedBy === "string" ? rec.openedBy : null,
    status: typeof rec.status === "string" ? rec.status : null,
    stage: typeof rec.stage === "string" && rec.stage.length > 0 ? rec.stage : null,
    assignedTo: typeof rec.assignedTo === "string" && rec.assignedTo.length > 0 ? rec.assignedTo : null,
    leafTaskCount: progress.leafTaskCount,
    doneLeafTaskCount: progress.doneLeafTaskCount,
    openLeafTaskCount: progress.openLeafTaskCount,
    leafProgress: {
      state: progress.state,
      partial: progress.partial,
      legacyMissing: progress.legacyMissing,
      canClaimLeafComplete: progress.canClaimLeafComplete,
      label: progress.label,
    },
    gaps,
  };
}

function normalizeNotificationRow(row) {
  const rec = row && typeof row === "object" ? row : {};
  const receipt =
    rec.receipt && typeof rec.receipt === "object"
      ? {
          status: typeof rec.receipt.status === "string" ? rec.receipt.status : null,
          code: typeof rec.receipt.code === "string" && rec.receipt.code.length > 0 ? rec.receipt.code : null,
          receiptId:
            typeof rec.receipt.receiptId === "string" && rec.receipt.receiptId.length > 0
              ? rec.receipt.receiptId
              : null,
          at: typeof rec.receipt.at === "number" && Number.isFinite(rec.receipt.at) ? rec.receipt.at : null,
        }
      : null;
  const event = typeof rec.event === "string" && rec.event.length > 0 ? rec.event : null;
  const eventKnown = Boolean(event && Object.hasOwn(NOTIFICATION_EVENT_LABELS, event));
  const eventLabel = eventKnown ? NOTIFICATION_EVENT_LABELS[event] : event || "未知事件";
  const direction = rec.direction === "earlier" || rec.direction === "later" ? rec.direction : null;
  return {
    id: rec.id ?? null,
    ref: typeof rec.ref === "string" ? rec.ref : "",
    kind: typeof rec.kind === "string" && rec.kind.length > 0 ? rec.kind : null,
    objectId: normalizePositiveInt(rec.objectId),
    event,
    eventKnown,
    eventLabel,
    deadline: typeof rec.deadline === "string" && rec.deadline.length > 0 ? rec.deadline : null,
    previousDeadline:
      typeof rec.previousDeadline === "string" && rec.previousDeadline.length > 0 ? rec.previousDeadline : null,
    direction,
    reason: typeof rec.reason === "string" && rec.reason.length > 0 ? rec.reason : null,
    actionId: normalizePositiveInt(rec.actionId),
    status: typeof rec.status === "string" ? rec.status : null,
    productId: normalizePositiveInt(rec.productId),
    title: typeof rec.title === "string" ? rec.title : null,
    body: typeof rec.body === "string" ? rec.body : null,
    createdAt: typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : null,
    expiresAt: typeof rec.expiresAt === "number" ? rec.expiresAt : null,
    linkExpiresAt: typeof rec.linkExpiresAt === "number" ? rec.linkExpiresAt : null,
    receipt,
  };
}

function extractOpenLinkDetail(data) {
  if (!data || typeof data !== "object") {
    return null;
  }
  const source =
    typeof data.kind === "string"
      ? data
      : data.item && typeof data.item === "object" && typeof data.item.kind === "string"
        ? data.item
        : null;
  if (!source) {
    return null;
  }
  if (source.kind === "digest") {
    const dayValid = typeof source.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(source.day);
    const overdue = normalizeNonNegInt(source.overdue);
    const today = normalizeNonNegInt(source.today);
    const soon = normalizeNonNegInt(source.soon);
    if (!dayValid || overdue === null || today === null || soon === null) {
      return null;
    }
    return {
      kind: "digest",
      day: source.day,
      overdue,
      today,
      soon,
      ...(Array.isArray(source.gaps) ? { gaps: source.gaps.filter((g) => typeof g === "string") } : {}),
    };
  }
  return { ...source };
}

function cloneState(state) {
  return {
    baseUrl: state.baseUrl,
    auth: {
      ...state.auth,
      error: state.auth.error ? { ...state.auth.error } : null,
    },
    connection: {
      ...state.connection,
      health: state.connection.health ? { ...state.connection.health } : null,
      readTools: state.connection.readTools.map((t) => ({ ...t })),
      blockedWriteTools: state.connection.blockedWriteTools.map((t) => ({ ...t })),
      error: state.connection.error ? { ...state.connection.error } : null,
    },
    products: {
      ...state.products,
      items: state.products.items.map((p) => ({ ...p })),
      error: state.products.error ? { ...state.products.error } : null,
    },
    capabilities: {
      ...state.capabilities,
      data: state.capabilities.data ? { ...state.capabilities.data } : null,
      error: state.capabilities.error ? { ...state.capabilities.error } : null,
    },
    myWork: {
      ...state.myWork,
      gaps: [...state.myWork.gaps],
      opIds: [...state.myWork.opIds],
      items: state.myWork.items.map((row) => ({
        ...row,
        gaps: Array.isArray(row.gaps) ? [...row.gaps] : [],
      })),
      error: state.myWork.error ? { ...state.myWork.error } : null,
    },
    detail: {
      ...state.detail,
      gaps: [...state.detail.gaps],
      item: state.detail.item ? { ...state.detail.item } : null,
      error: state.detail.error ? { ...state.detail.error } : null,
    },
    stories: {
      ...state.stories,
      gaps: [...state.stories.gaps],
      opIds: [...state.stories.opIds],
      items: state.stories.items.map((row) => ({
        ...row,
        leafProgress: row.leafProgress ? { ...row.leafProgress } : null,
        gaps: [...row.gaps],
      })),
      error: state.stories.error ? { ...state.stories.error } : null,
    },
    notifications: {
      ...state.notifications,
      gaps: [...state.notifications.gaps],
      opIds: [...state.notifications.opIds],
      items: state.notifications.items.map((n) => ({
        ...n,
        receipt: n.receipt ? { ...n.receipt } : null,
      })),
      error: state.notifications.error ? { ...state.notifications.error } : null,
    },
    pendingLink: { ...state.pendingLink },
    openLink: {
      ...state.openLink,
      gaps: [...state.openLink.gaps],
      detail: state.openLink.detail
        ? {
            ...state.openLink.detail,
            ...(Array.isArray(state.openLink.detail.gaps)
              ? { gaps: [...state.openLink.detail.gaps] }
              : {}),
          }
        : null,
      error: state.openLink.error ? { ...state.openLink.error } : null,
    },
  };
}

function isOkHttpStatus(status) {
  return typeof status === "number" && status >= 200 && status < 300;
}

function makeErrorRecord(resStatus, envelope, fallbackCode, fallbackMessage) {
  const errObj = envelope && typeof envelope.error === "object" && envelope.error ? envelope.error : {};
  return {
    code: typeof errObj.code === "string" && errObj.code.length > 0 ? errObj.code : fallbackCode,
    message: typeof errObj.message === "string" && errObj.message.length > 0 ? errObj.message : fallbackMessage,
    httpStatus: typeof resStatus === "number" ? resStatus : null,
    opId: envelope && typeof envelope.opId === "string" ? envelope.opId : null,
  };
}

/**
 * 创建可独立测试的桌面工作台状态控制器。
 * - 凭据与 #ref= 仅保存在私有闭包内存变量中，不暴露到状态快照或持久存储。
 * - 通过 credentialEpoch + 分通道递增序号 + AbortController 防止快速点击与凭据切换导致的旧返回覆盖。
 */
export function createWorkbenchController({
  postWorkbench,
  locationApi = null,
  onChange = null,
  initialBaseUrl = "http://127.0.0.1:7819",
}) {
  if (typeof postWorkbench !== "function") {
    throw new Error("postWorkbench function is required");
  }

  let memoryToken = "";
  let pendingRef = null;
  let credentialEpoch = 0;

  const seq = {
    connect: 0,
    whoami: 0,
    capabilities: 0,
    products: 0,
    myWork: 0,
    stories: 0,
    detail: 0,
    notifications: 0,
    openLink: 0,
  };
  const controllers = new Map();

  const state = {
    baseUrl: typeof initialBaseUrl === "string" && initialBaseUrl.trim() ? initialBaseUrl.trim() : "http://127.0.0.1:7819",
    auth: {
      hasToken: false,
      epoch: 0,
      status: "unauthenticated",
      account: null,
      expiresAt: null,
      mode: null,
      error: null,
    },
    connection: {
      status: "idle",
      health: null,
      readTools: [],
      blockedWriteTools: [],
      error: null,
    },
    products: {
      status: "idle",
      items: [],
      hasMore: false,
      pageStamp: null,
      error: null,
    },
    capabilities: {
      status: "idle",
      data: null,
      error: null,
    },
    myWork: {
      status: "idle",
      kind: "",
      productId: null,
      limit: 20,
      page: 0,
      pagesFetched: 0,
      total: null,
      hasMore: false,
      pageStamp: null,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      requeryRequired: false,
      error: null,
      notice: "授权后可查询指派给本人的未关闭工作。",
    },
    detail: {
      status: "idle",
      opId: null,
      completeness: null,
      gaps: [],
      item: null,
      error: null,
    },
    stories: {
      status: "idle",
      productId: 1,
      limit: 20,
      page: 0,
      pagesFetched: 0,
      total: null,
      hasMore: false,
      pageStamp: null,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      requeryRequired: false,
      error: null,
      notice: "等待查询。",
    },
    notifications: {
      status: "idle",
      page: 0,
      limit: 20,
      total: null,
      hasMore: false,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      error: null,
    },
    pendingLink: {
      status: "none",
      hasPendingRef: false,
      refPreview: null,
      message: "",
    },
    openLink: {
      status: "idle",
      source: null,
      opId: null,
      completeness: null,
      gaps: [],
      untrusted: true,
      detail: null,
      rawEnvelope: null,
      httpStatus: null,
      error: null,
    },
  };

  function emit() {
    if (typeof onChange === "function") {
      onChange(cloneState(state));
    }
  }

  function abortChannel(channel) {
    const existing = controllers.get(channel);
    if (existing) {
      controllers.delete(channel);
      try {
        existing.abort();
      } catch {
        // ignore abort errors
      }
    }
    seq[channel] += 1;
  }

  function abortAuthenticatedChannels() {
    abortChannel("whoami");
    abortChannel("capabilities");
    abortChannel("products");
    abortChannel("myWork");
    abortChannel("stories");
    abortChannel("detail");
    abortChannel("notifications");
    abortChannel("openLink");
  }

  function beginRequest(channel, { authenticated = true } = {}) {
    abortChannel(channel);
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    if (ac) {
      controllers.set(channel, ac);
    }
    const reqSeq = seq[channel];
    const reqCredEpoch = credentialEpoch;
    const tokenSnapshot = memoryToken;

    return {
      signal: ac ? ac.signal : undefined,
      tokenSnapshot,
      isCurrent() {
        if (seq[channel] !== reqSeq) return false;
        if (authenticated && credentialEpoch !== reqCredEpoch) return false;
        return true;
      },
      finish() {
        if (ac && controllers.get(channel) === ac) {
          controllers.delete(channel);
        }
      },
    };
  }

  function resetAuthenticatedSlices() {
    state.products = {
      status: "idle",
      items: [],
      hasMore: false,
      pageStamp: null,
      error: null,
    };
    state.capabilities = {
      status: "idle",
      data: null,
      error: null,
    };
    state.myWork = {
      status: "idle",
      kind: state.myWork.kind,
      productId: state.myWork.productId,
      limit: state.myWork.limit,
      page: 0,
      pagesFetched: 0,
      total: null,
      hasMore: false,
      pageStamp: null,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      requeryRequired: false,
      error: null,
      notice: "授权后可查询指派给本人的未关闭工作。",
    };
    state.detail = {
      status: "idle",
      opId: null,
      completeness: null,
      gaps: [],
      item: null,
      error: null,
    };
    state.stories = {
      status: "idle",
      productId: state.stories.productId,
      limit: state.stories.limit,
      page: 0,
      pagesFetched: 0,
      total: null,
      hasMore: false,
      pageStamp: null,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      requeryRequired: false,
      error: null,
      notice: "等待查询。",
    };
    resetNotifications();
  }

  function resetNotifications() {
    state.notifications = {
      status: "idle",
      page: 0,
      limit: state.notifications.limit,
      total: null,
      hasMore: false,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      error: null,
    };
    state.openLink = {
      status: "idle",
      source: null,
      opId: null,
      completeness: null,
      gaps: [],
      untrusted: true,
      detail: null,
      rawEnvelope: null,
      httpStatus: null,
      error: null,
    };
  }

  function invalidateNotifications() {
    abortChannel("notifications");
    abortChannel("openLink");
    resetNotifications();
  }

  function handleAuthorizationError(err) {
    if (err.code === "AUTH_CHANGED" || err.code === "UNAUTHORIZED") {
      abortAuthenticatedChannels();
      resetAuthenticatedSlices();
      state.stories.requeryRequired = true;
      state.myWork.requeryRequired = true;
      state.auth = { ...state.auth, status: "error", account: null, expiresAt: null, mode: null, error: err };
    } else if (["RECIPIENT_UNAUTHORIZED", "RECIPIENT_UNAVAILABLE", "CHANNEL_DISABLED"].includes(err.code)) {
      invalidateNotifications();
    }
  }

  function applyStoriesResultChanged({ httpStatus = null, opId = null, message = "", returnedPageStamp = null }) {
    state.stories.status = "stale";
    state.stories.page = 0;
    state.stories.pagesFetched = 0;
    state.stories.total = null;
    state.stories.hasMore = false;
    state.stories.pageStamp = null;
    state.stories.completeness = "partial";
    state.stories.gaps = ["RESULT_CHANGED"];
    state.stories.items = [];
    state.stories.requeryRequired = true;
    state.stories.error = {
      code: "RESULT_CHANGED",
      message: message || "结果集在翻页期间发生变化，已丢弃旧数据，请重新从第 1 页查询（不可拼接旧页结果）",
      httpStatus,
      opId,
      returnedPageStamp,
    };
    state.stories.notice = "翻页快照已变化（RESULT_CHANGED）：已彻底丢弃旧数据，请重新查询第 1 页。";
  }

  async function invokeBridge(endpoint, body, { includeToken = false, tokenSnapshot = "", signal } = {}) {
    return postWorkbench(endpoint, body, {
      includeToken,
      token: includeToken ? tokenSnapshot : "",
      signal,
    });
  }

  function setBaseUrl(rawUrl) {
    const next=typeof rawUrl === "string" ? rawUrl.trim() : "";
    if(next===state.baseUrl)return;
    abortChannel("connect");
    state.baseUrl=next;
    state.connection={status:"idle",health:null,readTools:[],blockedWriteTools:[],error:null};
    if(memoryToken)clearToken();
    else emit();
  }

  async function verifyWhoami() {
    if (!memoryToken) {
      state.auth = {
        hasToken: false,
        epoch: credentialEpoch,
        status: "unauthenticated",
        account: null,
        expiresAt: null,
        mode: null,
        error: { code: "UNAUTHORIZED", message: "尚未存入个人令牌", httpStatus: 401, opId: null },
      };
      emit();
      return { ok: false, error: state.auth.error };
    }

    const req = beginRequest("whoami", { authenticated: true });
    state.auth.status = "verifying";
    state.auth.error = null;
    emit();

    try {
      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "whoami", input: {} },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      if (!isOkHttpStatus(res?.status) || !env?.ok || !env.data || typeof env.data !== "object") {
        const err = makeErrorRecord(res?.status, env, "WHOAMI_FAILED", "个人身份核验失败");
        handleAuthorizationError(err);
        state.auth = {
          hasToken: true,
          epoch: credentialEpoch,
          status: "error",
          account: null,
          expiresAt: null,
          mode: null,
          error: err,
        };
        emit();
        return { ok: false, error: err };
      }

      state.auth = {
        hasToken: true,
        epoch: credentialEpoch,
        status: "authenticated",
        account: typeof env.data.account === "string" ? env.data.account : null,
        expiresAt: typeof env.data.expiresAt === "number" ? env.data.expiresAt : null,
        mode: typeof env.data.mode === "string" ? env.data.mode : null,
        error: null,
      };
      emit();
      return { ok: true, data: env.data };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to verify identity",
        httpStatus: null,
        opId: null,
      };
      state.auth = {
        hasToken: true,
        epoch: credentialEpoch,
        status: "error",
        account: null,
        expiresAt: null,
        mode: null,
        error: errRec,
      };
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  async function saveToken(rawToken, { autoVerify = true, autoOpenPendingRef = true } = {}) {
    const trimmed = typeof rawToken === "string" ? rawToken.trim() : "";
    if (trimmed.length === 0 || CONTROL_CHAR_REGEX.test(trimmed) || /\s/.test(trimmed)) {
      return {
        ok: false,
        error: {
          code: "INVALID_TOKEN",
          message: "个人令牌不能为空，且不可包含空白或控制字符",
        },
      };
    }

    credentialEpoch += 1;
    abortAuthenticatedChannels();
    memoryToken = trimmed;
    resetAuthenticatedSlices();

    state.auth = {
      hasToken: true,
      epoch: credentialEpoch,
      status: autoVerify ? "verifying" : "authenticated",
      account: null,
      expiresAt: null,
      mode: null,
      error: null,
    };

    if (pendingRef && autoOpenPendingRef) {
      state.pendingLink = {
        status: "opening",
        hasPendingRef: true,
        refPreview: maskRefPreview(pendingRef),
        message: "正在以本人当前凭据重新鉴权打开引用对象...",
      };
    }
    emit();

    const tasks = [];
    if (autoVerify) {
      tasks.push(verifyWhoami());
    }
    if (pendingRef && autoOpenPendingRef) {
      tasks.push(openPendingRef());
    }
    const results = tasks.length > 0 ? await Promise.all(tasks) : [];
    return { ok: true, epoch: credentialEpoch, results };
  }

  function clearToken() {
    credentialEpoch += 1;
    abortAuthenticatedChannels();
    memoryToken = "";
    pendingRef = null;
    resetAuthenticatedSlices();
    state.auth = {
      hasToken: false,
      epoch: credentialEpoch,
      status: "unauthenticated",
      account: null,
      expiresAt: null,
      mode: null,
      error: null,
    };
    state.pendingLink = {
      status: "none",
      hasPendingRef: false,
      refPreview: null,
      message: "",
    };
    emit();
  }

  async function checkConnection() {
    const req = beginRequest("connect", { authenticated: false });
    state.connection.status = "checking";
    state.connection.error = null;
    emit();

    try {
      const [healthRes, specRes] = await Promise.all([
        invokeBridge("/workbench/health", { baseUrl: state.baseUrl }, { includeToken: false, signal: req.signal }),
        invokeBridge("/workbench/openapi", { baseUrl: state.baseUrl }, { includeToken: false, signal: req.signal }),
      ]);
      if (!req.isCurrent()) return { stale: true };

      if (!isOkHttpStatus(healthRes?.status) || !healthRes?.json?.ok) {
        const err = makeErrorRecord(healthRes?.status, healthRes?.json, "HEALTH_FAILED", "健康检查失败");
        state.connection = {
          status: "error",
          health: null,
          readTools: [],
          blockedWriteTools: [],
          error: err,
        };
        emit();
        return { ok: false, error: err };
      }

      if (!isOkHttpStatus(specRes?.status) || !specRes?.json?.paths) {
        const err = makeErrorRecord(specRes?.status, specRes?.json, "OPENAPI_FAILED", "加载 OpenAPI 契约失败");
        state.connection = {
          status: "error",
          health: healthRes.json,
          readTools: [],
          blockedWriteTools: [],
          error: err,
        };
        emit();
        return { ok: false, error: err };
      }

      const readTools = [];
      const blockedWriteTools = [];
      for (const [pathKey, item] of Object.entries(specRes.json.paths)) {
        if (!pathKey.startsWith("/v1/") || pathKey === "/v1/openapi.json") continue;
        const postOp = item && typeof item === "object" ? item.post : null;
        if (!postOp) continue;
        const name = pathKey.slice("/v1/".length);
        const access = postOp["x-ozt-access"] || "read";
        const info = { name, access, summary: typeof postOp.summary === "string" ? postOp.summary : "" };
        if (access === "read" && !WRITE_TOOL_NAMES.has(name)) {
          readTools.push(info);
        } else {
          blockedWriteTools.push(info);
        }
      }

      state.connection = {
        status: "ready",
        health: {
          status: healthRes.json.status ?? "ok",
          version: healthRes.json.version ?? "unknown",
        },
        readTools,
        blockedWriteTools,
        error: null,
      };
      emit();
      return { ok: true, connection: cloneState(state).connection };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to inspect health/OpenAPI",
        httpStatus: null,
        opId: null,
      };
      state.connection = {
        status: "error",
        health: null,
        readTools: [],
        blockedWriteTools: [],
        error: errRec,
      };
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  async function loadProducts({ page = 1, limit = 50 } = {}) {
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "请先保存个人令牌后再查询产品", httpStatus: 401, opId: null };
      state.products.status = "error";
      state.products.error = err;
      emit();
      return { ok: false, error: err };
    }

    const req = beginRequest("products", { authenticated: true });
    state.products.status = "loading";
    state.products.error = null;
    emit();

    try {
      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "query_products", input: { page, limit } },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      if (!isOkHttpStatus(res?.status) || !env?.ok || !Array.isArray(env?.data?.items)) {
        const err = makeErrorRecord(res?.status, env, "QUERY_PRODUCTS_FAILED", "拉取可见产品失败");
        handleAuthorizationError(err);
        state.products.status = "error";
        state.products.items = [];
        state.products.error = err;
        emit();
        return { ok: false, error: err };
      }

      const items = env.data.items.map((p) => ({
        id: p.id,
        title: typeof p.title === "string" ? p.title : `产品 #${p.id}`,
        status: typeof p.status === "string" ? p.status : "",
        gaps: Array.isArray(p.gaps) ? p.gaps.filter((g) => typeof g === "string") : [],
      }));
      state.products = {
        status: items.length === 0 ? "empty" : "ready",
        items,
        hasMore: Boolean(env.data.hasMore),
        pageStamp: typeof env.data.pageStamp === "string" ? env.data.pageStamp : null,
        error: null,
      };
      emit();
      return { ok: true, items };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to query products",
        httpStatus: null,
        opId: null,
      };
      state.products.status = "error";
      state.products.error = errRec;
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  async function queryStoriesFirstPage({ productId = state.stories.productId, limit = state.stories.limit } = {}) {
    const parsedProductId = Number(productId);
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedProductId) || parsedProductId < 1) {
      const err = { code: "INVALID_INPUT", message: "productId 必须为正整数", httpStatus: null, opId: null };
      state.stories.status = "error";
      state.stories.error = err;
      state.stories.notice = err.message;
      emit();
      return { ok: false, error: err };
    }
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
      const err = { code: "INVALID_INPUT", message: "每页条数 limit 必须为 1 到 200 的整数", httpStatus: null, opId: null };
      state.stories.status = "error";
      state.stories.error = err;
      state.stories.notice = err.message;
      emit();
      return { ok: false, error: err };
    }
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "请先存入个人令牌后再查询需求", httpStatus: 401, opId: null };
      state.stories.productId = parsedProductId;
      state.stories.limit = parsedLimit;
      state.stories.status = "error";
      state.stories.items = [];
      state.stories.error = err;
      state.stories.notice = err.message;
      emit();
      return { ok: false, error: err };
    }

    const req = beginRequest("stories", { authenticated: true });
    state.stories = {
      status: "loading",
      productId: parsedProductId,
      limit: parsedLimit,
      page: 0,
      pagesFetched: 0,
      total: null,
      hasMore: false,
      pageStamp: null,
      completeness: "complete",
      gaps: [],
      opIds: [],
      items: [],
      requeryRequired: false,
      error: null,
      notice: `正在查询产品 #${parsedProductId} 的第 1 页...`,
    };
    emit();

    try {
      const res = await invokeBridge(
        "/workbench/invoke",
        {
          baseUrl: state.baseUrl,
          name: "query_stories",
          input: {
            productId: parsedProductId,
            openedByMe: true,
            openOnly: true,
            page: 1,
            limit: parsedLimit,
          },
        },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      if (!env?.ok && env?.error?.code === "RESULT_CHANGED") {
        applyStoriesResultChanged({
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
          message: env.error?.message,
        });
        emit();
        return { ok: false, staleSnapshot: true, error: state.stories.error };
      }

      if (!isOkHttpStatus(res?.status) || !env?.ok) {
        const err = makeErrorRecord(res?.status, env, "QUERY_STORIES_FAILED", "查询需求失败");
        handleAuthorizationError(err);
        state.stories.status = "error";
        state.stories.completeness = "partial";
        state.stories.gaps = Array.isArray(env?.gaps) ? env.gaps.filter((g) => typeof g === "string") : [err.code];
        state.stories.opIds = typeof env?.opId === "string" ? [env.opId] : [];
        state.stories.items = [];
        state.stories.hasMore = false;
        state.stories.error = err;
        state.stories.notice = `查询失败（${err.code}）：${err.message}`;
        emit();
        return { ok: false, error: err };
      }

      const data = env.data && typeof env.data === "object" ? env.data : null;
      if (
        !data ||
        !Array.isArray(data.items) ||
        (typeof data.pageStamp !== "string" || !/^[a-f0-9]{64}$/.test(data.pageStamp))
      ) {
        const err = {
          code: "INVALID_RESPONSE",
          message: "服务端返回缺少合法的 data.items 或 data.pageStamp",
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
        };
        state.stories.status = "error";
        state.stories.completeness = "partial";
        state.stories.gaps = ["INVALID_RESPONSE"];
        state.stories.error = err;
        state.stories.notice = err.message;
        emit();
        return { ok: false, error: err };
      }

      const gapSet = new Set();
      if (Array.isArray(env.gaps)) {
        for (const g of env.gaps) {
          if (typeof g === "string") gapSet.add(g);
        }
      }
      const envProgressGaps = [...gapSet].filter((g) => g === "TRUNCATED");
      let completeness = env.completeness === "partial" ? "partial" : "complete";
      const rows = data.items.map((raw) => {
        const row = normalizeStoryRow(raw, envProgressGaps);
        for (const g of row.gaps) {
          gapSet.add(g);
        }
        const progress = summarizeLeafProgress(raw, envProgressGaps);
        if (row.gaps.length > 0 || progress.hasExplicitInvalidOrNull || progress.state === "partial") {
          completeness = "partial";
        }
        return row;
      });

      let hasMore = Boolean(data.hasMore);
      if (hasMore && rows.length === 0) {
        completeness = "partial";
        gapSet.add("PAGINATION_STALLED");
        hasMore = false;
      }

      const total = typeof data.total === "number" && Number.isFinite(data.total) ? data.total : rows.length;
      const pageStamp = typeof data.pageStamp === "string" ? data.pageStamp : null;
      const opIds = typeof env.opId === "string" ? [env.opId] : [];
      const gaps = [...gapSet];
      const isTrulyEmpty = rows.length === 0 && total === 0 && !hasMore && !gaps.includes("PAGINATION_STALLED");

      state.stories = {
        status: isTrulyEmpty ? "empty" : "ready",
        productId: parsedProductId,
        limit: parsedLimit,
        page: 1,
        pagesFetched: 1,
        total,
        hasMore,
        pageStamp,
        completeness,
        gaps,
        opIds,
        items: rows,
        requeryRequired: false,
        error: null,
        notice: isTrulyEmpty
          ? `产品 #${parsedProductId} 下暂无本人提出且未关闭的需求（已核实 total=0）。`
          : `已加载产品 #${parsedProductId} 第 1 批（${rows.length}/${total} 条）。`,
      };
      emit();
      return { ok: true, stories: cloneState(state).stories };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to query stories",
        httpStatus: null,
        opId: null,
      };
      state.stories.status = "error";
      state.stories.completeness = "partial";
      state.stories.gaps = ["UPSTREAM_UNREACHABLE"];
      state.stories.hasMore = false;
      state.stories.error = errRec;
      state.stories.notice = `请求异常：${errRec.message}`;
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  async function loadNextStoriesBatch() {
    if (state.stories.status === "loading") {
      return { ok: false, ignored: true, reason: "IN_FLIGHT" };
    }
    if (state.stories.requeryRequired) {
      return { ok: false, ignored: true, reason: "REQUERY_REQUIRED" };
    }
    if (!state.stories.hasMore || state.stories.pagesFetched < 1) {
      return { ok: false, ignored: true, reason: "NO_MORE" };
    }
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "请先存入个人令牌后再加载下一批", httpStatus: 401, opId: null };
      state.stories.status = "error";
      state.stories.error = err;
      state.stories.notice = err.message;
      emit();
      return { ok: false, error: err };
    }

    const lockedProductId = state.stories.productId;
    const lockedLimit = state.stories.limit;
    const nextPage = state.stories.page + 1;
    const expectedPageStamp = state.stories.pageStamp;

    const req = beginRequest("stories", { authenticated: true });
    state.stories.status = "loading";
    state.stories.error = null;
    state.stories.notice = `正在加载第 ${nextPage} 批...`;
    emit();

    try {
      const input = {
        productId: lockedProductId,
        openedByMe: true,
        openOnly: true,
        page: nextPage,
        limit: lockedLimit,
      };
      if (expectedPageStamp !== null) {
        input.pageStamp = expectedPageStamp;
      }

      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "query_stories", input },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      if (!env?.ok && env?.error?.code === "RESULT_CHANGED") {
        applyStoriesResultChanged({
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
          message: env.error?.message,
        });
        emit();
        return { ok: false, staleSnapshot: true, error: state.stories.error };
      }

      if (!isOkHttpStatus(res?.status) || !env?.ok) {
        const err = makeErrorRecord(res?.status, env, "QUERY_STORIES_FAILED", "分批加载失败");
        handleAuthorizationError(err);
        if (err.code === "FORBIDDEN") {
          state.stories.items = [];
          state.stories.page = 0;
          state.stories.pagesFetched = 0;
          state.stories.total = null;
          state.stories.pageStamp = null;
          state.stories.hasMore = false;
          state.stories.requeryRequired = true;
        }
        state.stories.status = "error";
        state.stories.completeness = "partial";
        if (typeof env?.opId === "string") {
          state.stories.opIds.push(env.opId);
        }
        state.stories.error = err;
        state.stories.notice = `加载第 ${nextPage} 批失败（${err.code}）：${err.message}`;
        emit();
        return { ok: false, error: err };
      }

      const data = env.data && typeof env.data === "object" ? env.data : null;
      if (
        !data ||
        !Array.isArray(data.items) ||
        (typeof data.pageStamp !== "string" || !/^[a-f0-9]{64}$/.test(data.pageStamp))
      ) {
        const err = {
          code: "INVALID_RESPONSE",
          message: "服务端返回缺少合法的 data.items 或 data.pageStamp",
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
        };
        state.stories.status = "error";
        state.stories.completeness = "partial";
        state.stories.gaps = [...new Set([...state.stories.gaps, "INVALID_RESPONSE"])];
        state.stories.error = err;
        state.stories.notice = err.message;
        emit();
        return { ok: false, error: err };
      }

      const returnedPageStamp = typeof data.pageStamp === "string" ? data.pageStamp : null;
      if (
        expectedPageStamp !== null ? returnedPageStamp !== expectedPageStamp : returnedPageStamp !== null
      ) {
        applyStoriesResultChanged({
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
          message: "翻页期间服务端 pageStamp 发生变化，已丢弃旧数据，请重新从第 1 页查询",
          returnedPageStamp,
        });
        emit();
        return { ok: false, staleSnapshot: true, error: state.stories.error };
      }

      const gapSet = new Set(state.stories.gaps);
      const envProgressGaps = [];
      if (Array.isArray(env.gaps)) {
        for (const g of env.gaps) {
          if (typeof g === "string") {
            gapSet.add(g);
            if (g === "TRUNCATED") {
              envProgressGaps.push(g);
            }
          }
        }
      }
      let completeness = state.stories.completeness === "partial" || env.completeness === "partial" ? "partial" : "complete";
      const nextRows = data.items.map((raw) => {
        const row = normalizeStoryRow(raw, envProgressGaps);
        for (const g of row.gaps) {
          gapSet.add(g);
        }
        const progress = summarizeLeafProgress(raw, envProgressGaps);
        if (row.gaps.length > 0 || progress.hasExplicitInvalidOrNull || progress.state === "partial") {
          completeness = "partial";
        }
        return row;
      });

      let hasMore = Boolean(data.hasMore);
      if (hasMore && nextRows.length === 0) {
        completeness = "partial";
        gapSet.add("PAGINATION_STALLED");
        hasMore = false;
      }

      if (typeof env.opId === "string") {
        state.stories.opIds.push(env.opId);
      }
      state.stories.items = [...state.stories.items, ...nextRows];
      state.stories.page = nextPage;
      state.stories.pagesFetched += 1;
      state.stories.total =
        typeof data.total === "number" && Number.isFinite(data.total)
          ? data.total
          : Math.max(state.stories.total ?? 0, state.stories.items.length);
      state.stories.hasMore = hasMore;
      state.stories.completeness = completeness;
      state.stories.gaps = [...gapSet];
      state.stories.status = "ready";
      state.stories.error = null;
      state.stories.notice = `已加载第 ${state.stories.pagesFetched} 批（累计 ${state.stories.items.length}/${state.stories.total} 条）。`;
      emit();
      return { ok: true, stories: cloneState(state).stories };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to load next stories batch",
        httpStatus: null,
        opId: null,
      };
      state.stories.status = "error";
      state.stories.completeness = "partial";
      state.stories.gaps = [...new Set([...state.stories.gaps, "UPSTREAM_UNREACHABLE"])];
      state.stories.error = errRec;
      state.stories.notice = `加载第 ${nextPage} 批异常：${errRec.message}`;
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  async function loadNotificationsPage({ page = 1, limit = state.notifications.limit, append = false } = {}) {
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
      const err = { code: "INVALID_INPUT", message: "通知每页条数 limit 必须为 1 到 200", httpStatus: null, opId: null };
      state.notifications.status = "error";
      state.notifications.error = err;
      emit();
      return { ok: false, error: err };
    }
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "请先存入个人令牌后再拉取个人通知", httpStatus: 401, opId: null };
      state.notifications.status = "error";
      if (!append) state.notifications.items = [];
      state.notifications.error = err;
      emit();
      return { ok: false, error: err };
    }

    const req = beginRequest("notifications", { authenticated: true });
    state.notifications.status = "loading";
    state.notifications.limit = parsedLimit;
    state.notifications.error = null;
    if (!append) {
      state.notifications.page = 0;
      state.notifications.total = null;
      state.notifications.hasMore = false;
      state.notifications.completeness = "complete";
      state.notifications.gaps = [];
      state.notifications.opIds = [];
      state.notifications.items = [];
    }
    emit();

    try {
      const res = await invokeBridge(
        "/workbench/invoke",
        {
          baseUrl: state.baseUrl,
          name: "list_notifications",
          input: { page, limit: parsedLimit },
        },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      if (!isOkHttpStatus(res?.status) || !env?.ok || !Array.isArray(env?.data?.items)) {
        const err = makeErrorRecord(res?.status, env, "NOTIFICATIONS_FAILED", "拉取个人通知失败");
        handleAuthorizationError(err);
        if (err.code === "FORBIDDEN") invalidateNotifications();
        state.notifications.status = "error";
        state.notifications.completeness = "partial";
        state.notifications.error = err;
        emit();
        return { ok: false, error: err };
      }

      if (Array.isArray(env.gaps) && env.gaps.some(g => g === "CHANNEL_DISABLED" || g === "RECIPIENT_UNAVAILABLE")) {
        invalidateNotifications();
        state.notifications.status = "empty";
        state.notifications.completeness = "partial";
        state.notifications.gaps = env.gaps.filter(g => typeof g === "string");
        if (typeof env.opId === "string") state.notifications.opIds.push(env.opId);
        emit();
        return { ok: true, notifications: cloneState(state).notifications };
      }
      const gapSet = new Set(append ? state.notifications.gaps : []);
      if (Array.isArray(env.gaps)) {
        for (const g of env.gaps) {
          if (typeof g === "string") gapSet.add(g);
        }
      }
      const nextRows = env.data.items.map(normalizeNotificationRow);
      const mergedItems = append ? [...state.notifications.items, ...nextRows] : nextRows;
      let hasMore = Boolean(env.data.hasMore);
      let completeness =
        (append && state.notifications.completeness === "partial") || env.completeness === "partial"
          ? "partial"
          : "complete";
      if (hasMore && nextRows.length === 0) {
        hasMore = false;
        completeness = "partial";
        gapSet.add("PAGINATION_STALLED");
      }

      const total =
        typeof env.data.total === "number" && Number.isFinite(env.data.total)
          ? env.data.total
          : mergedItems.length;
      const opIds = append ? [...state.notifications.opIds] : [];
      if (typeof env.opId === "string") opIds.push(env.opId);

      state.notifications = {
        status: mergedItems.length === 0 ? "empty" : "ready",
        page,
        limit: parsedLimit,
        total,
        hasMore,
        completeness,
        gaps: [...gapSet],
        opIds,
        items: mergedItems,
        error: null,
      };
      emit();
      return { ok: true, notifications: cloneState(state).notifications };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to load notifications",
        httpStatus: null,
        opId: null,
      };
      state.notifications.status = "error";
      state.notifications.completeness = "partial";
      state.notifications.error = errRec;
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  function loadNotificationsFirstPage({ limit = state.notifications.limit } = {}) {
    return loadNotificationsPage({ page: 1, limit, append: false });
  }

  function loadNextNotificationsBatch() {
    if (state.notifications.status === "loading") {
      return Promise.resolve({ ok: false, ignored: true, reason: "IN_FLIGHT" });
    }
    if (!state.notifications.hasMore || state.notifications.page < 1) {
      return Promise.resolve({ ok: false, ignored: true, reason: "NO_MORE" });
    }
    return loadNotificationsPage({
      page: state.notifications.page + 1,
      limit: state.notifications.limit,
      append: true,
    });
  }

  async function openLinkByRef(rawRef, { source = "manual" } = {}) {
    const refValue = typeof rawRef === "string" ? rawRef.trim() : "";
    if (!isValidOpaqueRef(refValue)) {
      const err = {
        code: "INVALID_REF",
        message: "引用格式无效：仅接受 24-128 位 [A-Za-z0-9_-] 不透明 ref（绝不加载外链）",
        httpStatus: null,
        opId: null,
      };
      state.openLink = {
        status: "error",
        source,
        opId: null,
        completeness: "partial",
        gaps: ["INVALID_REF"],
        untrusted: true,
        detail: null,
        rawEnvelope: null,
        httpStatus: null,
        error: err,
      };
      emit();
      return { ok: false, error: err };
    }

    if (!memoryToken) {
      const err = {
        code: "UNAUTHORIZED",
        message: "请先以本人个人令牌授权后再调用 open_link 鉴权获取对象详情",
        httpStatus: 401,
        opId: null,
      };
      state.openLink = {
        status: "error",
        source,
        opId: null,
        completeness: "partial",
        gaps: ["UNAUTHORIZED"],
        untrusted: true,
        detail: null,
        rawEnvelope: null,
        httpStatus: 401,
        error: err,
      };
      emit();
      return { ok: false, error: err };
    }

    const req = beginRequest("openLink", { authenticated: true });
    state.openLink = {
      status: "loading",
      source,
      opId: null,
      completeness: null,
      gaps: [],
      untrusted: true,
      detail: null,
      rawEnvelope: null,
      httpStatus: null,
      error: null,
    };
    emit();

    try {
      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "open_link", input: { ref: refValue } },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      const opId = env && typeof env.opId === "string" ? env.opId : null;
      const envGaps = Array.isArray(env?.gaps) ? env.gaps.filter((g) => typeof g === "string") : [];

      if (!isOkHttpStatus(res?.status) || !env?.ok) {
        const err = makeErrorRecord(res?.status, env, "OPEN_LINK_FAILED", "打开引用失败");
        handleAuthorizationError(err);
        state.openLink = {
          status: "error",
          source,
          opId,
          completeness: env?.completeness === "complete" ? "complete" : "partial",
          gaps: envGaps.length > 0 ? envGaps : [err.code],
          untrusted: true,
          detail: null,
          rawEnvelope: env ?? null,
          httpStatus: res?.status ?? null,
          error: err,
        };
        emit();
        return { ok: false, error: err };
      }

      const detail = extractOpenLinkDetail(env.data);
      if (!detail) {
        const err = {
          code: "INVALID_RESPONSE",
          message: "服务端 open_link 返回缺少对象详情",
          httpStatus: res?.status ?? null,
          opId,
        };
        state.openLink = {
          status: "error",
          source,
          opId,
          completeness: "partial",
          gaps: [...envGaps, "INVALID_RESPONSE"],
          untrusted: true,
          detail: null,
          rawEnvelope: env,
          httpStatus: res?.status ?? null,
          error: err,
        };
        emit();
        return { ok: false, error: err };
      }

      const detailGaps = Array.isArray(detail.gaps) ? detail.gaps.filter((g) => typeof g === "string") : [];
      const mergedGaps = [...new Set([...envGaps, ...detailGaps])];
      const completeness =
        env.completeness === "partial" || mergedGaps.length > 0 ? "partial" : "complete";

      state.openLink = {
        status: "ready",
        source,
        opId,
        completeness,
        gaps: mergedGaps,
        untrusted: true,
        detail,
        rawEnvelope: env,
        httpStatus: res?.status ?? 200,
        error: null,
      };
      emit();
      return { ok: true, detail, envelope: env };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to open link",
        httpStatus: null,
        opId: null,
      };
      state.openLink = {
        status: "error",
        source,
        opId: null,
        completeness: "partial",
        gaps: ["UPSTREAM_UNREACHABLE"],
        untrusted: true,
        detail: null,
        rawEnvelope: null,
        httpStatus: null,
        error: errRec,
      };
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  async function openPendingRef() {
    if (!pendingRef) {
      return { ok: false, error: { code: "NO_PENDING_REF", message: "当前没有待打开的 #ref 引用" } };
    }
    const targetRef = pendingRef;
    if (!memoryToken) {
      state.pendingLink = {
        status: "awaiting_auth",
        hasPendingRef: true,
        refPreview: maskRefPreview(targetRef),
        message: "已捕获 #ref 引用到内存并清除 URL hash；请先输入本人个人令牌完成授权后再鉴权打开。",
      };
      emit();
      return { ok: false, awaitingAuth: true };
    }

    const epochAtStart = credentialEpoch;
    state.pendingLink = {
      status: "opening",
      hasPendingRef: true,
      refPreview: maskRefPreview(targetRef),
      message: "正在以本人当前凭据调用 open_link 重新鉴权...",
    };
    emit();

    const result = await openLinkByRef(targetRef, { source: "hash" });
    if (result?.stale || epochAtStart !== credentialEpoch) {
      return result;
    }

    if (!result.ok && (result.error?.code === "UNAUTHORIZED" || result.error?.code === "AUTH_CHANGED")) {
      if (pendingRef === targetRef) {
        state.pendingLink = {
          status: "awaiting_auth",
          hasPendingRef: true,
          refPreview: maskRefPreview(targetRef),
          message: "当前凭据未通过鉴权或已变更（UNAUTHORIZED/AUTH_CHANGED），请更新本人有效个人令牌后重试打开。",
        };
        emit();
      }
      return result;
    }

    if (pendingRef === targetRef) {
      pendingRef = null;
      state.pendingLink = {
        status: "none",
        hasPendingRef: false,
        refPreview: null,
        message: "",
      };
      emit();
    }
    return result;
  }

  function dismissPendingRef() {
    pendingRef = null;
    state.pendingLink = {
      status: "none",
      hasPendingRef: false,
      refPreview: null,
      message: "",
    };
    emit();
  }

  async function captureHashRef() {
    if (!locationApi || typeof locationApi.getHash !== "function") {
      return { present: false };
    }
    const parsed = extractRefFromHash(locationApi.getHash());
    if (!parsed.present) {
      return { present: false };
    }

    if (typeof locationApi.clearHash === "function") {
      locationApi.clearHash();
    }

    if (!parsed.valid) {
      pendingRef = null;
      state.pendingLink = {
        status: "invalid",
        hasPendingRef: false,
        refPreview: null,
        message: "URL hash 中的 ref 参数不符合安全不透明格式，已清除 hash 且拒绝加载。",
      };
      emit();
      return { present: true, valid: false };
    }

    pendingRef = parsed.ref;
    if (!memoryToken) {
      state.pendingLink = {
        status: "awaiting_auth",
        hasPendingRef: true,
        refPreview: maskRefPreview(parsed.ref),
        message: "已将 #ref 保存到浏览器内存并清除 URL hash；请先输入本人个人令牌完成授权，再鉴权获取对象详情。",
      };
      emit();
      return { present: true, valid: true, opened: false, awaitingAuth: true };
    }

    const res = await openPendingRef();
    return { present: true, valid: true, opened: true, result: res };
  }

  async function init() {
    await captureHashRef();
    emit();
    return cloneState(state);
  }

  async function loginWithPassword({ account, password }, { autoVerify = true, autoOpenPendingRef = true } = {}) {
    const trimmedAccount = typeof account === "string" ? account.trim() : "";
    const rawPassword = typeof password === "string" ? password : "";
    if (!trimmedAccount || trimmedAccount.length > 60 || CONTROL_CHAR_REGEX.test(trimmedAccount) || !rawPassword || rawPassword.length > 1024) {
      const err = { code: "INVALID_INPUT", message: "请填写有效的禅道账号和密码", httpStatus: 400, opId: null };
      state.auth = { ...state.auth, status: "error", error: err };
      emit();
      return { ok: false, error: err };
    }

    credentialEpoch += 1;
    const loginEpoch = credentialEpoch;
    abortAuthenticatedChannels();
    memoryToken = "";
    resetAuthenticatedSlices();
    state.auth = {
      hasToken: false,
      epoch: loginEpoch,
      status: "verifying",
      account: null,
      expiresAt: null,
      mode: null,
      error: null,
    };
    emit();

    try {
      const res = await invokeBridge(
        "/workbench/session/login",
        { baseUrl: state.baseUrl, account: trimmedAccount, password: rawPassword },
        { includeToken: false },
      );
      if (credentialEpoch !== loginEpoch) return { stale: true };
      const env = res?.json;
      if (!isOkHttpStatus(res?.status) || !env?.ok || !env.data || typeof env.data.token !== "string" || env.data.account !== trimmedAccount) {
        const err = makeErrorRecord(res?.status, env, "UNAUTHORIZED", "账号登录或权限核对失败");
        state.auth = {
          hasToken: false,
          epoch: loginEpoch,
          status: "error",
          account: null,
          expiresAt: null,
          mode: null,
          error: err,
        };
        emit();
        return { ok: false, error: err };
      }
      return await saveToken(env.data.token, { autoVerify, autoOpenPendingRef });
    } catch (err) {
      if (credentialEpoch !== loginEpoch) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to login",
        httpStatus: null,
        opId: null,
      };
      state.auth = {
        hasToken: false,
        epoch: loginEpoch,
        status: "error",
        account: null,
        expiresAt: null,
        mode: null,
        error: errRec,
      };
      emit();
      return { ok: false, error: errRec };
    }
  }

  async function logoutSession({ bound = false } = {}) {
    const tokenToRevoke = memoryToken;
    const targetUrl = state.baseUrl;
    clearToken();
    if (!bound && !tokenToRevoke) {
      return { ok: true, localOnly: true };
    }
    try {
      const res = await invokeBridge(
        "/workbench/session/logout",
        { baseUrl: targetUrl },
        { includeToken: !bound, tokenSnapshot: tokenToRevoke },
      );
      const env = res?.json;
      if (isOkHttpStatus(res?.status) && env?.ok) {
        return { ok: true, signedOut: true };
      }
      const err = makeErrorRecord(res?.status, env, "LOGOUT_FAILED", "服务端退出未确认");
      if (err.code === "UNAUTHORIZED" || err.code === "AUTH_CHANGED") {
        return { ok: true, alreadyRevoked: true, error: err };
      }
      return { ok: false, localCleared: true, error: err };
    } catch (err) {
      return {
        ok: false,
        localCleared: true,
        error: {
          code: "UPSTREAM_UNREACHABLE",
          message: err instanceof Error ? err.message : "服务端退出未确认",
          httpStatus: null,
          opId: null,
        },
      };
    }
  }

  async function loadCapabilities() {
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "尚未授权", httpStatus: 401, opId: null };
      state.capabilities = { status: "error", data: null, error: err };
      emit();
      return { ok: false, error: err };
    }
    const req = beginRequest("capabilities", { authenticated: true });
    state.capabilities.status = "loading";
    state.capabilities.error = null;
    emit();
    try {
      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "capabilities", input: {} },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };
      const env = res?.json;
      if (!isOkHttpStatus(res?.status) || !env?.ok || !env.data || typeof env.data !== "object") {
        const err = makeErrorRecord(res?.status, env, "CAPABILITIES_FAILED", "读取服务能力失败");
        handleAuthorizationError(err);
        state.capabilities = { status: "error", data: null, error: err };
        emit();
        return { ok: false, error: err };
      }
      state.capabilities = { status: "ready", data: env.data, error: null };
      emit();
      return { ok: true, data: env.data };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to load capabilities",
        httpStatus: null,
        opId: null,
      };
      state.capabilities = { status: "error", data: null, error: errRec };
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  function applyMyWorkResultChanged({ httpStatus = null, opId = null, message = "" }) {
    state.myWork.status = "stale";
    state.myWork.page = 0;
    state.myWork.pagesFetched = 0;
    state.myWork.total = null;
    state.myWork.hasMore = false;
    state.myWork.pageStamp = null;
    state.myWork.completeness = "partial";
    state.myWork.gaps = ["RESULT_CHANGED"];
    state.myWork.items = [];
    state.myWork.requeryRequired = true;
    state.myWork.error = {
      code: "RESULT_CHANGED",
      message: message || "我的工作在翻页期间发生变化，已丢弃旧数据，请重新查询第 1 页",
      httpStatus,
      opId,
    };
    state.myWork.notice = "翻页快照已变化（RESULT_CHANGED）：已丢弃旧数据，请重新查询第 1 页。";
  }

  async function loadMyWorkPage({ page = 1, kind = state.myWork.kind, productId = state.myWork.productId, limit = state.myWork.limit, append = false } = {}) {
    const parsedLimit = Number(limit);
    const normalizedKind = kind === "story" || kind === "task" || kind === "bug" ? kind : "";
    const parsedProductId = productId === null || productId === "" || productId === undefined ? null : Number(productId);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
      const err = { code: "INVALID_INPUT", message: "每页条数 limit 必须为 1 到 200", httpStatus: null, opId: null };
      state.myWork.status = "error";
      state.myWork.error = err;
      state.myWork.notice = err.message;
      emit();
      return { ok: false, error: err };
    }
    if (parsedProductId !== null && (!Number.isInteger(parsedProductId) || parsedProductId < 1)) {
      const err = { code: "INVALID_INPUT", message: "productId 必须为正整数", httpStatus: null, opId: null };
      state.myWork.status = "error";
      state.myWork.error = err;
      state.myWork.notice = err.message;
      emit();
      return { ok: false, error: err };
    }
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "请先授权后再查询我的工作", httpStatus: 401, opId: null };
      state.myWork.status = "error";
      if (!append) state.myWork.items = [];
      state.myWork.error = err;
      state.myWork.notice = err.message;
      emit();
      return { ok: false, error: err };
    }

    const expectedPageStamp = append ? state.myWork.pageStamp : null;
    const req = beginRequest("myWork", { authenticated: true });
    state.myWork.status = "loading";
    state.myWork.kind = normalizedKind;
    state.myWork.productId = parsedProductId;
    state.myWork.limit = parsedLimit;
    state.myWork.error = null;
    if (!append) {
      state.myWork.page = 0;
      state.myWork.pagesFetched = 0;
      state.myWork.total = null;
      state.myWork.hasMore = false;
      state.myWork.pageStamp = null;
      state.myWork.completeness = "complete";
      state.myWork.gaps = [];
      state.myWork.opIds = [];
      state.myWork.items = [];
      state.myWork.requeryRequired = false;
    }
    state.myWork.notice = `正在查询我的工作第 ${page} 批...`;
    emit();

    try {
      const input = { openOnly: true, page, limit: parsedLimit };
      if (normalizedKind) input.kind = normalizedKind;
      if (parsedProductId !== null) input.productId = parsedProductId;
      if (append && expectedPageStamp) input.pageStamp = expectedPageStamp;

      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "my_work", input },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      if (!env?.ok && env?.error?.code === "RESULT_CHANGED") {
        applyMyWorkResultChanged({
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
          message: env.error?.message,
        });
        emit();
        return { ok: false, staleSnapshot: true, error: state.myWork.error };
      }

      if (!isOkHttpStatus(res?.status) || !env?.ok) {
        const err = makeErrorRecord(res?.status, env, "MY_WORK_FAILED", "查询我的工作失败");
        handleAuthorizationError(err);
        if (err.code === "FORBIDDEN") {
          state.myWork.items = [];
          state.myWork.page = 0;
          state.myWork.pagesFetched = 0;
          state.myWork.pageStamp = null;
          state.myWork.hasMore = false;
          state.myWork.requeryRequired = true;
        }
        state.myWork.status = "error";
        state.myWork.completeness = "partial";
        state.myWork.error = err;
        state.myWork.notice = `查询失败（${err.code}）：${err.message}`;
        emit();
        return { ok: false, error: err };
      }

      const data = env.data && typeof env.data === "object" ? env.data : null;
      if (!data || !Array.isArray(data.items) || typeof data.pageStamp !== "string" || !/^[a-f0-9]{64}$/.test(data.pageStamp)) {
        const err = {
          code: "INVALID_RESPONSE",
          message: "服务端返回缺少合法的 data.items 或 data.pageStamp",
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
        };
        state.myWork.status = "error";
        state.myWork.completeness = "partial";
        state.myWork.gaps = [...new Set([...state.myWork.gaps, "INVALID_RESPONSE"])];
        state.myWork.error = err;
        state.myWork.notice = err.message;
        emit();
        return { ok: false, error: err };
      }

      if (append && expectedPageStamp !== null && data.pageStamp !== expectedPageStamp) {
        applyMyWorkResultChanged({
          httpStatus: res?.status ?? null,
          opId: typeof env.opId === "string" ? env.opId : null,
          message: "翻页期间服务端 pageStamp 发生变化，已丢弃旧数据，请重新从第 1 页查询",
        });
        emit();
        return { ok: false, staleSnapshot: true, error: state.myWork.error };
      }

      const gapSet = new Set(append ? state.myWork.gaps : []);
      if (Array.isArray(env.gaps)) {
        for (const g of env.gaps) if (typeof g === "string") gapSet.add(g);
      }
      const nextRows = data.items.map((raw) => {
        const gaps = Array.isArray(raw?.gaps) ? raw.gaps.filter((g) => typeof g === "string") : [];
        for (const g of gaps) gapSet.add(g);
        return {
          kind: typeof raw?.kind === "string" ? raw.kind : "task",
          id: raw?.id ?? null,
          productId: raw?.productId ?? null,
          title: typeof raw?.title === "string" ? raw.title : null,
          status: typeof raw?.status === "string" ? raw.status : null,
          stage: typeof raw?.stage === "string" && raw.stage.length > 0 ? raw.stage : null,
          deadline: typeof raw?.deadline === "string" && raw.deadline.length > 0 ? raw.deadline : null,
          gaps,
        };
      });

      const merged = append ? [...state.myWork.items, ...nextRows] : nextRows;
      let hasMore = Boolean(data.hasMore);
      let completeness =
        (append && state.myWork.completeness === "partial") || env.completeness === "partial" || gapSet.size > 0
          ? "partial"
          : "complete";
      if (hasMore && nextRows.length === 0) {
        hasMore = false;
        completeness = "partial";
        gapSet.add("PAGINATION_STALLED");
      }
      const total = typeof data.total === "number" && Number.isFinite(data.total) ? data.total : merged.length;
      const opIds = append ? [...state.myWork.opIds] : [];
      if (typeof env.opId === "string") opIds.push(env.opId);
      const isEmpty = merged.length === 0 && total === 0 && !hasMore && !gapSet.has("PAGINATION_STALLED");

      state.myWork = {
        status: isEmpty ? "empty" : "ready",
        kind: normalizedKind,
        productId: parsedProductId,
        limit: parsedLimit,
        page,
        pagesFetched: append ? state.myWork.pagesFetched + 1 : 1,
        total,
        hasMore,
        pageStamp: data.pageStamp,
        completeness,
        gaps: [...gapSet],
        opIds,
        items: merged,
        requeryRequired: false,
        error: null,
        notice: isEmpty
          ? "已核实：当前筛选下暂无指派给本人的未关闭工作（total=0）。"
          : `已加载 ${merged.length} / ${total} 项（共 ${append ? state.myWork.pagesFetched + 1 : 1} 批）。`,
      };
      emit();
      return { ok: true, myWork: cloneState(state).myWork };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to query my_work",
        httpStatus: null,
        opId: null,
      };
      state.myWork.status = "error";
      state.myWork.completeness = "partial";
      state.myWork.error = errRec;
      state.myWork.notice = `请求异常：${errRec.message}`;
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  function loadMyWorkFirstPage(opts = {}) {
    return loadMyWorkPage({ ...opts, page: 1, append: false });
  }

  function loadNextMyWorkBatch() {
    if (state.myWork.status === "loading") return Promise.resolve({ ok: false, ignored: true, reason: "IN_FLIGHT" });
    if (state.myWork.requeryRequired) return Promise.resolve({ ok: false, ignored: true, reason: "REQUERY_REQUIRED" });
    if (!state.myWork.hasMore || state.myWork.pagesFetched < 1) return Promise.resolve({ ok: false, ignored: true, reason: "NO_MORE" });
    return loadMyWorkPage({
      page: state.myWork.page + 1,
      kind: state.myWork.kind,
      productId: state.myWork.productId,
      limit: state.myWork.limit,
      append: true,
    });
  }

  async function loadItemDetail({ kind, id, productId = null } = {}) {
    const parsedId = Number(id);
    if (!["product", "member", "execution", "story", "task", "plan", "bug", "release", "build"].includes(kind) || !Number.isInteger(parsedId) || parsedId < 1) {
      const err = { code: "INVALID_INPUT", message: "无效的对象类型或编号", httpStatus: 400, opId: null };
      state.detail = { status: "error", opId: null, completeness: "partial", gaps: ["INVALID_INPUT"], item: null, error: err };
      emit();
      return { ok: false, error: err };
    }
    if (!memoryToken) {
      const err = { code: "UNAUTHORIZED", message: "请先授权后再查看详情", httpStatus: 401, opId: null };
      state.detail = { status: "error", opId: null, completeness: "partial", gaps: ["UNAUTHORIZED"], item: null, error: err };
      emit();
      return { ok: false, error: err };
    }

    const req = beginRequest("detail", { authenticated: true });
    state.detail = { status: "loading", opId: null, completeness: null, gaps: [], item: null, error: null };
    emit();

    try {
      const input = { kind, id: parsedId };
      if (Number.isInteger(Number(productId)) && Number(productId) > 0) input.productId = Number(productId);
      const res = await invokeBridge(
        "/workbench/invoke",
        { baseUrl: state.baseUrl, name: "get_detail", input },
        { includeToken: true, tokenSnapshot: req.tokenSnapshot, signal: req.signal },
      );
      if (!req.isCurrent()) return { stale: true };

      const env = res?.json;
      const opId = typeof env?.opId === "string" ? env.opId : null;
      if (!isOkHttpStatus(res?.status) || !env?.ok || !env.data || typeof env.data !== "object") {
        const err = makeErrorRecord(res?.status, env, "DETAIL_FAILED", "读取详情失败");
        handleAuthorizationError(err);
        state.detail = { status: "error", opId, completeness: "partial", gaps: [err.code], item: null, error: err };
        emit();
        return { ok: false, error: err };
      }
      const gaps = [...new Set([
        ...(Array.isArray(env.gaps) ? env.gaps.filter((g) => typeof g === "string") : []),
        ...(Array.isArray(env.data.gaps) ? env.data.gaps.filter((g) => typeof g === "string") : []),
      ])];
      state.detail = {
        status: "ready",
        opId,
        completeness: env.completeness === "partial" || gaps.length > 0 ? "partial" : "complete",
        gaps,
        item: { ...env.data },
        error: null,
      };
      emit();
      return { ok: true, item: state.detail.item };
    } catch (err) {
      if (!req.isCurrent()) return { stale: true };
      const errRec = {
        code: "UPSTREAM_UNREACHABLE",
        message: err instanceof Error ? err.message : "Failed to load detail",
        httpStatus: null,
        opId: null,
      };
      state.detail = { status: "error", opId: null, completeness: "partial", gaps: ["UPSTREAM_UNREACHABLE"], item: null, error: errRec };
      emit();
      return { ok: false, error: errRec };
    } finally {
      req.finish();
    }
  }

  function clearItemDetail() {
    abortChannel("detail");
    state.detail = { status: "idle", opId: null, completeness: null, gaps: [], item: null, error: null };
    emit();
  }

  return {
    init,
    getState: () => cloneState(state),
    setBaseUrl,
    saveToken,
    clearToken,
    loginWithPassword,
    logoutSession,
    verifyWhoami,
    loadCapabilities,
    checkConnection,
    loadProducts,
    loadMyWorkFirstPage,
    loadNextMyWorkBatch,
    queryStoriesFirstPage,
    loadNextStoriesBatch,
    loadItemDetail,
    clearItemDetail,
    loadNotificationsFirstPage,
    loadNextNotificationsBatch,
    openLinkByRef,
    openPendingRef,
    dismissPendingRef,
    captureHashRef,
  };
}
