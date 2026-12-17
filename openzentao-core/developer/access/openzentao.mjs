// Employee launcher. A session belongs to one HTTPS origin and one OS user.
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, lstatSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";

const DEFAULT_DIR = join(homedir(), ".openzentao");
const TOKEN_RE = /^[A-Za-z0-9_-]{40,128}$/;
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

async function promptCredentials() {
  const input = process.stdin;
  const output = process.stderr;
  if (!input.isTTY || !output.isTTY) fail("请在本人的交互式终端登录。");
  const rl = createInterface({ input, output });
  const account = (await rl.question("禅道账号 ")).trim();
  rl.close();
  output.write("禅道密码（输入不回显） ");
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  try {
    const entered = await new Promise((resolvePromise, reject) => {
      let value = "";
      function keyPress(ch, key) {
        if (key?.name === "return" || key?.name === "enter" || (key?.ctrl && key.name === "c")) {
          input.off("keypress", keyPress);
          if (key.ctrl) reject(new Error("已取消"));
          else resolvePromise(value);
        } else if (key?.name === "backspace") {
          value = Array.from(value).slice(0, -1).join("");
        } else if (ch && !key?.ctrl && !key?.meta && !/[\u0000-\u001f]/.test(ch)) {
          value += ch;
        }
      }
      input.on("keypress", keyPress);
    });
    return { account, password: entered };
  } finally {
    input.setRawMode(false);
    input.pause();
    output.write("\n");
  }
}

export function classifyError(error, command) {
  const causeCode = error?.cause?.code;
  if (typeof causeCode === "string" && TLS_CODES.has(causeCode)) {
    return "TLS_CERT_ERROR · 公司内网 HTTPS 证书校验失败，请确认使用 --use-system-ca 且系统已信任公司根证书，切勿跳过 TLS 校验。";
  }
  const reason = error?.code ?? causeCode ?? error?.message ?? "CONNECTION_ERROR";
  const directMessages = new Set([
    "请在本人的交互式终端登录。",
    "请保护个人目录权限。",
    "旧配置与目标禅道不匹配，请在本人终端运行 login。",
    "旧配置权限不匹配。",
    "请先核对服务地址再登录。",
    "服务地址无效。",
    "登录不接受命令行账号或密码。",
    "已取消",
    "请求频繁，请稍后登录。",
    "无法访问本人 Windows 凭据保护服务。",
    "会话文件校验失败。",
    "身份不一致。",
  ]);
  if (directMessages.has(reason)) return reason;
  if (command === "login" && reason === "NOT_VISIBLE") {
    return "NOT_VISIBLE · 本人当前没有获准读取的产品，请联系管理员核对产品授权范围。";
  }
  if (command === "login" && reason === "INVALID_INPUT") {
    return "INVALID_INPUT · 请填写有效的本人禅道账号和密码。";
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
      "  node --use-system-ca openzentao.mjs login                 本人交互式登录（密码不落盘）",
      "  node --use-system-ca openzentao.mjs login --from-better   复用本机旧 Better ZenTao 配置登录",
      "  node --use-system-ca openzentao.mjs status [--json]       查看本地会话与在线授权状态",
      "  node --use-system-ca openzentao.mjs doctor [--json]       一键自检环境、证书、服务与本人授权",
      "  node --use-system-ca openzentao.mjs mcp-config            生成可直接粘贴的本地 stdio MCP 配置",
      "  node --use-system-ca openzentao.mjs logout                撤销服务端当前会话并移除本地会话",
      "  node --use-system-ca openzentao.mjs workbench             启动绑定本人会话的本地只读工作台",
      "  node --use-system-ca openzentao.mjs stories <产品编号>    自动翻页查本人提出且未关闭的需求",
      "  node --use-system-ca openzentao.mjs mcp                   以 stdio MCP 服务启动（供 AI 客户端调用）",
      "  node --use-system-ca openzentao.mjs <工具名> -            从标准输入传 JSON 调用查询、预览或回执工具",
      "",
      "安全边界：真实写入关闭；密码不落盘；普通员工入口停用通知，真实企微仅本人试点，发布反馈（D1）停发。",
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
  const writeOut = options.writeOut ?? ((s) => process.stdout.write(s));
  const writeErr = options.writeErr ?? ((s) => process.stderr.write(s));

  const [command, ...args] = argv;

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
    if (session.url !== expectedUrl || !Number.isSafeInteger(session.expiresAt) || !TOKEN_RE.test(session.token)) {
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

  if (command === "login") {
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

    let previousToken = null;
    if (existsSync(sessionFile)) {
      try {
        const existing = loadSession(url);
        if (existing.expiresAt > now()) previousToken = existing.token;
      } catch {
        // ignore unreadable/mismatched previous session; never send it to current url
      }
    }

    const data = await sessionRequest("login", input);
    if (data.account !== input.account || !Number.isSafeInteger(data.expiresAt) || !TOKEN_RE.test(data.token) || !(data.expiresAt > now())) {
      fail("身份不一致。");
    }
    saveSession({ url, token: data.token, expiresAt: data.expiresAt });

    if (previousToken && previousToken !== data.token) {
      try {
        await sessionRequest("logout", {}, previousToken);
      } catch {
        // best-effort revocation of superseded local token
      }
    }

    writeOut(
      `本人登录成功（账号：${data.account}），有效至 ${new Date(data.expiresAt).toLocaleString()}（${formatDuration(data.expiresAt - now())}）。\n` +
      `保护方式：${isWindows ? "Windows 当前用户 DPAPI" : "个人私有 0600 文件"}，密码未落盘。\n` +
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
