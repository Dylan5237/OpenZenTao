import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyCandidate } from "./build.mjs";

const CORE_ARCHIVE = "openzentao-core-1.0.0.tar.gz";
const ACCESS_ARCHIVE = "openzentao-access-1.0.0.tar.gz";
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WORKER_ROOT = resolve(PROJECT_ROOT, ".local", "pack-drill-worker");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
const activeRuns = new Set();

function walkTree(root) {
  const entries = [];
  const visit = (dir, rel) => {
    const names = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of names) {
      const full = join(dir, entry.name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error("测试目录不得包含符号链接");
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (stat.isDirectory()) {
        entries.push({ type: "dir", path: childRel });
        visit(full, childRel);
      } else if (stat.isFile()) {
        const data = readFileSync(full);
        entries.push({ type: "file", path: childRel, size: data.length, sha256: sha256(data) });
      } else {
        throw new Error("测试目录包含非常规文件");
      }
    }
  };
  visit(root, "");
  return entries;
}

function treeSummary(root) {
  const entries = walkTree(root);
  const lines = entries.map((entry) =>
    entry.type === "dir" ? `D\0${entry.path}` : `F\0${entry.path}\0${entry.size}\0${entry.sha256}`,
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
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("备份来源不是常规目录");
  mkdirSync(dest, { mode: 0o700 });
  const names = readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of names) {
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    const childStat = lstatSync(from);
    if (childStat.isSymbolicLink()) throw new Error("备份来源包含符号链接");
    if (childStat.isDirectory()) copyTree(from, to);
    else if (childStat.isFile()) copyFileSync(from, to);
    else throw new Error("备份来源包含非常规文件");
  }
}

export async function backupStoppedState(source, target) {
  assert.ok(lstatSync(source).isDirectory(), "备份来源必须是常规目录");
  const src = realpathSync(source);
  const targetPath = resolve(target);
  const dest = join(realpathSync(dirname(targetPath)), basename(targetPath));
  const rel = relative(src, dest);
  assert.ok(isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`), "备份目标不得位于来源目录内");
  const leaseFile = join(src, "core.sqlite.lease");
  assert.ok(lstatSync(leaseFile).isFile() && lstatSync(join(src, "core.sqlite")).isFile(), "缺少状态台账或服务租约");
  const { DatabaseSync } = await import("node:sqlite");
  // 备份排斥 Core 的写租约。只读打开避免把备份自己生成的租约日志带进副本。
  const lease = new DatabaseSync(leaseFile, { readOnly: true });
  try {
    lease.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
    const summary = treeSummary(src);
    copyTree(src, dest);
    assert.deepEqual(treeSummary(src), summary, "备份期间来源状态变化");
    assert.deepEqual(treeSummary(dest), summary, "备份与来源状态不一致");
    return summary;
  } finally {
    lease.close();
  }
}

function verifyExtracted(destDir, archive) {
  const top = archive.topLevelDir;
  if (!top || top === "." || top === ".." || top.includes("/") || top.includes("\\")) {
    throw new Error("归档顶层目录异常");
  }
  assert.deepEqual(readdirSync(destDir).sort(), [top]);
  const actual = walkTree(destDir)
    .filter((entry) => entry.type === "file")
    .sort((a, b) => a.path.localeCompare(b.path));
  const expected = archive.files
    .map((item) => ({ path: item.path, size: item.size, sha256: item.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    assert.equal(actual[index].path, expected[index].path);
    assert.equal(actual[index].size, expected[index].size);
    assert.equal(actual[index].sha256, expected[index].sha256);
  }
  return { files: actual.length };
}

function extractArchive(archivePath, destDir, archive) {
  mkdirSync(destDir);
  const archiveRel = relative(PROJECT_ROOT, archivePath).split(sep).join("/");
  const destRel = relative(PROJECT_ROOT, destDir).split(sep).join("/");
  const result = spawnSync("tar", ["-xzf", archiveRel, "-C", destRel], {
    cwd: PROJECT_ROOT,
    windowsHide: true,
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("系统 tar 解包失败");
  return verifyExtracted(destDir, archive);
}

function startCore(appDir, stateDir) {
  const child = spawn(process.execPath, ["dist/main.js", "serve", "--state", resolve(stateDir)], {
    cwd: appDir,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    if (stderr.length < 4096) stderr += chunk;
  });
  let resolveExit;
  const exitPromise = new Promise((resolvePromise) => {
    resolveExit = resolvePromise;
  });
  const run = { child, exitPromise, exited: false, exit: { code: null, signal: null }, stderr: () => stderr };
  const finalize = (code, signal) => {
    if (run.exited) return;
    run.exited = true;
    run.exit = { code, signal };
    activeRuns.delete(run);
    resolveExit(run.exit);
  };
  child.once("exit", finalize);
  child.once("error", () => {
    if (child.pid === undefined) finalize(null, null);
  });
  activeRuns.add(run);

  const started = new Promise((resolveStarted, rejectStarted) => {
    let buffer = "";
    let settled = false;
    const timer = setTimeout(() => finish(new Error("服务启动超时")), 15000);
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
      if (error) rejectStarted(error);
      else resolveStarted({ run, info: value });
    }
    function onData(chunk) {
      if (settled) return;
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line.startsWith("{")) {
          try {
            const message = JSON.parse(line);
            if (message && typeof message.url === "string") {
              finish(null, message);
              return;
            }
          } catch {
            // 忽略非 JSON 启动行
          }
        }
        newline = buffer.indexOf("\n");
      }
    }
    function onExit() {
      finish(new Error("服务在输出地址前退出"));
    }
    function onError() {
      finish(new Error("无法启动服务进程"));
    }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });
  return started;
}

async function stopCore(run) {
  if (!run) return { graceful: true, fallback: false, code: 0, signal: null };
  if (run.exited) {
    return { graceful: run.exit.code === 0 && !run.exit.signal, fallback: false, ...run.exit };
  }
  try {
    if (run.child.connected) run.child.disconnect();
  } catch {
    // 已断开时等待退出即可
  }
  let result = await Promise.race([run.exitPromise, delay(5000).then(() => null)]);
  let fallback = false;
  if (!result) {
    fallback = true;
    try {
      run.child.kill();
    } catch {
      // 仅处理本次创建的进程句柄
    }
    result = await Promise.race([run.exitPromise, delay(3000).then(() => null)]);
    if (!result) {
      try {
        run.child.kill("SIGKILL");
      } catch {
        // 仅处理本次创建的进程句柄
      }
      result = await Promise.race([run.exitPromise, delay(3000).then(() => null)]);
    }
  }
  if (!result) throw new Error("本次测试服务进程未能退出");
  return {
    graceful: !fallback && result.code === 0 && !result.signal,
    fallback,
    code: result.code,
    signal: result.signal,
  };
}

function assertStartupInfo(info) {
  assert.equal(typeof info.url, "string");
  const parsed = new URL(info.url);
  assert.equal(parsed.protocol, "http:");
  assert.equal(parsed.hostname, "127.0.0.1");
  assert.equal(parsed.pathname, "/");
  assert.equal(parsed.search, "");
  assert.equal(parsed.hash, "");
  assert.equal(parsed.username, "");
  assert.equal(parsed.password, "");
  const port = Number(parsed.port);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  assert.equal(info.mode, "synthetic");
  assert.equal(info.channel, "simulated");
  return { url: info.url, port };
}

function assertEnvelope(body, label) {
  assert.ok(body && typeof body === "object", label);
  assert.equal(body.ok, true, label);
  assert.equal(body.untrusted, true, label);
  assert.ok(body.completeness === "complete" || body.completeness === "partial", label);
  assert.ok(Array.isArray(body.gaps), label);
}

function assertReply(reply, label) {
  assert.ok(reply && typeof reply === "object", label);
  assert.equal(reply.status, 200, label);
  assertEnvelope(reply.body, label);
  return reply.body.data;
}

async function invokeData(client, name, input) {
  return assertReply(await client.invoke(name, input), name);
}

function runCli(accessDir, url, token, name, input) {
  const result = spawnSync(process.execPath, ["dist/adapters/cli.js", name, JSON.stringify(input)], {
    cwd: accessDir,
    env: { ...process.env, OZT_URL: url, OZT_TOKEN: token },
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.error, undefined, "CLI 执行失败");
  assert.equal(result.status, 0, "CLI 返回非零");
  const parsed = JSON.parse(result.stdout.trim());
  assertEnvelope(parsed, `cli:${name}`);
  return parsed;
}

async function checkAccessKit(dir,url,token) {
  const payload={productId:1,openedByMe:true,openOnly:true,limit:1};
  const cli=runCli(dir,url,token,"query_stories",payload);
  const requests=[
    {id:1,method:"initialize",params:{protocolVersion:"2025-11-25",clientInfo:{name:"offline-drill",version:"1"},capabilities:{}}},
    {method:"notifications/initialized"},
    {id:2,method:"tools/list",params:{}},
    {id:3,method:"tools/call",params:{name:"query_stories",arguments:payload}}
  ];
  const mcp=spawnSync(process.execPath,["dist/adapters/mcp.js"],{
    cwd:dir,encoding:"utf8",windowsHide:true,timeout:30000,maxBuffer:8*1024*1024,
    env:{...process.env,OZT_URL:url,OZT_TOKEN:token},
    input:requests.map(r=>JSON.stringify({jsonrpc:"2.0",...r})).join("\n")+"\n"
  });
  assert.equal(mcp.status,0,"MCP 启动失败");
  const replies=mcp.stdout.trim().split("\n").map(line=>JSON.parse(line));
  const result=id=>replies.find(r=>r.id===id)?.result;
  const tools=JSON.parse(readFileSync(join(dir,"tools.json"),"utf8"));
  assert.ok(result(1)?.protocolVersion);
  assert.deepEqual(result(2)?.tools,tools);
  assert.deepEqual(result(3)?.structuredContent?.data,cli.data);
  const skill=await import(pathToFileURL(join(dir,"developer/skills/my-open-stories/query-my-open-stories.mjs")).href);
  const report=await skill.fetchAllMyOpenStories({url,token,productId:1,limit:1});
  assert.equal(report.ok,true);
  assert.equal(report.pagesFetched,2);
  assert.deepEqual(report.items.map(s=>s.id),[101,102]);
  assert.equal(report.items[0].id,cli.data.items[0].id);
  assert.equal(report.items[1].assignedTo,null);
  assert.ok(report.items[1].gaps.includes("ASSIGNED_TO_UNKNOWN"));
  return {mcpCatalogMatches:true,cliMcpQueryMatch:true,skillPages:report.pagesFetched,unknownOwnerPreserved:true};
}

async function checkHealthz(url) {
  const response = await fetch(`${url}/healthz`, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body?.ok, true);
  assert.equal(body.status, "ok");
  assert.equal(body.version, "1.0.0");
  return { ok: true, status: body.status, version: body.version };
}

async function checkCapabilities(client) {
  const data = await invokeData(client, "capabilities", {});
  assert.equal(data.mode, "synthetic");
  assert.equal(data.channel, "simulated");
  assert.equal(data.version, "1.0.0");
  return { mode: data.mode, channel: data.channel };
}

export async function getOperation(client, opId) {
  const reply = await client.invoke("get_operation", { opId });
  if (reply.status === 502 && reply.body?.ok === false && reply.body.error?.code === "OUTPUT_SCHEMA") {
    const error = new Error("OUTPUT_SCHEMA");
    error.code = "OUTPUT_SCHEMA";
    throw error;
  }
  const data = assertReply(reply, "get_operation");
  assert.equal(data.opId, opId);
  return data;
}

async function getTaskDetail(client, taskId) {
  const data = await invokeData(client, "get_detail", { kind: "task", id: taskId });
  assert.equal(data.kind, "task");
  assert.equal(data.id, taskId);
  return data;
}

async function taskStats(client, title, taskId) {
  const data = await invokeData(client, "query_tasks", { storyId: 101, page: 1, limit: 200 });
  assert.ok(Array.isArray(data.items));
  assert.equal(data.hasMore, false);
  const byId = data.items.filter((item) => item.id === taskId);
  const byTitle = data.items.filter((item) => item.title === title);
  assert.equal(byId.length, 1);
  assert.equal(byTitle.length, 1);
  return { total: data.total, sameTitle: byTitle.length, byId: byId.length };
}

function assertSafeTempRoot(workDir) {
  const abs = resolve(workDir);
  if (!isAbsolute(abs)) throw new Error("临时目录必须是绝对路径");
  const rel = relative(WORKER_ROOT, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) {
    throw new Error("临时目录越出允许范围");
  }
  const rootStat = lstatSync(WORKER_ROOT);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("允许根目录异常");
  const workStat = lstatSync(abs);
  if (workStat.isSymbolicLink() || !workStat.isDirectory()) throw new Error("临时目录异常");
  return abs;
}

function safeRemove(target, allowedDir) {
  const abs = resolve(target);
  const rel = relative(allowedDir, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("拒绝删除允许范围外路径");
  const stat = lstatSync(abs);
  if (stat.isSymbolicLink()) throw new Error("拒绝删除符号链接");
  if (stat.isDirectory()) {
    for (const name of readdirSync(abs)) safeRemove(join(abs, name), allowedDir);
    rmdirSync(abs);
  } else if (stat.isFile()) {
    unlinkSync(abs);
  } else {
    throw new Error("拒绝删除非常规文件");
  }
}

function cleanupWorkDir(workDir, keepEvidence) {
  const abs = assertSafeTempRoot(workDir);
  for (const name of readdirSync(abs)) {
    if (keepEvidence && name === "evidence.json") continue;
    safeRemove(join(abs, name), abs);
  }
  if (!keepEvidence) {
    assertSafeTempRoot(abs);
    rmdirSync(abs);
  }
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

// The lab state must come from a completed accept-lab run. Restore only into
// new directories. Check stored receipts against the live, isolated ZenTao.
async function drillNative(workDir, source, archivePath, archive) {
  const { DatabaseSync } = await import("node:sqlite");
  const { getLab } = await import("../../scripts/lab-context.mjs");
  const lab = getLab();
  const json = (dir, file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const backup = join(workDir, "snapshot");
  for (const path of [join(PROJECT_ROOT, ".local"), source]) {
    const stat = lstatSync(path);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
  }
  const { digest: stateDigest } = await backupStoppedState(source, backup);
  const evidence = json(backup, "evidence.json");
  const conf = json(backup, "server.json");
  assert.ok(evidence.ok && evidence.source === "isolated" && evidence.partial?.status === "partial");
  assert.ok(conf.mode === "zentao-22.6" && conf.channel === "simulated" && conf.nativeUrl === lab.baseUrl);
  assert.ok(conf.users.every(u => u.nativeToken && u.nativeToken === lab.accounts[u.account]?.token));
  assert.ok(conf.users.find(u => u.account === "alice" && u.purpose === "recipient")?.grants.length === 0);
  const personal = json(backup, "clients/alice.json").token;
  const phases = [];
  const readLedger = db => {
    const rows = sql => db.prepare(sql).all();
    const ops = rows("SELECT record FROM operations WHERE actor='alice' AND status IN ('confirmed','partial') ORDER BY id")
      .map(r => JSON.parse(r.record));
    const receipts = rows("SELECT * FROM wecom_receipts ORDER BY rowid");
    const quota = rows("SELECT * FROM wecom_quota ORDER BY rowid");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outbox WHERE processed=0").get().n, 0);
    return { ops, receipts: receipts.length, quota: quota.length, digest: sha256(JSON.stringify([ops, receipts, quota])) };
  };
  let initial;
  for (const phase of ["reinstall", "restore"]) {
    const root = join(workDir, phase);
    const { files } = extractArchive(archivePath, root, archive);
    const dir = join(root, "state");
    copyTree(backup, dir);
    assert.ok(treeSummary(dir).digest === stateDigest);
    const db = new DatabaseSync(join(dir, "core.sqlite"), { readOnly: true });
    try {
      const before = readLedger(db);
      initial ??= before;
      assert.ok(initial.digest === before.digest && initial.ops.length === evidence.actions.length + 1);
      assert.ok(initial.ops.some(op => op.status === "partial") && initial.receipts > 0 && initial.quota > 0);
    } finally {
      db.close();
    }
    assert.ok(getLab().baseUrl === conf.nativeUrl);
    const url = pathToFileURL(join(root, archive.topLevelDir, "dist/services/runtime.js"));
    const { openService } = await import(url.href);
    const { app, channel, gateway, store } = openService(dir);
    let dispatched = 0;
    let sendAttempts = 0;
    try {
      gateway.write = async () => { dispatched++; throw new Error("演练禁止原生写入"); };
      channel.transport.send = async () => { sendAttempts++; throw new Error("演练禁止模拟投递"); };
      const client = { invoke: (name, input) => app.invoke(name, input, personal) };
      const call = async (name, input) => (await client.invoke(name, input)).body;
      for (const op of initial.ops) {
        const receipt = await getOperation(client, op.opId);
        assert.equal(receipt.status, op.status);
        assert.deepEqual(receipt.steps, op.steps);
      }
      const move = initial.ops.find(op => op.changes[0].kind === "task.reschedule" && op.status === "confirmed");
      const task = await call("get_detail", { kind: "task", id: move.steps[0].id });
      assert.ok(task.ok && task.data.deadline === move.changes[0].deadline);
      const tick = await channel.tick();
      if (sendAttempts !== 0 || tick.sent !== 0) throw new Error("LAB_QUEUE_NOT_QUIET");
      const notices = await call("list_notifications", {});
      assert.ok(notices.ok && notices.data.items.length === 0);
      assert.ok(dispatched === 0 && readLedger(store.db).digest === initial.digest);
      phases.push({ phase, filesMatched: files, stateMatched: true, receiptsVerified: initial.ops.length,
        partialPreserved: true, taskMatched: true, channel: channel.status(), recipientRemainedRevoked: true,
        dispatched, sendAttempts, sent: tick.sent });
    } finally {
      app.close();
    }
  }
  assert.ok(treeSummary(backup).digest === stateDigest);
  return { mode: "isolated OSS 22.6", archive: archive.sha256, stateDigest, retainedChannelReceipts: initial.receipts,
    retainedQuota: initial.quota, scope: "same build, read-only verification, no post-backup native writes or external sends", phases };
}

async function main() {
  const native = process.argv.length === 5 && process.argv[3] === "--lab-state";
  if (native && (!/^\.local\/validation-[a-zA-Z0-9]{6}$/.test(process.argv[4]) || resolve(".") !== PROJECT_ROOT)) {
    console.error("仅接受本目录的隔离验收状态");
    process.exitCode = 1;
    return;
  }
  if (process.argv.length !== 3 && !native) {
    console.error("用法: node ops/package/drill.mjs <已生成候选目录> [--lab-state .local/validation-XXXXXX]");
    process.exitCode = 1;
    return;
  }
  if (typeof verifyCandidate !== "function") throw new Error("build.mjs 未导出 verifyCandidate");

  const candidateAbs = resolve(process.argv[2]);
  mkdirSync(WORKER_ROOT, { recursive: true });
  const workDir = mkdtempSync(join(WORKER_ROOT, "drill-"));
  const secrets = [];
  let evidenceWritten = false;

  try {
    const manifest = verifyCandidate(candidateAbs);
    assert.ok(manifest && Array.isArray(manifest.archives));
    assert.equal(manifest.archives.length, 2);
    const coreArchive = manifest.archives.find((archive) => archive.name === CORE_ARCHIVE);
    const accessArchive = manifest.archives.find((archive) => archive.name === ACCESS_ARCHIVE);
    assert.ok(coreArchive && accessArchive, "候选归档名称不符合约定");
    assert.equal(coreArchive.topLevelDir, "openzentao-core-1.0.0");
    assert.equal(accessArchive.topLevelDir, "openzentao-access-1.0.0");
    const coreArchivePath = join(candidateAbs, CORE_ARCHIVE);
    const accessArchivePath = join(candidateAbs, ACCESS_ARCHIVE);

    if (native) {
      const result = await drillNative(workDir, resolve(process.argv[4]), coreArchivePath, coreArchive);
      assertEvidenceSafe(result, [workDir, PROJECT_ROOT, candidateAbs]);
      const output = join(workDir, "evidence.json");
      writeFileSync(output, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
      evidenceWritten = true;
      console.log(relative(PROJECT_ROOT, output).split(sep).join("/"));
      return;
    }

    const tamperDir = join(workDir, "tampered-candidate");
    copyTree(candidateAbs, tamperDir);
    const tamperedBytes = readFileSync(join(tamperDir, CORE_ARCHIVE));
    assert.ok(tamperedBytes.length > 0);
    tamperedBytes[Math.floor(tamperedBytes.length / 2)] ^= 0xff;
    writeFileSync(join(tamperDir, CORE_ARCHIVE), tamperedBytes);
    let tamperRejected = false;
    try {
      verifyCandidate(tamperDir);
    } catch {
      tamperRejected = true;
    }
    assert.equal(tamperRejected, true, "归档篡改副本未被拒绝");
    assert.doesNotThrow(() => verifyCandidate(candidateAbs));

    const coreExtractDir = join(workDir, "core-extract");
    const accessExtractDir = join(workDir, "access-extract");
    const coreExtracted = extractArchive(coreArchivePath, coreExtractDir, coreArchive);
    const accessExtracted = extractArchive(accessArchivePath, accessExtractDir, accessArchive);
    const coreAppDir = join(coreExtractDir, coreArchive.topLevelDir);
    const accessAppDir = join(accessExtractDir, accessArchive.topLevelDir);

    const stateDir = join(workDir, "state");
    mkdirSync(stateDir);
    const init = spawnSync(
      process.execPath,
      ["dist/main.js", "init", "--state", stateDir, "--port", "0", "--simulate"],
      { cwd: coreAppDir, windowsHide: true, encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
    );
    assert.equal(init.error, undefined, "init 无法启动");
    assert.equal(init.status, 0, "init 返回非零");
    assert.ok(existsSync(join(stateDir, "clients", "alice.json")));
    assert.ok(existsSync(join(stateDir, "approvers", "alice.json")));

    const clientModule = await import(pathToFileURL(join(accessAppDir, "dist", "adapters", "client.js")).href);
    assert.equal(typeof clientModule.createHttpClient, "function");
    const { createHttpClient } = clientModule;
    const trust = await import(pathToFileURL(join(coreAppDir, "dist", "core", "trust.js")).href);
    assert.equal(typeof trust.digest, "function");
    assert.equal(typeof trust.signPreview, "function");

    const aliceClient = JSON.parse(readFileSync(join(stateDir, "clients", "alice.json"), "utf8"));
    assert.equal(aliceClient.account, "alice");
    assert.equal(typeof aliceClient.token, "string");
    assert.ok(aliceClient.token.length > 0);
    const aliceApprover = JSON.parse(readFileSync(join(stateDir, "approvers", "alice.json"), "utf8"));
    assert.equal(aliceApprover.account, "alice");
    assert.equal(typeof aliceApprover.privateKey, "string");
    assert.ok(aliceApprover.privateKey.length > 0);
    secrets.push(aliceClient.token, aliceApprover.privateKey);

    const taskTitle = `drill-task-${randomUUID()}`;
    const idempotencyKey = `drill-${randomUUID()}`;
    const changes = [
      {
        kind: "task.create",
        storyId: 101,
        executionId: 11,
        assignedTo: "alice",
        deadline: "2030-03-15",
        title: taskTitle,
      },
    ];
    let health,accessKit;
    let taskId;
    let opId;
    let previewDigest;
    let proof;
    let confirmedSteps;
    let operationBaseline;
    let detailBaseline;
    let taskTotalBaseline;

    const first = await startCore(coreAppDir, stateDir);
    let firstStop;
    try {
      const info = assertStartupInfo(first.info);
      health = await checkHealthz(info.url);
      accessKit=await checkAccessKit(accessAppDir,info.url,aliceClient.token);
      const cliWho = runCli(accessAppDir, info.url, aliceClient.token, "whoami", {});
      const cliProducts = runCli(accessAppDir, info.url, aliceClient.token, "query_products", {});
      assert.equal(cliWho.data.account, "alice");
      assert.equal(cliWho.data.mode, "synthetic");
      assert.ok(Array.isArray(cliProducts.data.items));

      const client = createHttpClient({ url: info.url, token: aliceClient.token });
      const clientWho = await invokeData(client, "whoami", {});
      const clientProducts = await invokeData(client, "query_products", {});
      assert.equal(clientWho.account, cliWho.data.account);
      assert.equal(clientWho.mode, cliWho.data.mode);
      assert.ok(Array.isArray(clientProducts.items));
      const cliIds = cliProducts.data.items.map((item) => item.id);
      const clientIds = clientProducts.items.map((item) => item.id);
      assert.deepEqual(clientIds, cliIds);
      assert.ok(clientIds.includes(1));
      await checkCapabilities(client);

      const preview = await invokeData(client, "preview_operation", { idempotencyKey, changes });
      assert.equal(preview.status, "preview");
      assert.equal(preview.account, "alice");
      assert.equal(typeof preview.opId, "string");
      assert.ok(Array.isArray(preview.changes));
      assert.ok(Array.isArray(preview.targets));
      assert.equal(typeof preview.binding, "string");
      assert.ok(preview.expiresAt > Date.now(), "预览已过期");
      assert.deepEqual(preview.changes, changes);
      assert.equal(trust.digest([preview.binding, preview.changes, preview.targets]), preview.digest);
      proof = trust.signPreview(preview, aliceApprover.privateKey);
      secrets.push(proof);
      assert.equal(typeof proof, "string");
      assert.ok(proof.length >= 24 && proof.length <= 256);

      opId = preview.opId;
      previewDigest = preview.digest;
      const confirmed = await invokeData(client, "confirm_operation", { opId, previewAck: true, proof });
      assert.equal(confirmed.opId, opId);
      assert.equal(confirmed.status, "confirmed");
      assert.equal(confirmed.digest, previewDigest);
      assert.ok(Array.isArray(confirmed.steps) && confirmed.steps.length === 1);
      assert.equal(confirmed.steps[0].kind, "task.create");
      assert.equal(confirmed.steps[0].status, "confirmed");
      taskId = confirmed.steps[0].id;
      assert.ok(Number.isInteger(taskId) && taskId >= 1);
      confirmedSteps = confirmed.steps;

      operationBaseline = await getOperation(client, opId);
      assert.equal(operationBaseline.status, "confirmed");
      assert.equal(operationBaseline.digest, previewDigest);
      assert.deepEqual(operationBaseline.steps, confirmedSteps);

      detailBaseline = await getTaskDetail(client, taskId);
      assert.equal(detailBaseline.storyId, 101);
      assert.equal(detailBaseline.executionId, 11);
      assert.equal(detailBaseline.assignedTo, "alice");
      assert.equal(detailBaseline.deadline, "2030-03-15");
      assert.equal(detailBaseline.title, taskTitle);

      taskTotalBaseline = (await taskStats(client, taskTitle, taskId)).total;
    } finally {
      firstStop = await stopCore(first.run);
    }
    assert.ok(firstStop.graceful && firstStop.code === 0, "首次服务未优雅退出");

    const appSourceSummary = treeSummary(coreAppDir);
    const snapshotRoot = join(workDir, "snapshot");
    mkdirSync(snapshotRoot);
    const snapshotApp = join(snapshotRoot, "app");
    const snapshotState = join(snapshotRoot, "state");
    copyTree(coreAppDir, snapshotApp);
    const stateSourceSummary = await backupStoppedState(stateDir, snapshotState);
    assert.deepEqual(treeSummary(snapshotApp), appSourceSummary);

    const upgradeExtractDir = join(workDir, "upgrade-extract");
    extractArchive(coreArchivePath, upgradeExtractDir, coreArchive);
    const upgradeAppDir = join(upgradeExtractDir, coreArchive.topLevelDir);
    assert.equal(treeSummary(upgradeAppDir).digest, appSourceSummary.digest, "重装应用与候选不一致");

    const upgrade = await startCore(upgradeAppDir, stateDir);
    let upgradeStop;
    try {
      const info = assertStartupInfo(upgrade.info);
      const client = createHttpClient({ url: info.url, token: aliceClient.token });
      await checkCapabilities(client);
      const operationAgain = await getOperation(client, opId);
      assert.deepEqual(operationAgain, operationBaseline);
      const detailAgain = await getTaskDetail(client, taskId);
      assert.deepEqual(detailAgain, detailBaseline);
      const beforeDuplicate = await taskStats(client, taskTitle, taskId);
      assert.equal(beforeDuplicate.total, taskTotalBaseline);

      const duplicate = await invokeData(client, "confirm_operation", { opId, previewAck: true, proof });
      assert.equal(duplicate.opId, opId);
      assert.equal(duplicate.status, "confirmed");
      assert.equal(duplicate.digest, previewDigest);
      assert.deepEqual(duplicate.steps, confirmedSteps);

      const afterDuplicate = await taskStats(client, taskTitle, taskId);
      assert.equal(afterDuplicate.total, taskTotalBaseline);
      assert.equal(afterDuplicate.sameTitle, 1);
      const detailAfterDuplicate = await getTaskDetail(client, taskId);
      assert.deepEqual(detailAfterDuplicate, detailBaseline);
      const operationAfterDuplicate = await getOperation(client, opId);
      assert.deepEqual(operationAfterDuplicate, operationBaseline);
    } finally {
      upgradeStop = await stopCore(upgrade.run);
    }
    assert.ok(upgradeStop.graceful && upgradeStop.code === 0, "重装后服务未优雅退出");
    const stateAfterReinstall = treeSummary(stateDir);

    assert.deepEqual(treeSummary(snapshotApp), appSourceSummary);
    assert.deepEqual(treeSummary(snapshotState), stateSourceSummary);
    const restoreRoot = join(workDir, "restore");
    mkdirSync(restoreRoot);
    const restoreApp = join(restoreRoot, "app");
    const restoreState = join(restoreRoot, "state");
    copyTree(snapshotApp, restoreApp);
    copyTree(snapshotState, restoreState);
    const appRestoreSummary = treeSummary(restoreApp);
    const stateRestoreSummary = treeSummary(restoreState);
    assert.deepEqual(appRestoreSummary, appSourceSummary);
    assert.deepEqual(stateRestoreSummary, stateSourceSummary);

    const restored = await startCore(restoreApp, restoreState);
    let restoreStop;
    try {
      const info = assertStartupInfo(restored.info);
      const client = createHttpClient({ url: info.url, token: aliceClient.token });
      await checkCapabilities(client);
      const detailRestored = await getTaskDetail(client, taskId);
      assert.deepEqual(detailRestored, detailBaseline);
      const operationRestored = await getOperation(client, opId);
      assert.deepEqual(operationRestored, operationBaseline);
      const statsRestored = await taskStats(client, taskTitle, taskId);
      assert.equal(statsRestored.total, taskTotalBaseline);
      assert.equal(statsRestored.sameTitle, 1);
    } finally {
      restoreStop = await stopCore(restored.run);
    }
    assert.ok(restoreStop.graceful && restoreStop.code === 0, "恢复后服务未优雅退出");
    assert.deepEqual(treeSummary(stateDir), stateAfterReinstall);
    assert.deepEqual(treeSummary(snapshotState), stateSourceSummary);

    const detailDigest = sha256(JSON.stringify(detailBaseline));
    const evidence = {
      format: 1,
      result: "passed",
      candidate: {
        verified: true,
        archiveNames: [ACCESS_ARCHIVE, CORE_ARCHIVE],
        archiveSha256: {
          [ACCESS_ARCHIVE]: accessArchive.sha256,
          [CORE_ARCHIVE]: coreArchive.sha256,
        },
      },
      extraction: {
        offlineVerified: true,
        coreFiles: coreExtracted.files,
        accessFiles: accessExtracted.files,
        reinstallMatchesCandidate: true,
      },
      startup: {
        loopbackOnly: true,
        mode: "synthetic",
        channel: "simulated",
      },
      healthz: health,
      accessKit,
      cli: { whoami: true, queryProducts: true },
      client: { whoami: true, queryProducts: true },
      preview: {
        digestVerified: true,
        signed: true,
        status: "confirmed",
        confirmed: true,
      },
      task: {
        id: taskId,
        storyId: 101,
        executionId: 11,
        deadline: "2030-03-15",
        detailDigest,
        detailVerified: true,
      },
      operation: {
        opId,
        status: "confirmed",
        digest: previewDigest,
        steps: confirmedSteps.map((step) => ({ kind: step.kind, status: step.status, id: step.id })),
      },
      idempotency: {
        duplicateConfirmStatus: "confirmed",
        duplicateConfirmNoWrite: true,
        taskTotalStable: true,
        getDetailConsistent: true,
      },
      backup: {
        verified: true,
        stateLeaseHeld: true,
        appDigest: appSourceSummary.digest,
        appFiles: appSourceSummary.files,
        appBytes: appSourceSummary.bytes,
        stateDigest: stateSourceSummary.digest,
        stateFiles: stateSourceSummary.files,
        stateBytes: stateSourceSummary.bytes,
      },
      upgrade: {
        reinstalled: true,
        stateReused: true,
        operationUnchanged: true,
        channelSimulated: true,
        gracefulExit: true,
      },
      tamper: { archiveTamperedRejected: true },
      restore: {
        restoredToAnotherDirectory: true,
        snapshotVerified: true,
        sourceStatePreserved: true,
        taskVerified: true,
        operationUnchanged: true,
        channelSimulated: true,
        gracefulExit: true,
      },
    };
    assertEvidenceSafe(evidence, [
      workDir,
      PROJECT_ROOT,
      candidateAbs,
      stateDir,
      aliceClient.token,
      aliceApprover.privateKey,
      proof,
    ]);
    const evidencePath = join(workDir, "evidence.json");
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
    evidenceWritten = true;
    console.log(relative(PROJECT_ROOT, evidencePath).split(sep).join("/"));
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    if (error?.code === "OUTPUT_SCHEMA") {
      message = "OUTPUT_SCHEMA，保持停写停发并保留完整最新状态。用写入该回执的匹配程序在独立副本中按原操作编号核对";
    } else if (native) {
      message = message === "LAB_QUEUE_NOT_QUIET"
        ? "LAB_QUEUE_NOT_QUIET，已拦截恢复扫描的模拟投递，请核对备份后的新增原生动作与旧消息去重记录"
        : "请核对专属实验实例、已停机的验收状态、当前授权和回执一致性";
    }
    for (const secret of secrets) {
      if (typeof secret === "string" && secret.length >= 4) message = message.split(secret).join("[redacted]");
    }
    if (workDir) {
      const relWork = relative(PROJECT_ROOT, workDir).split(sep).join("/");
      message = message.split(workDir).join(relWork);
    }
    console.error("演练失败: " + message);
    process.exitCode = 1;
  } finally {
    for (const run of [...activeRuns]) {
      try {
        await stopCore(run);
      } catch {
        // 清理阶段继续释放其他本次子进程
      }
    }
    if (workDir) {
      try {
        cleanupWorkDir(workDir, evidenceWritten);
      } catch {
        console.error("清理临时内容失败");
        if (!process.exitCode) process.exitCode = 1;
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
