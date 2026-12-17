import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { backupStoppedState, getOperation } from "../../ops/package/drill.mjs";

test("持有服务租约时拒绝备份，恢复只能写入新目录", async (t) => {
  const root = fileURLToPath(new URL("../../.local/pack-drill-worker/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const work = mkdtempSync(join(root, "rollback-test-"));
  t.after(() => {
    const path = realpathSync(work);
    assert.equal(dirname(path), realpathSync(root));
    rmSync(path, { recursive: true });
  });
  const state = join(work, "state");
  const backup = join(work, "backup");
  const restore = join(work, "restore");
  mkdirSync(state);
  const db = new DatabaseSync(join(state, "core.sqlite"));
  db.exec("CREATE TABLE evidence (status TEXT); INSERT INTO evidence VALUES ('confirmed');");
  db.close();
  const stateFiles = ["core.sqlite", "core.sqlite-wal", "core.sqlite-shm", "core.sqlite.lease", "server.json"];
  writeFileSync(join(state, "core.sqlite-wal"), "wal fixture");
  writeFileSync(join(state, "core.sqlite-shm"), "shm fixture");
  writeFileSync(join(state, "server.json"), '{"channel":"disabled"}');

  const lease = new DatabaseSync(join(state, "core.sqlite.lease"));
  try {
    lease.exec("BEGIN EXCLUSIVE");
    await assert.rejects(() => backupStoppedState(state, backup), /database is locked/i);
    assert.equal(existsSync(backup), false);
  } finally {
    lease.close();
  }

  const nested = join(state, "nested");
  await assert.rejects(() => backupStoppedState(state, nested), /目标不得位于来源目录内/);
  assert.equal(existsSync(nested), false);
  const summary = await backupStoppedState(state, backup);
  assert.equal(summary.files, stateFiles.length);
  assert.deepEqual(await backupStoppedState(backup, restore), summary);
  writeFileSync(join(state, "server.json"), '{"channel":"disabled","revoked":true}');
  await assert.rejects(() => backupStoppedState(backup, state), { code: "EEXIST" });
  assert.equal(readFileSync(join(state, "server.json"), "utf8"), '{"channel":"disabled","revoked":true}');
  for (const file of stateFiles) {
    assert.deepEqual(readFileSync(join(restore, file)), readFileSync(join(backup, file)), file);
  }
});

test("原操作回执只把 502 OUTPUT_SCHEMA 识别为回退契约限制", async () => {
  const opId = "original-op";
  const client = (reply) => ({
    invoke: async (name, input) => {
      assert.equal(name, "get_operation");
      assert.deepEqual(input, { opId });
      return reply;
    },
  });
  const failure = (status, code) => ({ status, body: { ok: false, error: { code } } });
  await assert.rejects(() => getOperation(client(failure(502, "OUTPUT_SCHEMA")), opId), { code: "OUTPUT_SCHEMA" });
  await assert.rejects(() => getOperation(client(failure(403, "FORBIDDEN")), opId), { code: "ERR_ASSERTION" });
  await assert.rejects(() => getOperation(client(failure(500, "OUTPUT_SCHEMA")), opId), { code: "ERR_ASSERTION" });
  const data = { opId, status: "confirmed", steps: [{ kind: "task.reschedule", actionId: 123, commentStatus: "accepted" }] };
  const reply = { status: 200, body: { ok: true, untrusted: true, completeness: "complete", gaps: [], data } };
  assert.deepEqual(await getOperation(client(reply), opId), data);
});
