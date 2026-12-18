import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync, gunzipSync, crc32 } from "node:zlib";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CORE_NAME = "openzentao-core";
const ACCESS_NAME = "openzentao-access";
const EXPECTED_VERSION = "1.0.0";
const EMPLOYEE_AUDIENCE = "employee";
const EPOCH = 0;
const CHUNK = 512;
const REQUIRED_DIST = [
  "dist/main.js",
  "dist/core/catalog.js",
  "dist/core/store.js",
  "dist/core/trust.js",
  "dist/adapters/cli.js",
  "dist/adapters/mcp.js",
  "dist/adapters/client.js",
  "dist/adapters/spec.js",
];
const SHARED_ACCESS_FILES = [
  "scripts/approve.mjs",
  "dist/core/signature.js",
  "package.json",
  "CAPABILITIES.md",
  "notification-templates.json",
  "unsupported.json",
  "dist/core/transport.js",
  "dist/adapters/catalog.js",
  "dist/adapters/client.js",
  "dist/adapters/spec.js",
  "developer/AI_QUICKSTART.md",
  "developer/skills/openzentao-developer/SKILL.md",
  "developer/skills/my-open-stories/SKILL.md",
  "developer/skills/my-open-stories/query-my-open-stories.mjs",
];
const EMPLOYEE_PROJECT_FILES = {
  "ACCESS.md": "developer/access/ACCESS.md",
  "openzentao.mjs": "developer/access/openzentao.mjs",
  ...Object.fromEntries(["README.md","app.js","controller.mjs","index.html","server.mjs"].map(name=>{
    const path="developer/workbench/"+name;
    return [path,path];
  })),
  "NOTIFICATIONS.md": "developer/access/NOTIFICATIONS.md",
  "developer/access/employee-client.mjs": "developer/access/employee-client.mjs",
  "developer/skills/openzentao-daily/SKILL.md": "developer/skills/openzentao-daily/SKILL.md",
};
const EMPLOYEE_ADAPTERS = ["dist/adapters/cli.js", "dist/adapters/mcp.js"];
const EMPLOYEE_FILES = [
  ...SHARED_ACCESS_FILES,
  ...Object.keys(EMPLOYEE_PROJECT_FILES),
  ...EMPLOYEE_ADAPTERS,
  "dist/core/catalog.js",
  "openapi.json",
  "tools.json",
  "examples.json",
];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function posix(rel) {
  return rel.split(sep).join("/");
}

function isTemp(base) {
  return (
    base.startsWith(".") ||
    base.startsWith("~") ||
    base.endsWith("~") ||
    /\.(?:tmp|temp|swp|swo|bak|orig|log|tsbuildinfo|map)$/i.test(base)
  );
}

function walk(dir, root = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error("打包来源不得包含符号链接");
    if (stat.isDirectory()) {
      if (entry.name === ".git" || entry.name === ".local") throw new Error("打包来源包含禁止目录");
      walk(full, root, out);
      continue;
    }
    if (!stat.isFile()) throw new Error("打包来源包含非常规文件");
    const rel = posix(relative(root, full));
    if (isTemp(entry.name)) continue;
    out.push({ rel, full, bytes: stat.size });
  }
  return out;
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function readJson(path) {
  return JSON.parse(readText(path));
}

function assertInside(rel) {
  if (
    !rel ||
    rel.includes("\\") ||
    rel.includes("\0") ||
    rel.startsWith("/") ||
    rel.includes(":") ||
    rel.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error("非法归档路径: " + rel);
  }
}

// Windows archive exports can apply core.autocrlf even to a subtree checked
// out as LF. TypeScript also preserves those CRLFs inside template literals.
function projectText(bytes) {
  const text=bytes.toString("utf8");
  if(!bytes.equals(Buffer.from(text,"utf8")))throw new Error("项目文本须为有效 UTF-8");
  return Buffer.from(text.replaceAll("\r\n","\n"),"utf8");
}

function collectCore(root) {
  const rootPkg = readJson(join(root, "package.json"));
  if (rootPkg.name !== CORE_NAME || rootPkg.version !== EXPECTED_VERSION) {
    throw new Error("当前源码不是 OpenZenTao Core 1.0.0 候选");
  }
  const version = rootPkg.version;
  const top = `${CORE_NAME}-${version}`;
  const files = new Map();

  // 白名单 dist：仅当前编译产物中的 .js 常规文件，跳过隐藏与临时文件。
  const distDir = join(root, "dist");
  if (!existsSync(distDir)) throw new Error("缺少 dist 构建产物");
  const requiredJs=new Set(walk(join(root,"src")).map(f=>f.rel).filter(f=>f.endsWith(".ts")).map(f=>f.slice(0,-3)+".js"));
  for (const file of walk(distDir)) {
    const base = file.rel.split("/").pop();
    if (!base.endsWith(".js") || file.rel.split("/").some((p) => p.startsWith("."))) continue;
    assertInside(file.rel);
    if(!requiredJs.delete(file.rel))throw new Error("存在没有源码的构建文件: "+file.rel);
    if(!file.bytes)throw new Error("构建文件为空: "+file.rel);
    files.set(`dist/${file.rel}`, readFileSync(file.full));
  }
  if(requiredJs.size)throw new Error("缺少或损坏的构建文件: "+[...requiredJs].join(", "));
  for (const required of REQUIRED_DIST) {
    const buf = files.get(required);
    if (!buf) throw new Error("缺少或损坏的构建文件: " + required);
    if (buf.length === 0) throw new Error("构建文件为空: " + required);
  }

  // 运行时唯一依赖 zod：版本与父工程一致，附许可，只收运行所需文件。
  const depVersion = rootPkg.dependencies?.zod;
  const zodDir = join(root, "node_modules", "zod");
  const zodPkgPath = join(zodDir, "package.json");
  if (!depVersion || !existsSync(zodPkgPath)) throw new Error("缺少运行时依赖 zod");
  const zodPkg = readJson(zodPkgPath);
  if (zodPkg.version !== depVersion) throw new Error("zod 版本与 package.json 不一致");
  if (zodPkg.license !== "MIT") throw new Error("zod 许可信息异常");
  const zodLicense = join(zodDir, "LICENSE");
  if (!existsSync(zodLicense) || !readText(zodLicense).includes("MIT License")) {
    throw new Error("缺少 zod MIT 许可文件");
  }
  for (const name of ["package.json", "LICENSE"]) {
    files.set(`node_modules/zod/${name}`, readFileSync(join(zodDir, name)));
  }
  for (const file of walk(zodDir)) {
    if (file.rel === "package.json" || file.rel === "LICENSE") continue;
    const base = file.rel.split("/").pop();
    const keep =
      base.endsWith(".js") ||
      base.endsWith(".cjs") ||
      base === "package.json";
    if (!keep) continue;
    files.set(`node_modules/zod/${file.rel}`, readFileSync(file.full));
  }
  if (!files.has("node_modules/zod/index.js") || !files.has("node_modules/zod/index.cjs")) {
    throw new Error("zod 运行入口缺失");
  }

  const add = rel => {
    const full = join(root, ...rel.split("/"));
    if (!existsSync(full)) {
      throw new Error("缺少打包白名单文件: " + rel);
    }
    const stat = lstatSync(full);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("白名单条目不是常规文件: " + rel);
    const buf = readFileSync(full);
    if (buf.length === 0) throw new Error("白名单文件为空: " + rel);
    files.set(rel, buf);
  };
  add("scripts/approve.mjs");
  add("docs/ACCESS.md");
  add("docs/contract.md");
  add("README.md");
  add("docs/OPERATIONS.md");
  add("docs/ROLLBACK.md");
  add("ops/zentao/package.py");
  add("ops/zentao/switch.sh");
  add("ops/zentao/relay-writes.conf");
  add("ops/production/index.html");
  add("ops/production/access.js");
  add("docs/CAPABILITIES.md");
  add("docs/NOTIFICATIONS.md");
  add("docs/rules.md");
  add("docs/REUSE.md");

  const customDir = join(root, "ops", "zentao", "custom");
  if (!existsSync(customDir)) throw new Error("缺少禅道 custom 扩展");
  const custom = walk(customDir);
  if (custom.length === 0) throw new Error("禅道 custom 扩展为空");
  for (const file of custom) {
    if(!file.rel.endsWith(".php"))throw new Error("禅道扩展包含未登记文件");
    const buf = readFileSync(file.full);
    if (buf.length === 0) throw new Error("扩展文件为空: " + file.rel);
    files.set(`ops/zentao/custom/${file.rel}`, buf);
  }

  // 精简运行期 package.json，不携带构建/测试脚本与开发依赖。
  const slim = {
    name: CORE_NAME,
    version,
    description: rootPkg.description,
    private: true,
    type: "module",
    engines: { node: ">=24.11.0 <25" },
    scripts: {
      start: "node dist/main.js",
      cli: "node dist/adapters/cli.js",
      mcp: "node dist/adapters/mcp.js",
      approve: "node scripts/approve.mjs",
    },
    dependencies: { zod: depVersion },
  };
  files.set("package.json", Buffer.from(JSON.stringify(slim, null, 2) + "\n", "utf8"));

  const entries = new Map();
  for (const [rel, buf] of files) {
    assertInside(rel);
    entries.set(`${top}/${rel}`, rel.startsWith("node_modules/") ? buf : projectText(buf));
  }
  return { version, top, entries };
}

function accessFile(root, rel) {
  const file = join(root, rel);
  if (!existsSync(file) || !lstatSync(file).isFile() ||
      posix(relative(realpathSync(root), realpathSync(file))) !== rel) {
    throw new Error("接入包白名单文件缺失或越界: " + rel);
  }
  const bytes = projectText(readFileSync(file));
  if (!bytes.length) throw new Error("接入包白名单文件为空: " + rel);
  return bytes;
}

function assertEmployeeFiles(top, entries) {
  for (const rel of EMPLOYEE_FILES) {
    if (!entries.has(`${top}/${rel}`)) throw new Error("员工接入包缺少文件: " + rel);
  }
  if (entries.size !== EMPLOYEE_FILES.length) throw new Error("员工接入包含白名单外文件");
}

async function collectAccess(root, out) {
  const staging = join(out, ".staging");
  const accessDir = join(staging, `${ACCESS_NAME}-${EXPECTED_VERSION}`);
  const makeAccessUrl = pathToFileURL(join(root, "scripts", "make-access.mjs")).href;
  const { buildAccess } = await import(makeAccessUrl);
  if (typeof buildAccess !== "function") throw new Error("无法加载接入包生成函数");
  buildAccess(accessDir);
  const pkg = readJson(join(accessDir, "package.json"));
  if (pkg.name !== ACCESS_NAME || pkg.version !== EXPECTED_VERSION) {
    throw new Error("接入包版本或名称异常");
  }
  const top = `${ACCESS_NAME}-${pkg.version}`;
  const entries = new Map();
  for (const rel of SHARED_ACCESS_FILES) {
    entries.set(`${top}/${rel}`, accessFile(accessDir, rel));
  }
  for (const [rel, source] of Object.entries(EMPLOYEE_PROJECT_FILES)) {
    entries.set(`${top}/${rel}`, accessFile(root, source));
  }

  // 保留通用 HTTP 客户端供开发者和恢复演练使用，CLI 与 MCP 仅提供读取、预览与回执，签名留给独立终端。
  const sharedClientImport = 'from "./client.js";';
  for (const rel of EMPLOYEE_ADAPTERS) {
    const source = accessFile(accessDir, rel).toString("utf8");
    if (source.split(sharedClientImport).length !== 2) throw new Error("无法限制员工接入入口: " + rel);
    const guarded = source.replace(sharedClientImport, 'from "../../developer/access/employee-client.mjs";');
    entries.set(`${top}/${rel}`, Buffer.from(guarded));
  }

  const { tools } = await import(pathToFileURL(join(root, "dist/core/catalog.js")).href);
  const { openapi, toolsToMcpTools } = await import(pathToFileURL(join(root, "dist/adapters/spec.js")).href);
  const mcpTools = toolsToMcpTools(tools.filter(t=>t.access==="read" || t.name==="preview_operation"));
  const names = new Set(mcpTools.map((tool) => tool.name));
  const employeeTools = tools.filter((tool) => names.has(tool.name));
  const examples = Object.fromEntries(Object.entries(readJson(join(accessDir, "examples.json")))
    .filter(([name]) => names.has(name)));
  for (const [name, value] of Object.entries({ "openapi.json": openapi(employeeTools,true), "tools.json": mcpTools, "examples.json": examples })) {
    entries.set(`${top}/${name}`, Buffer.from(JSON.stringify(value, null, 2) + "\n"));
  }
  entries.set(`${top}/dist/core/catalog.js`, Buffer.from("export const tools = " + JSON.stringify(employeeTools) + ";\n"));
  assertEmployeeFiles(top, entries);
  removeCreatedDir(staging,out);
  return { version: pkg.version, top, entries, audience: EMPLOYEE_AUDIENCE };
}

function scanSafe(archiveName, entries) {
  const user = userInfo().username;
  const host = hostname();
  const patterns = [
    { label: "Windows 绝对路径", re: /\b[A-Za-z]:[\\/]/ },
    { label: "用户目录绝对路径", re: /(?:^|[^A-Za-z0-9_.-])\/(?:Users|home)\/[A-Za-z0-9._-]+/ },
    { label: "私钥材料", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  ];
  if (user.length >= 3 && !/^(?:root|user|admin|node|runner)$/i.test(user)) patterns.push({ label: "本机用户账号", re: new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") });
  if (host.length >= 3) patterns.push({ label: "本机主机名", re: new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") });
  for (const [path, buf] of entries) {
    if (buf.includes(0)) throw new Error(`${archiveName} 含二进制或空字节文件: ${path}`);
    const text = buf.toString("utf8");
    const rel = path.slice(path.indexOf("/") + 1);
    if (
      /(?:^|\/)(?:\.git|\.env[^/]*|\.local|clients|approvers|test|src|coverage|artifacts)(?:\/|$)/.test(rel) ||
      /(?:^|\/)(?:server\.json|wecom\.json|package-lock\.json)$/.test(rel) ||
      /\.(?:sqlite|db|sqlite-wal|sqlite-shm|tgz|tar|gz|zip|map|log|tmp)$/i.test(rel)
    ) {
      throw new Error(`${archiveName} 含禁止打包的文件: ${path}`);
    }
    for (const { label, re } of patterns) {
      if (re.test(text)) throw new Error(`${archiveName} 命中${label}: ${path}`);
    }
  }
}

function writeOctal(header, offset, length, value) {
  const text = value.toString(8).padStart(length - 1, "0") + "\0";
  header.write(text, offset, length, "ascii");
}

function tarHeader(path, size, mode) {
  const bytes = Buffer.byteLength(path, "utf8");
  let name = path;
  let prefix = "";
  if (bytes > 100) {
    let splitAt = -1;
    for (let i = 0; i < path.length; i++) {
      if (path[i] !== "/") continue;
      const p = path.slice(0, i);
      const n = path.slice(i + 1);
      if (Buffer.byteLength(p, "utf8") <= 155 && Buffer.byteLength(n, "utf8") <= 100) splitAt = i;
    }
    if (splitAt < 0) throw new Error("归档路径过长: " + path);
    prefix = path.slice(0, splitAt);
    name = path.slice(splitAt + 1);
  }
  const header = Buffer.alloc(CHUNK, 0);
  header.write(name, 0, 100, "utf8");
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, EPOCH);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  writeOctal(header, 329, 8, 0);
  writeOctal(header, 337, 8, 0);
  header.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

function createTar(entries) {
  const chunks = [];
  for (const path of [...entries.keys()].sort()) {
    assertInside(path);
    const data = entries.get(path);
    if (data.length > 0o77777777777) throw new Error("单文件过大: " + path);
    chunks.push(tarHeader(path, data.length, 0o644));
    chunks.push(data);
    const pad = (CHUNK - (data.length % CHUNK)) % CHUNK;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(CHUNK * 2, 0));
  return Buffer.concat(chunks);
}

function gzipDeterministic(data) {
  const deflated = deflateRawSync(data, { level: 9 });
  const header = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x03]);
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc32(data) >>> 0, 0);
  trailer.writeUInt32LE(data.length >>> 0, 4);
  return Buffer.concat([header, deflated, trailer]);
}

function parseTar(buffer) {
  const entries = new Map();
  let ended = 0;
  for (let offset = 0; offset < buffer.length; offset += CHUNK) {
    if (offset + CHUNK > buffer.length) throw new Error("归档被截断");
    const header = buffer.subarray(offset, offset + CHUNK);
    if (header.every((b) => b === 0)) {
      ended++;
      if (ended === 2) {
        if (offset + CHUNK !== buffer.length) throw new Error("归档尾部含多余数据");
        return entries;
      }
      continue;
    }
    if (ended) throw new Error("归档零块位置异常");
    const stored = header.toString("ascii", 148, 156);
    if (!/^[0-7]{6}\0 ?$/.test(stored)) throw new Error("归档校验和字段损坏");
    let sum = 0;
    for (let i = 0; i < CHUNK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (parseInt(stored.slice(0, 6), 8) !== sum) throw new Error("归档头校验和失败");
    if (header.subarray(257, 263).toString("ascii") !== "ustar\0") throw new Error("归档格式不是 ustar");
    const type = String.fromCharCode(header[156]);
    if (type !== "0" && type !== "\0") throw new Error("归档包含非普通文件条目");
    let nameEnd = 100;
    for (let i = 0; i < 100; i++) {
      if (header[i] === 0) {
        nameEnd = i;
        break;
      }
    }
    const name = header.toString("utf8", 0, nameEnd);
    let prefixEnd = 345;
    while (prefixEnd < 500 && header[prefixEnd] !== 0) prefixEnd++;
    const prefix = header.toString("utf8", 345, prefixEnd);
    const path = prefix ? `${prefix}/${name}` : name;
    assertInside(path);
    const mode = parseInt(header.toString("ascii", 100, 108).replace(/\0.*$/, ""), 8);
    const size = parseInt(header.toString("ascii", 124, 136).replace(/\0.*$/, ""), 8);
    if (!Number.isFinite(mode) || !Number.isFinite(size) || size < 0) throw new Error("归档头数值无效");
    if (entries.has(path)) throw new Error("归档存在重复条目: " + path);
    const dataStart = offset + CHUNK;
    if (dataStart + size > buffer.length) throw new Error("归档文件数据截断");
    entries.set(path, { data: buffer.subarray(dataStart, dataStart + size), mode });
    offset += Math.ceil(size / CHUNK) * CHUNK;
  }
  throw new Error("归档缺少结束零块");
}

function readArchive(file) {
  const compressed = readFileSync(file);
  let tar;
  try {
    tar = gunzipSync(compressed,{maxOutputLength:64*1024*1024});
  } catch {
    throw new Error("归档 gzip 损坏: " + file);
  }
  return { compressed, entries: parseTar(tar) };
}

function manifestFor(name, top, bytes, entries) {
  const files = [...entries.keys()].sort().map((path) => ({
    path,
    size: entries.get(path).length,
    sha256: sha256(entries.get(path)),
    mode: "0644",
  }));
  return {
    name,
    topLevelDir: top,
    bytes: bytes.length,
    sha256: sha256(bytes),
    files,
  };
}

export function verifyCandidate(target, { requireEmployeeAccess = false } = {}) {
  const out = resolve(target);
  if (!existsSync(out)) throw new Error("候选目录不存在");
  const manifest = readJson(join(out, "manifest.json"));
  if (manifest.format !== 1 || manifest.version !== EXPECTED_VERSION || !Array.isArray(manifest.archives) ||
      manifest.archives.length!==2 || manifest.node!==">=24.11.0 <25" || manifest.sourceDateEpoch!==EPOCH) {
    throw new Error("候选清单格式无效");
  }
  const sumsText = readText(join(out, "SHA256SUMS"));
  const sums = new Map();
  for (const line of sumsText.split("\n")) {
    if (!line) continue;
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match || sums.has(match[2])) throw new Error("SHA256SUMS 格式无效");
    sums.set(match[2], match[1]);
  }
  if (sums.size !== manifest.archives.length+1 || sums.get("manifest.json")!==sha256(readFileSync(join(out,"manifest.json"))))
    throw new Error("SHA256SUMS 与清单不一致");
  const seen = new Set();
  for (const archive of manifest.archives) {
    if (seen.has(archive.name)) throw new Error("清单归档名重复");
    seen.add(archive.name);
    if (![CORE_NAME, ACCESS_NAME].some(stem=>archive.topLevelDir===stem+"-"+EXPECTED_VERSION) ||
      archive.name!==archive.topLevelDir+".tar.gz" || !Array.isArray(archive.files) || !archive.files.length)
      throw new Error("清单归档名异常");
    const file = join(out, archive.name);
    if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error("缺少候选归档: " + archive.name);
    const { compressed, entries } = readArchive(file);
    if (compressed.length !== archive.bytes || sha256(compressed) !== archive.sha256) {
      throw new Error("候选归档摘要或大小不匹配: " + archive.name);
    }
    if (sums.get(archive.name) !== archive.sha256) throw new Error("SHA256SUMS 与清单不一致: " + archive.name);
    if (entries.size !== archive.files.length) throw new Error("归档文件数与清单不一致: " + archive.name);
    if (archive.topLevelDir === `${ACCESS_NAME}-${EXPECTED_VERSION}`) {
      if (requireEmployeeAccess && archive.audience !== EMPLOYEE_AUDIENCE) {
        throw new Error("接入包缺少员工分发标记");
      }
      if (archive.audience === EMPLOYEE_AUDIENCE) {
        assertEmployeeFiles(archive.topLevelDir, entries);
        scanSafe(archive.name, new Map([...entries].map(([path, entry]) => [path, entry.data])));
      }
    }
    for (const item of archive.files) {
      if (!item.path.startsWith(archive.topLevelDir + "/")) throw new Error("清单文件越出归档顶层目录");
      const entry = entries.get(item.path);
      if (!entry) throw new Error("归档缺少清单文件: " + item.path);
      if (entry.mode !== 0o644 || item.mode!=="0644") throw new Error("归档文件权限异常: " + item.path);
      if (entry.data.length !== item.size || sha256(entry.data) !== item.sha256) {
        throw new Error("归档内文件校验失败: " + item.path);
      }
      entries.delete(item.path);
    }
    if (entries.size !== 0) throw new Error("归档含清单外文件: " + archive.name);
  }
  return manifest;
}

function removeCreatedDir(path,parent) {
  const actual=realpathSync(path);
  if(lstatSync(path).isSymbolicLink() || dirname(actual)!==realpathSync(parent))
    throw Error("拒绝清理非本次创建的目录");
  rmSync(actual,{recursive:true,force:true});
}
export async function buildCandidate(target, options = {}) {
  if (!target) throw new Error("必须提供未创建的目标目录");
  const root = resolve(options.root ?? PROJECT_ROOT);
  const out = resolve(target);
  if (existsSync(out)) throw new Error("目标目录必须未创建");
  const core = collectCore(root);
  scanSafe(`${CORE_NAME}-${core.version}.tar.gz`, core.entries);

  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out);
  try {
    const access = await collectAccess(root, out);
    scanSafe(`${ACCESS_NAME}-${access.version}.tar.gz`, access.entries);

    const built = [core, access]
      .map(({ top, entries, audience }) => {
        const bytes = gzipDeterministic(createTar(entries));
        const name = `${top}.tar.gz`;
        return { name, bytes, top, entries, audience };
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, bytes, top, entries, audience }) => {
        const manifest = manifestFor(name, top, bytes, entries);
        if (audience) manifest.audience = audience;
        writeFileSync(join(out, name), bytes);
        return manifest;
      });
    const manifest = {
      format: 1,
      version: EXPECTED_VERSION,
      sourceDateEpoch: EPOCH,
      node: ">=24.11.0 <25",
      archives: built,
    };
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
    writeFileSync(
      join(out, "SHA256SUMS"),
      [...manifest.archives,"manifest.json"].map((entry) => typeof entry==="string"
        ? sha256(readFileSync(join(out,entry)))+"  "+entry : `${entry.sha256}  ${entry.name}`).join("\n") + "\n",
      "utf8",
    );
    verifyCandidate(out, { requireEmployeeAccess: true });
    return manifest;
  } catch (error) {
    removeCreatedDir(out,dirname(out));
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const target = process.argv[2];
    if (!target || process.argv.length !== 3) throw new Error("用法: node ops/package/build.mjs <未创建的目标目录>");
    const manifest = await buildCandidate(target);
    for (const archive of manifest.archives) {
      console.log(`${archive.name}  ${archive.bytes}  ${archive.sha256}`);
    }
    console.log(`manifest.json  SHA256SUMS`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
