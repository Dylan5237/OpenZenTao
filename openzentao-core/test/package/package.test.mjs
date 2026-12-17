import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCandidate, verifyCandidate } from "../../ops/package/build.mjs";
import { openapi } from "../../dist/adapters/spec.js";
import { tools } from "../../dist/core/catalog.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const lab = join(root, ".local", "package-lab");
const digest = (buf) => createHash("sha256").update(buf).digest("hex");

test("原生恢复演练只接受专属隔离验收目录，其他输入在校验或解包前拒绝", () => {
  for (const input of [".local/lab", "../.local/validation-abc123", ".local/validation-aaaaaa/..",
    ".local/validation-aaaaaa/clients", "https://example.invalid", resolve(".local/validation-abc123")]) {
    const result = spawnSync(process.execPath, ["ops/package/drill.mjs", "missing", "--lab-state", input],
      { cwd: root, encoding: "utf8", windowsHide: true, timeout: 5000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /仅接受本目录的隔离验收状态/);
    assert.ok(!result.stderr.includes(input));
  }
});

function tempRoot(t, prefix) {
  mkdirSync(lab, { recursive: true });
  const dir = mkdtempSync(join(lab, prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("候选包可复现、清单与外部摘要完整、归档白名单正确", async (t) => {
  const work = tempRoot(t, "build-");
  const out1 = join(work, "first");
  const out2 = join(work, "second");
  const manifest = await buildCandidate(out1);
  await buildCandidate(out2);

  const outputs = [
    "openzentao-core-1.0.0.tar.gz",
    "openzentao-access-1.0.0.tar.gz",
    "manifest.json",
    "SHA256SUMS",
  ];
  for (const name of outputs) {
    assert.deepEqual(readFileSync(join(out1, name)), readFileSync(join(out2, name)), name + " 摘要应稳定");
  }
  assert.equal(manifest.format, 1);
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.sourceDateEpoch, 0);
  assert.deepEqual(manifest.archives.map((a) => a.name).sort(), [
    "openzentao-access-1.0.0.tar.gz",
    "openzentao-core-1.0.0.tar.gz",
  ]);

  const sums = readFileSync(join(out1, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.equal(sums.length, 3);
  assert.ok(sums.includes(digest(readFileSync(join(out1,"manifest.json")))+"  manifest.json"));
  for (const archive of manifest.archives) {
    const bytes = readFileSync(join(out1, archive.name));
    assert.equal(bytes.length, archive.bytes);
    assert.equal(digest(bytes), archive.sha256);
    assert.ok(sums.includes(`${archive.sha256}  ${archive.name}`));
    for (const file of archive.files) assert.match(file.path, new RegExp(`^${archive.topLevelDir}/`));
  }

  const core = manifest.archives.find((a) => a.name.startsWith("openzentao-core-"));
  const corePaths = new Set(core.files.map((f) => f.path));
  for (const rel of [
    "package.json",
    "dist/main.js",
    "dist/core/catalog.js",
    "node_modules/zod/package.json",
    "node_modules/zod/LICENSE",
    "node_modules/zod/index.js",
    "scripts/approve.mjs",
    "dist/core/signature.js",
    "docs/ACCESS.md",
    "docs/contract.md",
    "ops/zentao/custom/oztcore/access.php",
  ]) {
    assert.ok(corePaths.has(`openzentao-core-1.0.0/${rel}`), rel);
  }
  for (const path of corePaths) {
    assert.ok(!/(?:^|\/)(?:src|test|\.git|\.local|artifacts)\//.test(path), path);
    assert.ok(!/\.(?:d\.ts|d\.cts|map|log|tmp|sqlite|db)$/.test(path), path);
    assert.ok(!path.endsWith("package-lock.json"));
    assert.ok(!path.includes("ops/package/build.mjs"));
  }

  const access = manifest.archives.find((a) => a.name.startsWith("openzentao-access-"));
  assert.equal(access.audience, "employee");
  const accessPaths = new Set(access.files.map((f) => f.path.slice(access.topLevelDir.length + 1)));
  for (const rel of [
    "package.json",
    "ACCESS.md",
    "openapi.json",
    "tools.json",
    "notification-templates.json",
    "examples.json",
    "dist/adapters/cli.js",
    "dist/adapters/mcp.js",
    "developer/access/employee-client.mjs",
    "scripts/approve.mjs",
    "dist/core/signature.js",
    "openzentao.mjs",
    "developer/workbench/server.mjs",
    "developer/workbench/index.html",
    "developer/AI_QUICKSTART.md",
    "developer/skills/openzentao-daily/SKILL.md",
    "developer/skills/openzentao-developer/SKILL.md",
    "developer/skills/my-open-stories/query-my-open-stories.mjs",
  ]) {
    assert.ok(accessPaths.has(rel), rel);
  }
  for (const rel of accessPaths) {
    assert.doesNotMatch(rel, /^(?:dist\/(?:main\.js|services\/)|scripts\/(?!approve\.mjs$)|ops\/|node_modules\/)|\.(?:env|pem|key)$/);
  }
  verifyCandidate(out1, { requireEmployeeAccess: true });

  // 外部归档与归档内条目任一被篡改都应拒绝。
  const tampered = join(work, "tampered");
  cpSync(out1, tampered, { recursive: true });
  const target = join(tampered, core.name);
  const bytes = readFileSync(target);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  writeFileSync(target, bytes);
  assert.throws(() => verifyCandidate(tampered));

  const copy = join(work, "bad-manifest");
  cpSync(out1, copy, { recursive: true });
  const m = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
  m.archives[0].files[0].sha256 = "0".repeat(64);
  writeFileSync(join(copy, "manifest.json"), JSON.stringify(m));
  assert.throws(() => verifyCandidate(copy));
  const empty=join(work,"empty");
  mkdirSync(empty);
  writeFileSync(join(empty,"manifest.json"),JSON.stringify({...manifest,archives:[]}));
  writeFileSync(join(empty,"SHA256SUMS"),"");
  assert.throws(()=>verifyCandidate(empty));
});

test("解包后 CLI 和 MCP 仅开放员工查询、预览与回执，并与发包契约对齐", async (t) => {
  const work = tempRoot(t, "employee-");
  const candidate = join(work, "candidate");
  const { archives } = await buildCandidate(candidate);
  const access = archives.find((archive) => archive.audience === "employee");
  const extracted = spawnSync("tar", ["-xzf", join(candidate, access.name), "-C", work], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.ifError(extracted.error);
  assert.equal(extracted.status, 0, extracted.stderr);

  const dir = join(work, access.topLevelDir);
  assert.equal(existsSync(join(dir, "node_modules")), false);
  const read = (file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const { runCli } = await import(pathToFileURL(join(dir, "dist/adapters/cli.js")).href);
  const { createMcpServer } = await import(pathToFileURL(join(dir, "dist/adapters/mcp.js")).href);
  const catalog = read("tools.json");
  const names = catalog.map((tool) => tool.name);
  assert.deepEqual(catalog.filter(t=>!t.annotations.readOnlyHint).map(t=>t.name).sort(),["get_operation","preview_operation"]);
  assert.ok(read("openapi.json").paths["/session/login"].post);
  assert.deepEqual(Object.entries(read("openapi.json").paths).flatMap(([path, route]) => route.post && path.startsWith("/v1/") ? [path.slice(4)] : []), names);
  assert.ok(Object.keys(read("examples.json")).every((name) => names.includes(name)));
  assert.ok(["my_work", "query_stories", "query_tasks", "query_plans", "query_bugs", "query_builds", "query_releases"]
    .every((name) => names.includes(name)));

  const url = "https://openzentao.example.invalid";
  const token = "synthetic-employee-token";
  const upstream = openapi(tools);
  upstream.paths["/v1/local_unknown"] = upstream.paths["/v1/whoami"];
  const requests = [];
  const data = { account: "demo", expiresAt: 1900000000000, mode: "synthetic" };
  const options = {
    env: { OZT_URL: url, OZT_TOKEN: token },
    fetchImpl: async (target, request) => {
      requests.push([request.method, target]);
      if (request.method === "GET") return Response.json(upstream);
      assert.equal(request.headers.Authorization, `Bearer ${token}`);
      return Response.json({ ok: true, data, opId: "fixture", gaps: [], completeness: "complete", untrusted: true });
    },
  };
  let cliBody;
  const cli = async (name) => runCli([name, "{}"], { ...options, stdout: { write: (line) => { cliBody = JSON.parse(line); } } });
  const mcp = createMcpServer(options);
  const rpc = (method, params) => mcp.handleMessage({ jsonrpc: "2.0", id: 1, method, params });
  assert.deepEqual((await rpc("tools/list", {})).result.tools, catalog);
  for (const name of ["confirm_operation", "local_unknown"]) {
    assert.equal(names.includes(name), false, name);
    assert.equal(await cli(name), 1);
    assert.equal(cliBody.error.code, "TOOL_NOT_ALLOWED");
    const denied = (await rpc("tools/call", { name })).result;
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent.error.code, "TOOL_NOT_ALLOWED");
  }
  assert.equal(await cli("preview_operation"),0);
  assert.equal((await rpc("tools/call",{name:"get_operation"})).result.structuredContent.ok,true);
  assert.equal(await cli("whoami"), 0);
  assert.deepEqual(cliBody.data, data);
  assert.deepEqual((await rpc("tools/call", { name: "whoami" })).result.structuredContent.data, data);
  assert.deepEqual(requests, [["GET", url + "/v1/openapi.json"], ["POST",url+"/v1/preview_operation"], ["POST",url+"/v1/get_operation"], ["POST", url + "/v1/whoami"], ["POST", url + "/v1/whoami"]]);
});

test("缺依赖、损坏构建、禁止内容与已存在目标目录都会被拒绝", async (t) => {
  const work = tempRoot(t, "refuse-");
  const fixture = join(work, "fixture");
  mkdirSync(fixture);
  for (const rel of ["package.json", "README.md", "dist", "src", "node_modules/zod", "scripts", "docs", "ops", "developer"]) {
    cpSync(join(root, rel), join(fixture, rel), { recursive: true });
  }

  // 已存在目标目录直接拒绝，不改动其内容。
  const existing = join(work, "existing");
  mkdirSync(existing);
  writeFileSync(join(existing, "keep.txt"), "keep");
  await assert.rejects(() => buildCandidate(existing, { root: fixture }), /未创建/);
  assert.equal(readFileSync(join(existing, "keep.txt"), "utf8"), "keep");

  // 缺运行时依赖。
  unlinkSync(join(fixture, "node_modules/zod/LICENSE"));
  await assert.rejects(() => buildCandidate(join(work, "no-license"), { root: fixture }), /许可/);
  assert.ok(!existsSync(join(work, "no-license")));
  cpSync(join(root, "node_modules/zod/LICENSE"), join(fixture, "node_modules/zod/LICENSE"));
  rmSync(join(fixture, "node_modules/zod"), { recursive: true, force: true });
  await assert.rejects(() => buildCandidate(join(work, "no-zod"), { root: fixture }), /zod/);
  assert.ok(!existsSync(join(work, "no-zod")));
  cpSync(join(root, "node_modules/zod"), join(fixture, "node_modules/zod"), { recursive: true });

  // 损坏或缺失 dist。
  const main = join(fixture, "dist/main.js");
  const saved = readFileSync(main);
  writeFileSync(main, "");
  await assert.rejects(() => buildCandidate(join(work, "empty-main"), { root: fixture }), /为空|损坏/);
  unlinkSync(main);
  await assert.rejects(() => buildCandidate(join(work, "no-main"), { root: fixture }), /缺少或损坏/);
  writeFileSync(main, saved);

  // 归档中不得混入主机绝对路径。
  const bad = join(fixture, "developer", "AI_QUICKSTART.md");
  const original = readFileSync(bad);
  writeFileSync(bad, "path: C:\\Users\\example\\secret\n");
  await assert.rejects(() => buildCandidate(join(work, "leak"), { root: fixture }), /绝对路径/);
  assert.ok(!existsSync(join(work, "leak")));
  writeFileSync(bad,original);
  const stale=join(fixture,"dist/stale.js");
  writeFileSync(stale,"throw Error('stale')");
  await assert.rejects(()=>buildCandidate(join(work,"stale"),{root:fixture}),/没有源码/);
  unlinkSync(stale);
  writeFileSync(join(fixture,"developer","local-only.md"),"not for distribution");
  writeFileSync(join(fixture,"developer","access","access.env"),"OZT_TOKEN=synthetic-local-only");

  // 同一来源仍可成功，且跳过 dist 临时文件。
  writeFileSync(join(fixture, "dist", "ignore.tmp"), "temporary");
  writeFileSync(join(fixture, "dist", ".hidden.js"), "temporary");
  const ok = join(work, "ok");
  const manifest = await buildCandidate(ok, { root: fixture });
  const core = manifest.archives.find((a) => a.name.startsWith("openzentao-core-"));
  assert.ok(core.files.some((f) => f.path.endsWith("/dist/main.js")));
  assert.ok(!core.files.some((f) => /ignore\.tmp|\.hidden\.js/.test(f.path)));
  assert.ok(manifest.archives.every(a=>!a.files.some(f=>/local-only\.md|access\.env/.test(f.path))));
  assert.doesNotThrow(() => verifyCandidate(ok));

  // A clean Windows export may change Markdown, PHP and embedded SQL to CRLF.
  for(const path of ["README.md","docs/ACCESS.md","developer/AI_QUICKSTART.md","ops/zentao/custom/oztcore/read.php","dist/core/store.js"]){
    const full=join(fixture,path);
    writeFileSync(full,readFileSync(full,"utf8").replace(/\r?\n/g,"\r\n"));
  }
  const converted=await buildCandidate(join(work,"crlf"),{root:fixture});
  assert.deepEqual(converted,manifest);
});
