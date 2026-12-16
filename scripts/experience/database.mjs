// 合成实例的数据库查询响应。按 mock.mjs 中的同一份内存数据投影，写入后立即反映。
import { createHash } from "node:crypto";

const QUERY_PARTS = new Set([
  "overview",
  "progress",
  "activity",
  "check",
  "catalog",
  "directory",
  "plans",
  "stories",
  "details",
  "tasks",
  "taskDetails",
  "bugs",
  "releases",
  "mine",
]);
const STORY_FIELDS = [
  "id",
  "type",
  "version",
  "product",
  "branch",
  "title",
  "status",
  "module",
  "parent",
  "isParent",
  "plan",
  "category",
  "source",
  "feedbackBy",
  "pri",
  "stage",
  "assignedTo",
  "openedBy",
  "closedBy",
  "lastEditedBy",
  "reviewedBy",
  "changedBy",
  "openedDate",
  "assignedDate",
  "closedDate",
  "lastEditedDate",
  "reviewedDate",
  "closedReason",
  "keywords",
  "deleted",
  "fromStory",
  "linkStories",
  "linkRequirements",
  "estimate",
  "unverifiedRelations",
];
const TASK_FIELDS = [
  "id",
  "project",
  "execution",
  "module",
  "story",
  "parent",
  "isParent",
  "name",
  "type",
  "mode",
  "status",
  "pri",
  "assignedTo",
  "openedBy",
  "finishedBy",
  "closedReason",
  "estStarted",
  "deadline",
  "estimate",
  "consumed",
  "left",
  "openedDate",
  "assignedDate",
  "realStarted",
  "finishedDate",
  "closedDate",
  "lastEditedDate",
  "deleted",
  "product",
  "storyTitle",
  "unverifiedParent",
];
const BUG_FIELDS = [
  "id",
  "product",
  "project",
  "module",
  "execution",
  "story",
  "task",
  "title",
  "status",
  "severity",
  "pri",
  "feedbackBy",
  "openedBy",
  "assignedTo",
  "openedDate",
  "assignedDate",
  "deadline",
  "resolvedDate",
  "closedDate",
  "lastEditedDate",
  "deleted",
  "resolvedBuild",
];

function scalar(value) {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function pick(row, fields) {
  const out = {};
  for (const field of fields) {
    const value = row?.[field];
    if (value !== undefined && scalar(value)) out[field] = value;
  }
  return out;
}

function todayShanghai() {
  return new Date(Date.now() + 28800000).toISOString().slice(0, 10);
}

function storyRow(story) {
  const out = pick(story, STORY_FIELDS);
  if (out.version === undefined) out.version = 1;
  if (out.branch === undefined) out.branch = 0;
  if (out.parent === undefined) out.parent = 0;
  if (out.isParent === undefined) out.isParent = false;
  if (out.plan === undefined) out.plan = "";
  if (out.deleted === undefined) out.deleted = false;
  return out;
}

function taskRow(task, today) {
  const out = pick(task, TASK_FIELDS);
  if (out.parent === undefined) out.parent = 0;
  if (out.isParent === undefined) out.isParent = false;
  if (out.mode === undefined) out.mode = "";
  if (out.deleted === undefined) out.deleted = false;
  out.delayed =
    ["wait", "doing"].includes(out.status) &&
    typeof out.deadline === "string" &&
    out.deadline > "1970-01-01" &&
    out.deadline < today;
  return out;
}

function bugRow(bug) {
  const out = pick(bug, BUG_FIELDS);
  if (out.deleted === undefined) out.deleted = false;
  return out;
}

function bugDetailRow(bug) {
  const out = pick(bug, [
    "id",
    "product",
    "project",
    "title",
    "module",
    "status",
    "feedbackBy",
    "resolvedBy",
    "closedBy",
    "openedDate",
    "lastEditedDate",
    "deleted",
  ]);
  out.resolution = typeof bug.resolution === "string" ? bug.resolution : "";
  out.resolvedBuild =
    typeof bug.resolvedBuild === "string" ? bug.resolvedBuild : "";
  if (out.deleted === undefined) out.deleted = false;
  return out;
}

function actionRow(action) {
  const out = pick(action, ["id", "actor", "action", "date", "comment"]);
  if (Array.isArray(action.history) && action.history.length) {
    out.history = action.history
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => pick(entry, ["field", "old", "new"]))
      .filter((entry) => entry.field !== undefined);
  }
  return out;
}

function teamMemberRow(member) {
  return pick(member, [
    "account",
    "estimate",
    "consumed",
    "left",
    "status",
    "order",
  ]);
}

function parseCollectionIds(raw) {
  if (raw === "0") return [];
  const ids = [];
  const seen = new Set();
  for (const token of raw.split(".")) {
    if (!/^[1-9][0-9]{0,9}$/u.test(token)) return undefined;
    const id = Number(token);
    if (id > 4294967295 || seen.has(id)) return undefined;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function modulesOf(data) {
  return Object.entries(data.team?.modules ?? {}).flatMap(([key, value]) => {
    const [product, id] = key.split(":");
    if (!/^[1-9]\d*$/u.test(product ?? "") || !/^\d+$/u.test(id ?? "")) {
      return [];
    }
    return [
      {
        product: Number(product),
        id: Number(id),
        name: typeof value?.name === "string" ? value.name : "",
      },
    ];
  });
}

export function respondDatabase({
  data,
  account,
  method,
  path,
  rawQuery,
  send,
  reject,
}) {
  const collect = path === "/api.php/v2/my/bztcollect";
  if (path !== "/api.php/v2/my/bztquery" && !collect) return false;
  const fail = (status, reason, fallback = false) => {
    if (fallback) reject(status);
    else send({ version: 1, complete: false, gaps: [reason] }, status);
  };
  if (method !== "GET") return fail(405, "method_not_allowed");

  const user = data.users.find((row) => row.account === account);
  if (!user) return fail(401, "native_token_required", true);

  let part;
  let product;
  let blocks;
  let collectionProducts;
  let collectionProjects;
  if (collect) {
    if (typeof rawQuery !== "string" || rawQuery.length > 4096)
      return fail(400, "invalid_request");
    const matched =
      /^part=(catalog|directory|tasks|taskDetails|bugs|check)&products=([0-9.]+)&projects=([0-9.]+)$/u.exec(
        rawQuery,
      );
    if (!matched) return fail(400, "invalid_request");
    part = matched[1];
    collectionProducts = parseCollectionIds(matched[2]);
    collectionProjects = parseCollectionIds(matched[3]);
    if (!collectionProducts || !collectionProjects)
      return fail(400, "invalid_scope");
  } else if (
    typeof rawQuery === "string" &&
    rawQuery.startsWith("part=hints&blocks=")
  ) {
    const matched =
      /^part=hints&blocks=([1-9][0-9]{0,6}(?:\.[1-9][0-9]{0,6}){0,127})$/u.exec(
        rawQuery,
      );
    if (!matched) return fail(400, "invalid_request");
    blocks = matched[1].split(".").map(Number);
    if (blocks.some((n, i) => n > 8388608 || (i > 0 && n <= blocks[i - 1])))
      return fail(400, "invalid_request");
    part = "hints";
  } else {
    if (typeof rawQuery !== "string" || rawQuery.length > 64)
      return fail(400, "invalid_request");
    const matched = /^part=([a-zA-Z]+)(?:&product=([1-9][0-9]{0,9}))?$/u.exec(
      rawQuery,
    );
    if (!matched) return fail(400, "invalid_request");
    part = matched[1];
    if (!QUERY_PARTS.has(part)) return fail(400, "invalid_request");
    if (matched[2] !== undefined) {
      if (part !== "details") return fail(400, "invalid_request");
      product = Number(matched[2]);
      if (!Number.isSafeInteger(product) || product > 4294967295)
        return fail(400, "invalid_request");
    }
  }

  const visibleIds = data.visibleProducts(account);
  const visibleProducts = data.products.filter((row) =>
    visibleIds.includes(row.id),
  );
  const visibleProjects = data.projects.filter((row) =>
    visibleIds.includes(row.id - 78),
  );
  const visibleExecutions = data.executions.filter((row) =>
    visibleProjects.some((project) => project.id === row.project),
  );
  const visibleProductIds = visibleProducts.map(({ id }) => id);
  const visibleProjectIds = visibleProjects.map(({ id }) => id);

  let productIds = visibleProductIds;
  let projectIds = visibleProjectIds;
  let sprintIds = visibleExecutions.map(({ id }) => id);
  if (collect) {
    const requestedProducts = new Set(collectionProducts);
    productIds = visibleProductIds.filter((id) => requestedProducts.has(id));
    if (part !== "bugs") {
      const requestedProjects = new Set(collectionProjects);
      projectIds = visibleProjectIds.filter((id) => requestedProjects.has(id));
      const projectSet = new Set(projectIds);
      sprintIds = visibleExecutions
        .filter((row) => projectSet.has(row.project))
        .map(({ id }) => id);
    }
  }
  const productSet = new Set(productIds);
  const projectSet = new Set(projectIds);
  const sprintSet = new Set(sprintIds);
  if (product !== undefined && !productSet.has(product))
    return fail(403, "native_product_denied");

  const revision = createHash("sha256")
    .update(
      JSON.stringify({
        account,
        collect,
        scope: {
          products: collect
            ? visibleProductIds.filter((id) => collectionProducts.includes(id))
            : visibleProductIds,
          projects: visibleProjectIds,
          sprints: visibleExecutions.map(({ id }) => id),
        },
        data,
      }),
    )
    .digest("hex");

  const projectById = new Map(data.projects.map((row) => [row.id, row]));
  const modules = modulesOf(data);
  const today = todayShanghai();

  const inScopeStories = () =>
    data.stories.filter(
      (story) => !story.deleted && productSet.has(story.product),
    );

  const scopedTasks = () => {
    const executions = new Map(
      visibleExecutions
        .filter((row) => projectSet.has(row.project))
        .map((row) => [row.id, row]),
    );
    return data.tasks.filter((task) => {
      if (task.deleted) return false;
      if (!productSet.has(task.product)) return false;
      const execution = executions.get(Number(task.execution));
      if (!execution || !sprintSet.has(execution.id)) return false;
      if (!projectSet.has(execution.project)) return false;
      if (
        task.project !== undefined &&
        Number(task.project) !== Number(execution.project)
      )
        return false;
      return true;
    });
  };

  const scopedBugs = () =>
    data.bugs.filter((bug) => {
      if (!productSet.has(bug.product)) return false;
      if (bug.project && !projectSet.has(bug.project)) return false;
      if (bug.execution && !sprintSet.has(bug.execution)) return false;
      return true;
    });

  const storyDetailRow = (story, storyMap) => {
    const tasks = data.tasks
      .filter((task) => !task.deleted && task.story === story.id)
      .map((task) => {
        const out = pick(task, [
          "id",
          "execution",
          "project",
          "name",
          "type",
          "status",
          "assignedTo",
        ]);
        if (out.assignedTo === undefined) out.assignedTo = "";
        return out;
      });
    const executions = [];
    const seenExecutions = new Set();
    for (const ref of Array.isArray(story.executions) ? story.executions : []) {
      if (!ref || typeof ref !== "object") continue;
      const id = Number(ref.id);
      if (!Number.isSafeInteger(id) || id <= 0 || seenExecutions.has(id))
        continue;
      seenExecutions.add(id);
      executions.push(pick(ref, ["id", "name", "type", "project", "status"]));
    }
    const bugs = data.bugs
      .filter((bug) => !bug.deleted && bug.story === story.id)
      .map((bug) => pick(bug, ["id", "title", "status", "severity"]));
    const actions = (Array.isArray(story.actions) ? story.actions : []).map(
      actionRow,
    );
    const children = data.stories
      .filter(
        (row) =>
          !row.deleted &&
          productSet.has(row.product) &&
          Number(row.parent) === story.id,
      )
      .map((row) => pick(row, ["id", "title", "type", "status"]));
    const relations = [];
    const requirements = [];
    for (const pair of data.links ?? []) {
      if (!Array.isArray(pair)) continue;
      if (pair[0] !== story.id && pair[1] !== story.id) continue;
      const otherId = pair[0] === story.id ? pair[1] : pair[0];
      if (otherId === story.id) continue;
      const target = storyMap.get(otherId);
      if (!target || target.deleted) continue;
      const ref = {
        id: target.id,
        title: target.title,
        type: target.type,
        status: target.status,
      };
      if (!relations.some((row) => row.id === target.id)) relations.push(ref);
      if (
        target.type === "requirement" &&
        !requirements.some((row) => row.id === target.id)
      )
        requirements.push({ ...ref });
    }
    const moduleTitle =
      modules.find(
        (row) =>
          row.product === story.product && row.id === Number(story.module),
      )?.name ?? "/";
    return {
      id: story.id,
      type: story.type,
      product: story.product,
      version: story.version ?? 1,
      parent: story.parent ?? 0,
      spec: typeof story.spec === "string" ? story.spec : null,
      verify: typeof story.verify === "string" ? story.verify : null,
      moduleTitle,
      tasks,
      executions,
      bugs,
      actions,
      children,
      requirements,
      relations,
      reviewer: Array.isArray(story.reviewer)
        ? story.reviewer.filter((value) => typeof value === "string")
        : [],
    };
  };

  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const hintRows = () =>
    inScopeStories()
      .filter((row) => row.type === "story")
      .map((row) => ({
        id: row.id,
        product: row.product,
        design: row.category === "design",
        stamp: digest(JSON.stringify(row)),
      }))
      .sort((a, b) => a.id - b.id);
  const payloads = {
    check: () => ({}),
    activity: () => {
      const manifest = new Map();
      for (const row of hintRows()) {
        const block = Math.ceil(row.id / 512);
        if (!manifest.has(block)) manifest.set(block, []);
        manifest
          .get(block)
          .push([row.id, row.product, Number(row.design), row.stamp].join(":"));
      }
      return {
        activity: [{ digest: revision }],
        blocks: [...manifest].map(([block, rows]) => ({
          block,
          digest: digest(rows.join("|")),
        })),
      };
    },
    hints: () => ({
      hints: hintRows().filter((row) =>
        blocks.includes(Math.ceil(row.id / 512)),
      ),
    }),
    catalog: () => {
      const scopedExecutions = visibleExecutions.filter((row) =>
        projectSet.has(row.project),
      );
      const accountUsersForProject = (projectId) => {
        const productId = projectId - 78;
        return data.users
          .filter((row) =>
            data.visibleProducts(row.account).includes(productId),
          )
          .map((row) => row.account);
      };
      const teamScopes = collect ? [] : scopedExecutions.map((row) => row.id);
      const teams = collect
        ? null
        : scopedExecutions.flatMap((row) =>
            accountUsersForProject(row.project).map((account) => ({
              execution: row.id,
              account,
            })),
          );
      const products = collect
        ? null
        : visibleProducts
            .filter((row) => productSet.has(row.id))
            .map((row) => pick(row, ["id", "name", "status", "deleted"]));
      const projects = collect
        ? null
        : visibleProjects
            .filter((row) => projectSet.has(row.id))
            .map((row) => ({
              id: row.id,
              parent: row.parent ?? 0,
              name: row.name,
              model: row.model,
              status: row.status,
              multiple: row.multiple ?? true,
              deleted: row.deleted ?? false,
              products: [row.id - 78],
            }));
      const projectBindings = visibleProjects
        .filter((row) => projectSet.has(row.id))
        .map((row) => ({
          id: row.id,
          status: row.status,
          multiple: true,
          deleted: false,
          products: [row.id - 78],
        }))
        .filter((row) => row.products.every((id) => productSet.has(id)));
      return {
        products,
        productScopes: productIds.map((id) => ({ id })),
        projectScopes: projectIds.map((id) => ({ id })),
        taskScopes: scopedExecutions.map((row) => ({ id: row.id })),
        teamScopes: teamScopes.map((id) => ({ id })),
        incomplete: [],
        projectBindings,
        projects,
        executions: scopedExecutions.map((row) => ({
          id: row.id,
          project: row.project,
          parent: row.parent ?? 0,
          name: row.name,
          projectName: projectById.get(row.project)?.name ?? "",
          type: row.type,
          status: row.status,
          begin: row.begin,
          end: row.end,
          progress: row.progress ?? 0,
          totalEstimate: row.totalEstimate ?? 0,
          totalConsumed: row.totalConsumed ?? 0,
          totalLeft: row.totalLeft ?? 0,
          deleted: row.deleted ?? false,
        })),
        teams,
        modules: collect
          ? null
          : modules.filter((row) => productSet.has(row.product)),
      };
    },
    directory: () => ({
      users: data.users.map((row) => ({
        id: row.id,
        account: row.account,
        realname: row.realname,
        role: row.role,
        dept: row.dept,
        pinyin: row.pinyin ?? null,
        deleted: row.deleted ?? false,
      })),
      departments: [{ id: 1, parent: 0, name: "演示团队" }],
    }),
    plans: () => {
      const plans = data.plans
        .filter((plan) => productSet.has(plan.product))
        .map((plan) =>
          pick(plan, [
            "id",
            "product",
            "parent",
            "title",
            "status",
            "begin",
            "end",
            "deleted",
          ]),
        );
      const planIds = new Set(plans.map((plan) => plan.id));
      const links = [];
      const seen = new Set();
      for (const story of inScopeStories()) {
        for (const token of String(story.plan ?? "").split(",")) {
          const id = Number(token.trim());
          if (!Number.isSafeInteger(id) || id <= 0 || !planIds.has(id))
            continue;
          const key = id + ":" + story.id;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push({ plan: id, story: story.id });
        }
      }
      return { plans, links };
    },
    stories: () => ({
      stories: inScopeStories().map(storyRow),
      types: [{ type: "story" }, { type: "requirement" }],
    }),
    details: () => {
      const stories = inScopeStories();
      const storyMap = new Map(stories.map((story) => [story.id, story]));
      const rows =
        product === undefined
          ? stories
          : stories.filter((story) => story.product === product);
      return {
        details: rows.map((story) => storyDetailRow(story, storyMap)),
      };
    },
    tasks: () => ({
      tasks: scopedTasks().map((task) => taskRow(task, today)),
      incomplete: [],
    }),
    taskDetails: () => ({
      details: scopedTasks().map((task) => ({
        id: task.id,
        story: task.story ?? 0,
        execution: task.execution,
        desc: typeof task.desc === "string" ? task.desc : null,
        team: (Array.isArray(task.team) ? task.team : []).map(teamMemberRow),
        actions: (Array.isArray(task.actions) ? task.actions : []).map(
          actionRow,
        ),
      })),
    }),
    bugs: () => {
      const scoped = scopedBugs();
      const list = scoped.filter((bug) => !bug.deleted).map(bugRow);
      return {
        bugs: list,
        projectBugs: list,
        details: scoped.map(bugDetailRow),
        incomplete: [],
        projectIncomplete: [],
      };
    },
    releases: () => ({
      releases: [],
      details: [],
      incomplete: [],
    }),
    mine: () => {
      const visibleStories = data.stories.filter(
        (story) => visibleIds.includes(story.product) && !story.deleted,
      );
      const visibleTasks = data.tasks.filter(
        (task) => visibleIds.includes(task.product) && !task.deleted,
      );
      const visibleBugs = data.bugs.filter(
        (bug) => visibleIds.includes(bug.product) && !bug.deleted,
      );
      const active = (row) =>
        !["closed", "done", "cancel"].includes(row.status);
      const assigned = (rows) =>
        rows.filter((row) => row.assignedTo === account && active(row));
      const opened = (rows) => rows.filter((row) => row.openedBy === account);
      const finished = (rows) =>
        rows.filter((row) => row.finishedBy === account);
      const reviewing = (rows) =>
        rows.filter(
          (row) =>
            Array.isArray(row.reviewer) && row.reviewer.includes(account),
        );
      const reviewed = (rows) =>
        rows.filter((row) => row.reviewedBy === account);
      const byType = (type) =>
        visibleStories.filter((story) => story.type === type);
      const storyRows = (rows) => rows.map(storyRow);
      const taskRows = (rows) => rows.map((task) => taskRow(task, today));
      const bugRows = (rows) => rows.map(bugRow);
      return {
        counts: [
          {
            task: assigned(visibleTasks).length,
            story: assigned(visibleStories).length,
            bug: assigned(visibleBugs).length,
            requirement: 0,
            epic: 0,
          },
        ],
        incomplete: [],
        unverifiedTasks: [],
        task_assignedTo: taskRows(assigned(visibleTasks)),
        task_openedBy: taskRows(opened(visibleTasks)),
        task_finishedBy: taskRows(finished(visibleTasks)),
        story_assignedTo: storyRows(assigned(byType("story"))),
        story_reviewBy: storyRows(reviewing(byType("story"))),
        story_openedBy: storyRows(opened(byType("story"))),
        story_reviewedBy: storyRows(reviewed(byType("story"))),
        requirement_assignedTo: storyRows(assigned(byType("requirement"))),
        requirement_reviewBy: storyRows(reviewing(byType("requirement"))),
        epic_assignedTo: storyRows(assigned(byType("epic"))),
        epic_reviewBy: storyRows(reviewing(byType("epic"))),
        bug_assignedTo: bugRows(assigned(visibleBugs)),
        bug_openedBy: bugRows(opened(visibleBugs)),
      };
    },
  };

  const group =
    part === "overview"
      ? ["catalog", "directory", "plans", "stories", "details"]
      : part === "progress"
        ? ["tasks", "bugs"]
        : undefined;
  const payload = group
    ? Object.fromEntries(group.map((key) => [key, payloads[key]()]))
    : payloads[part]?.();
  if (payload === undefined) return fail(400, "invalid_request");
  return send({
    version: 1,
    part,
    account,
    viewer: user.id,
    revision,
    complete: true,
    payload,
  });
}
