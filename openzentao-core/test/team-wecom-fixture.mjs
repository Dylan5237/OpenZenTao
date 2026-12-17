import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../dist/core/store.js";
import { Authority, changed, secret, hash } from "../dist/core/trust.js";
import { snapshotSchema } from "../dist/core/model.js";
import { issue } from "../dist/demo.js";
import { Wecom, settingsSchema, teamNotice, isTeamNoticeConfig } from "../dist/wecom/index.js";
import { configuredTransport } from "../dist/wecom/configuration.js";

export const minute = 60_000;
export const day = 24 * 60 * minute;
export const products = [1, 2, 3];
export const productNames = { 1: "协作演示", 2: "研发管理", 3: "客户门户" };
export const reads = ["product", "execution", "member", "story", "task", "plan", "bug", "release", "build"];
export const accounts = Array.from({ length: 20 }, (_, index) => "u" + String(index + 1).padStart(2, "0"));
export const allRealEvents = [
  "task_digest", "task_due", "task_today", "task_overdue", "task_assigned",
  "task_rescheduled", "manager_rescheduled", "design_handoff", "bug_accepted",
];

export function productsFor(account) {
  const index = Number(account.slice(1));
  if (account === "u03") return [1, 2];
  if (account === "u15") return [2, 3];
  if (index <= 10) return [1];
  if (index <= 17) return [2];
  return [3];
}

export function digestOf(value) {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

export class ProductionStubGateway {
  constructor(tokens, rows) {
    this.mode = "production";
    this.verified = [];
    this.tokens = tokens;
    this.rows = rows;
    this.calls = [];
  }
  snapshot(principal) {
    this.calls.push(principal.account + ":" + principal.purpose);
    if (this.tokens.get(principal.nativeToken) !== principal.account) changed();
    const granted = [...new Set(principal.grants.map(grant => grant.productId))].sort((a, b) => a - b);
    const rows = this.rows.filter(row => row.kind === "product"
      ? granted.includes(row.id) && row.productId === row.id
      : granted.includes(row.productId));
    const visibility = digestOf(rows);
    const revision = digestOf([principal.account, granted]);
    return { account: principal.account, revision, visibility, nativeProducts: granted,
      rows: structuredClone(rows), gaps: [], unavailable: [] };
  }
  async read(principal) {
    return snapshotSchema.parse(this.snapshot(principal));
  }
  async check(principal) {
    const snapshot = this.snapshot(principal);
    return { account: snapshot.account, revision: snapshot.revision, visibility: snapshot.visibility };
  }
  async write() {
    return { status: "failed", code: "UNSUPPORTED" };
  }
}

export function makeTeamWorld(t, options = {}) {
  const count = options.count ?? 20;
  const teamAccounts = accounts.slice(0, count);
  const dir = mkdtempSync(join(tmpdir(), "ozt-team-wecom-"));
  const vault = join(dir, "credentials");
  mkdirSync(vault, { recursive: true });
  const state = { now: options.now ?? Date.UTC(2026, 11, 16, 0, 31) }; // 08:31 Beijing
  const time = () => state.now;
  const env = {
    CREDENTIALS_DIRECTORY: vault,
    OZT_NATIVE_WEB_ORIGIN: "https://zentao.example.invalid",
  };
  const saved = {};
  for (const [key, value] of Object.entries(env)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  let store;
  t.after(() => {
    store?.close();
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(Date, "now", () => state.now);

  const members = teamAccounts.map(account => ({
    account,
    grants: productsFor(account).map(productId => ({ productId, reads: [...reads], actions: [] })),
  }));
  const config = {
    mode: "production",
    nativeUrl: "https://native.example.invalid",
    port: 7890,
    channel: "wecom",
    teamNotice: "send",
    users: [],
    access: {
      origin: "https://core.example.invalid",
      accounts: [],
      revoked: [],
      reads: [...reads],
      ttlSeconds: 3600,
      readOnly: true,
      members,
    },
  };
  const expiresAt = state.now + 14 * day;
  const ticket = {
    version: 1,
    expiresAt,
    collector: { account: "collector", session: "collector-session-000001" },
    recipients: teamAccounts.map((account, index) => ({
      account,
      session: "recipient-session-" + String(index + 1).padStart(6, "0"),
    })),
  };
  let writeTicket = () => {};
  writeFileSync(join(vault, "team-notice.json"), JSON.stringify(ticket), { mode: 0o600 });
  const settings = {
    version: 1,
    channel: "wecom",
    collector: "collector",
    app: { corpId: "ww-team", agentId: 100001, workbenchUrl: "https://core.example.invalid/notify/" },
    feedbackProducts: products.map(productId => ({ productId, name: productNames[productId] })),
    recipients: teamAccounts.map(account => ({
      account,
      externalId: "wx-" + account,
      events: [...allRealEvents],
      productIds: productsFor(account),
      feedback: { verifiedAliases: ["alias-" + account], validUntil: expiresAt },
      quiet: { from: "20:00", to: "08:30" },
      ...(account === "u01" ? { manages: [{ kind: "team", name: "一组", accounts: ["u02", "u03"] }] } : {}),
      ...(account === "u11" ? { manages: [{ kind: "product", productId: 2 }] } : {}),
      ...(account === "u18" ? { manages: [{ kind: "execution", executionId: 13 }] } : {}),
    })),
    schedule: {
      defaults: { soonWorkdays: 3, quiet: { from: "20:00", to: "08:30" } },
      overrides: [],
      holidays: [],
      workdays: [],
    },
    limits: {
      messageTtlMs: day,
      linkTtlMs: day,
      maxAttempts: 2,
      retryBaseMs: 60_000,
      quota: { max: 200, windowMs: day },
    },
  };

  const rows = [];
  for (const productId of products) {
    rows.push({ kind: "product", id: productId, productId, title: productNames[productId],
      status: "active", gaps: [], allowed: [], revision: "1" });
  }
  for (const productId of products) {
    const memberAccounts = teamAccounts.filter(account => productsFor(account).includes(productId));
    rows.push({ kind: "execution", id: 10 + productId, productId, title: productNames[productId] + "迭代",
      projectId: 100 + productId, storyIds: [], memberAccounts, begin: "2025-01-01", end: "2031-12-31",
      status: "doing", gaps: [], allowed: [], revision: "1", projectVisible: true });
    for (const account of memberAccounts) {
      rows.push({ kind: "member", id: productId * 100 + Number(account.slice(1)), productId,
        title: account + " 成员", account, executionIds: [10 + productId],
        status: "active", gaps: [], allowed: [], revision: "1" });
    }
  }
  for (const [index, account] of teamAccounts.entries()) {
    const productId = productsFor(account)[0];
    rows.push({
      kind: "task", id: 1000 + index + 1, productId, title: account + " 基础任务",
      status: "wait", assignedTo: account, openedBy: account, revision: "1", allowed: [], gaps: [],
      executionId: 10 + productId, storyId: null, parentId: null, type: "devel",
      deadline: "2026-12-30", estimate: 1, mode: "single",
      assignmentId: 100 + index + 1, assignmentAt: state.now - 5 * day, deadlineEvents: [],
    });
  }

  const tokens = new Map();
  tokens.set(ticket.collector.session, ticket.collector.account);
  for (const entry of ticket.recipients) tokens.set(entry.session, entry.account);
  const personalUsers = teamAccounts.map(account => {
    const issued = issue(account, secret(), [1, 2, 3], expiresAt);
    tokens.set(issued.user.nativeToken, account);
    return issued;
  });
  const personalByAccount = new Map(personalUsers.map(item => [item.user.account, item]));

  let gateway;
  let read;
  let transport;
  let auth;
  let wecom;
  const posts = [];
  const calls = [];
  let hook = options.hook ?? null;
  const request = async (url, init) => {
    const target = new URL(url);
    calls.push(target.pathname);
    if (target.origin !== "https://qyapi.weixin.qq.com") throw new Error("unexpected request host");
    if (target.pathname === "/cgi-bin/gettoken") {
      return Response.json({ errcode: 0, access_token: "only-fixture-token", expires_in: 7200 });
    }
    if (target.pathname !== "/cgi-bin/message/send") throw new Error("unexpected request path");
    const body = JSON.parse(init.body);
    posts.push(body);
    if (hook) return hook(body, posts.length);
    return Response.json({ errcode: 0, msgid: "fixture-msg-" + posts.length });
  };

  function build() {
    gateway = new ProductionStubGateway(tokens, rows);
    const team = teamNotice(config, time);
    const authorityConfig = () => ({
      users: [...team.users(config), ...personalUsers.map(item => item.user)],
    });
    auth = new Authority(authorityConfig, gateway, time);
    read = () => teamNotice(config, time).validate(config, settingsSchema.parse(structuredClone(settings)));
    transport = configuredTransport(config, read, time, () => "team-fixture-secret", request);
    wecom = new Wecom(store, auth, read, transport, team.nativeOrigin, { team: true });
  }

  const dbPath=join(dir,"team-ledger.sqlite");
  store = new Store(dbPath);
  build();
  wecom.recoverInterrupted();

  const w = {
    dir, vault, state, now: time, advance(ms) { state.now += ms; }, setNow(ms) { state.now = ms; },
    config, ticket, settings, rows, get store(){return store;}, tokens, personalByAccount, posts, calls,
    team: () => teamNotice(config, time),
    isTeam: () => isTeamNoticeConfig(config),
    get gateway() { return gateway; },
    get auth() { return auth; },
    get read() { return read; },
    get transport() { return transport; },
    get wecom() { return wecom; },
    setHook(next) { hook = next; },
    writeTicket() { writeFileSync(join(vault, "team-notice.json"), JSON.stringify(w.ticket), { mode: 0o600 }); },
    tick() { return wecom.tick(); },
    restart() { store.close(); store=new Store(dbPath); build(); wecom.recoverInterrupted(); return wecom; },
    messageStatus(account) {
      return store.db.prepare("SELECT event_kind,status,receipt_status,receipt_id,product_id,object_id FROM wecom_messages WHERE account=? ORDER BY created_at,rowid").all(account);
    },
    messages() {
      return store.db.prepare("SELECT id,account,event_kind,event_key,product_id,object_id,status FROM wecom_messages ORDER BY created_at,rowid").all();
    },
    task(id) { return rows.find(row => row.kind === "task" && row.id === id); },
    addTask({ id, account, productId, deadline = "2026-12-16", assignmentId = id, assignmentAt = state.now, title }) {
      const task = {
        kind: "task", id, productId, title: title ?? (account + " 新任务"),
        status: "wait", assignedTo: account, openedBy: account, revision: "1", allowed: [], gaps: [],
        executionId: 10 + productId, storyId: null, parentId: null, type: "devel",
        deadline, estimate: 1, mode: "single", assignmentId, assignmentAt, deadlineEvents: [],
      };
      rows.push(task);
      return task;
    },
    addBug({ id, productId, feedbackBy, openedAt = state.now, title = "原始缺陷标题" }) {
      const bug = {
        kind: "bug", id, productId, title, status: "active", severity: 2,
        resolution: null, resolvedBuildId: null, storyId: null, taskId: null,
        openedBy: "reporter", assignedTo: null, openedAt, feedbackBy, revision: "1", allowed: [], gaps: [],
      };
      rows.push(bug);
      return bug;
    },
    nativeDeadlineChange(task, { actionId, to, actor = task.assignedTo, reason = "原生调整", at = state.now }) {
      const from = task.deadline;
      (task.deadlineEvents ??= []).push({ actionId, actor, at, from, to, reason });
      task.deadline = to;
      return { actionId, actor, at, from, to, reason };
    },
    confirmedReschedule(task, { actionId, to, actor = task.assignedTo, reason = "本人调整" }) {
      const from = task.deadline;
      const event = { actionId, actor, at: state.now, from, to, reason };
      (task.deadlineEvents ??= []).push(event);
      task.deadline = to;
      const opId = "op-reschedule-" + actionId;
      const record = {
        changes: [{ kind: "task.reschedule", taskId: task.id, deadline: to, reason }],
        steps: [{ status: "confirmed", id: task.id, actionId }],
        targets: [{ before: { task: { deadline: from } } }],
        notificationSource: wecom.eventSource(),
      };
      store.db.prepare("INSERT INTO operations(id,actor,request_key,status,updated,record) VALUES(?,?,?,?,?,?)")
        .run(opId, actor, opId, "confirmed", state.now, JSON.stringify(record));
      store.db.prepare("INSERT INTO outbox(id,actor,kind,object_id,product_id,created) VALUES(?,?,?,?,?,?)")
        .run(opId + ".0", actor, "task.reschedule", task.id, task.productId, state.now);
      return event;
    },
    confirmedHandoff({ designId, featureId, productId, from, to, storyVersion = 1, reviewActionId = 9 }) {
      let design = rows.find(row => row.kind === "story" && row.id === designId);
      if (!design) {
        design = { kind: "story", id: designId, productId, title: "设计需求", status: "active",
          assignedTo: from, openedBy: to, revision: "1", allowed: [], gaps: [],
          storyVersion, type: "story", category: "design", stage: "designed",
          executionIds: [10 + productId], planIds: [], relatedIds: [featureId],
          review: { version: storyVersion, result: "pass", actionId: reviewActionId } };
        rows.push(design);
      }
      design.assignedTo = to;
      let feature = rows.find(row => row.kind === "story" && row.id === featureId);
      if (!feature) {
        feature = { kind: "story", id: featureId, productId, title: "研发需求", status: "active",
          assignedTo: to, openedBy: from, revision: "1", allowed: [], gaps: [],
          storyVersion: 1, type: "story", category: "feature", stage: "developing",
          executionIds: [10 + productId], planIds: [], relatedIds: [designId] };
        rows.push(feature);
      }
      const execution = rows.find(row => row.kind === "execution" && row.id === 10 + productId);
      if (!execution.storyIds.includes(designId)) execution.storyIds.push(designId);
      rows.push({ kind: "task", id: 9000 + designId, productId, title: "设计评审",
        status: "done", assignedTo: from, openedBy: from, revision: "1", allowed: [], gaps: [],
        executionId: 10 + productId, storyId: designId, parentId: null, type: "review",
        deadline: "2026-12-15", estimate: 1, mode: "single", storyVersion, reviewActionId });
      const opId = "op-handoff-" + designId;
      const record = {
        changes: [{ kind: "story.handoff", storyId: designId, featureId, assignedTo: to }],
        steps: [{ status: "confirmed", id: designId }],
        targets: [{ before: { design: { storyVersion, reviewActionId } } }],
        notificationSource: wecom.eventSource(),
      };
      store.db.prepare("INSERT INTO operations(id,actor,request_key,status,updated,record) VALUES(?,?,?,?,?,?)")
        .run(opId, from, opId, "confirmed", state.now, JSON.stringify(record));
      store.db.prepare("INSERT INTO outbox(id,actor,kind,object_id,product_id,created) VALUES(?,?,?,?,?,?)")
        .run(opId + ".0", from, "story.handoff", designId, productId, state.now);
      return { design, feature };
    },
  };
  return w;
}
