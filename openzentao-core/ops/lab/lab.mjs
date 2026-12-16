#!/usr/bin/env node
// Node 24 lab driver for a fresh, isolated ZenTao 22.6 instance.
// Only writes under ops/lab and .local/lab. Never prints secrets or tokens.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLab, imageDigests, localRequest } from './identity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_ROOT = path.resolve(HERE, '..', '..');
const LAB_DIR = path.join(CORE_ROOT, '.local', 'lab');
const COMPOSE_FILE = path.join(HERE, 'compose.yaml');
const EXTENSION_SOURCE = path.join(CORE_ROOT, 'ops', 'zentao', 'custom');
const PROJECT = 'oztcorelab';
const PREFIX = 'oztcorelab';
const CONTAINERS = {
  zentao: 'oztcorelab-zentao',
  db: 'oztcorelab-db',
};
const VOLUMES = ['oztcorelab-db-data', 'oztcorelab-zentao-data'];
const NETWORK = 'oztcorelab-net';
const STATE_FILE = path.join(LAB_DIR, 'state.json');
const RUNTIME_FILE = path.join(LAB_DIR, 'runtime.json');
const VERIFY_FILE = path.join(LAB_DIR, 'verify-result.json');
const DB_ENV_FILE = path.join(LAB_DIR, 'db.env');
const ZENTAO_ENV_FILE = path.join(LAB_DIR, 'zentao.env');
const CREDENTIALS_FILE = path.join(LAB_DIR, 'credentials.json');
const ZENTAO_IMAGE = 'hub.zentao.net/app/zentao:22.6';
const DB_IMAGE = 'mariadb:10.6.20';

const OPS = ['up', 'seed', 'verify', 'status', 'destroy'];
const command = process.argv[2];
const flags = new Set(process.argv.slice(3));

class LabError extends Error {}
function fail(message) {
  throw new LabError(message);
}

function log(message) {
  process.stdout.write(`${message}\n`);
}

// ---------- secret handling ----------

function randomSecret(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function randomPassword() {
  // Satisfies ZenTao password strength rules: letters + digits + symbol.
  return `Aa1!${crypto.randomBytes(18).toString('base64url')}`;
}

function loadEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1).replace(/^"|"$/g, '');
  }
  return out;
}

function loadJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail(`Cannot parse ${path.relative(CORE_ROOT, file)}; run destroy and start over.`);
  }
}

function writePrivate(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // best effort on Windows filesystems
  }
}

function secretValues() {
  const values = [];
  for (const file of [DB_ENV_FILE, ZENTAO_ENV_FILE]) {
    for (const value of Object.values(loadEnvFile(file))) {
      if (value && value.length >= 8) values.push(value);
    }
  }
  const creds = loadJson(CREDENTIALS_FILE);
  if (creds) {
    for (const value of Object.values(creds)) {
      if (typeof value === 'string' && value.length >= 6) values.push(value);
    }
  }
  const runtime = loadJson(RUNTIME_FILE);
  if (runtime?.accounts) {
    for (const account of Object.values(runtime.accounts)) {
      if (account?.token) values.push(account.token);
    }
  }
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

function redact(text) {
  let out = String(text ?? '');
  for (const secret of secretValues()) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out;
}

function sanitizeForOutput(value) {
  if (typeof value === 'string') return redact(value);
  try {
    return JSON.parse(redact(JSON.stringify(value)));
  } catch {
    return '[unrenderable]';
  }
}

// ---------- docker helpers ----------

function docker(args, { allowFail = false, input } = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) fail(`Cannot run docker: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    fail(`docker ${args[0]} failed: ${redact((result.stderr || result.stdout || '').trim())}`);
  }
  return result;
}

function compose(args) {
  return docker(['compose', '-p', PROJECT, '-f', COMPOSE_FILE, ...args]);
}

function findLabResources() {
  const containers = docker(['ps', '-a', '--format', '{{.Names}}']).stdout
    .split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .filter((name) => name.startsWith(PREFIX));
  const volumes = docker(['volume', 'ls', '--format', '{{.Name}}']).stdout
    .split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .filter((name) => name.startsWith(PREFIX));
  const networks = docker(['network', 'ls', '--format', '{{.Name}}']).stdout
    .split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    .filter((name) => name.startsWith(PREFIX));
  return { containers, volumes, networks };
}

function hasAnyResource(res) {
  return res.containers.length > 0 || res.volumes.length > 0 || res.networks.length > 0;
}

function resourceNamesMatchExpected(res) {
  const expectedContainers = Object.values(CONTAINERS).sort();
  const expectedVolumes = [...VOLUMES].sort();
  const expectedNetworks = [NETWORK];
  return JSON.stringify([...res.containers].sort()) === JSON.stringify(expectedContainers) &&
    JSON.stringify([...res.volumes].sort()) === JSON.stringify(expectedVolumes) &&
    JSON.stringify([...res.networks].sort()) === JSON.stringify(expectedNetworks);
}

function containerInfo(name) {
  const result = docker(['inspect', name], { allowFail: true });
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout)[0];
  } catch {
    return null;
  }
}

function imageInfo(ref) {
  const result = docker(['image', 'inspect', ref], { allowFail: true });
  if (result.status !== 0) fail(`Required local Docker image is missing: ${ref}`);
  const info = JSON.parse(result.stdout)[0];
  return {
    ref,
    id: info.Id,
    digest: info.RepoDigests?.[0] ?? null,
  };
}

function detectPort() {
  const result = docker(['port', CONTAINERS.zentao, '80/tcp']);
  const mapping = result.stdout.trim();
  const match = /^127\.0\.0\.1:(\d+)$/.exec(mapping);
  if (!match) fail(`Unexpected host port mapping for ${CONTAINERS.zentao}: ${mapping || '(empty)'}`);
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port <= 0) fail('Invalid random host port');
  return { port, mapping };
}

function waitFor(fn, { timeoutMs = 180000, intervalMs = 1500, label = 'condition' } = {}) {
  const started = Date.now();
  return (async () => {
    let lastError = '';
    while (Date.now() - started < timeoutMs) {
      try {
        const value = await fn();
        if (value) return value;
      } catch (error) {
        lastError = error?.message ?? String(error);
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    fail(`Timed out waiting for ${label}${lastError ? `: ${redact(lastError)}` : ''}`);
  })();
}

// ---------- HTTP helpers ----------

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  absorb(response) {
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [];
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (name) this.cookies.set(name, value);
    }
  }
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function httpRequest(url, {
  method = 'GET',
  headers = {},
  body,
  jar,
  redirect = 'manual',
  followRedirects = true,
} = {}) {
  const finalHeaders = { ...headers };
  if (jar && jar.header()) finalHeaders.Cookie = jar.header();
  let currentUrl = url;
  for (let hop = 0; hop < 6; hop += 1) {
    const response = await fetch(localRequest(currentUrl, new URL(url).origin), {
      method,
      headers: finalHeaders,
      body: hop === 0 ? body : undefined,
      redirect: 'manual',
    });
    if (jar) jar.absorb(response);
    if (redirect === 'manual' && [301, 302, 303, 307, 308].includes(response.status)) {
      if (!followRedirects) return response;
      const location = response.headers.get('location');
      if (!location) return response;
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return response;
  }
  fail('Too many redirects');
}

async function readBody(response) {
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, text, json, headers: response.headers };
}

function formBody(data) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  return params.toString();
}

function createClient(baseUrl) {
  return async function api(token, method, apiPath, body) {
    const headers = {
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${baseUrl}/`,
      Origin: baseUrl,
    };
    if (token) headers.Token = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(localRequest(`${baseUrl}${apiPath}`, baseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const parsed = await readBody(response);
    return parsed;
  };
}

function apiErrorText(label, parsed) {
  let detail;
  if (parsed.json) {
    const j = parsed.json;
    detail = JSON.stringify({
      error: j.error,
      message: j.message,
      status: j.status,
      result: j.result,
      code: j.code,
    });
  } else {
    detail = parsed.text;
  }
  return `${label} failed (HTTP ${parsed.status}): ${redact(detail).slice(0, 1200)}`;
}

// ---------- state & secrets ----------

function writeState(state) {
  writePrivate(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function readState() {
  return loadJson(STATE_FILE);
}

function generateSecrets() {
  fs.mkdirSync(LAB_DIR, { recursive: true });
  const rootPassword = randomSecret(24);
  const dbPassword = randomSecret(24);
  const dbName = 'zentao';
  const dbUser = 'zentao';

  const dbEnv = [
    `MARIADB_ROOT_PASSWORD=${rootPassword}`,
    `MARIADB_DATABASE=${dbName}`,
    `MARIADB_USER=${dbUser}`,
    `MARIADB_PASSWORD=${dbPassword}`,
    '',
  ].join('\n');
  const zentaoEnv = [
    'ZT_MYSQL_HOST=db',
    'ZT_MYSQL_PORT=3306',
    `ZT_MYSQL_DB=${dbName}`,
    `ZT_MYSQL_USER=${dbUser}`,
    `ZT_MYSQL_PASSWORD=${dbPassword}`,
    'ZT_DB_DRIVER=mysql',
    'ZT_DB_HOST=db',
    'ZT_DB_PORT=3306',
    `ZT_DB_NAME=${dbName}`,
    `ZT_DB_USER=${dbUser}`,
    `ZT_DB_PASSWORD=${dbPassword}`,
    'ZT_DB_ENCODING=utf8mb4',
    'ZT_DB_PREFIX=zt_',
    '',
  ].join('\n');
  writePrivate(DB_ENV_FILE, dbEnv);
  writePrivate(ZENTAO_ENV_FILE, zentaoEnv);

  const credentials = {
    admin: { account: 'admin', password: randomPassword() },
    alice: { account: 'alice', password: randomPassword(), realname: 'Alice (Synthetic)' },
    bob: { account: 'bob', password: randomPassword(), realname: 'Bob (Synthetic)' },
    outsider: { account: 'outsider', password: randomPassword(), realname: 'Outsider (Synthetic)' },
  };
  writePrivate(CREDENTIALS_FILE, `${JSON.stringify(credentials, null, 2)}\n`);
}

function loadCredentials() {
  const creds = loadJson(CREDENTIALS_FILE);
  if (!creds?.admin?.password) fail('Missing .local/lab/credentials.json; run up first.');
  return creds;
}

// ---------- install wizard ----------

async function runNativeInstall(baseUrl) {
  const creds = loadCredentials();
  const env = loadEnvFile(ZENTAO_ENV_FILE);
  const jar = new CookieJar();
  const commonHeaders = {
    'X-Requested-With': 'XMLHttpRequest',
    Referer: `${baseUrl}/install.php`,
    Origin: baseUrl,
  };

  const get = async (url) => {
    const res = await httpRequest(url, { method: 'GET', headers: commonHeaders, jar });
    return { ...(await readBody(res)), url };
  };
  const postForm = async (url, data) => {
    const res = await httpRequest(url, {
      method: 'POST',
      headers: { ...commonHeaders, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody(data),
      jar,
    });
    return { ...(await readBody(res)), url };
  };

  log('Installing ZenTao 22.6 through the native installer...');
  const index = await get(`${baseUrl}/install.php?m=install&f=index`);
  if (index.status >= 500) fail(`Installer index failed: HTTP ${index.status}`);

  const step2 = await postForm(`${baseUrl}/install.php?m=install&f=step2`, {
    dbDriver: 'mysql',
    timezone: 'Asia/Shanghai',
    defaultLang: 'zh-cn',
    dbHost: env.ZT_MYSQL_HOST,
    dbPort: env.ZT_MYSQL_PORT,
    dbEncoding: 'utf8mb4',
    dbUser: env.ZT_MYSQL_USER,
    dbPassword: env.ZT_MYSQL_PASSWORD,
    dbName: env.ZT_MYSQL_DB,
    dbSchema: 'public',
    dbPrefix: 'zt_',
    clearDB: '0',
  });
  if (step2.json?.result !== 'success') fail(apiErrorText('Installer step2', step2));

  const progressRes = await get(`${baseUrl}/install.php?m=install&f=showTableProgress`);
  if (progressRes.status >= 400) fail(`Installer showTableProgress failed: HTTP ${progressRes.status}`);

  let createdBatches = 0;
  for (let i = 0; i < 400; i += 1) {
    const batch = await postForm(`${baseUrl}/install.php?m=install&f=ajaxCreateTable`, {});
    if (!batch.json) fail(`Installer ajaxCreateTable returned non-JSON (HTTP ${batch.status})`);
    if (batch.json.result !== 'success') {
      fail(`Installer ajaxCreateTable failed: ${redact(JSON.stringify(batch.json)).slice(0, 600)}`);
    }
    createdBatches += 1;
    if (batch.json.allChangesExecuted) break;
    if (i === 399) fail('Installer ajaxCreateTable did not finish');
  }
  log(`  schema statements applied in ${createdBatches} batches`);

  const step3Get = await get(`${baseUrl}/install.php?m=install&f=step3`);
  if (step3Get.status >= 400) fail(`Installer step3 page failed: HTTP ${step3Get.status}`);
  const step3Post = await postForm(`${baseUrl}/install.php?m=install&f=step3`, { hidden: '1' });
  if (step3Post.json?.result !== 'success') fail(apiErrorText('Installer step3', step3Post));

  const step4 = await postForm(`${baseUrl}/install.php?m=install&f=step4`, { mode: 'ALM' });
  if (step4.json?.result !== 'success') fail(apiErrorText('Installer step4', step4));

  await get(`${baseUrl}/install.php?m=install&f=step5`);
  const step5 = await postForm(`${baseUrl}/install.php?m=install&f=step5`, {
    company: 'Oztcore Synthetic Lab',
    flow: 'full',
    account: creds.admin.account,
    password: creds.admin.password,
    importDemoData: '0',
  });
  if (step5.json?.result !== 'success') fail(apiErrorText('Installer step5', step5));

  const step6 = await get(`${baseUrl}/install.php?m=install&f=step6`);
  if (step6.status >= 400) fail(`Installer step6 failed: HTTP ${step6.status}`);
  log('  native installer completed');
}

// ---------- up / status / destroy ----------

async function ensureUp() {
  const state = readState();
  const resources = findLabResources();
  let fresh = false;
  let currentState = state;

  if (state) {
    if (!hasAnyResource(resources)) {
      fail('Lab state exists but no oztcorelab resources are present. Run destroy --yes before starting again.');
    }
    if (!resourceNamesMatchExpected(resources)) {
      fail(`Refusing to reuse unexpected oztcorelab resources: ${redact(JSON.stringify(resources))}`);
    }
    for (const [role, name] of Object.entries(CONTAINERS)) {
      const info = containerInfo(name);
      if (!info) fail(`Refusing to reuse: expected container ${name} is missing.`);
      if (state.containers?.[role] !== info.Id) {
        fail(`Refusing to reuse ${name}: container ID does not match this lab's recorded instance.`);
      }
      if (info.Config?.Labels?.['oztcorelab.lab'] !== 'true') {
        fail(`Refusing to reuse ${name}: missing oztcorelab.lab label.`);
      }
    }
    log('Reusing the recorded oztcorelab lab instance (state and container IDs match).');
  } else {
    if (hasAnyResource(resources)) {
      fail(`Refusing to reuse existing oztcorelab resources without recorded state: ${redact(JSON.stringify(resources))}`);
    }
    if (!fs.existsSync(EXTENSION_SOURCE) || !fs.statSync(EXTENSION_SOURCE).isDirectory()) {
      fail('Missing extension source ops/zentao/custom (provided by the controller; mounted read-only at /apps/zentao/extension/custom).');
    }
    fresh = true;
  }

  if (fresh) {
    // Clean stale generated files from an already destroyed lab (never touches docker).
    for (const file of [STATE_FILE, RUNTIME_FILE, VERIFY_FILE, DB_ENV_FILE, ZENTAO_ENV_FILE, CREDENTIALS_FILE]) {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    }
    const zentaoImage = imageInfo(ZENTAO_IMAGE);
    const dbImage = imageInfo(DB_IMAGE);
    if (zentaoImage.digest !== imageDigests.zentao || dbImage.digest !== imageDigests.mariaDb)
      fail('Local image digest differs from the tested ZenTao 22.6 lab.');
    generateSecrets();
    log('Created fresh random secrets under .local/lab (not printed).');
    compose(['up', '-d', '--pull', 'never']);
    const portInfo = detectPort();
    const stateData = {
      project: PROJECT,
      instanceId: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      baseUrl: `http://127.0.0.1:${portInfo.port}`,
      port: portInfo.port,
      containers: {},
      images: { zentao: zentaoImage, mariaDb: dbImage },
      installed: false,
    };
    for (const [role, name] of Object.entries(CONTAINERS)) {
      const info = containerInfo(name);
      if (!info) fail(`Container ${name} was not created by compose`);
      stateData.containers[role] = info.Id;
    }
    writeState(stateData);
    currentState = stateData;
    log(`Started isolated containers on 127.0.0.1:${portInfo.port} (network ${NETWORK}; outbound egress blocked).`);
  } else {
    compose(['start']);
  }

  const portCheck = detectPort();
  if (portCheck.port !== currentState.port) {
    currentState.port = portCheck.port;
    currentState.baseUrl = `http://127.0.0.1:${portCheck.port}`;
    writeState(currentState);
  }
  await waitFor(() => { assertLab(currentState); return true; }, { label: 'dedicated lab isolation', timeoutMs: 30000 });
  if (currentState.seeded) {
    const runtime = requireRuntime();
    if (runtime.baseUrl !== currentState.baseUrl) {
      runtime.baseUrl = currentState.baseUrl;
      writePrivate(RUNTIME_FILE, JSON.stringify(runtime, null, 2) + '\n');
      if (fs.existsSync(VERIFY_FILE)) fs.rmSync(VERIFY_FILE);
    }
  }
  // Wait for HTTP to answer.
  await waitFor(async () => {
    try {
      const res = await fetch(`${currentState.baseUrl}/check.html`, { redirect: 'manual' });
      return res.status < 500;
    } catch {
      return false;
    }
  }, { label: 'ZenTao HTTP listener', timeoutMs: 180000 });

  if (!currentState.installed) {
    const installPage = await fetch(`${currentState.baseUrl}/install.php?m=install&f=index`, { redirect: 'manual' });
    if (installPage.status >= 200 && installPage.status < 400) {
      await runNativeInstall(currentState.baseUrl);
    }
    currentState.installed = true;
    currentState.installedAt = new Date().toISOString();
    writeState(currentState);
  }
  return currentState;
}

function status() {
  const state = readState();
  const resources = findLabResources();
  const output = {
    state: state ? {
      project: state.project,
      baseUrl: state.baseUrl,
      port: state.port,
      installed: state.installed,
      seeded: Boolean(state.seeded),
      startedAt: state.startedAt,
      images: state.images,
      containers: state.containers,
    } : null,
    resources,
    recordedStateMatchesResources: state ? resourceNamesMatchExpected(resources) : false,
    runtimePresent: fs.existsSync(RUNTIME_FILE),
    verifyResultPresent: fs.existsSync(VERIFY_FILE),
  };
  log(JSON.stringify(sanitizeForOutput(output), null, 2));
}

function destroy() {
  if (!flags.has('--yes')) {
    fail('Destroy is explicit: run `node ops/lab/lab.mjs destroy --yes`.');
  }
  const resources = findLabResources();
  if (!hasAnyResource(resources)) {
    for (const file of [STATE_FILE, RUNTIME_FILE, VERIFY_FILE, DB_ENV_FILE, ZENTAO_ENV_FILE, CREDENTIALS_FILE]) {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    }
    log('No oztcorelab resources present. Local lab metadata cleared.');
    return;
  }
  const unexpected = {
    containers: resources.containers.filter((name) => !Object.values(CONTAINERS).includes(name)),
    volumes: resources.volumes.filter((name) => !VOLUMES.includes(name)),
    networks: resources.networks.filter((name) => name !== NETWORK),
  };
  if (unexpected.containers.length || unexpected.volumes.length || unexpected.networks.length) {
    fail(`Refusing to destroy unexpected prefix-matching resources: ${redact(JSON.stringify(unexpected))}`);
  }
  const state = readState();
  if (!state || state.project !== PROJECT) fail('No recorded ownership for this stack.');
  for (const [role, name] of Object.entries(CONTAINERS)) {
    if (!resources.containers.includes(name)) continue;
    const info = containerInfo(name);
    if (!info || info.Id !== state.containers?.[role] || info.Config.Labels['oztcorelab.lab'] !== 'true' ||
        info.Config.Labels['com.docker.compose.project'] !== PROJECT) fail('Container ownership mismatch.');
  }
  for (const [kind, names] of [['volume', resources.volumes], ['network', resources.networks]]) {
    for (const name of names) {
      const [entry] = JSON.parse(docker([kind, 'inspect', name]).stdout);
      if (entry.Labels?.['com.docker.compose.project'] !== PROJECT) fail('Docker resource ownership mismatch.');
    }
  }
  compose(['down', '-v']);
  const remaining = findLabResources();
  if (hasAnyResource(remaining)) {
    fail(`Destroy left oztcorelab resources behind: ${redact(JSON.stringify(remaining))}`);
  }
  for (const file of [STATE_FILE, RUNTIME_FILE, VERIFY_FILE, DB_ENV_FILE, ZENTAO_ENV_FILE, CREDENTIALS_FILE]) {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  }
  log('Destroyed the dedicated oztcorelab lab (containers, volumes, network) and cleared .local/lab metadata.');
}

// ---------- seed & verify ----------

function assertApi(parsed, label, allowedStatuses) {
  const okStatus = Array.isArray(allowedStatuses) ? allowedStatuses.includes(parsed.status) : parsed.status >= 200 && parsed.status < 300;
  if (!okStatus) fail(apiErrorText(label, parsed));
  return parsed.json;
}

async function apiLogin(baseUrl, account, password) {
  const response = await fetch(`${baseUrl}/api.php/v1/tokens`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Referer: `${baseUrl}/` },
    body: JSON.stringify({ account, password }),
  });
  const parsed = await readBody(response);
  const json = assertApi(parsed, `Native login for ${account}`, [200, 201]);
  if (!json?.token || typeof json.token !== 'string') fail(`Native login for ${account} returned no token`);
  return json.token;
}

class AdminWebSession {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.jar = new CookieJar();
  }

  async request(pathOrUrl, { method = 'GET', form, rawForm, json, redirect = 'manual', follow = 0, ajax = false } = {}) {
    const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : `${this.baseUrl}${pathOrUrl}`;
    const headers = {
      Referer: `${this.baseUrl}/`,
      Origin: this.baseUrl,
      Accept: ajax ? 'application/json, text/html;q=0.9, */*;q=0.1' : 'text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.5',
    };
    if (ajax) headers['X-Requested-With'] = 'XMLHttpRequest';
    let body;
    if (form !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = formBody(form);
    } else if (rawForm !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = rawForm.toString();
    } else if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }
    const response = await httpRequest(localRequest(url, this.baseUrl), { method, headers, body, jar: this.jar, redirect, followRedirects: false });
    const parsed = await readBody(response);
    if (follow > 0 && [301, 302, 303, 307, 308].includes(parsed.status)) {
      const location = parsed.headers.get('location');
      if (location) {
        const next = new URL(location, url).toString();
        return this.request(next, { method: 'GET', redirect, follow: follow - 1 });
      }
    }
    return parsed;
  }

  async login(account, password) {
    const parsed = await this.request('/index.php?m=user&f=login', {
      method: 'POST',
      form: { account, password },
    });
    if (parsed.status >= 400) fail('Admin web login failed');
    return parsed;
  }

  async userCreatePageRandom() {
    const parsed = await this.request('/index.php?m=user&f=create');
    const match = parsed.text.match(/<input[^>]*name=["']verifyRand["'][^>]*value=["']([^"']+)["']/);
    if (!match) fail('Cannot read native user-create form (is admin web session logged in?)');
    return match[1];
  }

  async createUser({ account, password, realname, groupId = 2 }) {
    const rand = await this.userCreatePageRandom();
    const password1 = `${crypto.createHash('md5').update(password).digest('hex')}${rand}`;
    const verifyPassword = crypto.createHash('md5')
      .update(`${crypto.createHash('md5').update(this.adminPassword).digest('hex')}${rand}`)
      .digest('hex');
    const parsed = await this.request('/index.php?m=user&f=create&t=json', {
      method: 'POST',
      ajax: true,
      form: {
        type: 'inside',
        dept: '0',
        account,
        realname,
        gender: 'f',
        visions: 'rnd',
        role: 'dev',
        email: `${account}@example.invalid`,
        password1,
        password2: password1,
        passwordPlain: password,
        passwordLength: String(password.length),
        passwordStrength: '3',
        verifyPassword,
        verifyRand: rand,
        'group[]': String(groupId),
      },
    });
    const json = assertApi(parsed, `Create user ${account}`, [200, 201, 302]);
    if (json?.result !== 'success' || !json.id) fail(apiErrorText(`Create user ${account}`, parsed));
    return Number(json.id);
  }

  async issueJsonForm(path, data, label) {
    const parsed = await this.request(path, { method: 'POST', ajax: true, form: data });
    const json = assertApi(parsed, label, [200, 201, 302]);
    if (json?.result !== 'success') fail(apiErrorText(label, parsed));
    return json;
  }
}

function requireNotSeededState() {
  const state = readState();
  if (!state?.installed || !state.baseUrl) fail('No installed lab state found; run `node ops/lab/lab.mjs up` first.');
  if (state.seeded || fs.existsSync(RUNTIME_FILE)) {
    if (state.seeded && fs.existsSync(RUNTIME_FILE)) return { state, alreadySeeded: true };
    fail('Lab seed state is inconsistent (runtime.json/state mismatch). Run destroy --yes and start over.');
  }
  return { state, alreadySeeded: false };
}

async function seed() {
  const { state, alreadySeeded } = requireNotSeededState();
  assertLab(state);
  if (alreadySeeded) {
    log('Lab is already seeded (runtime.json present); no new synthetic data created.');
    return;
  }
  const baseUrl = state.baseUrl;
  const creds = loadCredentials();
  const api = createClient(baseUrl);

  log('Seeding synthetic accounts and data through native ZenTao APIs...');
  const web = new AdminWebSession(baseUrl);
  web.adminPassword = creds.admin.password;
  await web.login(creds.admin.account, creds.admin.password);
  const adminToken = await apiLogin(baseUrl, creds.admin.account, creds.admin.password);

  // 0. Synthetic role for alice: copy dev group privileges, then add native
  // story/requirement write + review privileges. Bob keeps the narrower dev group.
  const alphaGroupName = 'OzT Alpha Synthetic Role';
  await web.issueJsonForm('/index.php?m=group&f=copy&groupID=2&t=json', {
    name: alphaGroupName,
    desc: 'Synthetic alice role: dev privileges plus native story/requirement create/edit/change/assignTo/review',
    project: '0',
    vision: 'rnd',
    'options[]': 'copyPriv',
  }, 'Create synthetic alice role');
  const groupsAfterCopy = assertApi(await api(adminToken, 'GET', '/api.php/v1/groups'), 'List groups');
  const alphaGroup = Array.isArray(groupsAfterCopy) ? groupsAfterCopy.find((g) => g.name === alphaGroupName) : null;
  if (!alphaGroup?.id) fail('Synthetic alice role was not created');
  const alphaGroupId = Number(alphaGroup.id);
  for (const [moduleName, actions] of [
    ['story', ['story-create', 'story-edit', 'story-change', 'story-assignTo', 'story-review']],
    ['requirement', ['requirement-create', 'requirement-edit', 'requirement-change', 'requirement-assignTo', 'requirement-review']],
  ]) {
    const body = new URLSearchParams();
    body.append('module', moduleName);
    for (const action of actions) body.append('actions[]', action);
    body.append('groups[]', String(alphaGroupId));
    const parsed = await web.request('/index.php?m=group&f=managePriv&type=byModule&t=json', {
      method: 'POST',
      ajax: true,
      rawForm: body,
    });
    const json = assertApi(parsed, `Add ${moduleName} privileges to synthetic role`, [200, 201, 302]);
    if (json?.result !== 'success') fail(apiErrorText(`Add ${moduleName} privileges to synthetic role`, parsed));
  }

  // 1. Non-admin personal accounts: alice in the synthetic role; bob/outsider in dev group (id 2).
  const userIds = {};
  for (const key of ['alice', 'bob', 'outsider']) {
    const c = creds[key];
    if (!c) continue;
    userIds[c.account] = await web.createUser({
      account: c.account,
      password: c.password,
      realname: c.realname,
      groupId: key === 'alice' ? alphaGroupId : 2,
    });
  }
  log(`  created ${Object.keys(userIds).length} non-admin accounts (alice, bob, outsider)`);

  // Personal tokens (used for alice-authored synthetic data and runtime.json).
  const accounts = {};
  for (const key of ['alice', 'bob', 'outsider']) {
    const c = creds[key];
    if (!c) continue;
    accounts[key] = { token: await apiLogin(baseUrl, c.account, c.password) };
  }
  const aliceToken = accounts.alice.token;

  // 2. Local story review rule off so synthetic stories can be active without reviewer.
  await web.issueJsonForm('/index.php?m=custom&f=set&module=story&field=review&t=json', { needReview: '0' }, 'Set story review rule');
  await web.issueJsonForm('/index.php?m=custom&f=set&module=requirement&field=review&t=json', { needReview: '0' }, 'Set requirement review rule');

  const call = async (method, path, body, label, allowed) => {
    const parsed = await api(adminToken, method, path, body);
    return assertApi(parsed, label, allowed);
  };
  const callAsAlice = async (method, path, body, label, allowed) => {
    const parsed = await api(aliceToken, method, path, body);
    return assertApi(parsed, label, allowed);
  };

  // 3. Products: shared (open) and alice-private (whitelist alice).
  const sharedProduct = await call('POST', '/api.php/v1/products', {
    name: 'OzT Shared Product',
    program: 0,
    acl: 'open',
    type: 'normal',
    PO: 'alice',
    QD: 'bob',
    RD: 'alice',
    desc: 'Synthetic shared product (lab)',
  }, 'Create shared product', [201]);
  const privateProduct = await call('POST', '/api.php/v1/products', {
    name: 'OzT Alice Private Product',
    program: 0,
    acl: 'private',
    type: 'normal',
    PO: 'alice',
    QD: 'alice',
    RD: 'alice',
    whitelist: ['alice'],
    desc: 'Synthetic private product for alice (lab)',
  }, 'Create private product', [201]);
  const productId = Number(sharedProduct.id);
  const privateProductId = Number(privateProduct.id);

  // 4. Product plan.
  const plan = await call('POST', `/api.php/v1/products/${productId}/plans`, {
    title: 'OzT Plan 1',
    begin: '2026-01-01',
    end: '2031-06-30',
    desc: 'Synthetic product plan (lab)',
    branch: 0,
  }, 'Create product plan', [201]);
  const planId = Number(plan.id);

  // 5. Project and execution linked to shared product; team members alice + bob.
  const project = await call('POST', '/api.php/v1/projects', {
    name: 'OzT Synthetic Project',
    begin: '2026-01-01',
    end: '2031-12-31',
    products: [productId],
    multiple: 'yes',
    model: 'scrum',
    acl: 'open',
    PM: 'bob',
    whitelist: ['alice', 'bob'],
  }, 'Create project', [201]);
  const projectId = Number(project.id);

  const execution = await call('POST', `/api.php/v1/executions?project=${projectId}`, {
    project: projectId,
    name: 'OzT Sprint 1',
    begin: '2026-01-01',
    end: '2031-12-31',
    lifetime: 'short',
    days: 10,
    percent: 50,
    acl: 'open',
    PO: 'alice',
    PM: 'bob',
    QD: 'alice',
    RD: 'alice',
    products: [productId],
    teamMembers: ['alice', 'bob'],
  }, 'Create execution', [201]);
  const executionId = Number(execution.id);

  // 6. Synthetic stories / requirement. Active/unclosed stories are authored by alice.
  const activeStory = await callAsAlice('POST', `/api.php/v1/products/${productId}/stories?type=story`, {
    title: 'OzT Active Linked Story',
    spec: 'As a synthetic user I want a linked active story.',
    verify: 'The story is visible and linked to the execution.',
    pri: 2,
    category: 'feature',
    type: 'story',
    branch: 0,
    estimate: 3,
    plan: planId,
    status: 'active',
    reviewer: [],
  }, 'Create active linked story as alice', [200, 201]);
  const storyId = Number(activeStory.id);

  const unlinkedStory = await callAsAlice('POST', `/api.php/v1/products/${productId}/stories?type=story`, {
    title: 'OzT Unlinked Story',
    spec: 'Synthetic story intentionally left unlinked from executions.',
    verify: 'Must not appear in execution story lists.',
    pri: 2,
    category: 'feature',
    type: 'story',
    branch: 0,
    estimate: 2,
    status: 'active',
    reviewer: [],
  }, 'Create unlinked story as alice', [200, 201]);
  const unlinkedStoryId = Number(unlinkedStory.id);

  const closedStory = await call('POST', `/api.php/v1/products/${productId}/stories?type=story`, {
    title: 'OzT Closed Story',
    spec: 'Synthetic story to be closed.',
    verify: 'Closed status is visible.',
    pri: 3,
    category: 'feature',
    type: 'story',
    branch: 0,
    estimate: 1,
    status: 'active',
    reviewer: [],
  }, 'Create story to close', [200, 201]);
  const closedStoryId = Number(closedStory.id);
  await call('POST', `/api.php/v1/stories/${closedStoryId}/close`, {
    closedReason: 'done',
    comment: 'Synthetic close (lab)',
  }, 'Close story', [200, 201]);

  const requirement = await callAsAlice('POST', `/api.php/v1/products/${productId}/stories?type=requirement`, {
    title: 'OzT User Requirement',
    spec: 'Synthetic user requirement (type requirement).',
    verify: 'Requirement type is preserved as requirement.',
    pri: 2,
    category: 'feature',
    type: 'requirement',
    branch: 0,
    estimate: 2,
    status: 'active',
    reviewer: [],
  }, 'Create user requirement as alice', [200, 201]);
  const requirementId = Number(requirement.id);

  // 7. Link only the active dev story to the execution.
  const linked = await call('POST', `/api.php/v1/executions/${executionId}/linkstories`, {
    stories: [storyId],
    storyType: 'story',
  }, 'Link story to execution', [200, 201]);
  if (!Array.isArray(linked.stories) || !linked.stories.some((s) => Number(s.id) === storyId)) {
    fail('Linked story not returned by execution linkstories');
  }

  // 7b. Optional handover coverage: bidirectional linkedto relation between two stories.
  await web.issueJsonForm(
    `/index.php?m=story&f=linkStory&storyID=${storyId}&type=link&t=json`,
    { 'stories[]': String(unlinkedStoryId) },
    'Link related stories',
  );

  // 7c. Handover coverage: a reviewed story (reviewing -> passed by alice).
  const reviewStory = await call('POST', `/api.php/v1/products/${productId}/stories?type=story`, {
    title: 'OzT Reviewed Story',
    spec: 'Synthetic story with a completed native review record.',
    verify: 'Review record is completed by alice.',
    pri: 2,
    category: 'feature',
    type: 'story',
    branch: 0,
    estimate: 2,
    status: 'active',
    reviewer: ['alice'],
  }, 'Create story for review', [200, 201]);
  const reviewStoryId = Number(reviewStory.id);
  await callAsAlice('POST', `/api.php/v1/stories/${reviewStoryId}/review`, {
    result: 'pass',
    reviewedDate: '2026-12-16',
    comment: 'Synthetic review passed (lab)',
  }, 'Complete story review as alice', [200, 201]);

  // 7d. Handover coverage: one project design linked to the active story.
  const designJson = await web.issueJsonForm(
    `/index.php?m=design&f=create&projectID=${projectId}&productID=${productId}&t=json`,
    {
      name: 'OzT Synthetic Design',
      type: 'HLDS',
      product: String(productId),
      project: String(projectId),
      story: String(storyId),
      desc: 'Synthetic design linked to the active story (handover fixture).',
    },
    'Create design',
  );
  void designJson;

  // 8. Task linked to the active story.
  const task = await call('POST', `/api.php/v1/executions/${executionId}/tasks?execution=${executionId}`, {
    execution: executionId,
    name: 'OzT Linked Story Task',
    type: 'devel',
    assignedTo: 'alice',
    estimate: 4,
    story: storyId,
    pri: 2,
    desc: 'Synthetic execution task linked to the active story (lab)',
    estStarted: '2026-12-20',
    deadline: '2031-12-15',
  }, 'Create task', [201]);
  const taskId = Number(task.id);

  // 9. Bug linked to product/project/execution/story/plan.
  const bug = await call('POST', `/api.php/v1/products/${productId}/bugs`, {
    product: productId,
    title: 'OzT Synthetic Bug',
    pri: 2,
    severity: 2,
    type: 'codeerror',
    openedBuild: ['trunk'],
    project: projectId,
    execution: executionId,
    plan: planId,
    story: storyId,
    steps: 'Open the synthetic shared product and observe the synthetic bug.',
    assignedTo: 'bob',
  }, 'Create bug', [201]);
  const bugId = Number(bug.id);

  // 10. Build in the project.
  const build = await call('POST', `/api.php/v1/projects/${projectId}/builds`, {
    execution: executionId,
    product: productId,
    name: 'OzT Build 1',
    builder: 'alice',
    date: '2031-12-01',
    branch: 0,
    desc: 'Synthetic build (lab)',
    scmPath: '',
    filePath: '',
  }, 'Create build', [201]);
  const buildId = Number(build.id);

  // 11. Release via native release create endpoint (admin web session).
  const releaseJson = await web.issueJsonForm(
    `/index.php?m=release&f=create&productID=${productId}&branch=0&t=json`,
    {
      product: String(productId),
      branch: '0',
      newSystem: '1',
      systemName: 'OzT Synthetic System',
      name: 'OzT Release 1',
      date: '2031-12-15',
      status: 'normal',
      releasedDate: '2031-12-15',
      desc: 'Synthetic release (lab)',
      marker: '0',
      'build[]': String(buildId),
    },
    'Create release',
  );
  const releaseId = Number(releaseJson.id);

  // Read the native design ID (design create response only returns a redirect link).
  const designRows = queryLabDb(`SELECT id FROM zt_design WHERE project=${projectId} AND product=${productId} AND story=${storyId} ORDER BY id DESC LIMIT 1`);
  const designId = Number(designRows?.[0]?.id ?? 0);
  if (!designId) fail('Created design was not found in zt_design');

  const runtime = {
    baseUrl,
    accounts,
    ids: {
      productId,
      privateProductId,
      planId,
      projectId,
      executionId,
      storyId,
      unlinkedStoryId,
      closedStoryId,
      requirementId,
      taskId,
      bugId,
      buildId,
      releaseId,
      reviewStoryId,
      designId,
    },
    lab: {
      project: PROJECT,
      instanceId: state.instanceId,
      extensionMount: '/apps/zentao/extension/custom',
      extensionSource: 'ops/zentao/custom',
      syntheticRole: { name: alphaGroupName, groupId: alphaGroupId, member: 'alice' },
      seededAt: new Date().toISOString(),
    },
  };
  writePrivate(RUNTIME_FILE, `${JSON.stringify(runtime, null, 2)}\n`);

  const updated = {
    ...state,
    seeded: true,
    seededAt: runtime.lab.seededAt,
    ids: runtime.ids,
    userIds,
  };
  writeState(updated);
  log(`Seed completed. Wrote private runtime file .local/lab/runtime.json (mode 600, tokens not printed).`);
  log(`IDs: ${JSON.stringify(runtime.ids)}`);
}

function requireRuntime() {
  const runtime = loadJson(RUNTIME_FILE);
  if (!runtime?.baseUrl || !runtime.accounts || !runtime.ids) {
    fail('Missing .local/lab/runtime.json; run `node ops/lab/lab.mjs seed` first.');
  }
  return runtime;
}

function checkValue(checks, name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  return Boolean(ok);
}

function queryLabDb(sql) {
  const encoded = Buffer.from(sql, 'utf8').toString('base64');
  const code = [
    '$pdo=new PDO("mysql:host=".getenv("ZT_DB_HOST").";port=".getenv("ZT_DB_PORT").";dbname=".getenv("ZT_DB_NAME"),getenv("ZT_DB_USER"),getenv("ZT_DB_PASSWORD"));',
    `$sql=base64_decode("${encoded}");`,
    '$rows=$pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);',
    'echo json_encode($rows);',
  ].join(' ');
  const result = spawnSync('docker', ['exec', CONTAINERS.zentao, '/opt/zbox/bin/php', '-r', code], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0) fail(`Cannot run read-only lab DB query: ${redact((result.stderr || result.stdout || '').trim())}`);
  return JSON.parse(result.stdout.trim());
}

async function readExecutionProductLinks(executionId, productId) {
  return queryLabDb(`SELECT project, product, branch FROM zt_projectproduct WHERE project=${Number(executionId)} AND product=${Number(productId)}`);
}

function readDefaultRoutePresence(container) {
  const result = spawnSync('docker', ['exec', container, 'cat', '/proc/net/route'], { encoding: 'utf8' });
  if (result.status !== 0) return { ok: false, error: 'cannot exec' };
  const hasDefault = result.stdout.split(/\r?\n/).some((line) => /^\S+\s+00000000\s/.test(line.trim()));
  return { ok: true, hasDefault };
}

async function verify() {
  const state = readState();
  if (!state) fail('Missing lab state');
  assertLab(state);
  const runtime = requireRuntime();
  if (runtime.baseUrl !== state.baseUrl) fail('Lab runtime does not match the recorded loopback binding.');
  const baseUrl = runtime.baseUrl;
  const ids = runtime.ids;
  const checks = [];

  const getPersonal = async (token, path) => {
    const parsed = await createClient(baseUrl)(token, 'GET', path);
    return parsed;
  };
  const personalJson = (parsed, label) => assertApi(parsed, label);

  // Native login + token authentication + profile + group privileges.
  for (const key of ['alice', 'bob', 'outsider']) {
    const account = runtime.accounts?.[key]?.token;
    if (!account) continue;
    const creds = loadCredentials();
    let freshToken = '';
    try {
      freshToken = await apiLogin(baseUrl, creds[key].account, creds[key].password);
      checkValue(checks, `${key}.nativeLogin`, Boolean(freshToken), 'POST /api.php/v1/tokens succeeded');
    } catch (error) {
      checkValue(checks, `${key}.nativeLogin`, false, redact(error.message));
    }

    const token = runtime.accounts[key].token;
    const userRes = await getPersonal(token, '/api.php/v1/user');
    const user = userRes.status === 200 ? userRes.json?.profile : null;
    checkValue(checks, `${key}.tokenProfile`, userRes.status === 200 && user?.account === key, {
      status: userRes.status,
      account: user?.account,
      role: user?.role?.code,
    });
    checkValue(checks, `${key}.nonAdminRole`, user?.role?.code === 'dev', { role: user?.role });

    const groupsRes = await getPersonal(token, '/api.php/v1/groups');
    const groups = Array.isArray(groupsRes.json) ? groupsRes.json : [];
    const memberGroup = groups.find((g) => g.accounts && (Array.isArray(g.accounts) ? g.accounts.includes(key) : Object.prototype.hasOwnProperty.call(g.accounts, key)));
    const requiredPrivs = {
      'my.work': memberGroup?.privs?.my?.work === true,
      'task.view': memberGroup?.privs?.task?.view === true,
      'task.create': memberGroup?.privs?.task?.create === true,
      'task.edit': memberGroup?.privs?.task?.edit === true,
      'execution.view': memberGroup?.privs?.execution?.view === true,
      'execution.all': memberGroup?.privs?.execution?.all === true,
      'execution.task': memberGroup?.privs?.execution?.task === true,
      'product.all': memberGroup?.privs?.product?.all === true,
      'product.browse': memberGroup?.privs?.product?.browse === true,
      'product.view': memberGroup?.privs?.product?.view === true,
      'story.view': memberGroup?.privs?.story?.view === true,
      'company.browse': memberGroup?.privs?.company?.browse === true,
    };
    const storyWritePrivs = {
      'story.create': memberGroup?.privs?.story?.create === true,
      'story.edit': memberGroup?.privs?.story?.edit === true,
      'story.change': memberGroup?.privs?.story?.change === true,
      'story.assignTo': memberGroup?.privs?.story?.assignTo === true,
      'story.review': memberGroup?.privs?.story?.review === true,
      'requirement.create': memberGroup?.privs?.requirement?.create === true,
      'requirement.edit': memberGroup?.privs?.requirement?.edit === true,
      'requirement.change': memberGroup?.privs?.requirement?.change === true,
      'requirement.assignTo': memberGroup?.privs?.requirement?.assignTo === true,
    };
    const allPrivs = Object.values(requiredPrivs).every(Boolean);
    const storyWriteOk = key === 'alice'
      ? Object.values(storyWritePrivs).every(Boolean)
      : !storyWritePrivs['story.create'] && !storyWritePrivs['story.edit'] && !storyWritePrivs['story.change'] && !storyWritePrivs['story.assignTo'];
    checkValue(checks, `${key}.rolePrivileges`, Boolean(memberGroup) && allPrivs && storyWriteOk, {
      group: memberGroup?.name ?? null,
      role: memberGroup?.role ?? null,
      requiredPrivs,
      storyWritePrivs,
      expectedStoryWrite: key === 'alice',
    });

    // Shared product visible; private product visible only to alice.
    const productsRes = await getPersonal(token, '/api.php/v1/products?status=all&limit=100');
    const products = Array.isArray(productsRes.json?.products) ? productsRes.json.products : [];
    const idsInList = products.map((p) => Number(p.id));
    checkValue(checks, `${key}.sharedProductInList`, productsRes.status === 200 && idsInList.includes(ids.productId), {
      status: productsRes.status,
      productIds: idsInList,
    });
    if (key === 'alice') {
      checkValue(checks, `${key}.privateProductInList`, productsRes.status === 200 && idsInList.includes(ids.privateProductId), {
        status: productsRes.status,
        productIds: idsInList,
      });
      const detail = await getPersonal(token, `/api.php/v1/products/${ids.privateProductId}`);
      checkValue(checks, `${key}.privateProductDetail`, detail.status === 200 && Number(detail.json?.id) === ids.privateProductId, {
        status: detail.status,
      });
    } else {
      checkValue(checks, `${key}.privateProductHiddenFromList`, productsRes.status === 200 && !idsInList.includes(ids.privateProductId), {
        status: productsRes.status,
        productIds: idsInList,
      });
      const detail = await getPersonal(token, `/api.php/v1/products/${ids.privateProductId}`);
      checkValue(checks, `${key}.privateProductDenied`, detail.status !== 200, {
        status: detail.status,
        error: detail.json?.error ?? null,
      });
    }

    const sharedDetail = await getPersonal(token, `/api.php/v1/products/${ids.productId}`);
    checkValue(checks, `${key}.sharedProductDetail`, sharedDetail.status === 200 && Number(sharedDetail.json?.id) === ids.productId, {
      status: sharedDetail.status,
    });

    // Project, execution, members, linked product, linked stories.
    const projectRes = await getPersonal(token, `/api.php/v1/projects/${ids.projectId}`);
    checkValue(checks, `${key}.projectVisible`, projectRes.status === 200 && Number(projectRes.json?.id) === ids.projectId, {
      status: projectRes.status,
    });

    const execRes = await getPersonal(token, `/api.php/v1/executions/${ids.executionId}?fields=members,products,stories`);
    const execJson = execRes.json ?? {};
    const teamAccounts = (Array.isArray(execJson.teamMembers) ? execJson.teamMembers : []).map((m) => m.account);
    const memberKeys = Object.keys(execJson.members ?? {});
    checkValue(checks, `${key}.executionVisible`, execRes.status === 200 && Number(execJson.id) === ids.executionId, {
      status: execRes.status,
      id: execJson.id,
      project: execJson.project,
    });
    checkValue(checks, `${key}.executionEndFuture`, execRes.status === 200 && String(execJson.end) >= '2031-12-31', {
      begin: execJson.begin,
      end: execJson.end,
    });
    checkValue(checks, `${key}.executionTeamMembers`, teamAccounts.includes('alice') && teamAccounts.includes('bob') && memberKeys.includes('alice') && memberKeys.includes('bob'), {
      teamMembers: teamAccounts,
      members: memberKeys,
    });
    const execProductIds = (Array.isArray(execJson.products) ? execJson.products : []).map((p) => Number(p.id));
    checkValue(checks, `${key}.executionLinkedProduct`, execProductIds.includes(ids.productId), {
      productIds: execProductIds,
    });

    // The original fixtures have the first ids. Fail if the ordered page
    // cannot prove absence, even when the linked row itself is visible.
    const execStoriesRes = await getPersonal(token, `/api.php/v1/executions/${ids.executionId}/stories?order=id_asc&limit=100`);
    const execStoryIds = (Array.isArray(execStoriesRes.json?.stories) ? execStoriesRes.json.stories : []).map((s) => Number(s.id));
    checkValue(checks, `${key}.executionLinkedStoryVisible`, execStoriesRes.status === 200 && execStoryIds.includes(ids.storyId), {
      status: execStoriesRes.status,
      storyIds: execStoryIds,
    });
    const coversUnlinked = execStoryIds.length === Number(execStoriesRes.json?.total) ||
      (Number(execStoriesRes.json?.page) === 1 && execStoryIds.every((id, i) => i === 0 || id > execStoryIds[i-1]) &&
        execStoryIds.at(-1) > ids.unlinkedStoryId);
    checkValue(checks, `${key}.executionUnlinkedStoryAbsent`, execStoriesRes.status === 200 && coversUnlinked && !execStoryIds.includes(ids.unlinkedStoryId), {
      unlinkedStoryId: ids.unlinkedStoryId,
      storyIds: execStoryIds,
    });

    // Product stories and requirement.
    const storiesRes = await getPersonal(token, `/api.php/v1/products/${ids.productId}/stories?type=story&status=all&order=id_asc&limit=100`);
    const storyList = Array.isArray(storiesRes.json?.stories) ? storiesRes.json.stories : [];
    const byId = new Map(storyList.map((s) => [Number(s.id), s]));
    checkValue(checks, `${key}.storyActive`, [200, 201].includes(storiesRes.status) && byId.get(ids.storyId)?.status === 'active' && byId.get(ids.storyId)?.type === 'story', {
      status: storiesRes.status,
      story: byId.get(ids.storyId) ? { id: ids.storyId, status: byId.get(ids.storyId).status, type: byId.get(ids.storyId).type } : null,
    });
    checkValue(checks, `${key}.storyUnlinked`, byId.get(ids.unlinkedStoryId)?.status === 'active' && byId.get(ids.unlinkedStoryId)?.type === 'story', {
      story: byId.get(ids.unlinkedStoryId) ? { id: ids.unlinkedStoryId, status: byId.get(ids.unlinkedStoryId).status, type: byId.get(ids.unlinkedStoryId).type } : null,
    });
    checkValue(checks, `${key}.storyClosed`, byId.get(ids.closedStoryId)?.status === 'closed' && byId.get(ids.closedStoryId)?.type === 'story', {
      story: byId.get(ids.closedStoryId) ? { id: ids.closedStoryId, status: byId.get(ids.closedStoryId).status, type: byId.get(ids.closedStoryId).type } : null,
    });

    const reqRes = await getPersonal(token, `/api.php/v1/products/${ids.productId}/stories?type=requirement&status=all`);
    const reqList = Array.isArray(reqRes.json?.stories) ? reqRes.json.stories : (Array.isArray(reqRes.json?.requirements) ? reqRes.json.requirements : []);
    const reqItem = reqList.find((s) => Number(s.id) === ids.requirementId);
    checkValue(checks, `${key}.requirementType`, reqItem?.type === 'requirement' && reqItem?.status === 'active', {
      status: reqRes.status,
      requirement: reqItem ? { id: ids.requirementId, status: reqItem.status, type: reqItem.type } : null,
    });

    if (key === 'alice') {
      const openedBy = (item) => (typeof item?.openedBy === 'string' ? item.openedBy : item?.openedBy?.account);
      const aliceUnclosedStories = storyList.filter((s) => s.status !== 'closed' && openedBy(s) === 'alice');
      checkValue(checks, 'alice.storyOpenedByAlice', openedBy(byId.get(ids.storyId)) === 'alice', {
        storyId: ids.storyId,
        openedBy: openedBy(byId.get(ids.storyId)),
      });
      checkValue(checks, 'alice.unlinkedStoryOpenedByAlice', openedBy(byId.get(ids.unlinkedStoryId)) === 'alice', {
        storyId: ids.unlinkedStoryId,
        openedBy: openedBy(byId.get(ids.unlinkedStoryId)),
      });
      checkValue(checks, 'alice.requirementOpenedByAlice', openedBy(reqItem) === 'alice', {
        requirementId: ids.requirementId,
        openedBy: openedBy(reqItem),
      });
      checkValue(checks, 'alice.atLeastTwoUnclosedStories', aliceUnclosedStories.length >= 2, {
        count: aliceUnclosedStories.length,
        storyIds: aliceUnclosedStories.map((s) => Number(s.id)),
      });
    }

    // Task, bug, plan, build, release visibility.
    const tasksRes = await getPersonal(token, `/api.php/v1/executions/${ids.executionId}/tasks?order=id_asc&limit=100`);
    const tasks = Array.isArray(tasksRes.json?.tasks) ? tasksRes.json.tasks : [];
    const taskItem = tasks.find((t) => Number(t.id) === ids.taskId);
    checkValue(checks, `${key}.taskLinked`, tasksRes.status === 200 && Number(taskItem?.story) === ids.storyId, {
      status: tasksRes.status,
      task: taskItem ? { id: ids.taskId, story: taskItem.story } : null,
    });

    const bugRes = await getPersonal(token, `/api.php/v1/products/${ids.productId}/bugs?limit=50`);
    const bugs = Array.isArray(bugRes.json?.bugs) ? bugRes.json.bugs : [];
    checkValue(checks, `${key}.bugVisible`, bugRes.status === 200 && bugs.some((b) => Number(b.id) === ids.bugId), {
      status: bugRes.status,
      bugIds: bugs.map((b) => Number(b.id)),
    });

    const planRes = await getPersonal(token, `/api.php/v1/products/${ids.productId}/plans`);
    const plans = Array.isArray(planRes.json?.plans) ? planRes.json.plans : [];
    checkValue(checks, `${key}.planVisible`, planRes.status === 200 && plans.some((p) => Number(p.id) === ids.planId), {
      status: planRes.status,
      planIds: plans.map((p) => Number(p.id)),
    });

    const buildRes = await getPersonal(token, `/api.php/v1/projects/${ids.projectId}/builds`);
    const builds = Array.isArray(buildRes.json?.builds) ? buildRes.json.builds : [];
    checkValue(checks, `${key}.buildVisible`, buildRes.status === 200 && builds.some((b) => Number(b.id) === ids.buildId), {
      status: buildRes.status,
      buildIds: builds.map((b) => Number(b.id)),
    });

    const releaseRes = await getPersonal(token, `/api.php/v1/products/${ids.productId}/releases`);
    const releases = Array.isArray(releaseRes.json?.releases) ? releaseRes.json.releases : [];
    checkValue(checks, `${key}.releaseVisible`, releaseRes.status === 200 && releases.some((r) => Number(r.id) === ids.releaseId), {
      status: releaseRes.status,
      releaseIds: releases.map((r) => Number(r.id)),
    });
  }

  // Detailed native reads (alice token).
  const aliceToken = runtime.accounts.alice.token;
  const alice = (path) => getPersonal(aliceToken, path);
  for (const [label, path, expected] of [
    ['storyDetail', `/api.php/v1/stories/${ids.storyId}`, { status: 'active', type: 'story' }],
    ['unlinkedStoryDetail', `/api.php/v1/stories/${ids.unlinkedStoryId}`, { status: 'active', type: 'story' }],
    ['closedStoryDetail', `/api.php/v1/stories/${ids.closedStoryId}`, { status: 'closed', type: 'story' }],
    ['requirementDetail', `/api.php/v1/stories/${ids.requirementId}?type=requirement`, { status: 'active', type: 'requirement' }],
    ['taskDetail', `/api.php/v1/tasks/${ids.taskId}`, { story: ids.storyId }],
    ['bugDetail', `/api.php/v1/bugs/${ids.bugId}`, { id: ids.bugId }],
    ['planDetail', `/api.php/v1/productplans/${ids.planId}`, { id: ids.planId }],
    ['buildDetail', `/api.php/v1/builds/${ids.buildId}`, { id: ids.buildId }],
    ['releaseDetail', `/api.php/v1/releases/${ids.releaseId}`, { id: ids.releaseId }],
    ...(ids.reviewStoryId ? [['reviewStoryDetail', `/api.php/v1/stories/${ids.reviewStoryId}`, { status: 'active', type: 'story' }]] : []),
  ]) {
    const res = await alice(path);
    const json = res.json ?? {};
    const matches = Object.entries(expected).every(([k, v]) => (k === 'story' ? Number(json[k]) === Number(v) : json[k] === v));
    checkValue(checks, `alice.${label}`, res.status === 200 && matches, {
      status: res.status,
      observed: Object.fromEntries(Object.keys(expected).map((k) => [k, json[k]])),
    });
  }

  // Read-only storage evidence for execution product/branch association.
  try {
    const linkRows = await readExecutionProductLinks(ids.executionId, ids.productId);
    checkValue(checks, 'executionProductBranchLink', linkRows.some((r) => Number(r.project) === ids.executionId && Number(r.product) === ids.productId && Number(r.branch) === 0), {
      rows: linkRows.map((r) => ({ project: Number(r.project), product: Number(r.product), branch: Number(r.branch) })),
      evidence: 'read-only zt_projectproduct query inside oztcorelab-zentao',
    });
  } catch (error) {
    checkValue(checks, 'executionProductBranchLink', false, redact(error.message));
  }

  // Optional handover fixtures: design, bidirectional linkedto, completed review record.
  try {
    const designRows = queryLabDb(`SELECT id, project, product, story, name, type FROM zt_design WHERE id=${Number(ids.designId || 0)}`);
    const designRow = designRows[0];
    checkValue(checks, 'handover.designLinkedToStory', Boolean(designRow) && Number(designRow.project) === ids.projectId && Number(designRow.product) === ids.productId && Number(designRow.story) === ids.storyId, {
      design: designRow ? { id: Number(designRow.id), project: Number(designRow.project), product: Number(designRow.product), story: Number(designRow.story), type: designRow.type } : null,
    });
  } catch (error) {
    checkValue(checks, 'handover.designLinkedToStory', false, redact(error.message));
  }
  try {
    const relationRows = queryLabDb(`SELECT AType, AID, BType, BID, relation FROM zt_relation WHERE (AID=${Number(ids.storyId)} AND BID=${Number(ids.unlinkedStoryId)}) OR (AID=${Number(ids.unlinkedStoryId)} AND BID=${Number(ids.storyId)})`);
    const hasTo = relationRows.some((r) => Number(r.AID) === ids.storyId && Number(r.BID) === ids.unlinkedStoryId && r.relation === 'linkedto');
    const hasFrom = relationRows.some((r) => Number(r.AID) === ids.unlinkedStoryId && Number(r.BID) === ids.storyId && r.relation === 'linkedfrom');
    checkValue(checks, 'handover.bidirectionalLinkedTo', hasTo && hasFrom, {
      storyA: ids.storyId,
      storyB: ids.unlinkedStoryId,
      relations: relationRows.map((r) => ({ AID: Number(r.AID), BID: Number(r.BID), relation: r.relation })),
    });
  } catch (error) {
    checkValue(checks, 'handover.bidirectionalLinkedTo', false, redact(error.message));
  }
  try {
    const reviewRows = queryLabDb(`SELECT story, version, reviewer, result, reviewDate FROM zt_storyreview WHERE story=${Number(ids.reviewStoryId || 0)} AND reviewer='alice'`);
    const completed = reviewRows.some((r) => r.result === 'pass' && r.reviewDate && String(r.reviewDate).length > 0);
    checkValue(checks, 'handover.completedReviewRecord', completed, {
      reviewStoryId: ids.reviewStoryId ?? null,
      reviews: reviewRows.map((r) => ({ story: Number(r.story), reviewer: r.reviewer, result: r.result, reviewDate: r.reviewDate })),
    });
  } catch (error) {
    checkValue(checks, 'handover.completedReviewRecord', false, redact(error.message));
  }

  // Isolation evidence: no default route in either lab container; port bound to 127.0.0.1.
  for (const [role, name] of Object.entries(CONTAINERS)) {
    const route = readDefaultRoutePresence(name);
    checkValue(checks, `isolation.${role}.noDefaultRoute`, route.ok && route.hasDefault === false, route);
  }
  checkValue(checks, 'isolation.localhostBaseUrl', /^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl), { baseUrl });

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  const result = {
    ok: failed === 0,
    verifiedAt: new Date().toISOString(),
    baseUrl,
    ids,
    images: state.images ?? null,
    summary: { total: checks.length, passed, failed },
    checks,
  };
  writePrivate(VERIFY_FILE, `${JSON.stringify(result, null, 2)}\n`);
  log(`Verification ${result.ok ? 'PASSED' : 'FAILED'}: ${passed}/${checks.length} checks passed. Wrote .local/lab/verify-result.json.`);
  if (failed) {
    for (const c of checks.filter((x) => !x.ok)) log(`  FAIL ${c.name}: ${redact(JSON.stringify(c.detail))}`);
    fail(`${failed} verification check(s) failed`);
  }
}

// ---------- entrypoint ----------

async function main() {
  if (!command || command === '--help' || command === '-h') {
    log('Usage: node ops/lab/lab.mjs <up|seed|verify|status|destroy [--yes]>');
    log('  up        Create fresh isolated oztcorelab stack and run native ZenTao install');
    log('  seed      Create synthetic accounts/data through native APIs and .local/lab/runtime.json');
    log('  verify    Verify native logins, visibility and synthetic data coverage');
    log('  status    Show non-secret status and resources');
    log('  destroy   Remove only the oztcorelab containers/volumes/network (requires --yes)');
    return;
  }
  if (!OPS.includes(command)) fail(`Unknown command: ${command}`);
  if (process.argv.length !== (command === 'destroy' ? 4 : 3)) fail('Unexpected command arguments.');
  if (command === 'up') {
    const state = await ensureUp();
    log(`Ready at ${state.baseUrl}`);
  } else if (command === 'seed') {
    await seed();
  } else if (command === 'verify') {
    await verify();
  } else if (command === 'status') {
    status();
  } else if (command === 'destroy') {
    destroy();
  }
}

main().catch((error) => {
  const message = error instanceof LabError ? error.message : (error?.stack ?? String(error));
  process.stderr.write(`ERROR: ${redact(message)}\n`);
  process.exitCode = 1;
});
