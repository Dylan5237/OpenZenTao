import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareDirectories, verifyDeterministicBuild } from "../../ops/package/ci-verify.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workRoot = join(root, ".local", "ci-worker");

function tempDir(t, prefix) {
  mkdirSync(workRoot, { recursive: true });
  const dir = mkdtempSync(join(workRoot, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("构建输出比对拒绝任一字节差异和文件集合变化", (t) => {
  const work = tempDir(t, "cmp-");
  const left = join(work, "left");
  const right = join(work, "right");
  mkdirSync(left);
  mkdirSync(right);
  writeFileSync(join(left, "a.bin"), Buffer.from([1, 2, 3]));
  writeFileSync(join(right, "a.bin"), Buffer.from([1, 2, 3]));
  const report = compareDirectories(left, right);
  assert.equal(report.length, 1);
  assert.equal(report[0].bytes, 3);
  writeFileSync(join(right, "a.bin"), Buffer.from([1, 2, 4]));
  assert.throws(() => compareDirectories(left, right), /字节不一致/);
  writeFileSync(join(right, "a.bin"), Buffer.from([1, 2, 3]));
  writeFileSync(join(right, "extra.txt"), "x");
  assert.throws(() => compareDirectories(left, right), /文件集合不一致/);
});

test("双包两次构建到未创建目录并逐字节一致", async (t) => {
  const work = tempDir(t, "verify-");
  const target = join(work, "candidate");
  const report = await verifyDeterministicBuild(target);
  assert.deepEqual(
    report.files.map((file) => file.name),
    ["SHA256SUMS", "manifest.json", "openzentao-access-1.0.0.tar.gz", "openzentao-core-1.0.0.tar.gz"],
  );
  for (const file of report.files) {
    assert.ok(file.bytes > 0);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  await assert.rejects(() => verifyDeterministicBuild(target), /未创建/);
});
