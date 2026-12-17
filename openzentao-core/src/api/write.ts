import { z } from "zod";
import { changeSchema, type Change } from "../core/catalog.js";
import { BztError } from "../core/errors.js";
import type { NativeResult, Principal, Snapshot } from "../core/model.js";
import { plan } from "../domain/changes.js";
import { isTeamWriteAction } from "./team-write.js";

const MAX_ID = 2147483647;
const MAX_BODY = 1048576;
const TIMEOUT_MS = 5800;

export function labUrl(raw: string): string {
  const u = new URL(raw);
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1" || !u.port || u.username || u.password
    || u.search || u.hash || !["/", "/zentao", "/zentao/"].includes(u.pathname)) {
    throw new Error("候选只连接本机隔离实例");
  }
  return u.href.replace(/\/$/, "");
}

export function productionUrl(raw: string): string {
  const u = new URL(raw);
  if (u.protocol !== "https:" || raw !== u.origin || u.hostname === "localhost" || u.hostname.endsWith(".localhost")
    || u.hostname.startsWith("127.") || u.hostname === "[::1]" || u.hostname === "0.0.0.0")
    throw Error("正式禅道需要独立可信 HTTPS 源");
  return u.origin;
}

function fail(code: string): NativeResult {
  return { status: "failed", code };
}

function unknown(id?: number): NativeResult {
  return id === undefined ? { status: "unknown" } : { status: "unknown", id };
}

const daySchema = z.iso.date();

export function readId(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= MAX_ID ? value : undefined;
  }
  if (typeof value === "string" && /^[1-9][0-9]{0,9}$/.test(value)) {
    const valueId = Number(value);
    return valueId >= 1 && valueId <= MAX_ID ? valueId : undefined;
  }
  return undefined;
}

function bodyId(body: Record<string, unknown>): number | undefined {
  return readId(body.id) ?? readId(body.data);
}

function isFailBody(body: Record<string, unknown>): boolean {
  if (body.result === "fail" || body.status === "fail") return true;
  return "error" in body && body.error !== undefined && body.error !== null && body.error !== "";
}

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function accountValue(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object" && !Array.isArray(value)) {
    const account = (value as Record<string, unknown>).account;
    if (typeof account === "string") return account;
  }
  return undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function presentMismatch(
  body: Record<string, unknown>,
  key: string,
  matches: (value: unknown) => boolean,
): boolean {
  if (!(key in body) || body[key] === undefined) return false;
  return !matches(body[key]);
}

function mismatchId(body: Record<string, unknown>, key: string, expected: number): boolean {
  return presentMismatch(body, key, (value) => readId(value) === expected);
}

function mismatchText(body: Record<string, unknown>, key: string, expected: string): boolean {
  return presentMismatch(body, key, (value) =>
    typeof value === "string" && (value === expected || decodeEntities(value) === expected));
}

function mismatchAccount(body: Record<string, unknown>, key: string, expected: string): boolean {
  return presentMismatch(body, key, (value) => accountValue(value) === expected);
}

function mismatchNumber(body: Record<string, unknown>, key: string, expected: number): boolean {
  return presentMismatch(body, key, (value) => numberValue(value) === expected);
}

export function rejectedCode(status: number): string {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 409) return "CONFLICT";
  return "NATIVE_REJECTED";
}

export type Reply =
  | { kind: "body"; status: number; body: Record<string, unknown> }
  | { kind: "rejected"; status: number }
  | { kind: "unknown" };

export async function call(
  base: string,
  principal: Principal,
  method: "POST" | "PUT",
  path: string,
  payload: Record<string, unknown>,
  options?: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<Reply> {
  try {
    const sender = options?.fetch ?? fetch;
    const response = await sender(base + path, {
      method,
      headers: {
        Token: principal.nativeToken,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(options?.timeoutMs ?? TIMEOUT_MS),
    });
    const rejected=response.status>=400 && response.status<500 && response.status!==408 && response.status!==429;
    if (!response.ok && !rejected) {
      try { await response.body?.cancel(); } catch { /* ignore */ }
      return { kind: "unknown" };
    }
    if (!response.body) return { kind: "unknown" };
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > MAX_BODY) {
        try { await response.body.cancel(); } catch { /* ignore */ }
        return { kind: "unknown" };
      }
      chunks.push(Buffer.from(chunk));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      return { kind: "unknown" };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { kind: "unknown" };
    }
    const body=parsed as Record<string,unknown>;
    if(rejected)return bodyId(body)===undefined ? {kind:"rejected",status:response.status} : {kind:"unknown"};
    return { kind: "body", status: response.status, body };
  } catch {
    return { kind: "unknown" };
  }
}

function finishUpdate(reply: Reply, targetId: number, mismatch: boolean): NativeResult {
  if (reply.kind === "unknown") return unknown(targetId);
  if (reply.kind === "rejected") return fail(rejectedCode(reply.status));
  const body = reply.body;
  if (isFailBody(body)) return bodyId(body)===undefined ? fail("NATIVE_REJECTED") : unknown(targetId);
  if (bodyId(body) !== targetId) return unknown(targetId);
  if (mismatch) return unknown(targetId);
  return { status: "accepted", id: targetId };
}

function templateEstimateOf(before: Snapshot, templateTaskId: number): number | undefined {
  if (!Array.isArray(before.rows)) return undefined;
  const matches = before.rows.filter((row) => row.kind === "task" && row.id === templateTaskId);
  if (matches.length !== 1) return undefined;
  const template = matches[0];
  if (template === undefined || template.kind !== "task") return undefined;
  if (template.estimate === null) return 0;
  if (typeof template.estimate !== "number" || !Number.isFinite(template.estimate) || template.estimate < 0) {
    return undefined;
  }
  return template.estimate;
}

async function dispatchWrite(
  base: string,
  p: Principal,
  c: Change,
  before: Snapshot,
  key: string,
  today: string,
  production: boolean,
  options?: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<NativeResult> {
  void key;
  const parsed = changeSchema.safeParse(c);
  if (!parsed.success) return fail("UNSUPPORTED");
  const change = parsed.data;
  if (production && !isTeamWriteAction(change.kind)) return fail("UNSUPPORTED");
  if (!p || typeof p !== "object" || p.purpose !== "personal" || typeof p.account !== "string"
    || p.account.length === 0 || typeof p.nativeToken !== "string" || p.nativeToken.length === 0
    || /[\u0000-\u001f\u007f]/.test(p.nativeToken)) {
    return fail("AUTH_CHANGED");
  }
  if (!before || typeof before !== "object" || before.account !== p.account) {
    return fail("AUTH_CHANGED");
  }
  if (!daySchema.safeParse(today).success) return fail("INVALID_INPUT");
  try {
    plan({ principal: p, snapshot: before }, change, today);
  } catch (error) {
    return fail(error instanceof BztError ? error.code : "UNSUPPORTED");
  }
  const send = (method: "POST" | "PUT", path: string, payload: Record<string, unknown>) =>
    call(base, p, method, path, payload, options);

  switch (change.kind) {
    case "task.create": {
      let estimate = 0;
      if (change.templateTaskId !== undefined) {
        const inherited = templateEstimateOf(before, change.templateTaskId);
        if (inherited === undefined) return fail("UNSUPPORTED");
        estimate = inherited;
      }
      if (change.estimate !== undefined) estimate = change.estimate;
      const payload = {
        execution: change.executionId,
        story: change.storyId,
        ...(change.parentId ? { parent: change.parentId } : {}),
        module: 0,
        name: change.title,
        type: "devel",
        assignedTo: change.assignedTo,
        pri: 3,
        estStarted: today,
        deadline: change.deadline,
        desc: "",
        estimate,
      };
      const reply = await send("POST", `/api.php/v2/task/create?executionID=${change.executionId}&storyID=${change.storyId}`, payload);
      if (reply.kind === "unknown") return unknown();
      if (reply.kind === "rejected") return fail(rejectedCode(reply.status));
      const body = reply.body;
      if (isFailBody(body)) {
        const id = bodyId(body);
        return id === undefined ? fail("NATIVE_REJECTED") : unknown(id);
      }
      const id = bodyId(body);
      if (id === undefined) return unknown();
      const mismatch = mismatchId(body, "execution", change.executionId)
        || mismatchId(body, "story", change.storyId)
        || (change.parentId !== undefined && mismatchId(body,"parent",change.parentId))
        || mismatchText(body, "name", change.title)
        || mismatchAccount(body, "assignedTo", change.assignedTo)
        || mismatchText(body, "deadline", change.deadline)
        || mismatchText(body, "type", "devel")
        || mismatchNumber(body, "estimate", estimate);
      return mismatch ? unknown(id) : { status: "accepted", id };
    }
    case "task.reschedule": {
      const reply = await send("PUT", `/api.php/v1/tasks/${change.taskId}`, { deadline: change.deadline });
      return finishUpdate(reply, change.taskId, reply.kind === "body"
        && mismatchText(reply.body, "deadline", change.deadline));
    }
    case "task.relink": {
      const reply = await send("PUT", `/api.php/v1/tasks/${change.taskId}`, { story: change.storyId });
      return finishUpdate(reply, change.taskId, reply.kind === "body"
        && mismatchId(reply.body, "story", change.storyId));
    }
    case "task.assign": {
      // 22.6 PUT merges only the changed assignee with the current native fields, including remaining hours.
      const reply = await send("PUT", `/api.php/v1/tasks/${change.taskId}`, {
        assignedTo: change.assignedTo,
      });
      return finishUpdate(reply, change.taskId, reply.kind === "body"
        && mismatchAccount(reply.body, "assignedTo", change.assignedTo));
    }
    case "story.create": {
      // The v2 form creates and assigns a single draft. No separate assignment can outlive consent.
      const createPayload = {
        product: change.productId, module: 0, modules: [0], plans: [0], branches: [0],
        estimate: 0, reviewer: [], assignedTo: change.assignedTo,
        title: change.title,
        spec: change.spec,
        verify: change.verify,
        category: change.category,
        pri: 3,
        type: "story",
        status: "draft",
      };
      const created = await send("POST", `/api.php/v2/story/create?productID=${change.productId}`, createPayload);
      if (created.kind === "unknown") return unknown();
      if (created.kind === "rejected") return fail(rejectedCode(created.status));
      const createBody = created.body;
      if (isFailBody(createBody)) {
        const id = bodyId(createBody);
        return id === undefined ? fail("NATIVE_REJECTED") : unknown(id);
      }
      const id = bodyId(createBody);
      if (id === undefined) return unknown();
      const createMismatch = mismatchId(createBody, "product", change.productId)
        || mismatchText(createBody, "title", change.title)
        || mismatchText(createBody, "spec", change.spec)
        || mismatchText(createBody, "verify", change.verify)
        || mismatchText(createBody, "category", change.category)
        || mismatchText(createBody, "type", "story")
        || mismatchAccount(createBody, "assignedTo", change.assignedTo)
        || (createBody.status !== "success" && mismatchText(createBody, "status", "draft"));
      return createMismatch ? unknown(id) : { status: "accepted", id };
    }
    case "story.edit": {
      const reply = await send("POST", `/api.php/v1/stories/${change.storyId}/change`, {
        title: change.title, spec: change.spec, verify: change.verify,
      });
      return finishUpdate(reply, change.storyId, reply.kind === "body"
        && (mismatchText(reply.body, "title", change.title)
          || mismatchText(reply.body, "spec", change.spec)
          || mismatchText(reply.body, "verify", change.verify)));
    }
    case "story.assign": {
      const reply = await send("POST", `/api.php/v1/stories/${change.storyId}/assign`, {
        assignedTo: change.assignedTo,
      });
      return finishUpdate(reply, change.storyId, reply.kind === "body"
        && mismatchAccount(reply.body, "assignedTo", change.assignedTo));
    }
    case "story.handoff": {
      const reply = await send("POST", `/api.php/v1/stories/${change.storyId}/assign`, {
        assignedTo: change.assignedTo,
      });
      return finishUpdate(reply, change.storyId, reply.kind === "body"
        && mismatchAccount(reply.body, "assignedTo", change.assignedTo));
    }
  }
}

export async function nativeWrite(
  rawBase: string,
  p: Principal,
  c: Change,
  before: Snapshot,
  key: string,
  today: string,
): Promise<NativeResult> {
  return dispatchWrite(labUrl(rawBase), p, c, before, key, today, false);
}

export async function productionWrite(
  rawBase: string,
  p: Principal,
  c: Change,
  before: Snapshot,
  key: string,
  today: string,
  options?: { fetch?: typeof fetch },
): Promise<NativeResult> {
  return dispatchWrite(productionUrl(rawBase), p, c, before, key, today, true, {
    timeoutMs: 10000,
    fetch: options?.fetch,
  });
}
