// 仅启动本进程独占的回环演示端口。验证过程中不使用真实账号、个人目录或企微。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { origin, ports, kitPorts } from "./isolate.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { dataset, designAgentTeam } from "./data.mjs";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const samples = dataset().stories;
assert.equal(
  new Set(samples.map((row) => row.verify)).size,
  samples.length,
  "演示验收条件须逐条对应需求",
);
for (const [id, topic] of [
  [103, "搜索历史"],
  [108, "重复"],
  [109, "协作记录"],
  [110, "未读"],
  [111, "预览"],
  [118, "键盘"],
  [119, "申请"],
]) {
  const story = samples.find((row) => row.id === id);
  assert.ok(
    story.spec.includes(topic) && story.verify.includes(topic),
    "核验演示范围与验收条件 #" + id,
  );
}
const kit = process.argv[2] === "--kit" ? resolve(process.argv[3]) : undefined;
assert.deepEqual(kitPorts(), ["18481", "18482"]);
assert.deepEqual(kitPorts(true), ["18483", "18484"]);
assert.throws(() => kitPorts("18485"));
assert.deepEqual(kitPorts(false, true), ["18485", "18486"]);
assert.throws(() => kitPorts(true, true));
assert.throws(() => kitPorts(false, "18485"));
const manifest =
  kit && JSON.parse(await readFile(join(kit, "integrity.json"), "utf8"));
const [web = "18591", up = "18592"] = kit
  ? kitPorts(manifest.sideBySide, manifest.neon)
  : process.argv.slice(2);
ports(web, up);
const directory = fileURLToPath(new URL(".", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "bzt-verify-"));
const base = origin(web);
const node = kit ? join(kit, "node", "node.exe") : process.execPath;
const starter = kit && join(kit, "experience", "start.mjs");
const app = spawn(
  node,
  kit
    ? [starter, "--serve"]
    : [
        join(directory, "demo.mjs"),
        resolve(directory, "../.."),
        web,
        up,
        "1",
        join(root, "server"),
      ],
  {
    env: {
      SystemRoot: process.env.SystemRoot,
      NODE_USE_ENV_PROXY: "0",
      TEMP: root,
      TMP: root,
    },
    stdio: ["pipe", "pipe", "inherit"],
  },
);
const agent = new Client({ name: "bzt-design-experience", version: "1" });
const secret = "demo123";
const stop = setTimeout(() => app.kill(), 60000);
async function post(path, body, headers) {
  const response = await fetch(base + "/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, ...headers },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  return { response, result: await response.json() };
}
async function user(account) {
  const { response, result } = await post("login", {
    instanceId: "demo",
    account,
    password: secret,
  });
  assert.ok(response.ok);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie && result.csrfToken);
  assert.ok(!("intakeCatalog" in result));
  const call = async (tool, input = {}) =>
    (
      await post(
        "call",
        { role: account.toUpperCase(), tool, input },
        { cookie, "X-Bzt-Csrf": result.csrfToken },
      )
    ).result;
  call.activity = async () =>
    (
      await post(
        "updates",
        { role: account.toUpperCase(), section: "home" },
        { cookie, "X-Bzt-Csrf": result.csrfToken },
      )
    ).result;
  call.adjust = (body) =>
    post("tasks/deadline-adjust", body, {
      cookie,
      "X-Bzt-Csrf": result.csrfToken,
    });
  call.policyPreview = (policy) =>
    post(
      "admin/notifications/policy/preview",
      { policy },
      {
        cookie,
        "X-Bzt-Csrf": result.csrfToken,
      },
    );
  call.simulate = () =>
    post(
      "admin/notifications/simulate",
      {},
      {
        cookie,
        "X-Bzt-Csrf": result.csrfToken,
      },
    );
  call.read = async (path) => {
    const response = await fetch(base + "/api/" + path, {
      headers: {
        origin: base,
        "Content-Type": "application/json",
        cookie,
        "X-Bzt-Csrf": result.csrfToken,
      },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  call.notifications = async () => {
    const response = await fetch(base + "/api/notifications/preview", {
      headers: { cookie },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  return call;
}
try {
  const ready = await Promise.race([
    once(app.stdout, "data").then(([b]) => JSON.parse(b)),
    once(app, "exit").then(() => {
      throw Error("隔离服务启动失败");
    }),
  ]);
  assert.equal(ready.ready, base);
  assert.equal(ready.notify, "dry-run");
  assert.equal(ready.readOnly, false);
  if (kit) {
    const loginPage = await fetch(base + "/");
    assert.match(await loginPage.text(), /隔离体验/u);
    const loginScript = await fetch(base + "/app.js");
    assert.match(await loginScript.text(), /请勿输入真实账号/u);
    const shell = await fetch(base + "/meridian-shell.js");
    assert.match(await shell.text(), /隔离体验 · 合成数据/u);
    // 同一标签页重启体验包时，上一轮的回执不能锁住这次的表单。
    const { run } = await (await fetch(origin(up) + "/stats")).json();
    assert.match(run, /^bzt-tg-[a-zA-Z0-9]{6}$/u);
    const writes = await (await fetch(base + "/write-views.js")).text();
    assert.ok(writes.includes(`bzt.demo.${run}.operation.`));
    assert.ok(!writes.includes("bzt.portal.operation."));
  }
  const wrong = await post("login", {
    instanceId: "demo",
    account: "ds",
    password: "ds",
  });
  assert.equal(wrong.response.ok, false);
  const ds = await user("ds"),
    rm = await user("rm"),
    qa = await user("qa");
  const initialActivity = await ds.activity();
  assert.equal(
    initialActivity.available,
    true,
    "本人增量同步必须有完整的变化摘要",
  );
  assert.equal(initialActivity.changed, false);
  assert.deepEqual(await ds.activity(), initialActivity);
  const home = await ds("get_my_work", { markSeen: false, homeView: "full" });
  assert.equal(home.completeness, "complete");
  const intakeCatalog = await ds.read("intake/catalog");
  assert.deepEqual(
    intakeCatalog.products.map((p) => p.id),
    [29],
  );
  const pj = await user("pj");
  const groups = (await pj.read("session")).developmentTeams;
  assert.equal(groups?.[0]?.id, "dev", "项目管理应能选择演示研发组");
  const schedule = await pj("get_member_schedule", {
    members: groups[0].members,
    bucket: "week",
    newTask: { estimateHours: 4 },
  });
  assert.ok(schedule.data?.members?.length === 3, "验证指定团队排期与人选试算");
  const globalRisks = await pj("scan_workflow_risks", {
    scope: {},
    rules: ["R01", "R02"],
  });
  const orphan = globalRisks.data.hits.find((hit) => hit.object.id === 1051);
  assert.ok(
    orphan && !orphan.owner && orphan.receiver?.realname === "周林",
    "#1051 不能把协调人当成实际指派人",
  );
  const missingTest = (
    await qa("scan_workflow_risks", { scope: { mine: true }, rules: ["R02"] })
  ).data.hits.find((hit) => hit.object.id === 108);
  assert.equal(missingTest?.receiver?.realname, "周林");
  assert.equal(missingTest?.owner?.realname, "唐可");
  const lead = await user("lead");
  assert.equal((await lead.read("session")).notificationAdmin, true);
  assert.notEqual((await ds.read("session")).notificationAdmin, true);
  assert.equal((await ds.simulate()).response.status, 403);
  const { response: simulation, result: trial } = await lead.simulate();
  assert.equal(simulation.status, 200);
  assert.equal(trial.mode, "dry-run");
  assert.ok(trial.recipients > 0 && trial.recipients <= 5);
  assert.equal(trial.outbox.accepted, 0);
  const leadPreview = await lead.read("notifications/preview?view=personal");
  assert.equal(leadPreview.taskDeadline.items.length, 0);
  assert.ok(!("collector" in leadPreview));
  const leadRoles = (await lead.read("session")).roles.map((r) => r.id).sort();
  assert.deepEqual(leadRoles, ["DM", "PM"]);
  assert.deepEqual(
    (await lead.read("intake/catalog")).products.map((p) => p.id),
    [29, 30],
  );
  const { story } = await ds.read("tasks/deadline-context?role=DS&taskId=1182");
  assert.equal(story.id, 118);
  assert.ok(story.spec && story.verify && story.untrusted);
  const calendar = (await ds.read("session")).releaseCalendar;
  assert.equal(calendar[0]?.version, "V1.0.0");
  const release = await ds("get_plan_progress", {
    product: "29",
    view: "release",
    version: calendar[0].version,
  });
  assert.equal(release.data?.gate, "blocked", release.code);
  assert.deepEqual(
    release.data.openSeriousBugs.map(({ id }) => id),
    [81],
  );
  assert.ok(release.data.testIncompleteStoryIds.includes(110));
  assert.equal(
    release.data.openSeriousBugs[0].assignedTo.realname,
    "程明",
    "缺陷处理人应取可见目录中的姓名",
  );
  const dm = await user("dm");
  const myRisks = await dm("scan_workflow_risks", { scope: { mine: true } });
  assert.ok(
    myRisks.data.hits.some(
      (hit) => hit.rule === "R05" && hit.object.id === 103,
    ),
    "已入月计划未排迭代的评审也要核对需求缺口",
  );
  assert.ok(myRisks.data.hits.every((hit) => hit.owner?.account === "dm"));
  const notices = await ds.notifications();
  const upcoming = notices.taskDeadline;
  assert.equal(upcoming.mode, "dry-run");
  assert.equal(upcoming.completeness, "complete");
  assert.equal(notices.effectivePolicy.grantStatus, "approved");
  assert.equal(notices.effectivePolicy.enabled, true);
  assert.equal(
    upcoming.digest.previewMessage.url,
    base + "/?view=notifications-preview",
  );
  const { policy } = await lead.read("admin/notifications/state");
  const { result: adminView } = await lead.policyPreview(policy);
  const mine = adminView.digest.find(({ account }) => account === "ds");
  assert.deepEqual(mine.segments, upcoming.digest.segments);
  assert.deepEqual(mine.previewMessage, upcoming.digest.previewMessage);
  const overdue = upcoming.items.find(({ id }) => id === 1182);
  assert.equal(overdue.timeState, "overdue");
  assert.equal(overdue.managerAccount, "dm");
  assert.equal(
    overdue.previewMessage.url,
    base + "/?view=task-deadline&taskId=1182",
  );
  assert.ok(
    !(await qa.notifications()).taskDeadline.items.some(
      ({ id }) => id === 1182,
    ),
  );
  assert.equal(notices.bugLifecycle.mode, "off");
  assert.ok(
    home.data.action.dueToday.length && home.data.action.overdue.length,
  );
  const adjustment = {
    taskId: overdue.id,
    expectedOldDeadline: overdue.deadline,
    newDeadline: home.data.action.dueToday[0].deadline,
    reason: "演示中已重新核对设计交接时间",
    requestId: "demo-ds-deadline-1182",
  };
  const refused = await qa.adjust({
    ...adjustment,
    requestId: "demo-qa-deadline-1182",
  });
  assert.equal(refused.response.ok, false);
  const adjusted = await ds.adjust(adjustment);
  assert.equal(adjusted.result.writeState, "confirmed", adjusted.result.code);
  const changed = (await ds.notifications()).taskDeadline.items.find(
    ({ id }) => id === 1182,
  );
  assert.equal(changed.deadline, adjustment.newDeadline);
  assert.equal(changed.timeState, "due_today");
  const refreshed = await ds("get_my_work", {
    homeView: "tasks",
    markSeen: false,
  });
  assert.ok(refreshed.data.action.dueToday.some(({ id }) => id === 1182));
  assert.ok(!refreshed.data.action.overdue.some(({ id }) => id === 1182));
  const source = async () =>
    (await ds("get_story_progress", { storyId: 116 })).data;
  const beforeHandoff = await source();
  assert.equal(beforeHandoff.progress.value, "待移交");
  assert.equal(
    beforeHandoff.lifecycle.find((row) => row.step === "handoff").state,
    "pending",
  );
  const request = { storyId: 116, mode: "from_design", notify: false };
  assert.equal((await qa("handoff_story", request)).ok, false);
  const preview = await ds("handoff_story", request);
  assert.equal(preview.level, "W2", preview.code);
  assert.equal(
    (await ds("confirm_operation", { opId: preview.opId })).code,
    "PREVIEW_REQUIRED",
  );
  assert.deepEqual((await source()).related.features, []);
  await delay(3100);
  const receipt = await ds("confirm_operation", {
    opId: preview.opId,
    previewAck: true,
  });
  assert.equal(receipt.status, "confirmed", receipt.code);
  const id = receipt.created[0].id;
  const op = { opId: preview.opId };
  assert.equal(
    (await ds("confirm_operation", { ...op, previewAck: true })).code,
    "PERMISSION_DENIED",
  );
  assert.equal((await qa("get_operation", op)).code, "PERMISSION_DENIED");
  assert.deepEqual(
    (await ds("get_operation", op)).data.created,
    receipt.created,
  );
  assert.deepEqual((await source()).related.features, [id]);
  const afterHandoff = await source();
  assert.equal(afterHandoff.progress.value, "已移交");
  assert.equal(
    afterHandoff.lifecycle.find((row) => row.step === "handoff").state,
    "done",
  );
  const target = await rm("get_story_progress", { storyId: id });
  assert.equal(target.data.people.currentOwner, "rm");
  const tasks = await rm("decompose_stories", {
    storyIds: [id],
    template: "feature",
    assignees: { dev: "程明" },
    notify: false,
  });
  assert.equal(tasks.level, "W2", tasks.code);
  const planned = tasks.preview.steps
    .filter((step) => step.action === "task.create")
    .map((step) => [step.fields.execution.value, step.fields.assignedTo.value]);
  assert.deepEqual(
    planned,
    [
      [7, "rd"],
      [7, "qa"],
      [7, "ds"],
    ],
    "只填研发姓名后核对执行、测试与验收人",
  );
  await delay(3100);
  const created = await rm("confirm_operation", {
    opId: tasks.opId,
    previewAck: true,
  });
  assert.equal(created.status, "confirmed", created.code);
  const follow = await ds("get_story_progress", { storyId: id });
  assert.equal(follow.completeness, "complete");
  const phases = Object.fromEntries(
    follow.data.lifecycle.map((row) => [row.step, row.state]),
  );
  assert.equal(phases.decompose, "done");
  assert.equal(phases.finish, "pending");
  assert.equal(phases.acceptance, "pending");
  assert.equal(phases.close, "pending");
  assert.deepEqual(
    follow.data.stages.filter((row) => row.required).map((row) => row.state),
    ["not_started", "not_started", "not_started"],
  );
  const queue = await ds("get_monthly_dev_queue", {});
  assert.equal(queue.completeness, "complete", queue.code);
  assert.ok(queue.data.mainPoolIds.includes(id));
  assert.ok(!queue.data.mainPoolIds.includes(201));
  assert.equal((await ds("get_story_progress", { storyId: 201 })).ok, false);
  const drafts = [];
  for (const account of ["rd", "fb"]) {
    const actor = await user(account);
    const title = account === "rd" ? "补录收藏排序" : "反馈收藏排序";
    const input = {
      product: "29",
      module: "4",
      title,
      feedbackBy: account,
      intake: { channel: "meeting", rawText: title },
      spec: { background: "", scope: "个人收藏顺序" },
      verify: "刷新后顺序不变",
      ...(account === "rd" && {
        backfilled: { actualStartedAt: adjustment.newDeadline },
      }),
    };
    const plan = await actor("create_story", input);
    assert.ok(plan.opId, plan.code);
    if (account === "fb") assert.ok(plan.preview.affects.includes("dm 叶青"));
    assert.equal((await actor("handoff_story", request)).ok, false);
    drafts.push({ actor, plan, title });
  }
  await delay(3100);
  for (const { actor, plan, title } of drafts) {
    const written = await actor("confirm_operation", {
      opId: plan.opId,
      previewAck: true,
    });
    assert.equal(written.status, "confirmed", title);
    assert.equal(written.created.length, 1);
    const detail = await actor("get_story_progress", {
      storyId: written.created[0].id,
    });
    assert.ok(detail.ok, title);
    assert.ok(JSON.stringify(detail.data).includes(title));
  }
  const team = designAgentTeam(dataset());
  assert.deepEqual(Object.keys(team.products), ["29"]);
  assert.deepEqual(Object.keys(team.modules), ["29:4", "29:5"]);
  const teamFile = join(root, "design-team.json");
  await writeFile(teamFile, JSON.stringify(team), { flag: "wx", mode: 0o600 });
  const env = {
    BZT_HOME: join(root, "profile"),
    BZT_CONFIG: teamFile,
    HOME: root,
    USERPROFILE: root,
    APPDATA: root,
    LOCALAPPDATA: root,
    TMP: root,
    TEMP: root,
    ZENTAO_ACCOUNT: "ds",
    ZENTAO_PASSWORD: secret,
    ZENTAO_BASE_URL: origin(up) + "/",
    NODE_USE_ENV_PROXY: "0",
  };
  await agent.connect(
    new StdioClientTransport({
      command: node,
      args: kit
        ? ["--no-use-env-proxy", starter, "--mcp", "ds"]
        : [resolve(directory, "../../dist/adapters/cli/bzt.js"), "mcp"],
      cwd: root,
      env: kit
        ? {
            SystemRoot: process.env.SystemRoot,
            TEMP: root,
            TMP: root,
            // 企业宿主可能开启系统代理，隔离 MCP 必须始终直连本机。
            NODE_USE_ENV_PROXY: "1",
            HTTP_PROXY: "http://127.0.0.1:1/",
            HTTPS_PROXY: "http://127.0.0.1:1/",
            NO_PROXY: "",
            ZENTAO_ACCOUNT: "qa",
            ZENTAO_BASE_URL: "http://127.0.0.1:1/",
          }
        : env,
      stderr: "pipe",
    }),
  );
  if (kit) {
    const { version } = JSON.parse(
      await readFile(join(kit, "integrity.json"), "utf8"),
    );
    assert.equal(agent.getServerVersion()?.version, version);
  }
  const catalog = (await agent.listTools()).tools;
  assert.equal(catalog.length, 19);
  for (const name of [
    "handoff_story",
    "decompose_stories",
    "create_story",
    "confirm_operation",
    "get_operation",
  ])
    assert.ok(catalog.some((tool) => tool.name === name));
  const query = async (storyId) =>
    JSON.parse(
      (
        await agent.callTool({
          name: "get_story_progress",
          arguments: { storyId },
        })
      ).content[0].text,
    );
  assert.deepEqual((await query(116)).data.related.features, [id]);
  const fromAgent = await query(id);
  assert.deepEqual(fromAgent.data.stages, follow.data.stages);
  assert.deepEqual(fromAgent.data.lifecycle, follow.data.lifecycle);
  assert.equal((await query(201)).ok, false);
  console.log(
    JSON.stringify({
      verified: true,
      design: 116,
      feature: id,
      tasks: created.created.length,
      notifyMode: upcoming.mode,
      messagesSent: 0,
      tools: catalog.length,
    }),
  );
} finally {
  await agent.close();
  clearTimeout(stop);
  if (app.exitCode === null && app.signalCode === null) {
    const ended = once(app, "exit");
    app.kill();
    await ended;
  }
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
}
