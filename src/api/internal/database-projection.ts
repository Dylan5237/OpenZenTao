import { BztError } from "../../core/errors.ts";
import type { ReadRequest } from "./http.ts";
import {
  mismatch,
  type Part,
  type Projection,
  type Row,
} from "./database-query.ts";

type Load = (name: Part, product?: number) => Promise<Projection>;
const deny = (): never => {
  throw new BztError("PERMISSION_DENIED", "禅道当前授权无法核实该范围。");
};
function positive(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new BztError("INVALID_INPUT", "禅道查询编号或页码不合法。");
  return value;
}
function nativeV1(row: Row) {
  // utc 经过数据库 DTO 的日期字段白名单，不能覆盖对象编号、权限或归属。
  const times = row.utc && typeof row.utc === "object" ? row.utc : undefined;
  const accounts =
    row.v1Accounts && typeof row.v1Accounts === "object"
      ? row.v1Accounts
      : undefined;
  return times || accounts ? { ...row, ...times, ...accounts } : row;
}
function tree(rows: Row[], key: "items" | "children") {
  const nodes = new Map<number, Row>();
  const children = new Map<number, Row[]>();
  for (const row of rows) {
    const id = positive(Number(row.id));
    if (nodes.has(id)) mismatch();
    const group: Row[] = [];
    children.set(id, group);
    nodes.set(id, { ...row, [key]: group });
  }
  const roots: Row[] = [];
  for (const row of nodes.values()) {
    let cursor = row;
    const parent = nodes.get(Number(row.parent));
    for (let level = 0; Number(cursor.parent) > 0; level++) {
      if (level >= 64) mismatch();
      cursor = nodes.get(Number(cursor.parent)) ?? mismatch();
    }
    if (parent) (children.get(Number(parent.id)) ?? mismatch()).push(row);
    else roots.push(row);
  }
  return roots;
}

// CR-025 这里保持原有接口的分页和关联语义，所有结果还要经过原 DTO 和业务归属检查。
export async function databaseProjection(
  request: ReadRequest,
  part: Load,
): Promise<unknown> {
  const { pathTemplate: path, query = {}, params = {} } = request;
  const id = () =>
    positive(
      params.id ??
        query.storyID ??
        query.taskID ??
        query.planID ??
        query.productID ??
        query.projectID,
    );
  const page = positive(query.page ?? query.pageID ?? 1);
  const limit = positive(query.limit ?? query.recPerPage ?? 100000);
  const offset = (page - 1) * limit;
  function paged(key: string, rows: Row[], total = rows.length) {
    const slice = rows.slice(offset, offset + limit);
    return {
      [key]:
        path.startsWith("/api.php/v1/") &&
        (key === "tasks" || key === "stories")
          ? slice.map(nativeV1)
          : slice,
      page,
      limit,
      total,
      pager: { recTotal: total, pageID: page, recPerPage: limit },
    };
  }
  const catalog = () => part("catalog");
  async function scoped(
    source: Part,
    key: string,
    column: "product" | "project" | "execution",
  ) {
    const [c, data] = await Promise.all([catalog(), part(source)]);
    c.one(column === "execution" ? "taskScopes" : column + "Scopes", id());
    return data.by(key, column, id());
  }
  switch (path) {
    case "/api.php/v2/my/bztquery": {
      if (query.part === "activity") {
        const change = await part("activity");
        return {
          activity: change.rows("activity"),
          blocks: change.rows("blocks"),
        };
      }
      if (query.part === "hints")
        return { hints: (await part("hints")).rows("hints") };
      return mismatch();
    }
    case "/api.php/v1/products":
      return paged("products", (await catalog()).rows("products"));
    case "/api.php/v1/projects":
      return paged("projects", (await catalog()).rows("projects"));
    case "/api.php/v2/executions":
    case "/api.php/v1/executions": {
      const c = await catalog();
      const rows = c.rows("executions");
      // 22.6 的 v1 入口显式传 all，v2 调用 execution.all 的默认 undone。
      return {
        ...paged(
          "executions",
          path.includes("/v1/")
            ? rows
            : rows.filter((r) => r.status !== "done" && r.status !== "closed"),
        ),
        scopeIncomplete: c
          .rows("incomplete")
          .some((r) => r.key === "executions"),
      };
    }
    case "/api.php/v1/products/{id}": {
      const c = await catalog();
      c.one("productScopes", id());
      if (query.fields !== "moduleOptionMenu") mismatch();
      return { id: id(), moduleOptionMenu: c.by("modules", "product", id()) };
    }
    case "/api.php/v2/project/view": {
      const project = (await catalog()).one("projectBindings", id());
      if (!Array.isArray(project.products)) deny();
      return { project, products: project.products };
    }
    case "/api.php/v1/executions/{id}": {
      const c = await catalog();
      c.one("teamScopes", id());
      return {
        id: id(),
        teamMembers: c.by("teams", "execution", id()).map((r) => r.account),
      };
    }
    case "/api.php/v1/departments":
      return tree((await part("directory")).rows("departments"), "items");
    case "/api.php/v2/users":
      return paged("users", (await part("directory")).rows("users"));
    case "/api.php/v2/company/browse": {
      const dir = await part("directory");
      const depts = new Set([positive(query.param)]);
      for (const dept of depts)
        for (const child of dir.by("departments", "parent", dept))
          depts.add(Number(child.id));
      return paged(
        "users",
        dir.rows("users").filter((r) => depts.has(Number(r.dept))),
      );
    }
    case "/api.php/v1/products/{id}/plans": {
      const plans = await scoped("plans", "plans", "product");
      return {
        ...paged("plans", tree(plans, "children"), plans.length),
        scopeIncomplete: plans.some((plan) => plan.incomplete === true),
      };
    }
    case "/api.php/v2/productplan/view": {
      const [plans, stories] = await Promise.all([
        part("plans"),
        part("stories"),
      ]);
      const plan = plans.one("plans", id());
      const product = positive(Number(plan.product));
      if (plan.incomplete) deny();
      const links = plans.by("links", "plan", id());
      const planStories = links.slice(offset, offset + limit).map((link) => {
        const story = stories.one("stories", positive(Number(link.story)));
        if (Number(story.product) !== product) mismatch();
        return story;
      });
      const base = {
        plan,
        product: { id: product, deleted: false },
        planStories,
        storyPager: { recTotal: links.length, pageID: page, recPerPage: limit },
      };
      if (query.pageID !== undefined) return base;
      const modulePairs = Object.fromEntries(
        (await catalog())
          .by("modules", "product", product)
          .map((r) => [String(r.id), r.name]),
      );
      return {
        ...base,
        modulePairs,
        childrenPlans: plans.by("plans", "parent", id()),
      };
    }
    case "/api.php/v1/products/{id}/stories":
    case "/api.php/v2/product/browse": {
      const type = path.endsWith("browse") ? "requirement" : "story";
      if (!(await part("stories")).rows("types").some((r) => r.type === type))
        deny();
      const rows = await scoped("stories", "stories", "product");
      return paged(
        "stories",
        rows.filter(
          (r) =>
            r.type === type &&
            ((type === "requirement"
              ? query.browseType !== "unclosed"
              : query.status === "all") ||
              r.status !== "closed"),
        ),
      );
    }
    case "/api.php/v1/stories/{id}":
    case "/api.php/v2/story/view":
    case "/api.php/v2/requirement/view": {
      const base = (await part("stories")).one("stories", id());
      const details = await part("details", positive(Number(base.product)));
      const detail = details.one("details", id());
      const story = { ...base, ...detail };
      if (
        Number(base.product) !== Number(detail.product) ||
        base.type !== detail.type ||
        base.version !== detail.version
      )
        mismatch();
      if (path.endsWith("{id}")) {
        if (Array.isArray(story.tasks)) story.tasks = story.tasks.map(nativeV1);
        return nativeV1(story);
      }
      return {
        story,
        actions: story.actions,
        bugs: story.bugs,
        relations: story.relations,
      };
    }
    case "/api.php/v1/executions/{id}/tasks": {
      const data = await part("tasks");
      const scopeIncomplete =
        data.by("incomplete", "execution", id()).length > 0;
      const rows = await scoped("tasks", "tasks", "execution");
      const selected = rows.filter((r) => {
        // 22.6 先按库内状态分页，随后 processTask 才标出待确认的需求变更。
        const status = r.filterStatus ?? r.status;
        switch (query.status) {
          case "all":
            return true;
          case "undone":
            return status !== "done" && status !== "closed";
          case "delayed":
            return r.delayed === true;
          default:
            return query.status === status;
        }
      });
      const slice = selected.slice(offset, offset + limit);
      const current = new Set(slice.map((r) => Number(r.id)));
      const tasks = slice.map((row) => {
        const task = nativeV1(row);
        const parent = Number(row.parent);
        const prefix =
          parent > 0 && !current.has(parent)
            ? data.by("tasks", "id", parent)[0]
            : undefined;
        const name = task.executionName ?? task.name;
        if (
          !prefix &&
          task.executionName === undefined &&
          task.executionAssignedTo === undefined
        )
          return task;
        return {
          ...task,
          name: prefix
            ? `${prefix.executionName ?? prefix.name} / ${name}`
            : name,
          ...(task.executionAssignedTo !== undefined && {
            assignedTo: task.executionAssignedTo,
          }),
        };
      });
      return { tasks, page, limit, total: selected.length, scopeIncomplete };
    }
    case "/api.php/v1/tasks/{id}":
    case "/api.php/v2/task/view": {
      const all = await part("tasks");
      const base = all.one("tasks", id());
      // 父子核对只用当前已验证的任务、说明和团队，不用全实例任务操作历史。
      if (
        request.familyOnly &&
        path.endsWith("{id}") &&
        Array.isArray(base.team)
      ) {
        return nativeV1({ ...base, children: all.by("tasks", "parent", id()) });
      }
      const details = await part("taskDetails");
      const detail = details.one("details", id());
      if (
        Number(detail.execution) !== Number(base.execution) ||
        Number(detail.story) !== Number(base.story)
      )
        mismatch();
      const task = {
        ...base,
        ...detail,
        children: all.by("tasks", "parent", id()),
      };
      return path.endsWith("{id}")
        ? nativeV1(task)
        : { task, actions: detail.actions };
    }
    case "/api.php/v1/products/{id}/bugs":
    case "/api.php/v1/projects/{id}/bugs": {
      const project = path.includes("/projects/");
      const rows = await scoped(
        "bugs",
        project ? "projectBugs" : "bugs",
        project ? "project" : "product",
      );
      const source = await part("bugs");
      return {
        scopeIncomplete:
          source.by(
            project ? "projectIncomplete" : "incomplete",
            project ? "project" : "product",
            id(),
          ).length > 0,
        ...paged(
          "bugs",
          rows.filter(
            (r) => project || query.status === "all" || r.status !== "closed",
          ),
        ),
      };
    }
    case "/api.php/v1/bugs/{id}":
      return (await part("bugs")).one("details", id());
    case "/api.php/v1/products/{id}/releases": {
      const grouped = new Map<number, Row>();
      for (const row of await scoped("releases", "releases", "product")) {
        const key = positive(Number(row.id));
        const previous = grouped.get(key);
        const builds: unknown[] = Array.isArray(previous?.builds)
          ? previous.builds
          : [];
        const refs: unknown[] = Array.isArray(row.builds) ? row.builds : [];
        if (
          previous &&
          ["product", "date", "name", "status", "releasedDate", "deleted"].some(
            (field) => row[field] !== previous[field],
          )
        )
          mismatch();
        grouped.set(key, {
          ...row,
          builds: [
            ...builds,
            ...refs,
            ...(row.build && typeof row.build === "object" ? [row.build] : []),
          ],
        });
      }
      return {
        ...paged("releases", [...grouped.values()]),
        scopeIncomplete:
          (await part("releases")).by("incomplete", "product", id()).length > 0,
      };
    }
    case "/api.php/v1/releases/{id}":
      return (await part("releases")).one("details", id());
    case "/api.php/v2/my/work":
    case "/api.php/v2/my/contribute": {
      const { mode, browseType } = query;
      const mine = await part("mine");
      const key =
        mode === "task" ? "tasks" : mode === "bug" ? "bugs" : "stories";
      const collection = String(mode) + "_" + String(browseType);
      const scopeIncomplete =
        mine.rows("incomplete").some((r) => r.key === collection) ||
        (mode === "task" && mine.rows("unverifiedTasks").length > 0);
      return {
        scopeIncomplete,
        ...paged(key, mine.rows(collection)),
        todoCount: mine.rows("counts")[0] ?? mismatch(),
      };
    }
    default:
      return mismatch();
  }
}
