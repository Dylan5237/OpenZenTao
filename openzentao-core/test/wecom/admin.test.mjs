import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { provision, loadConfig } from "../../dist/config.js";
import { Store } from "../../dist/core/store.js";
import { today } from "../../dist/core/clock.js";
import { seed } from "../../dist/api/synthetic.js";
import { demoSettings } from "../../dist/wecom/settings.js";
import { manageNotifications, previewSettings } from "../../dist/wecom/admin.js";

function temporary(t) {
  const base = mkdtempSync(join(tmpdir(), "ozt-admin-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

function prepare(t, channel = "simulated") {
  const base = temporary(t);
  const dir = join(base, "state");
  provision(dir, 0, undefined, channel);
  return { base, dir };
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
const writeCandidate = (dir, settings) => {
  const path = join(dir, "candidate.json");
  writeJson(path, settings);
  return path;
};

test("previewSettings 复用提醒与策略规则输出计数和冲突缺口，不含正文", () => {
  const now = Date.UTC(2026, 11, 16, 2, 0, 0); // 10:00 +08:00
  const day = today(now);
  const rows = seed().filter((row) => row.productId === 1);
  const task = rows.find((row) => row.kind === "task" && row.id === 201);
  task.deadline = day;
  task.assignedTo = "alice";
  task.status = "wait";
  const settings = demoSettings();
  settings.schedule = { defaults: { alertSoon: true, quiet: null } };
  for (const recipient of settings.recipients) {
    recipient.events = ["task_today", "task_overdue", "task_due", "task_assigned", "task_digest"];
  }
  const principal = {
    account: "alice",
    sessionId: "session",
    nativeToken: "native",
    expiresAt: now + 60000,
    grants: [{
      productId: 1,
      reads: ["product", "member", "execution", "story", "task", "plan", "bug", "release", "build"],
      actions: [],
    }],
    purpose: "collector",
  };
  const snapshot = {
    account: "alice",
    revision: "r1",
    visibility: "v1",
    nativeProducts: [1],
    rows,
    gaps: [],
    unavailable: [],
  };
  const ctx = { principal, snapshot, asOfDay: day };
  const preview = previewSettings(settings, ctx, now);
  const alice = preview.recipients.find((item) => item.account === "alice");
  assert.equal(alice.minimalOnly, false);
  assert.equal(alice.units, 1);
  assert.equal(alice.risk.today, 1);
  assert.equal(alice.alerts.today, 1);
  assert.equal(alice.ruleHits.task_today, 1);
  assert.ok(preview.visibleTasks >= 3);
  assert.deepEqual(preview.gaps, []);
  const text = JSON.stringify(preview);
  assert.equal(text.includes("实现提示"), false);
  assert.equal(text.includes("【评审】设计核对"), false);
  assert.equal(text.includes('"title"'), false);
  assert.equal(text.includes('"body"'), false);

  const conflict = {
    ...settings,
    schedule: {
      overrides: [
        { scope: { kind: "product", productId: 1 }, policy: { alertToday: false } },
        { scope: { kind: "people", accounts: ["alice"] }, policy: { alertToday: true } },
      ],
    },
  };
  const conflicted = previewSettings(conflict, ctx, now);
  const bobConflict = conflicted.recipients.find((item) => item.account === "alice");
  assert.ok(bobConflict.policyConflicts > 0);
  assert.ok(bobConflict.gaps.includes("POLICY_CONFLICT"));
  assert.ok(conflicted.gaps.includes("POLICY_CONFLICT"));
});

test("notify-check 校验当前配置并用合成种子做只读预览", async (t) => {
  const { dir } = prepare(t);
  const result = await manageNotifications(dir, "notify-check");
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.equal(result.channel, "simulated");
  assert.equal(result.recipientCount, 2);
  assert.equal(result.dataSource, "synthetic-seed");
  assert.equal(result.preview.visibleTasks, 3);
  assert.deepEqual(result.issues, []);
  assert.equal(existsSync(join(dir, "core.sqlite")), false);
  assert.equal(existsSync(join(dir, "core.sqlite.lease")), false);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("notify-check 严格校验用途、映射、产品范围、别名过期与策略冲突", async (t) => {
  {
    const { dir } = prepare(t);
    const conf = loadConfig(dir);
    writeJson(join(dir, "server.json"), {
      ...conf,
      users: conf.users.map((user) =>
        user.account === "alice" && user.purpose === "collector" ? { ...user, expiresAt: 0 } : user),
    });
    const result = await manageNotifications(dir, "notify-check");
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "COLLECTOR_EXPIRED"));
    assert.equal(result.preview, null);
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.collector = "ghost";
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "COLLECTOR_IDENTITY"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.recipients[0].externalId = "team@ALL";
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "MAPPING_CONFLICT"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.recipients[1].productIds = [2];
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "RECIPIENT_PRODUCT"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.recipients[0].feedback.verifiedAliases = ["shared"];
    settings.recipients[1].feedback.verifiedAliases = ["Shared"];
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "FEEDBACK_ALIAS_CONFLICT"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.recipients[0].feedback.validUntil = 1;
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "FEEDBACK_EXPIRED"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    delete settings.recipients[0].productIds;
    settings.recipients[1].events = [];
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "NO_PRODUCT_SCOPE"));
    assert.ok(result.issues.some((issue) => issue.code === "NO_EVENTS"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.recipients[1].manages = [{ kind: "people", accounts: ["ghost"] }];
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "MANAGE_ACCOUNT_UNKNOWN"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.schedule = {
      defaults: { alertSoon: true, quiet: null },
      overrides: [
        { scope: { kind: "product", productId: 1 }, policy: { alertToday: false } },
        { scope: { kind: "people", accounts: ["alice"] }, policy: { alertToday: true } },
      ],
    };
    const result = await manageNotifications(dir, "notify-check", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "POLICY_CONFLICT"));
    assert.notEqual(result.preview, null);
    assert.ok(result.preview.gaps.includes("POLICY_CONFLICT"));
  }
  {
    const { dir } = prepare(t);
    const conf = loadConfig(dir);
    writeJson(join(dir, "server.json"), {
      ...conf,
      mode: "zentao-22.6",
      nativeUrl: "https://example.test/zentao",
    });
    const result = await manageNotifications(dir, "notify-check");
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "CONFIG"));
  }
});

test("合成已有 SQLite 记录时只读使用且不申请 Store 租约", async (t) => {
  const { dir } = prepare(t);
  const rows = seed();
  const task = rows.find((row) => row.kind === "task" && row.id === 201);
  task.deadline = today(Date.now());
  task.assignedTo = "alice";
  task.title = "不应出现在预览";
  const store = new Store(join(dir, "core.sqlite"));
  store.db.exec("CREATE TABLE IF NOT EXISTS demo_state (id INTEGER PRIMARY KEY, content TEXT NOT NULL)");
  store.db.prepare("INSERT OR REPLACE INTO demo_state(id, content) VALUES (1, ?)").run(JSON.stringify(rows));
  try {
    const result = await manageNotifications(dir, "notify-check");
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.equal(result.dataSource, "synthetic-sqlite");
    const alice = result.preview.recipients.find((item) => item.account === "alice");
    assert.equal(alice.risk.today, 1);
    assert.equal(JSON.stringify(result).includes("不应出现在预览"), false);
  } finally {
    store.close();
  }
});

test("notify-apply 需要绝对路径候选，原子替换 simulated/disabled 并拒绝真实渠道", async (t) => {
  {
    const { dir } = prepare(t);
    const before = readFileSync(join(dir, "wecom.json"));
    const result = await manageNotifications(dir, "notify-apply");
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.ok(result.issues.some((issue) => issue.code === "INPUT_REQUIRED"));
    assert.deepEqual(readFileSync(join(dir, "wecom.json")), before);
    const relative = await manageNotifications(dir, "notify-apply", "candidate.json");
    assert.equal(relative.ok, false);
    assert.ok(relative.issues.some((issue) => issue.code === "INPUT_PATH"));
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.recipients = settings.recipients.filter((recipient) => recipient.account === "alice");
    const candidate = writeCandidate(dir, settings);
    const serverBefore = readFileSync(join(dir, "server.json"));
    const result = await manageNotifications(dir, "notify-apply", candidate);
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.equal(result.applied, true);
    assert.deepEqual(readJson(join(dir, "wecom.json")), settings);
    assert.deepEqual(readFileSync(join(dir, "server.json")), serverBefore);
    assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith(".wecom-")), []);
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.channel = "disabled";
    settings.recipients = [];
    const result = await manageNotifications(dir, "notify-apply", writeCandidate(dir, settings));
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.equal(result.applied, true);
    assert.equal(readJson(join(dir, "wecom.json")).channel, "disabled");
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.channel = "wecom";
    settings.app = { corpId: "corp123", agentId: 1, workbenchUrl: "https://workbench.example.invalid/" };
    settings.feedbackProducts = [{ productId: 1, name: "演示产品" }, { productId: 2, name: "隔离产品" }];
    settings.recipients = settings.recipients.map((recipient) => ({
      ...recipient,
      events: recipient.events.filter((event) => event !== "bug_release_check"),
    }));
    const before = readFileSync(join(dir, "wecom.json"));
    const result = await manageNotifications(dir, "notify-apply", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.ok(result.issues.some((issue) => issue.code === "CHANNEL_NOT_ALLOWED"));
    assert.deepEqual(readFileSync(join(dir, "wecom.json")), before);
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    const before = readFileSync(join(dir, "wecom.json"));
    const conf = loadConfig(dir);
    writeJson(join(dir, "server.json"), {
      ...conf,
      users: conf.users.map((user) =>
        user.account === "bob" && user.purpose === "recipient" ? { ...user, expiresAt: 0 } : user),
    });
    const result = await manageNotifications(dir, "notify-apply", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.ok(result.issues.some((issue) => issue.code === "RECIPIENT_EXPIRED"));
    assert.deepEqual(readFileSync(join(dir, "wecom.json")), before);
  }
  {
    const { dir } = prepare(t);
    const settings = demoSettings();
    settings.schedule = {
      overrides: [
        { scope: { kind: "product", productId: 1 }, policy: { alertToday: false } },
        { scope: { kind: "people", accounts: ["alice"] }, policy: { alertToday: true } },
      ],
    };
    const before = readFileSync(join(dir, "wecom.json"));
    const result = await manageNotifications(dir, "notify-apply", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.ok(result.issues.some((issue) => issue.code === "POLICY_CONFLICT"));
    assert.deepEqual(readFileSync(join(dir, "wecom.json")), before);
  }
  {
    const { dir } = prepare(t, "disabled");
    const settings = demoSettings();
    settings.channel = "disabled";
    settings.recipients = [];
    const result = await manageNotifications(dir, "notify-apply", writeCandidate(dir, settings));
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.ok(result.issues.some((issue) => issue.code === "APPLY_CHANNEL"));
    assert.equal(existsSync(join(dir, "wecom.json")), false);
  }
});

test("notify-status 只读汇总状态、错误码、关注项与额度且不泄露正文或外部标识", async (t) => {
  const { dir } = prepare(t);
  const now = Date.now();
  const db = new DatabaseSync(join(dir, "core.sqlite"));
  db.exec(`
    CREATE TABLE wecom_messages (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, recipient_session TEXT NOT NULL,
      external_id TEXT NOT NULL DEFAULT '', event_kind TEXT NOT NULL, event_key TEXT NOT NULL,
      event_state TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '',
      object_kind TEXT NOT NULL, object_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL, link_expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
      receipt_status TEXT, receipt_code TEXT, receipt_id TEXT, receipt_at INTEGER,
      claim_id TEXT, claimed_at INTEGER, claim_stage TEXT
    );
    CREATE TABLE wecom_attention (
      key TEXT PRIMARY KEY, code TEXT NOT NULL, first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL, resolved INTEGER
    );
    CREATE TABLE wecom_quota (
      message_id TEXT NOT NULL, attempt INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(message_id, attempt)
    );
  `);
  const insert = db.prepare(`
    INSERT INTO wecom_messages (
      id, account, recipient_session, external_id, event_kind, event_key, event_state, source,
      object_kind, object_id, product_id, title, body, ref, status, attempts, next_attempt_at,
      expires_at, link_expires_at, created_at, receipt_status, receipt_code, receipt_id, receipt_at,
      claim_id, claimed_at, claim_stage
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insert.run(
    "ID_SECRET_1", "alice", "SESSION_SECRET", "EXTERNAL_SECRET", "task_today", "KEY_SECRET",
    "STATE_SECRET", "SRC_SECRET", "task", 1, 1, "TITLE_SECRET", "BODY_SECRET", "REF_SECRET_1",
    "accepted", 1, 0, now + 100000, now + 50000, now - 100,
    "accepted", null, null, now - 100, null, null, null,
  );
  insert.run(
    "ID_SECRET_2", "alice", "SESSION_SECRET", "EXTERNAL_SECRET", "task_today", "KEY_SECRET",
    "STATE_SECRET", "SRC_SECRET", "task", 2, 1, "TITLE_SECRET", "BODY_SECRET", "REF_SECRET_2",
    "unknown", 1, 0, now + 100000, now + 50000, now - 90,
    "unknown", "TRANSPORT_UNKNOWN", null, now - 90, null, null, null,
  );
  insert.run(
    "ID_SECRET_3", "alice", "SESSION_SECRET", "EXTERNAL_SECRET", "task_today", "KEY_SECRET",
    "STATE_SECRET", "SRC_SECRET", "task", 3, 1, "TITLE_SECRET", "BODY_SECRET", "REF_SECRET_3",
    "failed", 3, 0, now + 100000, now + 50000, now - 80,
    "failed", "api_error_42", null, now - 80, null, null, null,
  );
  insert.run(
    "ID_SECRET_4", "alice", "SESSION_SECRET", "EXTERNAL_SECRET", "task_today", "KEY_SECRET",
    "STATE_SECRET", "SRC_SECRET", "task", 4, 1, "TITLE_SECRET", "BODY_SECRET", "REF_SECRET_4",
    "pending", 0, 0, now + 100000, now + 50000, now - 70,
    null, null, null, null, "CLAIM_SECRET", now - 60, "sending",
  );
  db.prepare("INSERT INTO wecom_attention VALUES (?, ?, ?, ?, ?)").run(
    "KEY_ATT_SECRET", "FEEDBACK_UNAUTHORIZED", now - 200, now - 150, null,
  );
  db.prepare("INSERT INTO wecom_attention VALUES (?, ?, ?, ?, ?)").run(
    "KEY_ATT_RESOLVED", "DIGEST_INCOMPLETE", now - 300, now - 250, now - 220,
  );
  db.prepare("INSERT INTO wecom_quota VALUES (?, ?, ?)").run("ID_SECRET_1", 1, now - 100);
  db.prepare("INSERT INTO wecom_quota VALUES (?, ?, ?)").run("ID_SECRET_2", 1, now - 90);
  db.close();
  const bytesBefore = readFileSync(join(dir, "core.sqlite"));

  const result = await manageNotifications(dir, "notify-status");
  assert.equal(result.ok, true);
  assert.equal(result.database.present, true);
  assert.equal(result.database.readable, true);
  assert.deepEqual(result.database.tables, {
    wecom_messages: true,
    wecom_attention: true,
    wecom_quota: true,
  });
  assert.equal(result.messages.total, 4);
  assert.equal(result.messages.byStatus.accepted, 1);
  assert.equal(result.messages.byStatus.unknown, 1);
  assert.equal(result.messages.byStatus.failed, 1);
  assert.equal(result.messages.byStatus.pending, 1);
  assert.equal(result.messages.byErrorCode.TRANSPORT_UNKNOWN, 1);
  assert.equal(result.messages.byErrorCode.api_error_42, 1);
  assert.equal(result.attention.total, 2);
  assert.equal(result.attention.unresolved, 1);
  assert.equal(result.attention.unresolvedRefs.length, 1);
  assert.equal(result.attention.unresolvedRefs[0].code, "FEEDBACK_UNAUTHORIZED");
  assert.equal(result.quota.reservations, 2);
  assert.equal(result.quota.distinctMessages, 2);
  assert.equal(result.messages.references.length, 3);
  for (const item of result.messages.references) {
    assert.match(item.refHash, /^[a-f0-9]{32}$/);
  }
  assert.match(result.attention.unresolvedRefs[0].refHash, /^[a-f0-9]{32}$/);
  const codes = result.remediation.map((item) => item.code);
  assert.ok(codes.includes("CLAIMED_MESSAGES"));
  assert.ok(codes.includes("UNKNOWN_RECEIPTS"));
  assert.ok(codes.includes("FAILED_MESSAGES"));
  assert.ok(result.remediation.some((item) => item.code === "ATTENTION" && item.detail === "FEEDBACK_UNAUTHORIZED"));
  const text = JSON.stringify(result);
  for (const marker of [
    "BODY_SECRET", "TITLE_SECRET", "EXTERNAL_SECRET", "STATE_SECRET", "KEY_SECRET",
    "REF_SECRET", "SESSION_SECRET", "ID_SECRET", "CLAIM_SECRET", "KEY_ATT_SECRET",
  ]) {
    assert.equal(text.includes(marker), false, marker);
  }
  assert.deepEqual(readFileSync(join(dir, "core.sqlite")), bytesBefore);
});

test("notify-status 在 core.sqlite 缺失时如实说明且不创建文件", async (t) => {
  const { dir } = prepare(t);
  const result = await manageNotifications(dir, "notify-status");
  assert.equal(result.ok, true);
  assert.equal(result.database.present, false);
  assert.equal(result.database.readable, false);
  assert.equal(result.messages.total, 0);
  assert.equal(result.quota.reservations, 0);
  assert.ok(result.notes.some((note) => note.includes("不存在")));
  assert.equal(existsSync(join(dir, "core.sqlite")), false);
});

test("后台接收不要求员工已领个人令牌或保持工作台会话",async t=>{
  const {dir}=prepare(t);
  const conf=loadConfig(dir);
  writeJson(join(dir,"server.json"),{...conf,users:conf.users.filter(u=>u.purpose!=="personal")});
  const result=await manageNotifications(dir,"notify-check");
  assert.equal(result.ok,true,JSON.stringify(result.issues));
});
