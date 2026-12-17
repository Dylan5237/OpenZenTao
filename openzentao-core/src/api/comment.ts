import type { NativeResult, Principal } from "../core/model.js";
import { call, labUrl, productionUrl, readId, rejectedCode } from "./write.js";

const MAX_ID = 2147483647;
const REASON = /^[^\u0000-\u001f<>]*$/u;

function fail(code: string): NativeResult {
  return { status: "failed", code };
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ID;
}

function isExplicitFail(body: Record<string, unknown>): boolean {
  if (body.result === "fail" || body.status === "fail") return true;
  return "error" in body && body.error !== undefined && body.error !== null && body.error !== "";
}

async function dispatchComment(
  base: string,
  p: Principal,
  taskId: number,
  reason: string,
  actionId: number,
  assertCurrent: () => void,
  options?: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<NativeResult> {
  if (!p || typeof p !== "object" || p.purpose !== "personal" || typeof p.account !== "string"
    || p.account.length === 0 || typeof p.nativeToken !== "string" || p.nativeToken.length === 0
    || /[\u0000-\u001f\u007f]/.test(p.nativeToken)) {
    return fail("AUTH_CHANGED");
  }
  if (!validId(taskId) || !validId(actionId)) return fail("INVALID_INPUT");
  if (typeof reason !== "string") return fail("INVALID_INPUT");
  const text = reason.trim();
  if (text.length < 1 || text.length > 300 || !REASON.test(text)) return fail("INVALID_INPUT");
  if (typeof assertCurrent !== "function") return fail("INVALID_INPUT");

  const payload = { comment: "改期原因（动作 #" + actionId + "）：" + text };
  // Last synchronous position before dispatch: a throw means no request is sent.
  assertCurrent();
  const reply = await call(base, p, "POST",
    `/api.php/v2/action/comment?objectType=task&objectID=${taskId}`, payload, options);
  if (reply.kind === "unknown") return { status: "unknown" };
  if (reply.kind === "rejected") return fail(rejectedCode(reply.status));
  const body = reply.body;
  const commentId = readId(body.data);
  if (body.status === "success") {
    if (isExplicitFail(body) || commentId === undefined) return { status: "unknown" };
    return { status: "accepted", id: commentId };
  }
  if (isExplicitFail(body)) {
    return commentId === undefined ? fail("NATIVE_REJECTED") : { status: "unknown" };
  }
  return { status: "unknown" };
}

export async function commentTask(
  rawBase: string,
  p: Principal,
  taskId: number,
  reason: string,
  actionId: number,
  assertCurrent: () => void,
): Promise<NativeResult> {
  return dispatchComment(labUrl(rawBase), p, taskId, reason, actionId, assertCurrent);
}

export async function productionCommentTask(
  rawBase: string,
  p: Principal,
  taskId: number,
  reason: string,
  actionId: number,
  assertCurrent: () => void,
  options?: { fetch?: typeof fetch },
): Promise<NativeResult> {
  return dispatchComment(productionUrl(rawBase), p, taskId, reason, actionId, assertCurrent, {
    timeoutMs: 10000,
    fetch: options?.fetch,
  });
}
