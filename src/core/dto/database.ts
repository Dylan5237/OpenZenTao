import { z } from "zod";

// CR-025 先在批次入口剥离多余列，再由原有各端点 DTO 核对类型、必填项和业务语义。
// PDO 的数字可能以字符串返回。标量字段一律不接受附带的对象、字典或嵌套数组。
const scalar = z.custom<string | number | boolean | null>(
  (value) =>
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)),
);
function row(fields: string, nested: Record<string, z.ZodType> = {}) {
  return z.object({
    ...Object.fromEntries(
      fields.split(" ").map((name) => [name, scalar.optional()]),
    ),
    ...nested,
  });
}
// null 表示当前账号没有该项权限，缺字段由实际请求的集合检查，二者均不能转为空列表。
const list = (schema: z.ZodType) => z.array(schema).nullish();
const story = row(
  "id type version product branch title status module parent isParent plan category source feedbackBy pri stage assignedTo openedBy closedBy lastEditedBy reviewedBy changedBy openedDate assignedDate closedDate lastEditedDate reviewedDate closedReason keywords deleted fromStory linkStories linkRequirements estimate unverifiedRelations",
  {
    parent: z.union([scalar, z.array(z.int().positive())]).optional(),
    v1Accounts: row(
      "openedBy assignedTo reviewedBy lastEditedBy closedBy",
    ).optional(),
    utc: row(
      "openedDate assignedDate reviewedDate lastEditedDate closedDate",
    ).optional(),
  },
);
const taskTeam = list(row("account estimate consumed left status order"));
const task = row(
  "id project execution module story parent isParent name desc type mode status pri assignedTo openedBy finishedBy closedReason estStarted deadline estimate consumed left openedDate assignedDate realStarted finishedDate closedDate lastEditedDate deleted product storyTitle delayed unverifiedParent",
  {
    team: taskTeam,
    v1Accounts: row("openedBy assignedTo finishedBy").optional(),
    filterStatus: z.string().optional(),
    executionAssignedTo: z.string().nullish(),
    executionName: z.string().optional(),
    utc: row(
      "openedDate assignedDate realStarted finishedDate closedDate lastEditedDate",
    ).optional(),
  },
);
const bug = row(
  "id product project module execution story task title status severity pri feedbackBy openedBy assignedTo openedDate assignedDate deadline resolvedDate closedDate lastEditedDate deleted resolvedBuild unverifiedStory unverifiedTask",
);
const build = row("id name");
const release = row("id name product date releasedDate status deleted", {
  build: z.union([scalar, build]).optional(),
  builds: list(build),
});
const action = row("id actor action date comment", {
  history: list(row("field old new")),
});
const ref = row("id title type status");
const detail = row(
  "id type product version parent spec verify moduleTitle unverifiedSpec unverifiedRelations unverifiedExecutions",
  {
    tasks: list(
      row("id execution project name type status assignedTo", {
        v1Accounts: row("assignedTo").optional(),
      }),
    ),
    executions: list(row("id name type project status")),
    bugs: list(row("id title status severity")),
    actions: list(action),
    children: list(ref),
    requirements: list(ref),
    relations: list(ref),
    reviewer: list(z.string()),
  },
);
const taskDetail = row("id story execution desc", {
  team: taskTeam,
  actions: list(action),
});

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const storyHint = z.strictObject({
  id: z.int().positive().max(4294967295),
  product: z.int().positive().max(4294967295),
  design: z.boolean(),
  stamp: digest,
});
export type StoryHint = z.infer<typeof storyHint>;
const hintBlock = z.strictObject({
  block: z.int().positive().max(8388608),
  digest,
});
export type HintBlock = z.infer<typeof hintBlock>;

export const databasePayload = {
  activity: z.strictObject({
    activity: z.array(z.strictObject({ digest })).length(1),
    blocks: z
      .array(hintBlock)
      .max(100000)
      .refine((rows) =>
        rows.every((r, i) => !i || r.block > rows[i - 1]!.block),
      ),
  }),
  hints: z.strictObject({ hints: z.array(storyHint).max(65536) }),
  catalog: z.object({
    products: list(row("id name status deleted")),
    productScopes: list(row("id")),
    projectScopes: list(row("id")),
    taskScopes: list(row("id")),
    teamScopes: list(row("id")),
    incomplete: list(row("key")),
    projectBindings: list(
      row("id status multiple deleted", { products: list(z.int().positive()) }),
    ),
    projects: list(
      row("id parent name model status multiple deleted", {
        products: list(z.int().positive()),
      }),
    ),
    executions: list(
      row(
        "id project parent name projectName type status begin end progress delay totalEstimate totalConsumed totalLeft deleted",
      ),
    ),
    teams: list(row("execution account")),
    modules: list(row("product id name")),
  }),
  directory: z.object({
    users: list(row("id account realname role dept pinyin deleted")),
    departments: list(row("id parent name")),
  }),
  plans: z.object({
    plans: list(
      row("id product parent title status begin end deleted incomplete"),
    ),
    links: list(row("plan story")),
  }),
  stories: z.object({ stories: list(story), types: list(row("type")) }),
  details: z.object({ details: list(detail) }),
  tasks: z.object({ tasks: list(task), incomplete: list(row("execution")) }),
  taskDetails: z.object({ details: list(taskDetail) }),
  bugs: z.object({
    bugs: list(bug),
    projectBugs: list(bug),
    incomplete: list(row("product")),
    projectIncomplete: list(row("project")),
    details: list(
      row(
        "id product project title module status resolution feedbackBy resolvedBy closedBy openedDate lastEditedDate deleted",
        {
          resolvedBuild: z.union([scalar, row("id title")]).optional(),
        },
      ),
    ),
  }),
  releases: z.object({
    releases: list(release),
    details: list(release),
    incomplete: list(row("product")),
  }),
  mine: z.object({
    counts: list(row("task story requirement epic bug")),
    incomplete: list(row("key")),
    unverifiedTasks: list(row("incomplete")),
    task_assignedTo: list(task),
    task_openedBy: list(task),
    task_finishedBy: list(task),
    story_assignedTo: list(story),
    story_reviewBy: list(story),
    story_openedBy: list(story),
    story_reviewedBy: list(story),
    requirement_assignedTo: list(story),
    requirement_reviewBy: list(story),
    epic_assignedTo: list(story),
    epic_reviewBy: list(story),
    bug_assignedTo: list(bug),
    bug_openedBy: list(bug),
  }),
  check: z.object({}),
} as const;
