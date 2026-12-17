import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { backupStoppedState, getOperation } from "./drill.mjs";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER_ROOT = resolve(PROJECT_ROOT, ".local", "upgrade-worker");
const CORE_ARCHIVE = "openzentao-core-1.0.0.tar.gz";
const ACCESS_ARCHIVE = "openzentao-access-1.0.0.tar.gz";
const FIXED_NOW = Date.UTC(2030, 0, 15, 2, 0, 0);
const DEADLINE_CREATE = "2030-03-15";
const DEADLINE_ROUND1 = "2030-03-20";
const DEADLINE_ROUND2 = "2030-03-25";
const QUIET = { from: "22:00", to: "23:00" };
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function walkTree(dir, root = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error("目录不得包含符号链接");
    const rel = relative(root, full).split(sep).join("/");
    if (stat.isDirectory()) {
      out.push({ type: "dir", path: rel });
      walkTree(full, root, out);
    } else if (stat.isFile()) {
      const data = readFileSync(full);
      out.push({ type: "file", path: rel, size: data.length, sha256: sha256(data) });
    } else {
      throw new Error("目录包含非常规文件");
    }
  }
  return out;
}

function treeSummary(dir) {
  const entries = walkTree(dir);
  const lines = entries.map((entry) =>
    entry.type === "dir" ? `D|${entry.path}` : `F|${entry.path}|${entry.size}|${entry.sha256}`,
  );
  const files = entries.filter((entry) => entry.type === "file");
  return {
    digest: sha256(lines.join("\n")),
    files: files.length,
    bytes: files.reduce((total, entry) => total + entry.size, 0),
  };
}

function copyTree(src, dest) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("复制来源不是常规目录");
  mkdirSync(dest);
  for (const entry of readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    const child = lstatSync(from);
    if (child.isSymbolicLink()) throw new Error("复制来源包含符号链接");
    if (child.isDirectory()) copyTree(from, to);
    else if (child.isFile()) copyFileSync(from, to);
    else throw new Error("复制来源包含非常规文件");
  }
}

function safeRemove(target, allowedRoot) {
  const abs = resolve(target);
  const rel = relative(allowedRoot, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("拒绝清理允许范围外路径");
  const stat = lstatSync(abs);
  if (stat.isSymbolicLink()) throw new Error("拒绝删除符号链接");
  if (stat.isDirectory()) {
    for (const name of readdirSync(abs)) safeRemove(join(abs, name), allowedRoot);
    rmdirSync(abs);
  } else if (stat.isFile()) {
    unlinkSync(abs);
  } else {
    throw new Error("拒绝删除非常规文件");
  }
}

function cleanupWorkDir(workDir, keepName) {
  const rootStat = lstatSync(WORKER_ROOT);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("允许根目录异常");
  const stat = lstatSync(workDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("演练目录异常");
  const parent = dirname(resolve(workDir));
  if (parent !== resolve(WORKER_ROOT)) throw new Error("演练目录不在允许根目录下");
  for (const name of readdirSync(workDir)) {
    if (name === keepName) continue;
    safeRemove(join(workDir, name), workDir);
  }
  assert.ok(readdirSync(workDir).every((name) => name === keepName));
}

function extractArchive(archivePath, destDir, archive) {
  mkdirSync(destDir);
  const archiveRel = relative(PROJECT_ROOT, archivePath).split(sep).join("/");
  const destRel = relative(PROJECT_ROOT, destDir).split(sep).join("/");
  if (isAbsolute(archiveRel) || isAbsolute(destRel)) throw new Error("候选目录必须与本工程位于同一路径根");
  const result = spawnSync("tar", ["-xzf", archiveRel, "-C", destRel], {
    cwd: PROJECT_ROOT,
    windowsHide: true,
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("系统 tar 解包失败");
  assert.deepEqual(readdirSync(destDir).sort(), [archive.topLevelDir]);
  const actual = walkTree(destDir)
    .filter((entry) => entry.type === "file")
    .sort((a, b) => a.path.localeCompare(b.path));
  const expected = archive.files
    .map((item) => ({ path: item.path, size: item.size, sha256: item.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
  assert.equal(actual.length, expected.length, "解包文件数与清单不一致");
  for (let index = 0; index < expected.length; index += 1) {
    assert.equal(actual[index].path, expected[index].path);
    assert.equal(actual[index].size, expected[index].size);
    assert.equal(actual[index].sha256, expected[index].sha256);
  }
  return { files: actual.length };
}

async function loadPackage(appDir) {
  const url = (rel) => pathToFileURL(join(appDir, rel)).href;
  const [runtime, trust, config, catalog] = await Promise.all([
    import(url("dist/services/runtime.js")),
    import(url("dist/core/trust.js")),
    import(url("dist/config.js")),
    import(url("dist/core/catalog.js")),
  ]);
  assert.equal(typeof runtime.openService, "function", "缺少 openService");
  assert.equal(typeof trust.signPreview, "function", "缺少独立签名接口");
  assert.equal(typeof trust.checkProof, "function", "缺少确认校验接口");
  assert.equal(typeof config.provision, "function", "缺少 provision");
  assert.ok(catalog.changeSchema && typeof catalog.changeSchema.safeParse === "function", "缺少改期契约");
  return { runtime, trust, config, catalog };
}

function detectContract(catalog) {
  const base = { kind: "task.reschedule", taskId: 1, deadline: DEADLINE_ROUND2 };
  const without = catalog.changeSchema.safeParse(base);
  const withReason = catalog.changeSchema.safeParse({ ...base, reason: "契约探测" });
  if (without.success && !withReason.success) return { name: "legacy", reasonRequired: false };
  if (!without.success && withReason.success) return { name: "current", reasonRequired: true };
  throw new Error("无法识别候选改期契约");
}

async function prepareCandidate(candidateDir, label, workDir, verifyCandidate) {
  const manifest = verifyCandidate(candidateDir);
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.archives.length, 2);
  const coreArchive = manifest.archives.find((archive) => archive.name === CORE_ARCHIVE);
  const accessArchive = manifest.archives.find((archive) => archive.name === ACCESS_ARCHIVE);
  assert.ok(coreArchive && accessArchive, "候选归档名称不符合约定");
  assert.equal(coreArchive.topLevelDir, "openzentao-core-1.0.0");
  assert.equal(accessArchive.topLevelDir, "openzentao-access-1.0.0");
  const corePaths = new Set(coreArchive.files.map((file) => file.path));
  for (const required of [
    "package.json",
    "node_modules/zod/LICENSE",
    "node_modules/zod/package.json",
    "dist/services/runtime.js",
    "dist/config.js",
    "dist/core/trust.js",
  ]) {
    assert.ok(corePaths.has(`${coreArchive.topLevelDir}/${required}`), "清单缺少许可或运行路径: " + required);
  }
  const base = join(workDir, "extracted", label);
  mkdirSync(base, { recursive: true });
  const coreExtract = join(base, "core");
  const accessExtract = join(base, "access");
  const coreExtracted = extractArchive(join(candidateDir, CORE_ARCHIVE), coreExtract, coreArchive);
  const accessExtracted = extractArchive(join(candidateDir, ACCESS_ARCHIVE), accessExtract, accessArchive);
  const coreAppDir = join(coreExtract, coreArchive.topLevelDir);
  const accessAppDir = join(accessExtract, accessArchive.topLevelDir);
  const pkg = JSON.parse(readFileSync(join(coreAppDir, "package.json"), "utf8"));
  assert.equal(pkg.name, "openzentao-core");
  assert.equal(pkg.version, "1.0.0");
  const license = readFileSync(join(coreAppDir, "node_modules", "zod", "LICENSE"), "utf8");
  assert.match(license, /MIT License/);
  const modules = await loadPackage(coreAppDir);
  const contract = detectContract(modules.catalog);
  return {
    manifest,
    coreArchive,
    accessArchive,
    coreAppDir,
    accessAppDir,
    modules,
    contract,
    evidence: {
      version: manifest.version,
      archiveNames: manifest.archives.map((archive) => archive.name).sort(),
      coreArchiveSha256: coreArchive.sha256,
      accessArchiveSha256: accessArchive.sha256,
      manifestSha256: sha256(readFileSync(join(candidateDir, "manifest.json"))),
      checksumsVerified: true,
      licensePathVerified: true,
      extractedFiles: { core: coreExtracted.files, access: accessExtracted.files },
      contract: contract.name,
    },
  };
}

function assertSyntheticState(stateDir) {
  const conf = JSON.parse(readFileSync(join(stateDir, "server.json"), "utf8"));
  assert.equal(conf.mode, "synthetic");
  assert.equal(conf.channel, "simulated");
  assert.ok(!conf.nativeUrl, "严禁原生地址配置");
  const settings = JSON.parse(readFileSync(join(stateDir, "wecom.json"), "utf8"));
  assert.equal(settings.channel, "simulated");
  assert.ok(!settings.app, "严禁真实应用配置");
  assert.ok(!settings.nativeUrl, "严禁原生地址配置");
}

function configureSimulatedSettings(stateDir) {
  const current = JSON.parse(readFileSync(join(stateDir, "wecom.json"), "utf8"));
  const settings = {
    version: 1,
    channel: "simulated",
    collector: "alice",
    recipients: [
      {
        account: "alice",
        externalId: "alice.simulated",
        events: ["task_rescheduled"],
        quiet: { ...QUIET },
      },
    ],
    limits: {
      dueWithinDays: current.limits?.dueWithinDays ?? 14,
      messageTtlMs: current.limits?.messageTtlMs ?? 7 * 86400000,
      linkTtlMs: current.limits?.linkTtlMs ?? 24 * 3600000,
      maxAttempts: current.limits?.maxAttempts ?? 3,
      retryBaseMs: current.limits?.retryBaseMs ?? 60000,
      quota: { max: 1, windowMs: 86400000 },
    },
  };
  writeFileSync(join(stateDir, "wecom.json"), JSON.stringify(settings, null, 2) + "\n", "utf8");
  const localMinute = Math.floor((FIXED_NOW + 8 * 3600000) / 60000) % 1440;
  const quietStart = 22 * 60;
  const quietEnd = 23 * 60;
  assert.ok(!(localMinute >= quietStart && localMinute < quietEnd), "固定时刻不能落入静默时段");
  assert.ok(FIXED_NOW % settings.limits.quota.windowMs < settings.limits.quota.windowMs - 3600000);
}

async function openChecked(modules, stateDir, active, { inspectOnly = false } = {}) {
  assertSyntheticState(stateDir);
  const service = modules.runtime.openService(stateDir);
  active.add(service);
  try {
    assert.equal(service.conf.mode, "synthetic");
    assert.equal(service.conf.channel, "simulated");
    assert.ok(!service.conf.nativeUrl);
    assert.equal(service.gateway?.mode, "synthetic");
    assert.ok(service.app && service.channel && typeof service.channel.tick === "function");
    const writes = { count: 0 };
    const outbound = { count: 0 };
    const ticks = { count: 0 };
    const gateway = service.gateway;
    assert.equal(typeof gateway.write, "function");
    const originalWrite = gateway.write.bind(gateway);
    gateway.write = async (...args) => {
      writes.count += 1;
      if (inspectOnly) throw new Error("回退核对禁止业务写入");
      return originalWrite(...args);
    };
    const transport = service.channel.transport;
    assert.ok(transport && typeof transport.send === "function", "模拟渠道缺少传输");
    const originalSend = transport.send.bind(transport);
    transport.send = async (...args) => {
      outbound.count += 1;
      if (inspectOnly) throw new Error("回退核对禁止消息投递");
      return originalSend(...args);
    };
    if (inspectOnly) {
      service.channel.tick = async () => {
        ticks.count += 1;
        throw new Error("回退核对禁止运行通知扫描");
      };
    }
    return { service, stateDir, writes, outbound, ticks };
  } catch (error) {
    active.delete(service);
    try {
      service.app.close();
    } catch {
      // 保留原始错误
    }
    throw error;
  }
}

async function closeChecked(entry, active) {
  try {
    entry.service.app.close();
  } finally {
    active.delete(entry.service);
  }
  const { DatabaseSync } = await import("node:sqlite");
  const lease = new DatabaseSync(join(entry.stateDir, "core.sqlite.lease"));
  try {
    lease.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; ROLLBACK;");
  } finally {
    lease.close();
  }
}

function makeCaller(entry) {
  return async (token, name, input) => {
    const reply = await entry.service.app.invoke(name, input, token);
    return { status: reply.status, body: reply.body };
  };
}

function inspectionCalls(entry) {
  const calls = { writes: entry.writes.count, sends: entry.outbound.count, ticks: entry.ticks.count };
  assert.deepEqual(calls, { writes: 0, sends: 0, ticks: 0 }, "回退核对触发了业务写入、消息投递或扫描");
  return calls;
}

function expectOk(reply, label) {
  assert.equal(reply.status, 200, label + " 状态码异常");
  assert.equal(reply.body?.ok, true, label + " 应成功");
  return reply.body;
}

function expectError(reply, label) {
  assert.equal(reply.body?.ok, false, label + " 应被拒绝");
  assert.equal(typeof reply.body?.error?.code, "string", label + " 缺少错误码");
  return { code: reply.body.error.code, status: reply.status };
}

async function previewAndConfirm(entry, token, privateKey, changes, idempotencyKey, label) {
  const call = makeCaller(entry);
  const preview = expectOk(await call(token, "preview_operation", { changes, idempotencyKey }), label + " 预览");
  assert.equal(preview.data.status, "preview");
  assert.ok(Array.isArray(preview.data.changes));
  assert.ok(Array.isArray(preview.data.targets));
  const proof = entry.modules.trust.signPreview(preview.data, privateKey);
  assert.ok(typeof proof === "string" && proof.length >= 24 && proof.length <= 256);
  const confirmed = expectOk(
    await call(token, "confirm_operation", { opId: preview.opId, previewAck: true, proof }),
    label + " 确认",
  );
  assert.equal(confirmed.data.status, "confirmed", label + " 未确认");
  return { opId: preview.opId, preview: preview.data, proof, data: confirmed.data };
}

function normalizeRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) out[key] = typeof value === "bigint" ? Number(value) : value;
  return out;
}

function ledgerFromDb(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => String(row.name)).sort();
  const has = (name) => tables.includes(name);
  const ops = has("operations")
    ? db.prepare("SELECT id,actor,request_key,status,updated,record FROM operations ORDER BY id").all().map((row) => ({
        id: String(row.id),
        actor: String(row.actor),
        requestKey: String(row.request_key),
        status: String(row.status),
        record: JSON.parse(String(row.record)),
      }))
    : [];
  const messages = has("wecom_messages")
    ? db.prepare(
        `SELECT id,account,external_id,event_kind,event_key,event_state,object_kind,object_id,product_id,
          title,body,status,attempts,next_attempt_at,expires_at,link_expires_at,created_at,
          receipt_status,receipt_code,receipt_id,receipt_at,ref
         FROM wecom_messages ORDER BY id`,
      ).all().map(normalizeRow)
    : [];
  const receipts = has("wecom_receipts")
    ? db.prepare("SELECT id,message_id,attempt,transport,status,code,receipt_id,at FROM wecom_receipts ORDER BY message_id,attempt")
      .all().map(normalizeRow)
    : [];
  const quota = has("wecom_quota")
    ? db.prepare("SELECT message_id,attempt,at FROM wecom_quota ORDER BY message_id,attempt").all().map(normalizeRow)
    : [];
  const outbox = has("outbox")
    ? db.prepare("SELECT id,actor,kind,object_id,product_id,created,processed FROM outbox ORDER BY id").all().map(normalizeRow)
    : [];
  const demo = has("demo_state") ? db.prepare("SELECT content FROM demo_state WHERE id=1").get() : undefined;
  const demoContent = String(demo?.content ?? "");
  const rows = demo ? JSON.parse(demoContent) : [];
  const tasks = rows.filter((row) => row.kind === "task").map((row) => ({
    id: row.id,
    deadline: row.deadline,
    assignedTo: row.assignedTo,
    storyId: row.storyId,
    executionId: row.executionId,
    title: row.title,
    deadlineEvents: row.deadlineEvents ?? [],
  }));
  const auditCount = has("audit") ? Number(db.prepare("SELECT COUNT(*) AS n FROM audit").get().n) : 0;
  return { tables, ops, messages, receipts, quota, outbox, demoContent, tasks, auditCount };
}

function coreOf(ledger) {
  return {
    operations: ledger.ops,
    messages: ledger.messages,
    receipts: ledger.receipts,
    quota: ledger.quota,
    outbox: ledger.outbox,
    demo: ledger.demoContent,
  };
}

function assertCoreEqual(before, after, label) {
  assert.deepEqual(coreOf(after), coreOf(before), label);
}

function ledgerSummary(ledger, taskId) {
  const task = ledger.tasks.find((item) => item.id === taskId);
  return {
    operations: ledger.ops.length,
    operationDigest: sha256(JSON.stringify(ledger.ops)),
    messages: ledger.messages.length,
    messageDigest: sha256(JSON.stringify(ledger.messages)),
    messageStates: ledger.messages.map((message) => ({
      event: message.event_kind,
      status: message.status,
      attempts: message.attempts,
      receiptStatus: message.receipt_status,
    })),
    receipts: ledger.receipts.length,
    receiptDigest: sha256(JSON.stringify(ledger.receipts)),
    quota: ledger.quota.length,
    quotaDigest: sha256(JSON.stringify(ledger.quota)),
    outbox: ledger.outbox.length,
    outboxDigest: sha256(JSON.stringify(ledger.outbox)),
    demoDigest: sha256(ledger.demoContent),
    taskCount: ledger.tasks.length,
    createdTaskDeadline: task?.deadline ?? null,
    createdTaskDeadlineEvents: task?.deadlineEvents?.length ?? 0,
  };
}

async function readLedger(stateDir) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(stateDir, "core.sqlite"), { readOnly: true });
  try {
    return ledgerFromDb(db);
  } finally {
    db.close();
  }
}

function taskDetail(reply, expectedDeadline, expectedTitle, label) {
  const body = expectOk(reply, label);
  const task = body.data;
  assert.equal(task.kind, "task");
  assert.equal(task.productId, 1);
  assert.equal(task.storyId, 101);
  assert.equal(task.executionId, 11);
  assert.equal(task.assignedTo, "alice");
  assert.equal(task.deadline, expectedDeadline);
  assert.equal(task.title, expectedTitle);
  return task;
}

function assertEvidenceSafe(evidence, forbiddenValues) {
  const user = userInfo().username;
  const host = hostname();
  const visit = (value, key) => {
    if (typeof value === "string") {
      assert.ok(!value.includes("/") && !value.includes("\\"), `证据包含路径: ${key}`);
      assert.ok(!/[A-Za-z]:/.test(value), `证据包含盘符: ${key}`);
      assert.ok(!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(value), `证据包含私钥标记: ${key}`);
      for (const forbidden of forbiddenValues) {
        if (typeof forbidden === "string" && forbidden.length >= 4) {
          assert.ok(!value.includes(forbidden), `证据包含禁止内容: ${key}`);
        }
      }
      if (user.length >= 3) assert.ok(!value.toLowerCase().includes(user.toLowerCase()), `证据包含本机账号: ${key}`);
      if (host.length >= 3) assert.ok(!value.toLowerCase().includes(host.toLowerCase()), `证据包含主机名: ${key}`);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${key}[${index}]`));
    } else if (value && typeof value === "object") {
      for (const [childKey, childValue] of Object.entries(value)) visit(childValue, `${key}.${childKey}`);
    }
  };
  visit(evidence, "evidence");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args.some((arg) => !arg || arg.startsWith("-"))) {
    console.error("用法: node ops/package/upgrade.mjs <首轮Core双包目录> <第二轮Core双包目录>");
    process.exitCode = 1;
    return;
  }
  const firstDir = resolve(args[0]);
  const firstStat = existsSync(firstDir) ? lstatSync(firstDir) : null;
  if (!firstStat) {
    console.error("首轮 Core 双包目录不存在，未读取任何旧候选");
    process.exitCode = 1;
    return;
  }
  if (firstStat.isSymbolicLink() || !firstStat.isDirectory()) {
    console.error("首轮 Core 双包目录无效，未读取任何旧候选");
    process.exitCode = 1;
    return;
  }
  const secondDir = resolve(args[1]);
  if (!existsSync(secondDir)) {
    console.error("第二轮 Core 双包目录不存在");
    process.exitCode = 1;
    return;
  }
  const secondStat = lstatSync(secondDir);
  if (secondStat.isSymbolicLink() || !secondStat.isDirectory()) {
    console.error("第二轮 Core 双包目录无效");
    process.exitCode = 1;
    return;
  }

  const originalNow = Date.now;
  const originalFetch = globalThis.fetch;
  const active = new Set();
  const secrets = [];
  const forbidden = [firstDir, secondDir, PROJECT_ROOT, WORKER_ROOT];
  let workDir;
  let networkAttempts = 0;

  try {
    delete process.env.OZT_WECOM_SECRET_FILE;
    Date.now = () => FIXED_NOW;
    globalThis.fetch = async () => {
      networkAttempts += 1;
      throw new Error("升级演练禁止外部访问");
    };
    const { verifyCandidate } = await import("./build.mjs");
    verifyCandidate(firstDir);
    verifyCandidate(secondDir);
    const firstDigestBefore = treeSummary(firstDir).digest;
    const secondDigestBefore = treeSummary(secondDir).digest;

    mkdirSync(WORKER_ROOT, { recursive: true });
    const rootStat = lstatSync(WORKER_ROOT);
    assert.ok(rootStat.isDirectory() && !rootStat.isSymbolicLink());
    workDir = mkdtempSync(join(WORKER_ROOT, "upgrade-"));
    forbidden.push(workDir);

    const first = await prepareCandidate(firstDir, "first", workDir, verifyCandidate);
    const second = await prepareCandidate(secondDir, "second", workDir, verifyCandidate);

    // ---------- 第一轮：旧契约支持的创建与改期 ----------
    const stateDir = join(workDir, "state");
    first.modules.config.provision(stateDir, 0, undefined, "simulated");
    configureSimulatedSettings(stateDir);
    const alice = JSON.parse(readFileSync(join(stateDir, "clients", "alice.json"), "utf8"));
    const bob = JSON.parse(readFileSync(join(stateDir, "clients", "bob.json"), "utf8"));
    const aliceApprover = JSON.parse(readFileSync(join(stateDir, "approvers", "alice.json"), "utf8"));
    assert.equal(alice.account, "alice");
    assert.equal(bob.account, "bob");
    assert.equal(aliceApprover.account, "alice");
    assert.ok(alice.token && bob.token && aliceApprover.privateKey);
    secrets.push(alice.token, bob.token, aliceApprover.privateKey);

    const r1 = await openChecked(first.modules, stateDir, active);
    r1.modules = first.modules;
    const callR1 = makeCaller(r1);
    const createTitle = "升级演练任务";
    const createChange = {
      kind: "task.create",
      storyId: 101,
      executionId: 11,
      assignedTo: "alice",
      deadline: DEADLINE_CREATE,
      title: createTitle,
    };
    const createOp = await previewAndConfirm(
      r1, alice.token, aliceApprover.privateKey, [createChange],
      `upgrade-r1-create-${randomUUID()}`, "首轮创建",
    );
    const createStep = createOp.data.steps[0];
    assert.equal(createStep.kind, "task.create");
    assert.equal(createStep.status, "confirmed");
    assert.ok(Number.isInteger(createStep.id) && createStep.id >= 1);
    const taskId = createStep.id;
    const createReceipt = expectOk(await callR1(alice.token, "get_operation", { opId: createOp.opId }), "首轮创建回执");
    assert.equal(createReceipt.data.status, "confirmed");
    assert.deepEqual(createReceipt.data.steps, createOp.data.steps);

    const moveBase = { kind: "task.reschedule", taskId, deadline: DEADLINE_ROUND1 };
    const moveChange = first.contract.reasonRequired ? { ...moveBase, reason: "首轮升级演练改期" } : moveBase;
    const reschedule1 = await previewAndConfirm(
      r1, alice.token, aliceApprover.privateKey, [moveChange],
      `upgrade-r1-move-${randomUUID()}`, "首轮改期",
    );
    const moveStep = reschedule1.data.steps[0];
    assert.equal(moveStep.kind, "task.reschedule");
    assert.equal(moveStep.status, "confirmed");
    assert.equal(moveStep.id, taskId);
    const moveReceipt = expectOk(await callR1(alice.token, "get_operation", { opId: reschedule1.opId }), "首轮改期回执");
    assert.equal(moveReceipt.data.status, "confirmed");
    assert.deepEqual(moveReceipt.data.steps, reschedule1.data.steps);
    taskDetail(await callR1(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND1, createTitle, "首轮任务详情");
    assert.equal(r1.writes.count, 2);
    secrets.push(createOp.proof, reschedule1.proof);

    const tick1 = await r1.service.channel.tick();
    assert.equal(tick1.sent, 1);
    assert.equal(tick1.accepted, 1);
    assert.equal(r1.outbound.count, 1);
    const listed1 = expectOk(await callR1(alice.token, "list_notifications", { page: 1, limit: 50 }), "首轮消息");
    assert.equal(listed1.data.items.length, 1);
    const oldItem = structuredClone(listed1.data.items[0]);
    assert.equal(oldItem.event, "task_rescheduled");
    assert.equal(oldItem.objectId, taskId);
    assert.equal(oldItem.deadline, DEADLINE_ROUND1);
    assert.equal(oldItem.status, "accepted");
    assert.equal(oldItem.receipt.status, "accepted");
    assert.ok(oldItem.receipt.receiptId);
    secrets.push(oldItem.ref, oldItem.receipt.receiptId);
    const r1OpenLedger = ledgerFromDb(r1.service.store.db);
    assert.equal(r1OpenLedger.messages.length, 1);
    assert.equal(r1OpenLedger.receipts.length, 1);
    assert.equal(r1OpenLedger.quota.length, 1);
    assert.equal(r1OpenLedger.messages[0].event_kind, "task_rescheduled");
    assert.equal(r1OpenLedger.messages[0].status, "accepted");
    assert.equal(r1OpenLedger.messages[0].attempts, 1);
    await closeChecked(r1, active);
    const round1Ledger = await readLedger(stateDir);
    assertCoreEqual(r1OpenLedger, round1Ledger, "首轮关闭后状态应完整");
    const round1Summary = ledgerSummary(round1Ledger, taskId);

    const snapshotRoot = join(workDir, "snapshot");
    mkdirSync(snapshotRoot);
    const snapshotApp = join(snapshotRoot, "app");
    const snapshotState = join(snapshotRoot, "state");
    copyTree(first.coreAppDir, snapshotApp);
    await backupStoppedState(stateDir, snapshotState);
    const snapAppSummary = treeSummary(snapshotApp);
    const snapStateSummary = treeSummary(snapshotState);
    assert.equal(snapAppSummary.digest, treeSummary(first.coreAppDir).digest);
    assert.equal(snapStateSummary.digest, treeSummary(stateDir).digest);

    // ---------- 第二轮：同状态目录新包打开 ----------
    const r2 = await openChecked(second.modules, stateDir, active);
    r2.modules = second.modules;
    const callR2 = makeCaller(r2);
    const ledgerAtOpen2 = ledgerFromDb(r2.service.store.db);
    assertCoreEqual(round1Ledger, ledgerAtOpen2, "升级打开不得改写既有台账");

    taskDetail(await callR2(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND1, createTitle, "升级后任务详情");
    const story = expectOk(await callR2(alice.token, "get_detail", { kind: "story", id: 101 }), "升级后需求详情");
    assert.equal(story.data.kind, "story");
    assert.equal(story.data.id, 101);
    const tasksQ = expectOk(await callR2(alice.token, "query_tasks", { storyId: 101, page: 1, limit: 200 }), "升级后任务查询");
    assert.ok(Array.isArray(tasksQ.data.items));
    assert.equal(tasksQ.data.items.filter((task) => task.id === taskId).length, 1);

    const oldOps = [
      { kind: "task.create", opId: createOp.opId, baseline: createReceipt.data, proof: createOp.proof },
      { kind: "task.reschedule", opId: reschedule1.opId, baseline: moveReceipt.data, proof: reschedule1.proof },
    ];
    const oldOperationEvidence = [];
    for (const oldOp of oldOps) {
      const again = expectOk(await callR2(alice.token, "get_operation", { opId: oldOp.opId }), "升级后旧回执");
      assert.deepEqual(again.data, oldOp.baseline);
      const before = ledgerFromDb(r2.service.store.db);
      const writesBefore = r2.writes.count;
      const outboundBefore = r2.outbound.count;
      const replay = expectOk(
        await callR2(alice.token, "confirm_operation", { opId: oldOp.opId, previewAck: true, proof: oldOp.proof }),
        "升级后重放",
      );
      assert.equal(replay.data.status, "confirmed");
      assert.equal(replay.data.digest, oldOp.baseline.digest);
      assert.deepEqual(replay.data.steps, oldOp.baseline.steps);
      const after = ledgerFromDb(r2.service.store.db);
      assertCoreEqual(before, after, "重放不得重复写");
      assert.equal(r2.writes.count, writesBefore);
      assert.equal(r2.outbound.count, outboundBefore);
      oldOperationEvidence.push({
        kind: oldOp.kind,
        status: "confirmed",
        receiptUnchanged: true,
        replayStatus: replay.data.status,
        replayWrites: r2.writes.count - writesBefore,
      });
    }
    assert.equal(r2.writes.count, 0);
    const ledgerAfterReplay = ledgerFromDb(r2.service.store.db);
    assertCoreEqual(round1Ledger, ledgerAfterReplay, "升级重放后既有状态完整");
    const listed2 = expectOk(await callR2(alice.token, "list_notifications", { page: 1, limit: 50 }), "升级后消息");
    assert.equal(listed2.data.items.length, 1);
    const item2 = listed2.data.items[0];
    for (const field of ["ref", "event", "objectId", "deadline", "status", "productId"]) {
      assert.equal(item2[field], oldItem[field], "升级后旧消息字段变化: " + field);
    }
    assert.equal(item2.receipt.status, oldItem.receipt.status);
    assert.equal(item2.receipt.receiptId, oldItem.receipt.receiptId);
    assert.equal(item2.receipt.at, oldItem.receipt.at);
    const opened = expectOk(await callR2(alice.token, "open_link", { ref: item2.ref }), "升级后旧链接");
    assert.equal(opened.data.id, taskId);
    assert.equal(opened.data.deadline, DEADLINE_ROUND1);

    const repeated = [];
    const ledgerBeforeTicks = ledgerFromDb(r2.service.store.db);
    for (let index = 0; index < 2; index += 1) {
      const tick = await r2.service.channel.tick();
      repeated.push({ sent: tick.sent, accepted: tick.accepted, generated: tick.generated });
      assert.equal(tick.sent, 0);
      assert.equal(tick.accepted, 0);
    }
    assert.equal(r2.outbound.count, 0);
    const ledgerAfterTicks = ledgerFromDb(r2.service.store.db);
    assertCoreEqual(ledgerBeforeTicks, ledgerAfterTicks, "重复 tick 不得改变消息台账");

    // ---------- 新契约改期：必填原因、授权与限额停发 ----------
    let missingReasonRejected = false;
    let missingReasonCode = null;
    if (second.contract.reasonRequired) {
      const missing = await callR2(alice.token, "preview_operation", {
        idempotencyKey: `upgrade-r2-missing-${randomUUID()}`,
        changes: [{ kind: "task.reschedule", taskId, deadline: DEADLINE_ROUND2 }],
      });
      const err = expectError(missing, "缺少原因改期");
      assert.equal(err.code, "INVALID_INPUT");
      missingReasonRejected = true;
      missingReasonCode = err.code;
    }
    const noReasonChange = { kind: "task.reschedule", taskId, deadline: DEADLINE_ROUND2 };
    const withReasonChange = { ...noReasonChange, reason: "升级演练排期复核" };
    const activeChange = second.contract.reasonRequired ? withReasonChange : noReasonChange;
    const bobProbe = await callR2(bob.token, "preview_operation", {
      idempotencyKey: `upgrade-r2-bob-${randomUUID()}`,
      changes: [activeChange],
    });
    const bobErr = expectError(bobProbe, "非责任人改期");
    assert.ok(["NOT_TASK_OWNER", "FORBIDDEN", "UNAUTHORIZED"].includes(bobErr.code));

    const serverPath = join(stateDir, "server.json");
    const originalServer = readFileSync(serverPath, "utf8");
    const serverObj = JSON.parse(originalServer);
    const alicePersonal = serverObj.users.find((user) => user.account === "alice" && user.purpose === "personal");
    assert.ok(alicePersonal && Array.isArray(alicePersonal.grants));
    let grantChanged = false;
    for (const grant of alicePersonal.grants) {
      if (Array.isArray(grant.actions) && grant.actions.includes("task.reschedule")) {
        grant.actions = grant.actions.filter((action) => action !== "task.reschedule");
        grantChanged = true;
      }
    }
    assert.ok(grantChanged, "未找到可撤销的改期授权");
    writeFileSync(serverPath, JSON.stringify(serverObj, null, 2) + "\n", "utf8");
    let revokedCode = null;
    try {
      const revoked = await callR2(alice.token, "preview_operation", {
        idempotencyKey: `upgrade-r2-revoked-${randomUUID()}`,
        changes: [activeChange],
      });
      const err = expectError(revoked, "撤权后改期");
      revokedCode = err.code;
      assert.ok(["FORBIDDEN", "UNAUTHORIZED", "NOT_TASK_OWNER"].includes(err.code));
    } finally {
      writeFileSync(serverPath, originalServer, "utf8");
    }
    assert.equal(readFileSync(serverPath, "utf8"), originalServer);

    const writesBeforeNew = r2.writes.count;
    const reschedule2 = await previewAndConfirm(
      r2, alice.token, aliceApprover.privateKey, [activeChange],
      `upgrade-r2-move-${randomUUID()}`, "第二轮改期",
    );
    assert.equal(r2.writes.count, writesBeforeNew + 1);
    const newStep = reschedule2.data.steps[0];
    assert.equal(newStep.kind, "task.reschedule");
    assert.equal(newStep.status, "confirmed");
    assert.equal(newStep.id, taskId);
    let actionIdPresent = false;
    let commentStatus = null;
    if (second.contract.reasonRequired) {
      assert.ok(Number.isInteger(newStep.actionId) && newStep.actionId >= 1, "缺少改期操作编号");
      assert.equal(newStep.commentStatus, "accepted");
      actionIdPresent = true;
      commentStatus = newStep.commentStatus;
    }
    secrets.push(reschedule2.proof);
    const newReceipt = expectOk(await callR2(alice.token, "get_operation", { opId: reschedule2.opId }), "第二轮改期回执");
    assert.equal(newReceipt.data.status, "confirmed");
    assert.deepEqual(newReceipt.data.steps, reschedule2.data.steps);
    taskDetail(await callR2(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND2, createTitle, "第二轮任务详情");
    const ledgerAfterNew = ledgerFromDb(r2.service.store.db);
    assert.equal(ledgerAfterNew.ops.length, round1Ledger.ops.length + 1);
    assert.equal(ledgerAfterNew.outbox.length, ledgerAfterTicks.outbox.length + 1);

    const quotaTick = await r2.service.channel.tick();
    assert.equal(quotaTick.sent, 0);
    assert.equal(quotaTick.accepted, 0);
    assert.ok(quotaTick.gaps.includes("QUOTA_STOPPED"), "限额停发缺口缺失");
    assert.equal(r2.outbound.count, 0);
    const ledgerAfterQuotaTick = ledgerFromDb(r2.service.store.db);
    assert.equal(ledgerAfterQuotaTick.messages.length, 2);
    const pendingNew = ledgerAfterQuotaTick.messages.find((message) => message.status === "pending");
    assert.ok(pendingNew);
    assert.equal(pendingNew.event_kind, "task_rescheduled");
    assert.equal(pendingNew.object_id, taskId);
    assert.equal(pendingNew.attempts, 0);
    assert.equal(pendingNew.receipt_status, null);
    assert.equal(ledgerAfterQuotaTick.receipts.length, 1);
    assert.equal(ledgerAfterQuotaTick.quota.length, 1);

    const settingsPath = join(stateDir, "wecom.json");
    const settingsObj = JSON.parse(readFileSync(settingsPath, "utf8"));
    settingsObj.limits.quota.max = 2;
    writeFileSync(settingsPath, JSON.stringify(settingsObj, null, 2) + "\n", "utf8");
    const releaseTick = await r2.service.channel.tick();
    assert.equal(releaseTick.sent, 1);
    assert.equal(releaseTick.accepted, 1);
    assert.equal(r2.outbound.count, 1);
    const ledgerAfterRelease = ledgerFromDb(r2.service.store.db);
    assert.equal(ledgerAfterRelease.messages.length, 2);
    assert.ok(ledgerAfterRelease.messages.every((message) => message.status === "accepted"));
    assert.equal(ledgerAfterRelease.receipts.length, 2);
    assert.equal(ledgerAfterRelease.quota.length, 2);
    const listedAfter = expectOk(await callR2(alice.token, "list_notifications", { page: 1, limit: 50 }), "第二轮消息");
    assert.equal(listedAfter.data.items.length, 1);
    const newItem = listedAfter.data.items.find((item) => item.deadline === DEADLINE_ROUND2 && item.objectId === taskId);
    assert.ok(newItem);
    assert.equal(newItem.event, "task_rescheduled");
    assert.equal(newItem.status, "accepted");
    assert.equal(newItem.receipt.status, "accepted");
    assert.ok(newItem.receipt.receiptId);
    secrets.push(newItem.ref, newItem.receipt.receiptId);
    const oldRowAfter = ledgerAfterRelease.messages.find((message) => message.id === round1Ledger.messages[0].id);
    assert.ok(oldRowAfter, "历史消息行不得丢失");
    assert.equal(oldRowAfter.ref, round1Ledger.messages[0].ref);
    assert.equal(oldRowAfter.status, "accepted");
    assert.equal(oldRowAfter.receipt_id, round1Ledger.messages[0].receipt_id);
    assert.equal(oldRowAfter.receipt_status, "accepted");
    await closeChecked(r2, active);

    // ---------- 撤权 ----------
    const serverAfter = JSON.parse(readFileSync(serverPath, "utf8"));
    const usersBefore = serverAfter.users.length;
    serverAfter.users = serverAfter.users.filter((user) => !(user.account === "alice" && user.purpose === "recipient"));
    assert.ok(serverAfter.users.length < usersBefore);
    writeFileSync(serverPath, JSON.stringify(serverAfter, null, 2) + "\n", "utf8");
    const r2Revoked = await openChecked(second.modules, stateDir, active);
    r2Revoked.modules = second.modules;
    const callRev = makeCaller(r2Revoked);
    const listedRev = expectOk(await callRev(alice.token, "list_notifications", { page: 1, limit: 50 }), "撤权后消息");
    assert.equal(listedRev.data.items.length, 0);
    assert.ok(listedRev.gaps.includes("RECIPIENT_UNAVAILABLE"));
    const ledgerBeforeRevTick = ledgerFromDb(r2Revoked.service.store.db);
    const revTick = await r2Revoked.service.channel.tick();
    assert.equal(revTick.sent, 0);
    assert.equal(revTick.accepted, 0);
    assert.equal(r2Revoked.outbound.count, 0);
    assert.ok(revTick.gaps.includes("RECIPIENT_UNAVAILABLE"));
    const ledgerAfterRevTick = ledgerFromDb(r2Revoked.service.store.db);
    assertCoreEqual(ledgerBeforeRevTick, ledgerAfterRevTick, "撤权 tick 不得改台账");
    taskDetail(await callRev(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND2, createTitle, "撤权后业务详情");
    await closeChecked(r2Revoked, active);
    const liveLedger = await readLedger(stateDir);
    const liveSummary = ledgerSummary(liveLedger, taskId);

    const hasRecipient = (dir) =>
      JSON.parse(readFileSync(join(dir, "server.json"), "utf8")).users.some(
        (user) => user.account === "alice" && user.purpose === "recipient",
      );
    const snapshotHasRecipient = hasRecipient(snapshotState);
    const liveHasRecipient = hasRecipient(stateDir);
    assert.equal(snapshotHasRecipient, true);
    assert.equal(liveHasRecipient, false);

    // ---------- 原 app + state 的隔离快照恢复 ----------
    const restoreRoot = join(workDir, "restore-original");
    mkdirSync(restoreRoot);
    const restoreApp = join(restoreRoot, "app");
    const restoreState = join(restoreRoot, "state");
    copyTree(snapshotApp, restoreApp);
    copyTree(snapshotState, restoreState);
    assert.equal(treeSummary(restoreApp).digest, snapAppSummary.digest);
    assert.equal(treeSummary(restoreState).digest, snapStateSummary.digest);
    const restoredModules = await loadPackage(restoreApp);
    const restoredEntry = await openChecked(restoredModules, restoreState, active);
    restoredEntry.modules = restoredModules;
    const callRestore = makeCaller(restoredEntry);
    taskDetail(await callRestore(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND1, createTitle, "快照恢复任务");
    for (const oldOp of oldOps) {
      const restoredReceipt = expectOk(await callRestore(alice.token, "get_operation", { opId: oldOp.opId }), "快照恢复回执");
      assert.equal(restoredReceipt.data.status, oldOp.baseline.status);
      assert.equal(restoredReceipt.data.digest, oldOp.baseline.digest);
      assert.deepEqual(restoredReceipt.data.steps, oldOp.baseline.steps);
    }
    const listedRestore = expectOk(await callRestore(alice.token, "list_notifications", { page: 1, limit: 50 }), "快照恢复消息");
    assert.equal(listedRestore.data.items.length, 1);
    assert.equal(listedRestore.data.items[0].ref, oldItem.ref);
    assert.equal(listedRestore.data.items[0].deadline, DEADLINE_ROUND1);
    const ledgerBeforeRestoreTick = ledgerFromDb(restoredEntry.service.store.db);
    const restoreTick = await restoredEntry.service.channel.tick();
    assert.equal(restoreTick.sent, 0);
    assert.equal(restoreTick.accepted, 0);
    assert.equal(restoredEntry.outbound.count, 0);
    const ledgerAfterRestoreTick = ledgerFromDb(restoredEntry.service.store.db);
    assertCoreEqual(ledgerBeforeRestoreTick, ledgerAfterRestoreTick, "快照恢复 tick 不得改台账");
    assertCoreEqual(round1Ledger, ledgerAfterRestoreTick, "快照恢复应为第一轮基线");
    await closeChecked(restoredEntry, active);
    const restoredLedger = await readLedger(restoreState);
    const restoredSummary = ledgerSummary(restoredLedger, taskId);
    assert.deepEqual(restoredSummary, round1Summary);
    assert.equal(treeSummary(snapshotApp).digest, snapAppSummary.digest);
    assert.equal(treeSummary(snapshotState).digest, snapStateSummary.digest);

    const delta = {
      newReceipt: liveLedger.receipts.length > round1Ledger.receipts.length,
      newQuota: liveLedger.quota.length > round1Ledger.quota.length,
      newMessage: liveLedger.messages.length > round1Ledger.messages.length,
      newOperation: liveLedger.ops.length > round1Ledger.ops.length,
      newBusinessWrite: liveSummary.createdTaskDeadline !== round1Summary.createdTaskDeadline,
      revocationPresent: snapshotHasRecipient && !liveHasRecipient,
    };
    assert.deepEqual(delta, {
      newReceipt: true,
      newQuota: true,
      newMessage: true,
      newOperation: true,
      newBusinessWrite: true,
      revocationPresent: true,
    });
    assert.ok(liveLedger.ops.some((op) => op.id === reschedule2.opId));
    assert.ok(!round1Ledger.ops.some((op) => op.id === reschedule2.opId));

    const liveStateSummary = treeSummary(stateDir);
    const latestBackup = join(workDir, "latest-backup");
    await backupStoppedState(stateDir, latestBackup);
    assert.deepEqual(treeSummary(latestBackup), liveStateSummary);
    await assert.rejects(() => backupStoppedState(snapshotState, stateDir), { code: "EEXIST" });
    assert.deepEqual(treeSummary(stateDir), liveStateSummary, "旧快照不得覆盖最新状态");

    // ---------- 用最新备份的独立副本检查旧应用 ----------
    const rollbackRoot = join(workDir, "rollback-latest");
    mkdirSync(rollbackRoot);
    const rollbackApp = join(rollbackRoot, "app");
    const rollbackState = join(rollbackRoot, "state");
    copyTree(snapshotApp, rollbackApp);
    copyTree(latestBackup, rollbackState);
    assert.equal(treeSummary(rollbackApp).digest, snapAppSummary.digest);
    assert.deepEqual(treeSummary(rollbackState), liveStateSummary);
    const rollbackModules = await loadPackage(rollbackApp);
    const rb = await openChecked(rollbackModules, rollbackState, active, { inspectOnly: true });
    const callRb = makeCaller(rb);
    taskDetail(await callRb(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND2, createTitle, "回退应用读取最新任务");
    for (const oldOp of oldOps) {
      const rbReceipt = expectOk(await callRb(alice.token, "get_operation", { opId: oldOp.opId }), "回退应用读取旧回执");
      assert.equal(rbReceipt.data.status, oldOp.baseline.status);
      assert.equal(rbReceipt.data.digest, oldOp.baseline.digest);
      assert.deepEqual(rbReceipt.data.steps, oldOp.baseline.steps);
    }
    const rbListed = expectOk(await callRb(alice.token, "list_notifications", { page: 1, limit: 50 }), "回退应用撤权消息");
    assert.equal(rbListed.data.items.length, 0);
    assert.ok(rbListed.gaps.includes("RECIPIENT_UNAVAILABLE"));
    const rollbackClient = { invoke: (name, input) => callRb(alice.token, name, input) };
    let newOpCode = null;
    try {
      const receipt = await getOperation(rollbackClient, reschedule2.opId);
      assert.deepEqual(receipt, newReceipt.data);
    } catch (error) {
      if (error?.code !== "OUTPUT_SCHEMA") throw error;
      newOpCode = error.code;
    }
    const newOpReadable = newOpCode === null;
    await closeChecked(rb, active);
    const oldInspection = inspectionCalls(rb);
    assertCoreEqual(liveLedger, await readLedger(rollbackState), "旧应用核对不得改台账");

    const recoveryState = join(workDir, "recover-latest-state");
    copyTree(latestBackup, recoveryState);
    assert.deepEqual(treeSummary(recoveryState), liveStateSummary);
    const recovered = await openChecked(second.modules, recoveryState, active, { inspectOnly: true });
    const callRecovered = makeCaller(recovered);
    const recoveredReceipt = expectOk(await callRecovered(alice.token, "get_operation", { opId: reschedule2.opId }), "匹配应用读取最新回执");
    assert.deepEqual(recoveredReceipt.data, newReceipt.data);
    taskDetail(await callRecovered(alice.token, "get_detail", { kind: "task", id: taskId }), DEADLINE_ROUND2, createTitle, "匹配应用读取最新任务");
    const recoveredNotices = expectOk(await callRecovered(alice.token, "list_notifications", { page: 1, limit: 50 }), "匹配应用核对撤权");
    assert.equal(recoveredNotices.data.items.length, 0);
    assert.ok(recoveredNotices.gaps.includes("RECIPIENT_UNAVAILABLE"));
    await closeChecked(recovered, active);
    const recoveryInspection = inspectionCalls(recovered);
    assertCoreEqual(liveLedger, await readLedger(recoveryState), "匹配应用核对不得改台账");
    assert.deepEqual(treeSummary(latestBackup), liveStateSummary, "核对不得改写最新备份");
    assert.deepEqual(treeSummary(stateDir), liveStateSummary, "核对不得改写最新状态");

    const firstDigestAfter = treeSummary(firstDir).digest;
    const secondDigestAfter = treeSummary(secondDir).digest;
    assert.equal(firstDigestAfter, firstDigestBefore);
    assert.equal(secondDigestAfter, secondDigestBefore);
    assert.equal(treeSummary(snapshotState).digest, snapStateSummary.digest);
    assert.equal(treeSummary(snapshotApp).digest, snapAppSummary.digest);
    assert.equal(networkAttempts, 0);

    const evidence = {
      format: 1,
      result: "passed",
      mode: "synthetic",
      channel: "simulated",
      networkBlocked: true,
      networkAttempts: 0,
      fixedSyntheticTime: true,
      candidates: {
        first: first.evidence,
        second: second.evidence,
        sourceCandidatesUnchanged: true,
      },
      settings: {
        subscriptions: ["task_rescheduled"],
        quietConfigured: true,
        quietActiveAtRun: false,
        quotaWindowSafe: true,
        quotaInitialMax: 1,
        quotaRaisedTo: 2,
      },
      round1: {
        provisioned: true,
        contract: first.contract.name,
        createOperation: { status: "confirmed", writes: 1, stepKind: "task.create" },
        rescheduleOperation: {
          status: "confirmed",
          writes: 1,
          stepKind: "task.reschedule",
          reasonRequired: first.contract.reasonRequired,
        },
        receiptVerified: true,
        task: { id: taskId, storyId: 101, executionId: 11, deadline: DEADLINE_ROUND1 },
        tick: { sent: tick1.sent, accepted: tick1.accepted, outbound: 1 },
        messages: round1Ledger.messages.length,
        receipts: round1Ledger.receipts.length,
        quota: round1Ledger.quota.length,
        notificationVisible: true,
        gracefulClose: true,
        stateSummary: round1Summary,
        backup: {
          verified: true,
          appDigest: snapAppSummary.digest,
          appFiles: snapAppSummary.files,
          appBytes: snapAppSummary.bytes,
          stateDigest: snapStateSummary.digest,
          stateFiles: snapStateSummary.files,
          stateBytes: snapStateSummary.bytes,
        },
      },
      round2: {
        sameStateReused: true,
        oldObjects: { taskMatched: true, storyMatched: true, queryIncludesTask: true },
        oldOperations: oldOperationEvidence,
        replayZeroWrite: true,
        retained: {
          messagesBefore: round1Ledger.messages.length,
          messagesAfter: ledgerAfterReplay.messages.length,
          receiptsBefore: round1Ledger.receipts.length,
          receiptsAfter: ledgerAfterReplay.receipts.length,
          quotaBefore: round1Ledger.quota.length,
          quotaAfter: ledgerAfterReplay.quota.length,
          messageDigestMatched: sha256(JSON.stringify(round1Ledger.messages)) === sha256(JSON.stringify(ledgerAfterReplay.messages)),
          receiptDigestMatched: sha256(JSON.stringify(round1Ledger.receipts)) === sha256(JSON.stringify(ledgerAfterReplay.receipts)),
          quotaDigestMatched: sha256(JSON.stringify(round1Ledger.quota)) === sha256(JSON.stringify(ledgerAfterReplay.quota)),
          notificationMatched: true,
          oldLinkOpened: true,
        },
        repeatedTick: { runs: repeated.length, results: repeated, outbound: 0, ledgerUnchanged: true },
        newContract: {
          reasonRequired: second.contract.reasonRequired,
          missingReasonRejected,
          missingReasonCode,
          unauthorizedRejected: true,
          unauthorizedCode: bobErr.code,
          actionRevocationRejected: true,
          actionRevocationCode: revokedCode,
          actionIdPresent,
          commentStatus,
        },
        newReschedule: { status: "confirmed", writes: 1, deadline: DEADLINE_ROUND2, receiptVerified: true },
        quotaStop: {
          blocked: true,
          gaps: quotaTick.gaps.filter((gap) => typeof gap === "string"),
          sent: quotaTick.sent,
          accepted: quotaTick.accepted,
          outbound: 0,
          pendingMessages: ledgerAfterQuotaTick.messages.filter((message) => message.status === "pending").length,
          receiptsAfter: ledgerAfterQuotaTick.receipts.length,
          quotaAfter: ledgerAfterQuotaTick.quota.length,
        },
        quotaReleased: {
          sent: releaseTick.sent,
          accepted: releaseTick.accepted,
          outbound: 1,
          messages: ledgerAfterRelease.messages.length,
          receipts: ledgerAfterRelease.receipts.length,
          quota: ledgerAfterRelease.quota.length,
          oldNotificationPreserved: true,
          newNotificationAccepted: true,
        },
        gracefulClose: true,
      },
      revocation: {
        snapshotHadRecipient: snapshotHasRecipient,
        liveHasRecipient,
        notificationsHidden: true,
        gaps: listedRev.gaps.filter((gap) => typeof gap === "string"),
        tickNoOutbound: true,
        businessReadable: true,
        ledgerUnchanged: true,
      },
      liveState: liveSummary,
      snapshotRestore: {
        isolated: true,
        snapshotAppDigestMatched: true,
        snapshotStateDigestMatched: true,
        restoredMatchesRound1: true,
        restoredTickNoOutbound: true,
        restoredOldOperationsVerified: true,
        restoredNotificationPresent: true,
        oldSnapshotDirectOverwriteRejected: true,
        reasonCode: "LIVE_STATE_HAS_POST_SNAPSHOT_CHANGES",
        snapshotLedger: round1Summary,
        liveLedger: liveSummary,
        delta,
      },
      rollback: {
        scope: "synthetic-only",
        latestStatePreserved: true,
        oldAppMatchesRound1: true,
        opened: true,
        latestBusinessReadable: true,
        oldOperationsReadable: true,
        newOperationReadable: newOpReadable,
        newOperationErrorCode: newOpCode,
        limitationCode: newOpReadable ? "NONE" : "OLD_PACKAGE_RESULT_SCHEMA",
        blocked: !newOpReadable,
        revocationEnforced: true,
        ledgerPreserved: true,
        inspectionCalls: oldInspection,
        latestBackup: { verified: true, stateDigest: liveStateSummary.digest, untouched: true },
        matchingPackageRecovery: {
          isolated: true,
          newOperationReadable: true,
          latestBusinessReadable: true,
          revocationEnforced: true,
          ledgerPreserved: true,
          inspectionCalls: recoveryInspection,
        },
      },
      safety: {
        wroteOutsideWorker: false,
        usedExistingState: false,
        nativeAccess: false,
        networkAccess: false,
        externalAccess: false,
        artifactsModified: false,
        sourceCandidatesUnchanged: true,
        oldSnapshotAssetsPreserved: true,
        liveStatePreserved: true,
        tempCopiesCleaned: true,
      },
    };
    for (const secret of secrets) if (typeof secret === "string" && secret.length >= 4) forbidden.push(secret);
    assertEvidenceSafe(evidence, forbidden);
    cleanupWorkDir(workDir, "evidence.json");
    const evidencePath = join(workDir, "evidence.json");
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
    console.log(relative(PROJECT_ROOT, evidencePath).split(sep).join("/"));
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    for (const secret of secrets) {
      if (typeof secret === "string" && secret.length >= 4) message = message.split(secret).join("[redacted]");
    }
    for (const value of [workDir, firstDir, secondDir, PROJECT_ROOT, WORKER_ROOT].filter(Boolean)) {
      message = message.split(value).join("[path]");
    }
    console.error("升级演练失败: " + message);
    if (workDir) console.error("失败现场保留: " + relative(PROJECT_ROOT, workDir).split(sep).join("/"));
    process.exitCode = 1;
  } finally {
    for (const service of [...active]) {
      try {
        service.app.close();
      } catch {
        // 继续释放其他本次打开的服务
      }
    }
    active.clear();
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
}

await main();
