import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { decodeApproverPrivateKey, isWindowsPrivatePath, issueKey } from "../../dist/core/signature.js";

const CORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "openzentao-windows-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function icacls(target, args) {
  const root = process.env.SystemRoot;
  if (!root) throw new Error("缺少 SystemRoot");
  const exe = join(root, "System32", "icacls.exe");
  const result = spawnSync(exe, [target, ...args], { windowsHide: true, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error("测试 ACL 操作失败");
}

test("Windows issueKey 使用 DPAPI 加密私钥并仅授予当前用户访问，不改父目录 ACL", { skip: process.platform !== "win32" }, (t) => {
  const root = tempDir(t);
  const shared = join(root, "shared-parent");
  mkdirSync(shared);
  icacls(shared, ["/grant", "*S-1-1-0:(OI)(CI)F"]);
  const keyDir = join(shared, "key");
  issueKey("alice", keyDir);

  assert.equal(isWindowsPrivatePath(shared, true), false);
  assert.equal(isWindowsPrivatePath(keyDir, true), true);
  const approverPath = join(keyDir, "approver.json");
  const publicPath = join(keyDir, "public.json");
  assert.equal(isWindowsPrivatePath(approverPath, false), true);
  assert.equal(isWindowsPrivatePath(publicPath, false), true);

  const approverText = readFileSync(approverPath, "utf8");
  assert.equal(approverText.includes("PRIVATE KEY"), false);
  const approver = JSON.parse(approverText);
  const publicRecord = JSON.parse(readFileSync(publicPath, "utf8"));
  assert.equal(approver.account, "alice");
  assert.equal(approver.protection, "dpapi");
  const privateKey = decodeApproverPrivateKey(approver, true);
  assert.equal(
    createPublicKey(createPrivateKey(privateKey)).export({ type: "spki", format: "pem" }),
    publicRecord.publicKey,
  );
  assert.throws(() => decodeApproverPrivateKey({ ...approver, protection: "other" }, true));
  assert.throws(() =>
    decodeApproverPrivateKey({ ...approver, privateKey: Buffer.alloc(64, 1).toString("base64") }, true),
  );
});

test("Windows approve.mjs --keygen 生成加密且仅本人可访的确认密钥", { skip: process.platform !== "win32" }, (t) => {
  const root = tempDir(t);
  const keyDir = join(root, "approve-key");
  const result = spawnSync(
    process.execPath,
    [join(CORE_ROOT, "scripts/approve.mjs"), "--keygen", "--account", "alice", "--out", keyDir],
    { cwd: CORE_ROOT, encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(isWindowsPrivatePath(keyDir, true), true);
  assert.equal(isWindowsPrivatePath(join(keyDir, "approver.json"), false), true);
  const text = readFileSync(join(keyDir, "approver.json"), "utf8");
  assert.equal(text.includes("PRIVATE KEY"), false);
  const record = JSON.parse(text);
  assert.equal(record.protection, "dpapi");
  assert.ok(decodeApproverPrivateKey(record, true).includes("BEGIN PRIVATE KEY"));
});

test("非 Windows 不接受 DPAPI 封装密钥", () => {
  assert.throws(() => decodeApproverPrivateKey({ privateKey: "AAAA", protection: "dpapi" }, false));
});
