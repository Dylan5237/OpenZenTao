// Employee launcher. A session belongs to one HTTPS origin and one OS user.
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { createPrivateKey, createPublicKey, randomUUID, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";

const DEFAULT_DIR = join(homedir(), ".openzentao");
const TOKEN_RE = /^[A-Za-z0-9_-]{40,128}$/;
const PRIVATE_KEY_FILE_LIMIT = 4096;
const NOTICE_COMMANDS = new Set([
  "notice-status",
  "notice-begin",
  "notice-complete",
  "notice-subscribe",
  "notice-stop",
]);
const TLS_CODES = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function fail(message, code) {
  const err = new Error(message);
  if (code) err.code = code;
  throw err;
}

export function formatDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "未知";
  if (ms <= 0) return "已到期";
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return hours > 0 ? `约 ${hours} 小时 ${mins} 分钟` : `约 ${Math.max(1, mins)} 分钟`;
}

export function formatMcpConfig(scriptPath) {
  const normalized = String(scriptPath).replaceAll("\\", "/");
  return {
    mcpServers: {
      openzentao: {
        command: "node",
        args: ["--use-system-ca", normalized, "mcp"],
      },
    },
  };
}

function checkNodeVersion(version = process.versions.node) {
  const [major, minor] = String(version).split(".").map(Number);
  return major === 24 && minor >= 11;
}

function defaultProtect(data, operation, isWindows = process.platform === "win32") {
  if (!isWindows) return data;
  const exe = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$inBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
    "$outBytes=[Security.Cryptography.ProtectedData]::" + operation + "($inBytes,$null,'CurrentUser');" +
    "[Console]::Out.Write([Convert]::ToBase64String($outBytes))";
  const r = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: data.toString("base64"),
    windowsHide: true,
    encoding: "utf8",
  });
  if (r.status !== 0) fail("无法访问本人 Windows 凭据保护服务。");
  return Buffer.from(r.stdout, "base64");
}

function safeUnlink(filePath) {
  try {
    if (existsSync(filePath)) unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

async function promptHiddenInput(label) {
  const input = process.stdin;
  const output = process.stderr;
  if (!input.isTTY || !output.isTTY) fail("请在本人的交互式终端输入。");
  output.write(label);
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  try {
    return await new Promise((resolvePromise, reject) => {
      let value = "";
      function keyPress(ch, key) {
        if (key?.name === "return" || key?.name === "enter" || (key?.ctrl && key.name === "c")) {
          input.off("keypress", keyPress);
          if (key.ctrl) reject(new Error("已取消"));
          else resolvePromise(value);
        } else if (key?.name === "backspace") {
          value = Array.from(value).slice(0, -1).join("");
        } else if (typeof ch === "string" && ch && !key?.ctrl && !key?.meta) {
          value += ch.replace(/[\u0000-\u001f\u007f]/g, "");
        }
      }
      input.on("keypress", keyPress);
    });
  } finally {
    input.setRawMode(false);
    input.pause();
    output.write("\n");
  }
}

async function promptCredentials() {
  const input = process.stdin;
  const output = process.stderr;
  if (!input.isTTY || !output.isTTY) fail("请在本人的交互式终端登录。");
  const rl = createInterface({ input, output });
  const account = (await rl.question("禅道账号 ")).trim();
  rl.close();
  return { account, password: await promptHiddenInput("禅道密码（输入不回显） ") };
}

async function promptCallbackUrl() {
  return await promptHiddenInput("请粘贴企微回调地址（输入不回显，粘贴后按回车） ");
}

function isPrivateOwner(stat, isWindows) {
  return isWindows || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
}

function readKeyObject(file, isWindows, signatureApi) {
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    fail("密钥文件缺失或无效。");
  }
  if (!stat.isFile()) fail("密钥文件缺失或无效。");
  if (stat.size <= 0 || stat.size > PRIVATE_KEY_FILE_LIMIT) fail("密钥文件权限无效。");
  if (isWindows ? !signatureApi.isWindowsPrivatePath(file, false) : !isPrivateOwner(stat, false)) {
    fail("密钥文件权限无效。");
  }
  let fd;
  try {
    const flags = fsConstants.O_RDONLY | (isWindows ? 0 : (fsConstants.O_NOFOLLOW ?? 0));
    try {
      fd = openSync(file, flags);
    } catch (error) {
      if (error?.code === "EACCES" || error?.code === "EPERM" || error?.code === "ELOOP") fail("密钥文件权限无效。");
      fail("密钥文件缺失或无效。");
    }
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size <= 0 || opened.size > PRIVATE_KEY_FILE_LIMIT || (!isWindows && !isPrivateOwner(opened, false))) {
      fail("密钥文件权限无效。");
    }
    const buffer = Buffer.alloc(PRIVATE_KEY_FILE_LIMIT + 1);
    const read = readSync(fd, buffer, 0, PRIVATE_KEY_FILE_LIMIT + 1, null);
    if (read <= 0 || read > PRIVATE_KEY_FILE_LIMIT) fail("密钥文件无效。");
    let value;
    try {
      value = JSON.parse(buffer.subarray(0, read).toString("utf8"));
    } catch {
      fail("密钥文件无效。");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("密钥文件无效。");
    return value;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function loadPersonalKey(keyDir, account, isWindows, signatureApi) {
  let dir;
  try {
    dir = lstatSync(keyDir);
  } catch {
    fail("请使用本人私有目录。");
  }
  if (!dir.isDirectory() || (isWindows ? !signatureApi.isWindowsPrivatePath(keyDir, true) : !isPrivateOwner(dir, false))) {
    fail("请使用本人私有目录。");
  }
  const publicFile = readKeyObject(join(keyDir, "public.json"), isWindows, signatureApi);
  const approverFile = readKeyObject(join(keyDir, "approver.json"), isWindows, signatureApi);
  if (publicFile.account !== account || approverFile.account !== account) fail("密钥与本人账号不匹配。");
  if (typeof publicFile.publicKey !== "string" || typeof approverFile.privateKey !== "string" || !approverFile.privateKey) {
    fail("密钥文件无效。");
  }
  let privateKeyPem;
  try {
    privateKeyPem = signatureApi.decodeApproverPrivateKey(approverFile, isWindows);
  } catch {
    fail("密钥文件无效。");
  }
  let derived;
  let normalized;
  try {
    const publicKey = createPublicKey(publicFile.publicKey);
    const privateKey = createPrivateKey(privateKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519" || privateKey.asymmetricKeyType !== "ed25519") throw Error();
    normalized = publicFile.publicKey.replaceAll("\r\n", "\n");
    if (publicKey.export({ type: "spki", format: "pem" }) !== normalized) throw Error();
    derived = createPublicKey(privateKey).export({ type: "spki", format: "pem" });
  } catch {
    fail("密钥文件无效。");
  }
  if (derived !== normalized) fail("密钥文件不匹配。");
  return { publicKey: publicFile.publicKey, privateKey: privateKeyPem };
}

function parseCallbackUrl(raw, serviceUrl) {
  const text = String(raw ?? "").trim();
  if (!text || text.length > 4096 || /[\u0000-\u001f\u007f]/.test(text)) {
    fail("回调地址无效，请粘贴包含 code 和 state 的本人回调地址。");
  }
  let parsed;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      parsed = new URL(text);
    } catch {
      fail("回调地址无效，请粘贴包含 code 和 state 的本人回调地址。");
    }
    if (parsed.origin !== serviceUrl) fail("回调地址与服务地址不匹配。");
    if (parsed.pathname !== "/") fail("回调地址无效，请粘贴包含 code 和 state 的本人回调地址。");
  } else {
    const suffix = text.startsWith("?") ? text : text.startsWith("/") ? text : `/?${text}`;
    try {
      parsed = new URL(suffix, serviceUrl);
    } catch {
      fail("回调地址无效，请粘贴包含 code 和 state 的本人回调地址。");
    }
    if (parsed.origin !== serviceUrl || parsed.pathname !== "/") {
      fail("回调地址无效，请粘贴包含 code 和 state 的本人回调地址。");
    }
  }
  const codes = parsed.searchParams.getAll("code");
  const states = parsed.searchParams.getAll("state");
  const code = codes.length === 1 ? codes[0] : "";
  const state = states.length === 1 ? states[0] : "";
  if (
    !code ||
    !state ||
    code.length > 2048 ||
    state.length > 2048 ||
    /[\u0000-\u001f\u007f\s]/.test(code + state)
  ) {
    fail("回调地址无效，请粘贴包含 code 和 state 的本人回调地址。");
  }
  return { code, state };
}

function formatNoticeData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data === undefined ? "" : String(data);
  const lines = [];
  const add = (label, value) => {
    if (value !== undefined && value !== null && value !== "") lines.push(`${label}：${value}`);
  };
  if (typeof data.channel === "string") add("通知渠道", data.channel);
  else if (typeof data.channelEnabled === "boolean") add("通知渠道", data.channelEnabled ? "已启用" : "未启用");
  if (typeof data.bound === "boolean") add("企微绑定", data.bound ? "已绑定" : "未绑定");
  if (typeof data.verified === "boolean") add("企微验证", data.verified ? "已通过" : "未通过");
  if (typeof data.subscribed === "boolean") add("独立后台通知", data.subscribed ? "已授权" : "未授权");
  if (typeof data.enabled === "boolean") add("通知状态", data.enabled ? "已启用" : "未启用");
  if (typeof data.account === "string") add("账号", data.account);
  if (typeof data.externalId === "string") add("企微身份", data.externalId);
  if (Array.isArray(data.productIds)) add("产品范围", data.productIds.length ? data.productIds.join(", ") : "（空）");
  if (Array.isArray(data.events)) add("订阅事件", data.events.length ? data.events.join(", ") : "（空）");
  if (Array.isArray(data.availableProductIds)) {
    add("可订阅产品范围", data.availableProductIds.length ? data.availableProductIds.join(", ") : "（无）");
  }
  if (Array.isArray(data.availableEvents)) {
    if (data.channelEnabled === false) add("提示", "通知渠道已暂停，保留已保存的订阅");
    else if (data.availableEvents.includes("task_due")) add("临期提醒", "未来 3 个工作日，日报已覆盖的同一提醒不重复发送");
    else add("临期提醒", "当前策略、权限或数据范围不支持");
    add("其他提醒", "Bug 受理和主管改期需要专门授权，发布反馈和设计移交暂未开放");
    add("可订阅事件", data.availableEvents.length ? data.availableEvents.join(", ") : "（无）");
  }
  if (typeof data.expiresAt === "number" && Number.isFinite(data.expiresAt)) {
    add("到期", new Date(data.expiresAt).toLocaleString());
  }
  return lines.length ? lines.join("\n") : JSON.stringify(data, null, 2);
}

function parseNoticeFlags(args, command) {
  let json = false;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else if (command === "notice-complete") {
      fail("回调地址请粘贴到交互终端，不接受命令行参数。");
    } else {
      fail("通知命令参数无效。");
    }
  }
  return json;
}

function parseNoticeSubscribeArgs(args) {
  let json = false;
  const productValues = [];
  const eventValues = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (!["--products", "--product-ids", "--productIds", "--events"].includes(flag)) {
      fail("订阅参数无效，请使用 --products 和 --events。");
    }
    let value = eq >= 0 ? arg.slice(eq + 1) : undefined;
    if (value === undefined) {
      i += 1;
      value = args[i];
    }
    if (value === undefined || value === "") fail("订阅请指定产品编号和事件。");
    (flag === "--events" ? eventValues : productValues).push(value);
  }
  if (!productValues.length || !eventValues.length) fail("订阅请指定产品编号和事件。");
  const productIds = [];
  for (const raw of productValues.join(",").split(/[,\s]+/).filter(Boolean)) {
    if (!/^[1-9]\d{0,9}$/.test(raw)) fail("产品编号无效。");
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) fail("产品编号无效。");
    if (!productIds.includes(id)) productIds.push(id);
  }
  const events = [];
  for (const raw of eventValues.join(",").split(/[,\s]+/).filter(Boolean)) {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(raw)) fail("事件无效。");
    if (!events.includes(raw)) events.push(raw);
  }
  if (!productIds.length || !events.length) fail("订阅请指定产品编号和事件。");
  return { productIds, events, json };
}

export function classifyError(error, command) {
  const causeCode = error?.cause?.code;
  if (typeof causeCode === "string" && TLS_CODES.has(causeCode)) {
    return "TLS_CERT_ERROR · 公司内网 HTTPS 证书校验失败，请确认使用 --use-system-ca 且系统已信任公司根证书，切勿跳过 TLS 校验。";
  }
  const reason = error?.code ?? causeCode ?? error?.message ?? "CONNECTION_ERROR";
  const directMessages = new Set([
    "请在本人的交互式终端登录。",
    "请在本人的交互式终端输入。",
    "请保护个人目录权限。",
    "旧配置与目标禅道不匹配，请在本人终端运行 login。",
    "旧配置权限不匹配。",
    "请先核对服务地址再登录。",
    "服务地址无效。",
    "登录不接受命令行账号或密码。",
    "登记请指定本人私有目录，可选 --from-better。",
    "撤销签名无需参数。",
    "无法创建本人私有密钥目录。",
    "请使用本人私有目录。",
    "密钥文件缺失或无效。",
    "密钥文件权限无效。",
    "密钥文件无效。",
    "密钥文件不匹配。",
    "密钥与本人账号不匹配。",
    "撤销未确认。",
    "请使用本人账号重新验证。",
    "授权链接无效。",
    "回调地址请粘贴到交互终端，不接受命令行参数。",
    "回调地址无效，请粘贴包含 code 和 state 的本人回调地址。",
    "回调地址与服务地址不匹配。",
    "通知命令参数无效。",
    "订阅参数无效，请使用 --products 和 --events。",
    "订阅请指定产品编号和事件。",
    "产品编号无效。",
    "事件无效。",
    "通知结果无效。",
    "已取消",
    "请求频繁，请稍后登录。",
    "请求频繁，请稍后重试。",
    "无法访问本人 Windows 凭据保护服务。",
    "会话文件校验失败。",
    "身份不一致。",
  ]);
  if (directMessages.has(reason)) return reason;
  const noticeCommand = typeof command === "string" && command.startsWith("notice");
  if (noticeCommand) {
    switch (reason) {
      case "UNAUTHORIZED":
        return "UNAUTHORIZED · 本人会话无效或已过期，请在终端重新运行 login 后再操作通知。";
      case "AUTH_CHANGED":
        return "AUTH_CHANGED · 本人授权状态已变化，已清理本机会话，请重新登录后再操作通知。";
      case "FORBIDDEN":
        return "FORBIDDEN · 本人无权执行该通知操作，或授权范围超出当前允许范围。";
      case "NOT_VISIBLE":
        return "NOT_VISIBLE · 本人当前没有获准读取的产品或该对象不可见。";
      case "INVALID_INPUT":
        return "INVALID_INPUT · 请核对产品编号、事件与本人账号密码后重试。";
      case "CHANNEL_DISABLED":
        return "CHANNEL_DISABLED · 当前服务未启用员工自助企微通知，请以实际授权状态为准。";
      case "RECIPIENT_UNAVAILABLE":
        return "RECIPIENT_UNAVAILABLE · 本人通知接收授权当前不可用。";
      case "RECIPIENT_UNAUTHORIZED":
        return "RECIPIENT_UNAUTHORIZED · 本人通知接收授权已被撤销。";
      case "UNSUPPORTED":
        return "UNSUPPORTED · 当前服务未开放员工自助通知接口。";
      case "WECOM_STATE_INVALID":
        return "WECOM_STATE_INVALID · 本人企微验证已失效，请重新运行 notice-begin 后在新链接中完成验证。";
      case "WECOM_BINDING_CONFLICT":
        return "WECOM_BINDING_CONFLICT · 企微身份与现有绑定或可信映射冲突，请联系管理员核对。";
      case "WECOM_MEMBER_UNVERIFIED":
        return "WECOM_MEMBER_UNVERIFIED · 请先完成本人企微绑定（notice-begin 与 notice-complete），再授权独立后台通知。";
      case "WECOM_VERIFY_UNAVAILABLE":
        return "WECOM_VERIFY_UNAVAILABLE · 企微验证请求较多，请稍后重试。";
      case "RESULT_CHANGED":
        return "RESULT_CHANGED · 数据或授权状态已变化，请重新核对状态后重试，切勿自动重复提交订阅。";
    }
  }
  if (command === "login" && reason === "NOT_VISIBLE") {
    return "NOT_VISIBLE · 本人当前没有获准读取的产品，请联系管理员核对产品授权范围。";
  }
  if (command === "login" && reason === "INVALID_INPUT") {
    return "INVALID_INPUT · 请填写有效的本人禅道账号和密码。";
  }
  if (command === "enroll" && reason === "FORBIDDEN") {
    return "FORBIDDEN · 本人签名公钥登记被拒绝：密钥不匹配、已有绑定或服务未开放自助登记。";
  }
  if (command === "mcp" && reason === "UNAUTHORIZED") {
    return "UNAUTHORIZED · 本机尚无有效个人会话，请先在本人终端运行 node --use-system-ca openzentao.mjs login，再重载 MCP 客户端。";
  }
  if (command === "logout") {
    const safe = /^[A-Z_0-9]{2,55}$/.test(reason) ? reason : "CONNECTION_ERROR";
    return `${safe} · 已移除本地会话，但服务端退出状态未确认，请检查网络或重新登录后再次退出。`;
  }
  const safe = /^[A-Z_0-9]{2,55}$/.test(reason) ? reason : "CONNECTION_ERROR";
  return `${safe} · 请核对网络、公司证书和本人登录状态，必要时在终端重新运行 login（可用 doctor 排查）。`;
}

function printUsage(writeOut) {
  writeOut(
    [
      "OpenZenTao 1.0 员工个人接入工具",
      "",
      "常用命令：",
      "  node --use-system-ca openzentao.mjs enroll <本人私有目录>  本地生成并登记签名公钥，同时登录（私钥只留在本机私有目录）",
      "  node --use-system-ca openzentao.mjs revoke-key            本人重新验证并撤销签名登记及原有会话",
      "  node --use-system-ca openzentao.mjs login                 本人交互式登录（密码不落盘）",
      "  node --use-system-ca openzentao.mjs login --from-better   复用本机旧 Better ZenTao 配置登录",
      "  node --use-system-ca openzentao.mjs status [--json]       查看本地会话与在线授权状态",
      "  node --use-system-ca openzentao.mjs doctor [--json]       一键自检环境、证书、服务与本人授权",
      "  node --use-system-ca openzentao.mjs notice-status [--json] 查看本人企微绑定与独立通知授权实际状态",
      "  node --use-system-ca openzentao.mjs notice-begin          生成本人企微绑定授权链接（需本人在企微内打开）",
      "  node --use-system-ca openzentao.mjs notice-complete       在交互终端粘贴企微回调地址完成本人绑定",
      "  node --use-system-ca openzentao.mjs notice-subscribe --products 1,2 --events task_due,task_today",
      "                                                            重新验证本人后显式授权独立后台通知",
      "  node --use-system-ca openzentao.mjs notice-stop           停用本人独立后台通知授权",
      "  node --use-system-ca openzentao.mjs mcp-config            生成可直接粘贴的本地 stdio MCP 配置",
      "  node --use-system-ca openzentao.mjs logout                撤销服务端当前会话并移除本地会话",
      "  node --use-system-ca openzentao.mjs workbench             启动绑定本人会话的本地只读工作台",
      "  node --use-system-ca openzentao.mjs stories <产品编号>    自动翻页查本人提出且未关闭的需求",
      "  node --use-system-ca openzentao.mjs mcp                   以 stdio MCP 服务启动（供 AI 客户端调用）",
      "  node --use-system-ca openzentao.mjs <工具名> -            从标准输入传 JSON 调用查询、预览或回执工具",
      "",
      "授权与安全边界：写入、可确认动作、企微通知及可订阅事件均以本人登录后 capabilities、status、notice-status 与服务实际返回为准。",
      "密码、签名私钥与回调授权码不写入会话、命令历史或日志；回调地址只粘贴到交互终端；MCP 仅复用短期会话令牌，不接触密码与私钥。",
    ].join("\n") + "\n",
  );
}

export async function runLauncher(argv = process.argv.slice(2), options = {}) {
  const sessionDir = options.sessionDir ?? DEFAULT_DIR;
  const sessionFile = join(sessionDir, "session.dat");
  const isWindows = options.isWindows ?? (process.platform === "win32");
  const protect = options.protect ?? ((buf, op) => defaultProtect(buf, op, isWindows));
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const envIn = options.env ?? process.env;
  const packageRoot = options.packageRoot ?? resolve(fileURLToPath(new URL(".", import.meta.url)));
  const scriptPath = options.scriptPath ?? fileURLToPath(import.meta.url);
  const promptFn = options.prompt ?? promptCredentials;
  const promptCallback = options.promptCallback ?? promptCallbackUrl;
  const writeOut = options.writeOut ?? ((s) => process.stdout.write(s));
  const writeErr = options.writeErr ?? ((s) => process.stderr.write(s));

  let [command, ...args] = argv;
  if (command === "notice" && args.length > 0) command = `notice-${args.shift()}`;
  if (command === "notice") fail("通知命令参数无效。");
  if (typeof command === "string" && command.startsWith("notice_")) {
    command = `notice-${command.slice("notice_".length)}`;
  }
  if (typeof command === "string" && command.startsWith("notice-") && !NOTICE_COMMANDS.has(command)) {
    fail("通知命令参数无效。");
  }

  if (command === "help" || command === "--help" || command === "-h") {
    printUsage(writeOut);
    return 0;
  }

  if (command === "mcp-config") {
    const config = formatMcpConfig(scriptPath);
    writeOut(`${JSON.stringify(config, null, 2)}\n`);
    writeErr(
      "提示：请先在本人终端运行 node --use-system-ca openzentao.mjs login，再将上方 JSON 粘贴到 AI 客户端的 MCP 配置中并重载，最后请 AI 调用 whoami 验证。配置不含账号、密码或令牌。\n",
    );
    return 0;
  }

  const servicePath = join(packageRoot, "service.json");
  const service = options.service ?? (existsSync(servicePath) ? JSON.parse(readFileSync(servicePath, "utf8")) : { url: envIn.OZT_URL });
  const url = service?.url;
  const isValidOrigin = typeof url === "string" && (() => {
    try {
      return new URL(url).origin === url && url.startsWith("https://");
    } catch {
      return false;
    }
  })();

  function saveSession(session) {
    mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(sessionDir);
    if (!stat.isDirectory() || (!isWindows && ((stat.mode & 0o077) || stat.uid !== process.getuid()))) {
      fail("请保护个人目录权限。");
    }
    const tmp = join(sessionDir, `${randomUUID()}.tmp`);
    writeFileSync(tmp, protect(Buffer.from(JSON.stringify(session)), "Protect"), { flag: "wx", mode: 0o600 });
    renameSync(tmp, sessionFile);
  }

  function loadSessionRaw() {
    const stat = lstatSync(sessionFile);
    if (!stat.isFile() || stat.size > 16384 || (!isWindows && ((stat.mode & 0o077) || stat.uid !== process.getuid()))) {
      fail("会话文件校验失败。");
    }
    return JSON.parse(protect(readFileSync(sessionFile), "Unprotect").toString());
  }

  function loadSession(expectedUrl) {
    const session = loadSessionRaw();
    if (
      !session ||
      typeof session !== "object" ||
      session.url !== expectedUrl ||
      !Number.isSafeInteger(session.expiresAt) ||
      !TOKEN_RE.test(session.token) ||
      ("account" in session && (typeof session.account !== "string" || !session.account || session.account.length > 128))
    ) {
      fail("请先核对服务地址再登录。");
    }
    return session;
  }

  async function sessionRequest(pathName, body, token) {
    const r = await fetchFn(`${url}/session/${pathName}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(32_000),
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (r.status === 429) fail("请求频繁，请稍后登录。");
    let result;
    try {
      result = await r.json();
    } catch {
      fail("UPSTREAM_UNAVAILABLE", "UPSTREAM_UNAVAILABLE");
    }
    if (!result?.ok) {
      const code = result?.error?.code;
      if (["UNAUTHORIZED", "AUTH_CHANGED", "RESULT_CHANGED", "UPSTREAM_UNAVAILABLE", "NOT_VISIBLE", "INVALID_INPUT"].includes(code)) {
        fail(code, code);
      }
      fail("接入失败");
    }
    return result.data;
  }

  async function invokeReadTool(toolName, input, token) {
    const r = await fetchFn(`${url}/v1/${toolName}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
    });
    let result;
    try {
      result = await r.json();
    } catch {
      return { ok: false, status: r.status, error: { code: "INVALID_RESPONSE", message: "非 JSON 响应" } };
    }
    return { ok: Boolean(r.ok && result?.ok), status: r.status, body: result, error: result?.error ?? null };
  }

  async function noticeRequest(pathName, body, token) {
    const r = await fetchFn(`${url}/v1/${pathName}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(32_000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    if (r.status === 429) fail("请求频繁，请稍后重试。");
    let result;
    try {
      result = await r.json();
    } catch {
      fail("UPSTREAM_UNAVAILABLE", "UPSTREAM_UNAVAILABLE");
    }
    if (!result || typeof result !== "object" || !result.ok) {
      const code = result?.error?.code;
      if (typeof code === "string" && /^[A-Z_0-9]{2,55}$/.test(code)) {
        if (code === "UNAUTHORIZED" || code === "AUTH_CHANGED") safeUnlink(sessionFile);
        fail(code, code);
      }
      fail("接入失败");
    }
    return result.data;
  }

  async function resolveSessionAccount(session) {
    if (typeof session.account === "string" && session.account) return session.account;
    const who = await invokeReadTool("whoami", {}, session.token);
    if (!who.ok) {
      const code = who.error?.code ?? "UNAUTHORIZED";
      if (code === "UNAUTHORIZED" || code === "AUTH_CHANGED") safeUnlink(sessionFile);
      fail(/^[A-Z_0-9]{2,55}$/.test(code) ? code : "UNAUTHORIZED", code);
    }
    const account = who.body?.data?.account;
    if (typeof account !== "string" || !account) fail("身份不一致。");
    return account;
  }

  if (command === "doctor") {
    const asJson = args.includes("--json");
    const checks = [];
    const nodeOk = checkNodeVersion(options.nodeVersion);
    checks.push({
      item: "node",
      ok: nodeOk,
      detail: nodeOk
        ? `Node ${options.nodeVersion ?? process.versions.node}（满足 >=24.11.0 <25）`
        : `当前 Node ${options.nodeVersion ?? process.versions.node} 不在支持范围（需要 24.11.0 至 24.x）`,
    });
    checks.push({
      item: "service_url",
      ok: isValidOrigin,
      detail: isValidOrigin ? `服务地址有效：${url}` : "未配置合法的 HTTPS 服务地址（检查 service.json 或 OZT_URL）",
    });

    const requiredFiles = [
      "ACCESS.md",
      "tools.json",
      "openapi.json",
      "examples.json",
      "developer/skills/openzentao-daily/SKILL.md",
      "developer/skills/openzentao-developer/SKILL.md",
    ];
    const missingFiles = requiredFiles.filter((rel) => !existsSync(join(packageRoot, rel)));
    checks.push({
      item: "package_files",
      ok: missingFiles.length === 0,
      detail: missingFiles.length === 0 ? "接入包文件与官方/开发者 Skill 齐全" : `缺少文件：${missingFiles.join(", ")}`,
    });

    let healthOk = false;
    if (isValidOrigin) {
      try {
        const res = await fetchFn(`${url}/healthz`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000) });
        const body = await res.json();
        healthOk = Boolean(res.ok && body?.ok);
        checks.push({
          item: "healthz",
          ok: healthOk,
          detail: healthOk ? `服务健康（version=${body.version ?? "unknown"}）` : `健康检查异常（HTTP ${res.status}）`,
        });
      } catch (err) {
        checks.push({
          item: "healthz",
          ok: false,
          detail: classifyError(err, "doctor"),
        });
      }
    }

    let sessionOk = false;
    let liveIdentity = null;
    if (!existsSync(sessionFile)) {
      checks.push({ item: "session", ok: false, detail: "本机尚未登录，请运行 node --use-system-ca openzentao.mjs login" });
    } else if (isValidOrigin) {
      try {
        const session = loadSession(url);
        if (session.expiresAt <= now()) {
          checks.push({ item: "session", ok: false, detail: "本地会话已过期，请重新运行 login" });
        } else if (healthOk) {
          const who = await invokeReadTool("whoami", {}, session.token);
          if (who.ok) {
            const cap = await invokeReadTool("capabilities", {}, session.token);
            sessionOk = true;
            liveIdentity = {
              account: who.body?.data?.account ?? null,
              mode: who.body?.data?.mode ?? null,
              expiresAt: who.body?.data?.expiresAt ?? session.expiresAt,
              channel: cap.ok ? (cap.body?.data?.channel ?? null) : null,
            };
            checks.push({
              item: "session",
              ok: true,
              detail: `已授权账号 ${liveIdentity.account ?? "未知"}（mode=${liveIdentity.mode ?? "unknown"}，剩余 ${formatDuration(liveIdentity.expiresAt - now())}，通知渠道=${liveIdentity.channel ?? "unknown"}）`,
            });
          } else {
            const code = who.error?.code ?? "UNAUTHORIZED";
            if (code === "UNAUTHORIZED" || code === "AUTH_CHANGED") {
              safeUnlink(sessionFile);
              checks.push({ item: "session", ok: false, detail: `服务端会话已过期或已被撤权（${code}），已清理失效本地会话，请重新运行 login` });
            } else {
              checks.push({ item: "session", ok: false, detail: `在线核验失败（${code}）` });
            }
          }
        } else {
          checks.push({ item: "session", ok: false, detail: `本地会话有效至 ${new Date(session.expiresAt).toLocaleString()}，但服务暂不可达` });
        }
      } catch (err) {
        checks.push({ item: "session", ok: false, detail: classifyError(err, "doctor") });
      }
    }

    const allOk = checks.every((c) => c.ok);
    if (asJson) {
      writeOut(`${JSON.stringify({ ok: allOk, url: isValidOrigin ? url : null, identity: liveIdentity, checks }, null, 2)}\n`);
    } else {
      for (const c of checks) {
        writeOut(`[${c.ok ? "OK" : "FAIL"}] ${c.item}: ${c.detail}\n`);
      }
      if (allOk) {
        writeOut("结论：接入正常。可直接运行 my_work、workbench 或 mcp-config。\n");
      } else {
        writeOut("结论：存在待处理项，请按上方提示修复后重试。\n");
      }
    }
    return allOk ? 0 : 1;
  }

  if (!isValidOrigin) fail("服务地址无效。");

  if (["login", "enroll", "revoke-key"].includes(command)) {
    const enrolling = command === "enroll";
    const revoking = command === "revoke-key";
    if (enrolling) {
      if (
        args.length < 1 ||
        args.length > 2 ||
        String(args[0]).startsWith("-") ||
        (args.length === 2 && args[1] !== "--from-better")
      ) {
        fail("登记请指定本人私有目录，可选 --from-better。");
      }
    } else if (revoking) {
      if (args.length) fail("撤销签名无需参数。");
    } else if (args.length > 1 || (args.length === 1 && args[0] !== "--from-better")) {
      fail("登录不接受命令行账号或密码。");
    }
    const keyDir = enrolling ? resolve(args.shift()) : null;
    writeErr(`OpenZenTao 个人接入 ${url}\n`);
    let input;
    if (args.length === 1 && args[0] === "--from-better") {
      const legacyFile = options.legacyCredentialsFile ?? join(homedir(), ".better-zentao", "credentials.env");
      const stat = lstatSync(legacyFile);
      if (!stat.isFile() || stat.size > 65536 || (!isWindows && ((stat.mode & 0o077) || stat.uid !== process.getuid()))) {
        fail("旧配置权限不匹配。");
      }
      const legacy = parseEnv(readFileSync(legacyFile, "utf8"));
      if (
        !legacy.ZENTAO_BASE_URL ||
        legacy.ZENTAO_BASE_URL.replace(/\/$/, "") !== service.previous ||
        !legacy.ZENTAO_ACCOUNT ||
        !legacy.ZENTAO_PASSWORD
      ) {
        fail("旧配置与目标禅道不匹配，请在本人终端运行 login。");
      }
      input = { account: legacy.ZENTAO_ACCOUNT, password: legacy.ZENTAO_PASSWORD };
    } else if (args.length === 0) {
      input = await promptFn();
    } else {
      fail("登录不接受命令行账号或密码。");
    }
    if (
      !input ||
      typeof input.account !== "string" ||
      !/^[a-zA-Z0-9_.@-]{1,60}$/.test(input.account) ||
      typeof input.password !== "string" ||
      !input.password ||
      input.password.length > 1024
    ) {
      fail("INVALID_INPUT", "INVALID_INPUT");
    }

    let previousToken = null;
    let previousAccount = null;
    let previousSession = null;
    let previousSessionInvalid = false;
    if (existsSync(sessionFile)) {
      try {
        const existing = loadSession(url);
        previousSession = existing;
        previousAccount = typeof existing.account === "string" ? existing.account : null;
        if (existing.expiresAt > now()) previousToken = existing.token;
      } catch {
        // ignore unreadable/mismatched previous session; never send it to current url
        previousSessionInvalid = true;
      }
    }
    if (revoking && previousToken && !previousAccount) {
      const who = await invokeReadTool("whoami", {}, previousToken);
      if (who.ok && typeof who.body?.data?.account === "string") previousAccount = who.body.data.account;
    }

    if (keyDir) {
      const signaturePath = existsSync(join(packageRoot, "dist/core/signature.js"))
        ? join(packageRoot, "dist/core/signature.js")
        : join(packageRoot, "..", "..", "dist", "core", "signature.js");
      let signatureApi;
      try {
        signatureApi = await import(pathToFileURL(signaturePath).href);
      } catch {
        fail("无法创建本人私有密钥目录。");
      }
      if (!existsSync(keyDir)) {
        try {
          signatureApi.issueKey(input.account, keyDir);
        } catch {
          fail("无法创建本人私有密钥目录。");
        }
      }
      const key = loadPersonalKey(keyDir, input.account, isWindows, signatureApi);
      const bytes = Buffer.from(JSON.stringify(["openzentao/enroll/1", input.account, key.publicKey]));
      input.registration = { publicKey: key.publicKey, proof: sign(null, bytes, key.privateKey).toString("base64url") };
    }
    if (revoking) input.registration = "revoke";
    const data = await sessionRequest("login", input);
    if (revoking) {
      if (!data || data.revoked !== true || data.account !== input.account) fail("撤销未确认。");
      let removed = false;
      if (previousSessionInvalid) {
        removed = safeUnlink(sessionFile);
      } else if (
        previousSession &&
        (previousSession.account === input.account || previousAccount === input.account || previousSession.expiresAt <= now())
      ) {
        removed = safeUnlink(sessionFile);
      }
      writeOut(
        "本人签名登记已撤销，原有会话已失效。\n" +
          (removed ? "已移除本地失效会话。\n" : "") +
          "本地密钥文件未被自动删除；如需重新登记可再次运行 enroll <本人私有目录>。\n",
      );
      return 0;
    }
    if (
      !data ||
      data.account !== input.account ||
      !Number.isSafeInteger(data.expiresAt) ||
      !TOKEN_RE.test(data.token) ||
      !(data.expiresAt > now())
    ) {
      fail("身份不一致。");
    }
    saveSession({ url, account: data.account, token: data.token, expiresAt: data.expiresAt });

    if (previousToken && previousToken !== data.token) {
      try {
        await sessionRequest("logout", {}, previousToken);
      } catch {
        // best-effort revocation of superseded local token
      }
    }

    writeOut(
      `${enrolling ? "本人签名公钥登记并登录成功" : "本人登录成功"}（账号：${data.account}），有效至 ${new Date(data.expiresAt).toLocaleString()}（${formatDuration(data.expiresAt - now())}）。\n` +
        `保护方式：${isWindows ? "Windows 当前用户 DPAPI" : "个人私有 0600 文件"}，密码未落盘。\n` +
        (enrolling
          ? "签名私钥仅保存在本人指定私有目录，请勿交给 AI、上传或写入共享目录；如需撤销签名登记运行 revoke-key。\n"
          : "") +
        "下一步：运行 whoami / status / my_work / workbench / mcp-config，离开前运行 logout 撤销会话。\n",
    );
    return 0;
  }

  if (command === "logout") {
    if (!existsSync(sessionFile)) {
      writeOut("本机当前没有会话。\n");
      return 0;
    }
    let session;
    try {
      session = loadSession(url);
    } catch {
      safeUnlink(sessionFile);
      writeOut("本地会话与当前服务地址不匹配或已损坏，已移除本地会话文件（未向当前服务发送原令牌）。\n");
      return 0;
    }
    if (session.expiresAt <= now()) {
      safeUnlink(sessionFile);
      writeOut("本地会话已过期，已移除本地会话文件。\n");
      return 0;
    }
    try {
      await sessionRequest("logout", {}, session.token);
      safeUnlink(sessionFile);
      writeOut("已退出并撤销服务端当前会话，已移除本地会话；如已启动 MCP 或工作台，请重启或关闭。\n");
      return 0;
    } catch (err) {
      safeUnlink(sessionFile);
      if (err?.code === "UNAUTHORIZED" || err?.code === "AUTH_CHANGED") {
        writeOut("服务端会话已过期或已被撤权，已移除本地会话；如已启动 MCP 或工作台，请重启或关闭。\n");
        return 0;
      }
      throw err;
    }
  }

  if (command === "status") {
    const asJson = args.includes("--json");
    const offline = args.includes("--offline");
    if (!existsSync(sessionFile)) {
      const payload = { ok: false, state: "logged_out", url };
      writeOut(asJson ? `${JSON.stringify(payload, null, 2)}\n` : `状态：未登录（服务地址 ${url}）。请运行 login。\n`);
      return 1;
    }
    let session;
    try {
      session = loadSession(url);
    } catch (err) {
      const payload = { ok: false, state: "invalid_session", url, message: classifyError(err, "status") };
      writeOut(asJson ? `${JSON.stringify(payload, null, 2)}\n` : `状态：本地会话异常（${payload.message}），建议运行 logout 后重新 login。\n`);
      return 1;
    }
    if (session.expiresAt <= now()) {
      safeUnlink(sessionFile);
      const payload = { ok: false, state: "expired", url, expiresAt: session.expiresAt };
      writeOut(asJson ? `${JSON.stringify(payload, null, 2)}\n` : "状态：会话已过期并已清理本地文件，请重新运行 login。\n");
      return 1;
    }
    if (offline) {
      const payload = { ok: true, state: "local_valid", url, expiresAt: session.expiresAt, remaining: formatDuration(session.expiresAt - now()) };
      writeOut(asJson ? `${JSON.stringify(payload, null, 2)}\n` : `状态：本地会话有效至 ${new Date(session.expiresAt).toLocaleString()}（${payload.remaining}，未联网复核）。\n`);
      return 0;
    }
    const who = await invokeReadTool("whoami", {}, session.token);
    if (!who.ok) {
      const code = who.error?.code ?? "UNAUTHORIZED";
      if (code === "UNAUTHORIZED" || code === "AUTH_CHANGED") {
        safeUnlink(sessionFile);
        const payload = { ok: false, state: "revoked_or_expired", code, url };
        writeOut(asJson ? `${JSON.stringify(payload, null, 2)}\n` : `状态：服务端会话已过期或已被撤权（${code}），已移除失效本地会话，请重新登录。\n`);
        return 1;
      }
      const payload = { ok: false, state: "verify_failed", code, url };
      writeOut(asJson ? `${JSON.stringify(payload, null, 2)}\n` : `状态：在线核验失败（${code}），请检查网络或证书。\n`);
      return 1;
    }
    const cap = await invokeReadTool("capabilities", {}, session.token);
    const payload = {
      ok: true,
      state: "active",
      url,
      account: who.body?.data?.account ?? null,
      mode: who.body?.data?.mode ?? null,
      expiresAt: who.body?.data?.expiresAt ?? session.expiresAt,
      remaining: formatDuration((who.body?.data?.expiresAt ?? session.expiresAt) - now()),
      readOnly: cap.ok ? !cap.body?.data?.actions?.some(a=>a.access==="confirmation_required") : null,
      channel: cap.ok ? (cap.body?.data?.channel ?? null) : null,
    };
    if (asJson) {
      writeOut(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      writeOut(
        `状态：已授权（账号：${payload.account ?? "未知"}，模式：${payload.mode ?? "unknown"}，有效至 ${new Date(payload.expiresAt).toLocaleString()}，${payload.remaining}）\n` +
        `边界：${payload.readOnly===null?"未核实":payload.readOnly?"只读":"部分动作需本人确认"}，通知渠道：${payload.channel ?? "unknown"}。\n`,
      );
    }
    return 0;
  }

  if (!existsSync(sessionFile)) {
    if (!command) {
      printUsage(writeErr);
    }
    fail("UNAUTHORIZED", "UNAUTHORIZED");
  }
  const session = loadSession(url);
  if (session.expiresAt <= now()) {
    safeUnlink(sessionFile);
    fail("UNAUTHORIZED", "UNAUTHORIZED");
  }

  if (NOTICE_COMMANDS.has(command)) {
    if (command === "notice-status") {
      const json = parseNoticeFlags(args, command);
      const data = await noticeRequest("notice_status", {}, session.token);
      if (!data || typeof data !== "object" || Array.isArray(data)) fail("通知结果无效。");
      writeOut(json ? `${JSON.stringify(data, null, 2)}\n` : `本人企微通知状态：\n${formatNoticeData(data)}\n`);
      return 0;
    }
    if (command === "notice-begin") {
      const json = parseNoticeFlags(args, command);
      const data = await noticeRequest("notice_begin", {}, session.token);
      if (
        !data ||
        typeof data !== "object" ||
        typeof data.authorizationUrl !== "string" ||
        data.authorizationUrl.length > 4096 ||
        /[\u0000-\u001f\u007f]/.test(data.authorizationUrl) ||
        !Number.isSafeInteger(data.expiresAt) ||
        !(data.expiresAt > now())
      ) {
        fail("授权链接无效。");
      }
      let authorizationUrl;
      try {
        authorizationUrl = new URL(data.authorizationUrl);
      } catch {
        fail("授权链接无效。");
      }
      if (authorizationUrl.protocol !== "https:" || authorizationUrl.username || authorizationUrl.password) {
        fail("授权链接无效。");
      }
      if (json) {
        writeOut(`${JSON.stringify(data, null, 2)}\n`);
      } else {
        writeOut(
          `本人企微绑定授权链接（有效至 ${new Date(data.expiresAt).toLocaleString()}，${formatDuration(data.expiresAt - now())}）：\n` +
            `${data.authorizationUrl}\n` +
            "请在企微中由本人打开该链接完成验证。回调后请复制完整回调地址，回到本终端运行 notice-complete 并在提示处粘贴；不要在命令行参数、聊天或日志中粘贴回调地址。\n",
        );
      }
      return 0;
    }
    if (command === "notice-complete") {
      const json = parseNoticeFlags(args, command);
      const callback = await promptCallback();
      const { code, state } = parseCallbackUrl(callback, url);
      const data = await noticeRequest("notice_complete", { code, state }, session.token);
      if (json) {
        writeOut(`${JSON.stringify(data ?? {}, null, 2)}\n`);
      } else {
        writeOut("企微本人授权已完成。\n" + (data && typeof data === "object" ? `${formatNoticeData(data)}\n` : ""));
      }
      return 0;
    }
    if (command === "notice-subscribe") {
      const { productIds, events, json } = parseNoticeSubscribeArgs(args);
      const account = await resolveSessionAccount(session);
      const credentials = await promptFn();
      let password = credentials?.password;
      if (
        !credentials ||
        typeof credentials.account !== "string" ||
        credentials.account !== account ||
        typeof password !== "string" ||
        !password ||
        password.length > 1024
      ) {
        if (credentials && typeof credentials.password === "string") credentials.password = "";
        password = undefined;
        if (credentials && typeof credentials.account === "string" && credentials.account !== account) {
          fail("请使用本人账号重新验证。");
        }
        fail("INVALID_INPUT", "INVALID_INPUT");
      }
      let serialized;
      try {
        serialized = JSON.stringify({ productIds, events, password });
      } finally {
        password = undefined;
        credentials.password = "";
      }
      const data = await noticeRequest("notice_subscribe", serialized, session.token);
      if (json) {
        writeOut(`${JSON.stringify(data ?? {}, null, 2)}\n`);
      } else {
        writeOut(
          `已显式授权独立后台通知（产品：${productIds.join(", ")}，事件：${events.join(", ")}）。\n` +
            (data && typeof data === "object" ? `${formatNoticeData(data)}\n` : ""),
        );
      }
      return 0;
    }
    if (command === "notice-stop") {
      const json = parseNoticeFlags(args, command);
      const data = await noticeRequest("notice_stop", {}, session.token);
      if (json) {
        writeOut(`${JSON.stringify(data ?? {}, null, 2)}\n`);
      } else {
        writeOut("已停用本人独立后台通知授权。\n" + (data && typeof data === "object" ? `${formatNoticeData(data)}\n` : ""));
      }
      return 0;
    }
  }

  const env = { OZT_URL: url, OZT_TOKEN: session.token };

  if (command === "approve") {
    if(args.length!==2 || !process.stdin.isTTY || !process.stdout.isTTY)fail("需要独立终端、密钥文件路径和操作编号。");
    const result=spawnSync(process.execPath,["--use-system-ca",join(packageRoot,"scripts","approve.mjs"),
      "--key",args[0],"--op",args[1]],{stdio:"inherit",env:{...process.env,...env},windowsHide:true});
    return result.status??1;
  }
  if (command === "mcp") {
    const { startStdioMcp } = await import(new URL("./dist/adapters/mcp.js", import.meta.url).href);
    startStdioMcp({ env });
    return 0;
  }

  if (command === "workbench") {
    const { createWorkbenchServer } = await import(new URL("./developer/workbench/server.mjs", import.meta.url).href);
    const server = createWorkbenchServer({
      session,
      onLogout: () => safeUnlink(sessionFile),
    });
    server.listen(0, "127.0.0.1", () => {
      writeOut(`个人工作台 http://127.0.0.1:${server.address().port}\n`);
      writeErr("提示：工作台已绑定本机个人会话（只读）；可在页面点击「退出并撤销会话」或按 Ctrl+C 后运行 logout。\n");
    });
    return 0;
  }

  if (command === "stories") {
    const { fetchAllMyOpenStories } = await import(
      new URL("./developer/skills/my-open-stories/query-my-open-stories.mjs", import.meta.url).href
    );
    const result = await fetchAllMyOpenStories({
      url,
      token: session.token,
      productId: Number(args[0]),
      limit: Number(args[1] ?? 200),
    });
    writeOut(`${JSON.stringify(result)}\n`);
    return result.ok ? 0 : 1;
  }

  const { runCli } = await import(new URL("./dist/adapters/cli.js", import.meta.url).href);
  return await runCli([command ?? "whoami", ...args], { env });
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isEntry) {
  runLauncher(process.argv.slice(2))
    .then((code) => {
      if (typeof code === "number" && code !== 0) process.exitCode = code;
    })
    .catch((error) => {
      console.error(classifyError(error, process.argv[2]));
      process.exitCode = 1;
    });
}
