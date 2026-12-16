import path from "node:path";
import { pathToFileURL } from "node:url";

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

function isLoopbackIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  return nums[0] === 127;
}

export function validateBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw new Error("OZT_URL must be a string");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_REGEX.test(trimmed)) {
    throw new Error("OZT_URL is empty or contains control characters");
  }
  const parsed = new URL(trimmed);
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("OZT_URL must not embed credentials");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("OZT_URL must not contain query string or hash");
  }
  if (parsed.protocol === "https:") {
    if (!parsed.hostname) throw new Error("HTTPS URL missing hostname");
  } else if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    const ok = host === "localhost" || host === "[::1]" || host === "::1" || isLoopbackIpv4(host);
    if (!ok) {
      throw new Error("Plain HTTP is only allowed for loopback addresses (127.0.0.0/8, localhost, [::1])");
    }
  } else {
    throw new Error("Unsupported protocol in OZT_URL");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function normalizeStoryRow(row) {
  const rec = row && typeof row === "object" ? row : {};
  const gaps = Array.isArray(rec.gaps) ? rec.gaps.filter((g) => typeof g === "string") : [];
  return {
    id: rec.id ?? null,
    title: typeof rec.title === "string" ? rec.title : null,
    productId: rec.productId ?? null,
    openedBy: typeof rec.openedBy === "string" ? rec.openedBy : null,
    status: typeof rec.status === "string" ? rec.status : null,
    stage: typeof rec.stage === "string" && rec.stage.length > 0 ? rec.stage : null,
    assignedTo: typeof rec.assignedTo === "string" && rec.assignedTo.length > 0 ? rec.assignedTo : null,
    gaps,
  };
}

/**
 * 通过公开 POST /v1/query_stories 按产品遍历全部分页，
 * 列出本人提出且未关闭的需求、原生环节、责任人与证据缺口。
 * 翻页时原样回传首个 pageStamp；如遇 RESULT_CHANGED 或 pageStamp 变化，
 * 丢弃本轮旧数据并从第 1 页重新查询（不拼接、不冒充无数据）。
 */
export async function fetchAllMyOpenStories({
  url,
  token,
  productId,
  limit = 200,
  maxPages = 100,
  maxRestarts = 2,
  timeoutMs = 15_000,
  fetchImpl = globalThis.fetch,
}) {
  const baseUrl = validateBaseUrl(url);
  if (typeof token !== "string" || token.trim().length === 0 || CONTROL_CHAR_REGEX.test(token) || /\s/.test(token)) {
    throw new Error("OZT_TOKEN must be a valid non-whitespace opaque token");
  }
  if (!Number.isInteger(productId) || productId < 1) {
    throw new Error("productId must be a positive integer");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("limit must be an integer between 1 and 200");
  }
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error("maxPages must be a positive integer");
  }
  if (!Number.isInteger(maxRestarts) || maxRestarts < 0) {
    throw new Error("maxRestarts must be a non-negative integer");
  }

  let restarts = 0;
  const restartReasons = [];
  const discardedOpIds = [];

  let items = [];
  let opIds = [];
  let gapSet = new Set();
  let completeness = "complete";
  let total = 0;
  let pagesFetched = 0;
  let page = 1;
  let firstPageStamp = null;

  function resetAttempt() {
    items = [];
    opIds = [];
    gapSet = new Set();
    completeness = "complete";
    total = 0;
    pagesFetched = 0;
    page = 1;
    firstPageStamp = null;
  }

  function handleResultChanged({ reason, failedPage, returnedPageStamp, failedOpId, serverMessage }) {
    for (const id of opIds) {
      discardedOpIds.push(id);
    }
    if (typeof failedOpId === "string" && !opIds.includes(failedOpId)) {
      discardedOpIds.push(failedOpId);
    }
    restartReasons.push({
      reason,
      failedPage,
      expectedPageStamp: firstPageStamp,
      returnedPageStamp: returnedPageStamp ?? null,
    });
    resetAttempt();
    if (restarts < maxRestarts) {
      restarts += 1;
      return { retry: true };
    }
    return {
      retry: false,
      failure: {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: ["RESULT_CHANGED"],
        opIds: discardedOpIds,
        pagesFetched: 0,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        requeryRequired: true,
        error: {
          code: "RESULT_CHANGED",
          message: serverMessage || "结果集在翻页期间持续变化，已丢弃旧数据，请重新从第 1 页查询",
        },
      },
    };
  }

  while (true) {
    if (pagesFetched >= maxPages) {
      completeness = "partial";
      gapSet.add("PAGINATION_CAP_REACHED");
      break;
    }

    const requestBody = {
      productId,
      openedByMe: true,
      openOnly: true,
      page,
      limit,
    };
    if (page > 1 && firstPageStamp !== null) {
      requestBody.pageStamp = firstPageStamp;
    }

    let res;
    try {
      res = await fetchImpl(`${baseUrl}/v1/query_stories`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
          Accept: "application/json",
        },
        body: JSON.stringify(requestBody),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: [...gapSet, "UPSTREAM_UNREACHABLE"],
        opIds,
        pagesFetched,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        error: {
          code: "UPSTREAM_UNREACHABLE",
          message: err instanceof Error ? err.message : "Failed to query stories",
        },
      };
    }

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      return {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: [...gapSet, "REDIRECT_FORBIDDEN"],
        opIds,
        pagesFetched,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        error: {
          code: "REDIRECT_FORBIDDEN",
          message: "HTTP redirects are not allowed",
        },
      };
    }

    let envelope;
    try {
      envelope = await res.json();
    } catch {
      return {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: [...gapSet, "INVALID_RESPONSE"],
        opIds,
        pagesFetched,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        error: {
          code: "INVALID_RESPONSE",
          message: "Server did not return valid JSON Envelope",
        },
      };
    }

    const currentOpId = typeof envelope?.opId === "string" ? envelope.opId : null;
    if (currentOpId) {
      opIds.push(currentOpId);
    }
    if (Array.isArray(envelope?.gaps)) {
      for (const g of envelope.gaps) {
        if (typeof g === "string") gapSet.add(g);
      }
    }

    if (!envelope?.ok && envelope?.error?.code === "RESULT_CHANGED") {
      const outcome = handleResultChanged({
        reason: "RESULT_CHANGED",
        failedPage: page,
        returnedPageStamp:
          envelope?.data && typeof envelope.data.pageStamp === "string" ? envelope.data.pageStamp : null,
        failedOpId: currentOpId,
        serverMessage: envelope.error?.message,
      });
      if (outcome.retry) {
        continue;
      }
      return outcome.failure;
    }

    if (!res.ok || !envelope?.ok) {
      return {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: [...gapSet],
        opIds,
        pagesFetched,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        error: envelope?.error ?? { code: "QUERY_FAILED", message: `HTTP ${res.status}` },
      };
    }

    const data = envelope.data && typeof envelope.data === "object" ? envelope.data : null;
    if (!data || !Array.isArray(data.items)) {
      return {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: [...gapSet, "INVALID_RESPONSE"],
        opIds,
        pagesFetched,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        error: {
          code: "INVALID_RESPONSE",
          message: "Server response missing data.items array",
        },
      };
    }

    if (
      typeof data.pageStamp !== "string" || !/^[a-f0-9]{64}$/.test(data.pageStamp) ||
      data.page !== page || data.limit !== limit || typeof data.hasMore !== "boolean" ||
      !Number.isSafeInteger(data.total) || data.total < 0 || data.items.length > limit
    ) {
      return {
        ok: false,
        untrusted: true,
        productId,
        completeness: "partial",
        gaps: [...gapSet, "INVALID_RESPONSE"],
        opIds,
        pagesFetched,
        restarts,
        restarted: restarts > 0,
        restartReasons,
        error: {
          code: "INVALID_RESPONSE",
          message: "Invalid pagination or data.pageStamp in server response",
        },
      };
    }

    const returnedPageStamp = typeof data.pageStamp === "string" ? data.pageStamp : null;
    if (page === 1) {
      firstPageStamp = returnedPageStamp;
    } else if (
      firstPageStamp !== null ? returnedPageStamp !== firstPageStamp : returnedPageStamp !== null
    ) {
      const outcome = handleResultChanged({
        reason: "PAGE_STAMP_CHANGED",
        failedPage: page,
        returnedPageStamp,
        failedOpId: currentOpId,
        serverMessage: "翻页期间服务端 pageStamp 发生变化，已丢弃旧数据，请重新从第 1 页查询",
      });
      if (outcome.retry) {
        continue;
      }
      return outcome.failure;
    }

    pagesFetched += 1;
    if (envelope.completeness === "partial") {
      completeness = "partial";
    }

    const pageItems = data.items;
    total = data.total;

    for (const rawRow of pageItems) {
      const normalized = normalizeStoryRow(rawRow);
      for (const g of normalized.gaps) {
        gapSet.add(g);
      }
      if (normalized.gaps.length > 0) {
        completeness = "partial";
      }
      items.push(normalized);
    }

    const hasMore = Boolean(data.hasMore);
    if (!hasMore) {
      if (items.length !== total || new Set(items.map(row=>row.id)).size !== total) {
        return {ok:false,untrusted:true,productId,opIds,pagesFetched,completeness:"partial",
          gaps:["INVALID_RESPONSE"],error:{code:"INVALID_RESPONSE",message:"分页总数与唯一需求数不一致"}};
      }
      break;
    }
    if (pageItems.length === 0) {
      completeness = "partial";
      gapSet.add("PAGINATION_STALLED");
      break;
    }
    page += 1;
  }

  return {
    ok: true,
    untrusted: true,
    productId,
    completeness,
    gaps: [...gapSet],
    total,
    pagesFetched,
    pageStamp: firstPageStamp,
    restarts,
    restarted: restarts > 0,
    restartReasons,
    opIds,
    items,
  };
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isEntry) {
  const rawProductId = process.argv[2];
  const rawLimit = process.argv[3];
  const productId = Number(rawProductId);
  const limit = rawLimit !== undefined ? Number(rawLimit) : 200;

  if (!Number.isInteger(productId) || productId < 1 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        untrusted: true,
        error: {
          code: "INVALID_ARGS",
          message: "Usage: node query-my-open-stories.mjs <productId> [limit(1..200)]",
        },
      })}\n`,
    );
    process.exitCode = 1;
  } else {
    fetchAllMyOpenStories({
      url: process.env.OZT_URL ?? "",
      token: process.env.OZT_TOKEN ?? "",
      productId,
      limit,
    })
      .then((res) => {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        process.exitCode = res.ok ? 0 : 1;
      })
      .catch((err) => {
        process.stdout.write(
          `${JSON.stringify({
            ok: false,
            untrusted: true,
            error: {
              code: "QUERY_SCRIPT_ERROR",
              message: err instanceof Error ? err.message : "Failed to run query script",
            },
          })}\n`,
        );
        process.exitCode = 1;
      });
  }
}
