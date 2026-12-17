import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildCandidate } from "../../ops/package/build.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workRoot = join(root, ".local", "upgrade-worker");
const script = "ops/package/upgrade.mjs";

function tempDir(t, prefix) {
  mkdirSync(workRoot, { recursive: true });
  const dir = mkdtempSync(join(workRoot, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runUpgrade(args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function fileDigest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function assertSafeEvidence(evidence) {
  const user = userInfo().username;
  const host = hostname();
  const visit = (value, key) => {
    if (typeof value === "string") {
      assert.ok(!value.includes("/") && !value.includes("\\"), `证据包含路径: ${key}`);
      assert.ok(!/[A-Za-z]:/.test(value), `证据包含盘符: ${key}`);
      if (user.length >= 3) assert.ok(!value.toLowerCase().includes(user.toLowerCase()), key);
      if (host.length >= 3) assert.ok(!value.toLowerCase().includes(host.toLowerCase()), key);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${key}[${index}]`));
    } else if (value && typeof value === "object") {
      for (const [childKey, child] of Object.entries(value)) visit(child, `${key}.${childKey}`);
    }
  };
  visit(evidence, "evidence");
}

test("首轮目录不存在时先报告且不读取旧候选", (t) => {
  const work = tempDir(t, "missing-");
  const missing = join(work, "absent");
  const result = runUpgrade([missing, missing]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /首轮/);
  assert.ok(!result.stderr.includes("升级演练失败"));
  assert.ok(!existsSync(missing));
  assert.deepEqual(readdirSync(work), []);
});

test("拒绝任何 --lab、地址或多余参数", (t) => {
  const work = tempDir(t, "args-");
  for (const args of [
    ["--lab", ".local/lab"],
    [".local/state", "https://example.invalid", "--lab"],
    [join(work, "one")],
  ]) {
    const result = runUpgrade(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /用法/);
    assert.deepEqual(readdirSync(work), []);
  }
});

test("同版本双包构建到新目录完成升级演练并输出脱敏证据", async (t) => {
  const work = tempDir(t, "candidate-");
  const first = join(work, "first");
  const second = join(work, "second");
  await buildCandidate(first);
  cpSync(first, second, { recursive: true });
  const firstArchiveBefore = fileDigest(join(first, "openzentao-core-1.0.0.tar.gz"));
  const secondArchiveBefore = fileDigest(join(second, "openzentao-core-1.0.0.tar.gz"));

  const result = runUpgrade([first, second]);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.trim();
  assert.match(output, /^\.local\/upgrade-worker\/upgrade-[^/]+\/evidence\.json$/);
  const evidencePath = resolve(root, output);
  const evidenceDir = dirname(evidencePath);
  const insideWorker = relative(workRoot, evidenceDir);
  assert.ok(insideWorker && !insideWorker.startsWith("..") && !isAbsolute(insideWorker));
  t.after(() => rmSync(evidenceDir, { recursive: true, force: true }));

  assert.deepEqual(readdirSync(evidenceDir), ["evidence.json"]);
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  assert.equal(evidence.format, 1);
  assert.equal(evidence.result, "passed");
  assert.equal(evidence.mode, "synthetic");
  assert.equal(evidence.channel, "simulated");
  assert.equal(evidence.networkBlocked, true);
  assert.equal(evidence.networkAttempts, 0);
  assert.equal(evidence.fixedSyntheticTime, true);
  assert.equal(evidence.candidates.first.checksumsVerified, true);
  assert.equal(evidence.candidates.first.licensePathVerified, true);
  assert.equal(evidence.candidates.second.checksumsVerified, true);
  assert.equal(evidence.candidates.second.licensePathVerified, true);
  assert.equal(evidence.candidates.sourceCandidatesUnchanged, true);
  assert.equal(evidence.settings.quietActiveAtRun, false);
  assert.equal(evidence.settings.quotaWindowSafe, true);
  assert.deepEqual(evidence.settings.subscriptions, ["task_rescheduled"]);

  assert.equal(evidence.round1.createOperation.status, "confirmed");
  assert.equal(evidence.round1.rescheduleOperation.status, "confirmed");
  assert.deepEqual(evidence.round1.tick, { sent: 1, accepted: 1, outbound: 1 });
  assert.equal(evidence.round1.messages, 1);
  assert.equal(evidence.round1.receipts, 1);
  assert.equal(evidence.round1.quota, 1);
  assert.equal(evidence.round1.backup.verified, true);
  assert.equal(evidence.round1.gracefulClose, true);

  assert.equal(evidence.round2.sameStateReused, true);
  assert.equal(evidence.round2.replayZeroWrite, true);
  assert.ok(evidence.round2.oldOperations.every((op) => op.receiptUnchanged && op.replayWrites === 0));
  const retained = evidence.round2.retained;
  assert.equal(retained.messagesBefore, 1);
  assert.equal(retained.messagesAfter, 1);
  assert.equal(retained.receiptsAfter, 1);
  assert.equal(retained.quotaAfter, 1);
  assert.equal(retained.messageDigestMatched, true);
  assert.equal(retained.receiptDigestMatched, true);
  assert.equal(retained.quotaDigestMatched, true);
  assert.equal(retained.notificationMatched, true);
  assert.equal(retained.oldLinkOpened, true);

  assert.equal(evidence.round2.repeatedTick.runs, 2);
  assert.equal(evidence.round2.repeatedTick.outbound, 0);
  assert.equal(evidence.round2.repeatedTick.ledgerUnchanged, true);
  assert.equal(evidence.round2.newContract.reasonRequired, true);
  assert.equal(evidence.round2.newContract.missingReasonRejected, true);
  assert.equal(evidence.round2.newContract.missingReasonCode, "INVALID_INPUT");
  assert.equal(evidence.round2.newContract.unauthorizedRejected, true);
  assert.equal(evidence.round2.newContract.actionRevocationRejected, true);
  assert.equal(evidence.round2.newContract.actionIdPresent, true);
  assert.equal(evidence.round2.newContract.commentStatus, "accepted");

  assert.equal(evidence.round2.quotaStop.blocked, true);
  assert.ok(evidence.round2.quotaStop.gaps.includes("QUOTA_STOPPED"));
  assert.equal(evidence.round2.quotaStop.sent, 0);
  assert.equal(evidence.round2.quotaStop.accepted, 0);
  assert.equal(evidence.round2.quotaStop.outbound, 0);
  assert.equal(evidence.round2.quotaStop.pendingMessages, 1);
  assert.equal(evidence.round2.quotaStop.receiptsAfter, 1);
  assert.equal(evidence.round2.quotaStop.quotaAfter, 1);
  assert.equal(evidence.round2.quotaReleased.accepted, 1);
  assert.equal(evidence.round2.quotaReleased.outbound, 1);
  assert.equal(evidence.round2.quotaReleased.messages, 2);
  assert.equal(evidence.round2.quotaReleased.receipts, 2);
  assert.equal(evidence.round2.quotaReleased.quota, 2);

  assert.equal(evidence.revocation.notificationsHidden, true);
  assert.equal(evidence.revocation.tickNoOutbound, true);
  assert.equal(evidence.revocation.businessReadable, true);
  assert.equal(evidence.snapshotRestore.isolated, true);
  assert.equal(evidence.snapshotRestore.restoredMatchesRound1, true);
  assert.equal(evidence.snapshotRestore.restoredTickNoOutbound, true);
  assert.equal(evidence.snapshotRestore.oldSnapshotDirectOverwriteRejected, true);
  assert.deepEqual(evidence.snapshotRestore.delta, {
    newReceipt: true,
    newQuota: true,
    newMessage: true,
    newOperation: true,
    newBusinessWrite: true,
    revocationPresent: true,
  });
  assert.equal(evidence.rollback.scope, "synthetic-only");
  assert.equal(evidence.rollback.latestStatePreserved, true);
  assert.equal(evidence.rollback.opened, true);
  assert.equal(evidence.rollback.latestBusinessReadable, true);
  assert.equal(evidence.rollback.oldOperationsReadable, true);
  assert.equal(evidence.rollback.newOperationReadable, true);
  assert.equal(evidence.rollback.newOperationErrorCode, null);
  assert.equal(evidence.rollback.blocked, false);
  assert.equal(evidence.rollback.revocationEnforced, true);
  assert.equal(evidence.rollback.ledgerPreserved, true);
  const noSideEffects = { writes: 0, sends: 0, ticks: 0 };
  assert.deepEqual(evidence.rollback.inspectionCalls, noSideEffects);
  assert.equal(evidence.rollback.latestBackup.verified, true);
  assert.equal(evidence.rollback.latestBackup.untouched, true);
  assert.deepEqual(evidence.rollback.matchingPackageRecovery, {
    isolated: true,
    newOperationReadable: true,
    latestBusinessReadable: true,
    revocationEnforced: true,
    ledgerPreserved: true,
    inspectionCalls: noSideEffects,
  });
  assert.equal(evidence.safety.wroteOutsideWorker, false);
  assert.equal(evidence.safety.usedExistingState, false);
  assert.equal(evidence.safety.nativeAccess, false);
  assert.equal(evidence.safety.networkAccess, false);
  assert.equal(evidence.safety.tempCopiesCleaned, true);
  assertSafeEvidence(evidence);
  assert.equal(fileDigest(join(first, "openzentao-core-1.0.0.tar.gz")), firstArchiveBefore);
  assert.equal(fileDigest(join(second, "openzentao-core-1.0.0.tar.gz")), secondArchiveBefore);
});

test("候选归档被篡改时校验失败且不输出通过证据", async (t) => {
  const work = tempDir(t, "tamper-");
  const candidate = join(work, "candidate");
  await buildCandidate(candidate);
  const tampered = join(work, "tampered");
  cpSync(candidate, tampered, { recursive: true });
  const target = join(tampered, "openzentao-core-1.0.0.tar.gz");
  const bytes = readFileSync(target);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  writeFileSync(target, bytes);
  const result = runUpgrade([candidate, tampered]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /升级演练失败/);
  assert.ok(!result.stdout.includes("evidence.json"));
});
