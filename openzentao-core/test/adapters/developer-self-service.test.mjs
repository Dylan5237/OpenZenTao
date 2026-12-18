import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runLauncher } from "../../developer/access/openzentao.mjs";
import { isWindowsPrivatePath } from "../../dist/core/signature.js";

const CORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const URL = "https://core.example.invalid";
const TOKEN = "t".repeat(64);
const PASSWORD = "fixture-password-should-never-persist";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "openzentao-self-service-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makePrivateDir(path) {
  mkdirSync(path, { mode: 0o700 });
  if (process.platform === "win32") {
    const script =
      "$ErrorActionPreference='Stop';" +
      "$acl=[Security.AccessControl.DirectorySecurity]::new();" +
      "$acl.SetAccessRuleProtection($true,$false);" +
      "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;" +
      "$r=[Security.AccessControl.FileSystemRights]'FullControl';" +
      "$t=[Security.AccessControl.AccessControlType]::Allow;" +
      "$i=[Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit';" +
      "$p=[Security.AccessControl.PropagationFlags]::None;" +
      "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$r,$i,$p,$t));" +
      "[IO.Directory]::SetAccessControl($env:OZT_TEST_KEY_DIR,$acl)";
    const root = process.env.SystemRoot;
    if (!root) throw new Error("缺少 SystemRoot");
    const exe = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, OZT_TEST_KEY_DIR: path },
      windowsHide: true,
      encoding: "utf8",
      timeout: 60_000,
    });
    if (result.status !== 0) throw new Error("测试密钥目录 ACL 设置失败");
  }
  return path;
}

function grantBroadAccess(target, spec) {
  const root = process.env.SystemRoot;
  if (!root) throw new Error("缺少 SystemRoot");
  const exe = join(root, "System32", "icacls.exe");
  const result = spawnSync(exe, [target, "/grant", "*S-1-1-0:" + spec], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.status !== 0) throw new Error("测试 ACL 授权失败");
}

function makeKeyPair() {
  return generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
}

function writeKeyPair(dir, account) {
  const pair = makeKeyPair();
  writeFileSync(join(dir, "approver.json"), JSON.stringify({ account, privateKey: pair.privateKey }), { mode: 0o600 });
  writeFileSync(join(dir, "public.json"), JSON.stringify({ account, publicKey: pair.publicKey }), { mode: 0o600 });
  return pair;
}

function writeSession(sessionDir, { url = URL, account = "alice", token = TOKEN, expiresAt = Date.now() + 600_000, omitAccount = false } = {}) {
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const session = { url, token, expiresAt };
  if (!omitAccount) session.account = account;
  writeFileSync(join(sessionDir, "session.dat"), JSON.stringify(session), { mode: 0o600 });
  return { url, account, token, expiresAt };
}

function makeOptions(sessionDir, fetchImpl, extra = {}) {
  const out = [];
  const err = [];
  return {
    out,
    err,
    options: {
      sessionDir,
      service: { url: URL },
      protect: (buf) => buf,
      writeOut: (s) => out.push(s),
      writeErr: (s) => err.push(s),
      prompt: async () => ({ account: "alice", password: PASSWORD }),
      promptCallback: async () => {
        throw new Error("unexpected callback prompt");
      },
      fetchImpl,
      ...extra,
    },
  };
}

function ok(data, opId = "op_fixture") {
  return Response.json({ ok: true, data, opId, untrusted: true, gaps: [], completeness: "complete" });
}

test("enroll 本地生成并保护签名密钥，登记证明可由服务验证", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  const keyDir = join(root, "personal-key");
  const logins = [];

  const mock = async (target, init) => {
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    if (target === `${URL}/session/logout`) return ok({ signedOut: true });
    assert.equal(target, `${URL}/session/login`);
    assert.equal(init.headers.Authorization, undefined);
    const body = JSON.parse(init.body);
    logins.push(body);
    assert.equal(body.account, "alice");
    assert.equal(body.password, PASSWORD);
    assert.equal(typeof body.registration.publicKey, "string");
    assert.equal(typeof body.registration.proof, "string");
    const bytes = Buffer.from(JSON.stringify(["openzentao/enroll/1", "alice", body.registration.publicKey]));
    assert.equal(verify(null, bytes, createPublicKey(body.registration.publicKey), Buffer.from(body.registration.proof, "base64url")), true);
    assert.equal(init.body.includes("PRIVATE KEY"), false);
    return ok({ account: "alice", token: TOKEN, expiresAt: Date.now() + 600_000 });
  };

  const first = makeOptions(sessionDir, mock);
  assert.equal(await runLauncher(["enroll", keyDir], first.options), 0);
  assert.equal(logins.length, 1);
  assert.ok(existsSync(join(keyDir, "public.json")));
  assert.ok(existsSync(join(keyDir, "approver.json")));
  if (process.platform !== "win32") {
    assert.equal(statSync(keyDir).mode & 0o077, 0);
    assert.equal(statSync(join(keyDir, "public.json")).mode & 0o077, 0);
    assert.equal(statSync(join(keyDir, "approver.json")).mode & 0o077, 0);
  }
  const saved = JSON.parse(readFileSync(join(sessionDir, "session.dat"), "utf8"));
  assert.equal(saved.url, URL);
  assert.equal(saved.account, "alice");
  assert.equal(saved.token, TOKEN);
  const output = first.out.join("") + first.err.join("");
  assert.match(output, /公钥登记并登录成功/);
  assert.match(output, /私钥/);
  assert.equal(output.includes(PASSWORD), false);
  assert.equal(output.includes("PRIVATE KEY"), false);

  const before = readFileSync(join(keyDir, "approver.json"), "utf8");
  const second = makeOptions(sessionDir, mock);
  assert.equal(await runLauncher(["enroll", keyDir], second.options), 0);
  assert.equal(readFileSync(join(keyDir, "approver.json"), "utf8"), before);
  assert.equal(logins.length, 2);
  assert.equal(logins[1].registration.publicKey, JSON.parse(readFileSync(join(keyDir, "public.json"), "utf8")).publicKey);
});

test("enroll 拒绝缺失、超限、损坏、不匹配或账号错配的本地密钥且不发送请求", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  let calls = 0;
  const options = extra =>
    makeOptions(
      sessionDir,
      async () => {
        calls += 1;
        return ok({});
      },
      extra,
    ).options;

  const empty = join(root, "empty");
  makePrivateDir(empty);
  await assert.rejects(() => runLauncher(["enroll", empty], options()), /密钥文件缺失或无效/);

  const wrongAccount = join(root, "wrong-account");
  makePrivateDir(wrongAccount);
  writeKeyPair(wrongAccount, "bob");
  await assert.rejects(() => runLauncher(["enroll", wrongAccount], options()), /密钥与本人账号不匹配/);

  const mismatch = join(root, "mismatch");
  makePrivateDir(mismatch);
  writeKeyPair(mismatch, "alice");
  const other = makeKeyPair();
  writeFileSync(join(mismatch, "public.json"), JSON.stringify({ account: "alice", publicKey: other.publicKey }), {
    mode: 0o600,
  });
  await assert.rejects(() => runLauncher(["enroll", mismatch], options()), /密钥文件不匹配/);

  const oversized = join(root, "oversized");
  makePrivateDir(oversized);
  writeKeyPair(oversized, "alice");
  writeFileSync(join(oversized, "approver.json"), "{" + " ".repeat(5000) + "}", { mode: 0o600 });
  await assert.rejects(() => runLauncher(["enroll", oversized], options()), /密钥文件权限无效/);

  const broken = join(root, "broken");
  makePrivateDir(broken);
  writeKeyPair(broken, "alice");
  writeFileSync(join(broken, "public.json"), "{not-json", { mode: 0o600 });
  await assert.rejects(() => runLauncher(["enroll", broken], options()), /密钥文件无效/);

  await assert.rejects(() => runLauncher(["enroll"], options()), /登记请指定本人私有目录/);
  await assert.rejects(() => runLauncher(["enroll", "--from-better"], options()), /登记请指定本人私有目录/);
  await assert.rejects(() => runLauncher(["revoke-key", "extra"], options()), /撤销签名无需参数/);
  assert.equal(calls, 0);
});

test("POSIX 密钥目录或文件权限过宽、符号链接均被拒绝", { skip: process.platform === "win32" }, async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  let calls = 0;
  const options = makeOptions(sessionDir, async () => {
    calls += 1;
    return ok({});
  }).options;

  const broadDir = join(root, "broad-dir");
  mkdirSync(broadDir, { mode: 0o700 });
  writeKeyPair(broadDir, "alice");
  chmodSync(broadDir, 0o755);
  await assert.rejects(() => runLauncher(["enroll", broadDir], options), /请使用本人私有目录/);

  const broadFile = join(root, "broad-file");
  mkdirSync(broadFile, { mode: 0o700 });
  writeKeyPair(broadFile, "alice");
  chmodSync(join(broadFile, "public.json"), 0o644);
  await assert.rejects(() => runLauncher(["enroll", broadFile], options), /密钥文件权限无效/);

  const symlinked = join(root, "symlinked");
  mkdirSync(symlinked, { mode: 0o700 });
  const pair = makeKeyPair();
  writeFileSync(join(symlinked, "approver.json"), JSON.stringify({ account: "alice", privateKey: pair.privateKey }), {
    mode: 0o600,
  });
  const target = join(root, "public-target.json");
  writeFileSync(target, JSON.stringify({ account: "alice", publicKey: pair.publicKey }), { mode: 0o600 });
  symlinkSync(target, join(symlinked, "public.json"));
  await assert.rejects(() => runLauncher(["enroll", symlinked], options), /密钥文件缺失或无效/);
  assert.equal(calls, 0);
});

test("Windows 共享权限目录或文件中的旧明文密钥被拒绝且不发送请求", { skip: process.platform !== "win32" }, async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  let calls = 0;
  const options = makeOptions(sessionDir, async () => {
    calls += 1;
    return ok({});
  }).options;

  const broadDir = join(root, "shared-legacy");
  mkdirSync(broadDir);
  grantBroadAccess(broadDir, "(OI)(CI)F");
  writeKeyPair(broadDir, "alice");
  await assert.rejects(() => runLauncher(["enroll", broadDir], options), /请使用本人私有目录/);

  const broadFile = join(root, "broad-file");
  makePrivateDir(broadFile);
  writeKeyPair(broadFile, "alice");
  grantBroadAccess(join(broadFile, "approver.json"), "R");
  await assert.rejects(() => runLauncher(["enroll", broadFile], options), /密钥文件权限无效/);
  assert.equal(calls, 0);
});

test("Windows 严格私有目录的旧明文密钥可登记，broad 父目录下新密钥加密并仅本人可访", { skip: process.platform !== "win32" }, async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  const logins = [];
  const mock = async (target, init) => {
    assert.equal(target, `${URL}/session/login`);
    const body = JSON.parse(init.body);
    logins.push(body);
    const bytes = Buffer.from(JSON.stringify(["openzentao/enroll/1", "alice", body.registration.publicKey]));
    assert.equal(verify(null, bytes, createPublicKey(body.registration.publicKey), Buffer.from(body.registration.proof, "base64url")), true);
    assert.equal(init.body.includes("PRIVATE KEY"), false);
    return ok({ account: "alice", token: TOKEN, expiresAt: Date.now() + 600_000 });
  };

  const legacy = join(root, "legacy-strict");
  makePrivateDir(legacy);
  writeKeyPair(legacy, "alice");
  const legacyRun = makeOptions(sessionDir, mock);
  assert.equal(await runLauncher(["enroll", legacy], legacyRun.options), 0);
  assert.equal(logins.length, 1);

  const broadParent = join(root, "shared-parent");
  mkdirSync(broadParent);
  grantBroadAccess(broadParent, "(OI)(CI)F");
  assert.equal(isWindowsPrivatePath(broadParent, true), false);
  const sealed = join(broadParent, "sealed-key");
  const sealedRun = makeOptions(sessionDir, mock);
  assert.equal(await runLauncher(["enroll", sealed], sealedRun.options), 0);
  assert.equal(logins.length, 2);
  assert.equal(isWindowsPrivatePath(broadParent, true), false);
  assert.equal(isWindowsPrivatePath(sealed, true), true);
  assert.equal(isWindowsPrivatePath(join(sealed, "public.json"), false), true);
  assert.equal(isWindowsPrivatePath(join(sealed, "approver.json"), false), true);
  const approverText = readFileSync(join(sealed, "approver.json"), "utf8");
  assert.equal(approverText.includes("PRIVATE KEY"), false);
  assert.equal(JSON.parse(approverText).protection, "dpapi");
});

test("revoke-key 重新验证本人并撤销签名，确认后清理本地会话", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { account: "alice", token: TOKEN });
  let received;
  const { options, out } = makeOptions(sessionDir, async (target, init) => {
    assert.equal(target, `${URL}/session/login`);
    received = JSON.parse(init.body);
    return ok({ account: "alice", revoked: true });
  });
  assert.equal(await runLauncher(["revoke-key"], options), 0);
  assert.deepEqual(received, { account: "alice", password: PASSWORD, registration: "revoke" });
  assert.equal(existsSync(join(sessionDir, "session.dat")), false);
  const output = out.join("");
  assert.match(output, /本人签名登记已撤销/);
  assert.equal(output.includes(PASSWORD), false);
});

test("revoke-key 遇到账号不符或无效响应时拒绝并保留其他账号或有效本地会话", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { account: "alice", token: TOKEN });

  const mismatch = makeOptions(sessionDir, async () => ok({ account: "bob", revoked: true }));
  await assert.rejects(() => runLauncher(["revoke-key"], mismatch.options), /撤销未确认/);
  assert.equal(existsSync(join(sessionDir, "session.dat")), true);

  const unconfirmed = makeOptions(sessionDir, async () => ok({ account: "alice" }));
  await assert.rejects(() => runLauncher(["revoke-key"], unconfirmed.options), /撤销未确认/);
  assert.equal(existsSync(join(sessionDir, "session.dat")), true);

  const otherAccountDir = join(root, "other-account-session");
  mkdirSync(otherAccountDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(otherAccountDir, "session.dat"), JSON.stringify({ url: URL, account: "bob", token: TOKEN, expiresAt: Date.now() + 600_000 }), { mode: 0o600 });
  const other = makeOptions(otherAccountDir, async () => ok({ account: "alice", revoked: true }));
  assert.equal(await runLauncher(["revoke-key"], other.options), 0);
  assert.equal(existsSync(join(otherAccountDir, "session.dat")), true);
  assert.equal(JSON.parse(readFileSync(join(otherAccountDir, "session.dat"), "utf8")).account, "bob");
});

test("revoke-key 对损坏或缺失的本地会话安全完成", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "broken-session");
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(sessionDir, "session.dat"), "not-json", { mode: 0o600 });
  const broken = makeOptions(sessionDir, async () => ok({ account: "alice", revoked: true }));
  assert.equal(await runLauncher(["revoke-key"], broken.options), 0);
  assert.equal(existsSync(join(sessionDir, "session.dat")), false);

  const emptyDir = join(root, "no-session");
  mkdirSync(emptyDir, { recursive: true, mode: 0o700 });
  const none = makeOptions(emptyDir, async () => ok({ account: "alice", revoked: true }));
  assert.equal(await runLauncher(["revoke-key"], none.options), 0);
});

test("notice-status、notice-begin、notice-stop 使用本人 Bearer 令牌和严格请求", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { account: "alice", token: TOKEN });
  const expiresAt = Date.now() + 300_000;
  const requests = [];
  const mock = async (target, init) => {
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    requests.push({ target, body: init.body });
    if (target === `${URL}/v1/notice_status`) {
      return ok({ channel: "wecom", bound: true, verified: true, subscribed: true, productIds: [1], events: ["task_due"] });
    }
    if (target === `${URL}/v1/notice_begin`) {
      return ok({
        authorizationUrl: "https://open.weixin.qq.com/connect/oauth2/authorize?appid=wxfixture&state=statefixture",
        expiresAt,
      });
    }
    if (target === `${URL}/v1/notice_stop`) return ok({ stopped: true, subscribed: false });
    throw new Error(`unexpected ${target}`);
  };
  let { options, out, err } = makeOptions(sessionDir, mock);

  assert.equal(await runLauncher(["notice-status", "--json"], options), 0);
  assert.deepEqual(JSON.parse(out.join("")), {
    channel: "wecom",
    bound: true,
    verified: true,
    subscribed: true,
    productIds: [1],
    events: ["task_due"],
  });
  assert.equal(out.join("").includes(TOKEN), false);

  out.length = 0;
  err.length = 0;
  assert.equal(await runLauncher(["notice-status"], options), 0);
  assert.match(out.join(""), /企业微信|企微|通知渠道/);
  assert.match(out.join(""), /已绑定/);
  assert.equal(out.join("").includes(TOKEN), false);

  out.length = 0;
  err.length = 0;
  assert.equal(await runLauncher(["notice-begin"], options), 0);
  assert.match(out.join(""), /https:\/\/open\.weixin\.qq\.com\/connect\/oauth2\/authorize/);
  assert.match(out.join(""), /有效至/);
  assert.match(out.join(""), /回调地址/);
  assert.equal(out.join("").includes(TOKEN), false);

  out.length = 0;
  err.length = 0;
  assert.equal(await runLauncher(["notice_stop"], options), 0);
  assert.match(out.join(""), /已停用/);
  assert.equal(out.join("").includes(TOKEN), false);

  assert.deepEqual(requests.map((r) => [r.target, r.body]), [
    [`${URL}/v1/notice_status`, "{}"],
    [`${URL}/v1/notice_status`, "{}"],
    [`${URL}/v1/notice_begin`, "{}"],
    [`${URL}/v1/notice_stop`, "{}"],
  ]);

  (options = makeOptions(sessionDir, async () => ok({ authorizationUrl: "http://open.weixin.qq.com/x", expiresAt: Date.now() + 60000 })).options);
  await assert.rejects(() => runLauncher(["notice-begin"], options), /授权链接无效/);
  (options = makeOptions(sessionDir, async () => ok({ authorizationUrl: "https://open.weixin.qq.com/x", expiresAt: Date.now() - 1 })).options);
  await assert.rejects(() => runLauncher(["notice-begin"], options), /授权链接无效/);
});

test("notice-complete 只从交互终端读取回调、校验同源并只提交 code/state", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { account: "alice", token: TOKEN });
  let calls = 0;
  const bodies = [];
  const mock = async (target, init) => {
    calls += 1;
    assert.equal(target, `${URL}/v1/notice_complete`);
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    bodies.push(JSON.parse(init.body));
    return ok({ bound: true, verified: true });
  };
  const io = makeOptions(sessionDir, mock, {
    promptCallback: async () => "https://core.example.invalid/?code=a1b2c3&state=s4t5u6#fragment",
  });
  assert.equal(await runLauncher(["notice-complete"], io.options), 0);
  assert.deepEqual(bodies, [{ code: "a1b2c3", state: "s4t5u6" }]);
  const output = io.out.join("") + io.err.join("");
  assert.equal(output.includes("a1b2c3"), false);
  assert.equal(output.includes("s4t5u6"), false);
  assert.equal(output.includes(TOKEN), false);
  assert.match(io.out.join(""), /企微本人授权已完成/);

  for (const pasted of ["?code=c3d4&state=t5u6", "code=e7f8&state=v9w0"]) {
    io.options.promptCallback = async () => pasted;
    assert.equal(await runLauncher(["notice_complete"], io.options), 0);
  }
  assert.deepEqual(bodies.slice(1), [
    { code: "c3d4", state: "t5u6" },
    { code: "e7f8", state: "v9w0" },
  ]);

  io.options.promptCallback = async () => {
    throw new Error("prompt should not run");
  };
  const before = calls;
  await assert.rejects(
    () => runLauncher(["notice-complete", "https://core.example.invalid/?code=x&state=y"], io.options),
    /回调地址请粘贴到交互终端/,
  );
  await assert.rejects(
    () => runLauncher(["notice-complete"], { ...io.options, promptCallback: async () => "https://evil.example/?code=x&state=y" }),
    /回调地址与服务地址不匹配/,
  );
  await assert.rejects(
    () => runLauncher(["notice-complete"], { ...io.options, promptCallback: async () => "https://core.example.invalid/other?code=x&state=y" }),
    /回调地址无效/,
  );
  await assert.rejects(
    () => runLauncher(["notice-complete"], { ...io.options, promptCallback: async () => "?code=x" }),
    /回调地址无效/,
  );
  await assert.rejects(
    () => runLauncher(["notice-complete"], { ...io.options, promptCallback: async () => "?code=x&state=y&code=z" }),
    /回调地址无效/,
  );
  assert.equal(calls, before);

  const emptyDir = join(root, "no-session");
  mkdirSync(emptyDir, { mode: 0o700 });
  await assert.rejects(
    () => runLauncher(["notice-complete"], { ...io.options, sessionDir: emptyDir, promptCallback: async () => "?code=x&state=y" }),
    (error) => error?.code === "UNAUTHORIZED",
  );
});

test("notice-subscribe 重验本人并将密码只发送至已登录服务，不落盘不输出", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { account: "alice", token: TOKEN });
  let prompts = 0;
  let received;
  const calls = [];
  const io = makeOptions(
    sessionDir,
    async (target, init) => {
      calls.push(target);
      assert.equal(target, `${URL}/v1/notice_subscribe`);
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(init.redirect, "error");
      received = JSON.parse(init.body);
      return ok({ subscribed: true, productIds: [1, 2], events: ["task_due", "task_today"] });
    },
    {
      prompt: async () => {
        prompts += 1;
        return { account: "alice", password: PASSWORD };
      },
    },
  );
  assert.equal(
    await runLauncher(["notice-subscribe", "--products", "1,2", "--events", "task_due,task_today"], io.options),
    0,
  );
  assert.equal(prompts, 1);
  assert.deepEqual(received, { productIds: [1, 2], events: ["task_due", "task_today"], password: PASSWORD });
  assert.deepEqual(calls, [`${URL}/v1/notice_subscribe`]);
  const output = io.out.join("") + io.err.join("");
  assert.equal(output.includes(PASSWORD), false);
  assert.match(output, /已显式授权独立后台通知/);
  for (const name of readdirSync(sessionDir)) {
    const text = readFileSync(join(sessionDir, name), "utf8");
    assert.equal(text.includes(PASSWORD), false, name);
  }

  let networkCalls = 0;
  let promptCalls = 0;
  const wrongAccount = makeOptions(
    sessionDir,
    async () => {
      networkCalls += 1;
      return ok({});
    },
    {
      prompt: async () => {
        promptCalls += 1;
        return { account: "bob", password: PASSWORD };
      },
    },
  );
  await assert.rejects(
    () => runLauncher(["notice-subscribe", "--products", "1", "--events", "task_due"], wrongAccount.options),
    /请使用本人账号重新验证/,
  );
  assert.equal(networkCalls, 0);
  assert.equal(promptCalls, 1);
  assert.equal(wrongAccount.out.join("").includes(PASSWORD), false);

  for (const [args, pattern] of [
    [["notice-subscribe", "--products", "0", "--events", "task_due"], /产品编号无效/],
    [["notice-subscribe", "--products", "x", "--events", "task_due"], /产品编号无效/],
    [["notice-subscribe", "--products", "1", "--events", "Bad-Event"], /事件无效/],
    [["notice-subscribe", "--products", "1"], /订阅请指定产品编号和事件/],
    [["notice-subscribe", "--events", "task_due"], /订阅请指定产品编号和事件/],
    [["notice-subscribe", "--bogus", "1"], /订阅参数无效/],
  ]) {
    const before = promptCalls;
    await assert.rejects(() => runLauncher(args, wrongAccount.options), pattern);
    assert.equal(promptCalls, before, args.join(" "));
  }
});

test("notice-subscribe 对缺少账号字段的旧会话先调用 whoami 核实本人", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { omitAccount: true });
  const order = [];
  const io = makeOptions(
    sessionDir,
    async (target, init) => {
      order.push(target);
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
      if (target === `${URL}/v1/whoami`) return ok({ account: "alice", mode: "production" });
      assert.equal(target, `${URL}/v1/notice_subscribe`);
      assert.deepEqual(JSON.parse(init.body), { productIds: [7], events: ["task_overdue"], password: PASSWORD });
      return ok({ subscribed: true });
    },
    { prompt: async () => ({ account: "alice", password: PASSWORD }) },
  );
  assert.equal(await runLauncher(["notice-subscribe", "--products", "7", "--events", "task_overdue"], io.options), 0);
  assert.deepEqual(order, [`${URL}/v1/whoami`, `${URL}/v1/notice_subscribe`]);
});

test("notice 命令遇到 UNAUTHORIZED 会清理失效本地会话", async (t) => {
  const root = tempDir(t);
  const sessionDir = join(root, "session");
  writeSession(sessionDir, { account: "alice", token: TOKEN });
  const io = makeOptions(sessionDir, async () => Response.json({ ok: false, error: { code: "UNAUTHORIZED", message: "denied" } }, { status: 401 }));
  await assert.rejects(() => runLauncher(["notice-status"], io.options), (error) => error?.code === "UNAUTHORIZED");
  assert.equal(existsSync(join(sessionDir, "session.dat")), false);
});

test("help 与 mcp-config 说明与凭据边界符合动态授权要求", async () => {
  let out = "";
  let err = "";
  assert.equal(await runLauncher(["help"], { writeOut: (s) => (out += s), writeErr: (s) => (err += s) }), 0);
  for (const term of [
    "enroll",
    "revoke-key",
    "notice-status",
    "notice-begin",
    "notice-complete",
    "notice-subscribe",
    "notice-stop",
    "capabilities",
    "实际返回为准",
    "回调地址只粘贴到交互终端",
  ]) {
    assert.ok(out.includes(term), `missing ${term} in help`);
  }
  assert.equal(out.includes("试点"), false);
  assert.equal(err, "");

  let configOut = "";
  let configErr = "";
  assert.equal(
    await runLauncher(["mcp-config"], { writeOut: (s) => (configOut += s), writeErr: (s) => (configErr += s) }),
    0,
  );
  const config = JSON.parse(configOut);
  assert.deepEqual(config.mcpServers.openzentao.args.slice(-1), ["mcp"]);
  assert.equal(/password|PRIVATE KEY|approver\.json/i.test(configOut), false);
  assert.match(configErr, /不含账号、密码或令牌/);
  const employeeClient = readFileSync(join(CORE_ROOT, "developer/access/employee-client.mjs"), "utf8");
  assert.equal(/password|privateKey|approver\.json|PRIVATE KEY/i.test(employeeClient), false);
});

test("CLI、Skill 与安装示例已清理旧试点说法并补充自助通知说明", () => {
  const files = [
    "developer/access/openzentao.mjs",
    "developer/access/ACCESS.md",
    "developer/access/NOTIFICATIONS.md",
    "developer/AI_QUICKSTART.md",
    "developer/skills/openzentao-daily/SKILL.md",
    "developer/skills/openzentao-developer/SKILL.md",
    "developer/skills/my-open-stories/SKILL.md",
    "developer/workbench/README.md",
  ];
  const all = files.map((file) => readFileSync(join(CORE_ROOT, file), "utf8")).join("\n");
  for (const old of [
    "本人单人试点",
    "单人试点",
    "仅本人试点",
    "普通员工入口停用通知",
    "普通员工入口默认停用通知",
    "普通员工只读入口默认停用",
    "真实企微仅本人试点",
    "真实企微仅本人单人试点",
    "十类企微通知",
    "十类企微个人通知",
    "十种个人通知事件",
  ]) {
    assert.equal(all.includes(old), false, `旧试点说法仍在文档中: ${old}`);
  }
  for (const term of [
    "notice-status",
    "notice-begin",
    "notice-complete",
    "notice-subscribe",
    "notice-stop",
    "notice_status",
    "notice_begin",
    "notice_complete",
    "notice_subscribe",
    "notice_stop",
    "authorizationUrl",
    "enroll",
    "revoke-key",
    "回调地址",
    "不落盘",
    "noticeSetup",
    "15 分钟",
    "六类个人任务",
    "工作日 09:00",
    "未来 3 个工作日",
    "task_due",
    "订阅确认消息",
    "不保证本人实收",
    "静默",
    "限额",
    "availableProductIds",
    "可读产品",
    "专门授权",
    "D1",
    "design_handoff",
    "bug_accepted",
    "manager_rescheduled",
    "独立重验",
    "停止发送通知",
  ]) {
    assert.ok(all.includes(term), `缺少自助通知说明 ${term}`);
  }
  assert.match(all, /MCP[^\n]*(密码|私钥)/);
});
