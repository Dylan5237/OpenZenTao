import { isDeepStrictEqual } from "node:util";
import { getBugDetail, listProductBugsForPreview } from "../api/bug.ts";
import { afterDatabaseCheck, withDatabaseQuery } from "../api/client.ts";
import { listExecutions, listProjects } from "../api/execution.ts";
import { getDepartments, listUsers } from "../api/org.ts";
import { getProductModules, listProducts } from "../api/product.ts";
import { getReleaseDetail, listProductReleases } from "../api/release.ts";
import { formatLocalDate } from "../core/calendar.ts";
import type { BugDetail, BugPreviewRow } from "../core/dto/bug.ts";
import type { DepartmentNode } from "../core/dto/org.ts";
import type { ReleaseDetail } from "../core/dto/release.ts";
import { BztError } from "../core/errors.ts";
import { sanitizeNotificationInlineText } from "../core/notification-privacy.ts";
import { isWecomOnlyPrincipalKey } from "../core/principal.ts";
import type { BugLifecycleNotifyConfig } from "../core/server-config.ts";
import type { openBugLifecycleStore } from "../core/store/bug-lifecycle-store.ts";
import type { RecipientGrantStore } from "../core/store/recipient-grant-store.ts";
import {
  verifiedBugBuild,
  prepareReleaseChecks,
  type BugReleaseCheck,
  type ReleaseDetailCheckEvidence,
} from "../domain/bug-release-check.ts";
import {
  extractHistoricalFeedbackHint,
  resolveBugFeedbackReporters,
  safeBugTitleForNotification,
} from "../domain/bug-feedback.ts";
import {
  scanTaskInventory,
  type TaskDeadlineScope,
} from "./task-deadline-notify.ts";
import { mapWithConcurrency } from "./read-concurrency.ts";
import { externalFeedbackPrincipals } from "./recipient-authorization.ts";

type BugStore = ReturnType<typeof openBugLifecycleStore>;
export type BugLaunches = ReturnType<BugStore["listLaunchBoundaries"]>;
export type ReporterNotifications = ReturnType<
  BugStore["listReporterNotifications"]
>;

export function flattenDepartments(rows: readonly DepartmentNode[]) {
  return rows.flatMap(({ items, ...row }): Omit<DepartmentNode, "items">[] => [
    row,
    ...flattenDepartments(items),
  ]);
}

function readViews() {
  const gaps: { source: string; reasonCode: string; reason: string }[] = [];
  const gap = (source: string, reason: string, error?: unknown) => {
    gaps.push({
      source,
      reason,
      reasonCode: error instanceof BztError ? error.code : "read_unavailable",
    });
  };
  async function read<T>(source: string, reason: string, fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (error) {
      gap(source, reason, error);
      return undefined;
    }
  }
  return { gaps, gap, read };
}

function boundary(scope: TaskDeadlineScope) {
  const budgetMs = Math.min(
    300_000,
    Math.max(30_000, scope.settings?.roundBudgetMs ?? 30_000),
  );
  return {
    signal: scope.signal,
    isAuthorized: scope.isAuthorized,
    roundDeadline: scope.clock() + budgetMs,
  };
}

export async function notificationCatalog(
  scope: TaskDeadlineScope,
  options?: {
    readonly taskScope?: TaskDeadlineScope;
    readonly basic?: boolean;
    readonly skipTaskSamples?: boolean;
    readonly cachedInventory?: Awaited<ReturnType<typeof scanTaskInventory>>;
  },
) {
  const { read, gap, gaps } = readViews();
  const { client, team } = scope;
  const directoryScope = options?.taskScope ?? scope;
  const [
    userList,
    deptList,
    productList,
    projectList,
    executionList,
    inventory,
  ] = await Promise.all([
    read("users", "无法读取禅道用户目录。", () =>
      listUsers(directoryScope.client, boundary(directoryScope)),
    ),
    read("departments", "无法读取禅道部门目录。", () =>
      getDepartments(directoryScope.client),
    ),
    read("products", "无法读取禅道产品目录。", () => listProducts(client)),
    read("projects", "无法读取禅道项目目录。", () => listProjects(client)),
    read("executions", "无法读取禅道执行目录。", () =>
      listExecutions(directoryScope.client, boundary(directoryScope)),
    ),
    options?.basic || options?.skipTaskSamples
      ? undefined
      : options?.cachedInventory !== undefined
        ? Promise.resolve(options.cachedInventory)
        : read("tasks", "无法读取规则模拟所用任务。", () =>
            scanTaskInventory(directoryScope),
          ),
  ]);
  const pages = {
    users: userList,
    products: productList,
    projects: projectList,
    executions: executionList,
  };
  for (const [source, page] of Object.entries(pages))
    if (page?.truncated) gap(source, "读取达到分页上限，目录不完整。");
  if (inventory)
    gaps.push(
      ...inventory.gaps.map(({ source, reasonCode }) => ({
        source,
        reasonCode,
        reason: "无法完整读取该范围内的任务。",
      })),
    );
  const departments = flattenDepartments(deptList ?? []);
  const deptNames = new Map(departments.map(({ id, name }) => [id, name]));
  const teams = Object.entries(team.teams).map(([key, { name, members }]) => ({
    key,
    name,
    members,
  }));
  const users = (userList?.items ?? []).map(
    ({ account, realname, dept, deleted, enabled }) => ({
      account,
      realname,
      deptId: dept,
      deptName: deptNames.get(dept ?? 0) ?? null,
      teamKeys: teams
        .filter(({ members }) => members.includes(account))
        .map(({ key }) => key),
      deleted,
      enabled: !deleted && enabled !== false,
    }),
  );
  const products = (productList?.items ?? [])
    .filter(({ deleted }) => !deleted)
    .map(({ id, name }) => ({
      id,
      name,
      managed: Object.hasOwn(team.products, id),
    }));
  const modules = new Map<
    string,
    { productId: number; id: number; name: string }
  >();
  const visibleProductIds = new Set(products.map(({ id }) => id));
  for (const [key, { name }] of Object.entries(team.modules)) {
    const [productId, id] = key.split(":").map(Number);
    if (productId && id && visibleProductIds.has(productId))
      modules.set(key, { productId, id, name });
  }
  for (const { id } of products) {
    if (options?.basic || !scope.isAuthorized()) break;
    const entries = await read(`modules:${id}`, "无法读取该产品的模块。", () =>
      getProductModules(client, id),
    );
    for (const { productId, id: moduleId, name } of entries ?? [])
      if (moduleId > 0)
        modules.set(`${productId}:${moduleId}`, {
          productId,
          id: moduleId,
          name,
        });
  }
  const managedProjects = new Set(
    Object.values(team.products).flatMap(({ projects }) => projects),
  );
  return {
    users,
    departments,
    teams,
    products,
    modules: [...modules.values()],
    gaps,
    projects: (projectList?.items ?? []).map(({ id, name }) => ({
      id,
      name,
      managed: managedProjects.has(id),
    })),
    executions: (executionList?.items ?? []).map(
      ({ id, project, name, status }) => ({
        id,
        projectId: project,
        name,
        status,
      }),
    ),
    ...(options?.basic && { basic: true }),
    ...(options?.skipTaskSamples && { taskSamplesIncluded: false }),
    sampleTasks: (inventory?.tasks ?? [])
      .slice(0, 200)
      .map(({ id, name, product, module, project, execution, assignedTo }) => ({
        id,
        name:
          sanitizeNotificationInlineText(name, 100, scope.env) ??
          "详情请在工作台查看",
        product,
        module,
        project,
        execution,
        assignedTo,
      })),
    completeness: gaps.length ? "partial" : "complete",
  };
}

const releaseCheckConcurrency = 4;

export function notificationBugDiagnostics(
  scope: TaskDeadlineScope,
  config: BugLifecycleNotifyConfig,
  launches: BugLaunches,
  grants: RecipientGrantStore,
  delivery: (productId: number, bugId: number) => ReporterNotifications,
  preLaunchExcluded: (scopeKey: string, bugId: number) => boolean | undefined,
) {
  // CR-026 整次核对共用一个数据库投影批次，多 ID 不逐条发外部查询。
  return withDatabaseQuery(() =>
    readNotificationBugDiagnostics(
      scope,
      config,
      launches,
      grants,
      delivery,
      preLaunchExcluded,
    ),
  );
}

interface ListedBug {
  readonly productId: number;
  readonly row: BugPreviewRow;
  readonly entry: Record<string, unknown>;
  readonly listComplete: boolean;
}

type BugDetailOutcome =
  | { readonly ok: true; readonly detail: BugDetail }
  | { readonly ok: false; readonly reasonCode?: string };

async function readNotificationBugDiagnostics(
  scope: TaskDeadlineScope,
  config: BugLifecycleNotifyConfig,
  launches: BugLaunches,
  grants: RecipientGrantStore,
  delivery: (productId: number, bugId: number) => ReporterNotifications,
  preLaunchExcluded: (scopeKey: string, bugId: number) => boolean | undefined,
) {
  const { read, gap, gaps } = readViews();
  const users = await read("users", "无法读取反馈人目录。", () =>
    listUsers(scope.client, boundary(scope)),
  );
  if (users?.truncated) gap("users", "反馈人目录不完整，无法确认姓名唯一性。");
  const completeDirectory = users !== undefined && !users.truncated;
  const directory = (completeDirectory ? users.items : []).filter(
    ({ account, deleted, enabled }) =>
      !deleted && enabled !== false && !isWecomOnlyPrincipalKey(account),
  );
  const currentGrants = grants.list(scope.instanceId);
  // 反馈人匹配也依赖授权中的别名。整批数据库复核结束后再检查，避免混用撤销前后的结果。
  afterDatabaseCheck(() => {
    if (!isDeepStrictEqual(currentGrants, grants.list(scope.instanceId)))
      throw new BztError(
        "PERMISSION_DENIED",
        "通知接收授权已变更，请重新核对。",
      );
  });
  const allowedGrants = new Map(
    currentGrants.map((grant) => [grant.account, grant]),
  );
  const external = externalFeedbackPrincipals(currentGrants);
  const products = [
    ...new Set(config.mode === "off" ? [] : config.products),
  ].map((id) => ({
    id,
    name:
      sanitizeNotificationInlineText(
        scope.team.products[String(id)]?.name,
        100,
        scope.env,
      ) ?? `产品 #${id}`,
  }));
  const bugs: Record<string, unknown>[] = [];
  const listed: ListedBug[] = [];

  for (const { id: productId, name: productName } of products) {
    const rows = await read(`bugs:${productId}`, "无法读取该产品的 Bug。", () =>
      listProductBugsForPreview(scope.client, productId, boundary(scope)),
    );
    if (!rows || rows.productMismatch) {
      if (rows?.productMismatch)
        gap(`bugs:${productId}`, "Bug 归属与请求产品不一致。");
      continue;
    }
    if (rows.truncated)
      gap(`bugs:${productId}`, "Bug 列表达到分页上限或有未能核实的关联。");
    const listComplete = !rows.truncated && !rows.productMismatch;

    const scopeKey = [
      scope.instanceId,
      "product",
      productId,
      ...(config.mode === "dry-run" ? ["dry-run"] : []),
    ].join(":");
    const launch = launches.find((row) => row.scopeKey === scopeKey);
    for (const bug of rows.items
      .filter(({ deleted }) => !deleted)
      .sort((a, b) => b.id - a.id)) {
      const { resolved, unresolved } = resolveBugFeedbackReporters(
        bug.feedbackBy,
        directory,
        true,
        completeDirectory ? external : [],
      );
      const reports = new Map(
        delivery(productId, bug.id)
          .filter(({ eventType }) => eventType === "accepted")
          .map((row) => [row.recipientAccount, row.state]),
      );
      const feedbackByTokens = [
        ...resolved.map(({ token, account }) => {
          const grant = allowedGrants.get(account);
          const grantApproved =
            grant?.mappingStatus === "approved" &&
            grant.matchState === "matched" &&
            grant.bugNotifyAuthorized;
          const minimalDisclosureApproved =
            grant?.bugMinimalDisclosureApproved ?? false;
          const productAllowed =
            grant?.allowedProducts === "*" ||
            (grant?.allowedProducts.includes(productId) ?? false);
          return {
            rawToken:
              sanitizeNotificationInlineText(token, 100, scope.env) ?? "已隐藏",
            status: "resolved",
            resolvedAccount: account,
            mappingStatus: grant?.mappingStatus ?? "missing",
            grantApproved,
            minimalDisclosureApproved,
            productAllowed,
            deliveryState: reports.get(account),
            reasonCode:
              !grantApproved || !minimalDisclosureApproved
                ? "recipient_scenario_denied"
                : !productAllowed
                  ? "recipient_product_denied"
                  : undefined,
          };
        }),
        ...unresolved.map(({ token, reason, candidates }) => ({
          rawToken:
            sanitizeNotificationInlineText(token, 100, scope.env) ?? "已隐藏",
          status: reason,
          candidates,
        })),
      ];

      const title = safeBugTitleForNotification(bug.title, {
        directory,
        externalPrincipals: external,
        isUnsafe: (value) =>
          !sanitizeNotificationInlineText(value, 100, scope.env),
      });
      const hint = extractHistoricalFeedbackHint(bug.title ?? "", directory);
      const entry: Record<string, unknown> = {
        bugId: bug.id,
        productId,
        productName,
        status: ["active", "resolved", "closed"].includes(bug.status)
          ? bug.status
          : "unknown",
        moduleName:
          sanitizeNotificationInlineText(
            scope.team.modules[`${productId}:${bug.module}`]?.name,
            100,
            scope.env,
          ) ?? null,
        hasStructuredFeedback: Boolean(bug.feedbackBy?.trim()),
        feedbackByTokens: feedbackByTokens.length
          ? feedbackByTokens
          : [{ rawToken: "", status: "missing" }],
        title: title?.text ?? null,
        titleHint:
          !bug.feedbackBy?.trim() && hint.status === "needs_manual_confirm"
            ? "请在禅道补录原生反馈人字段。"
            : null,
        preLaunchExcluded:
          preLaunchExcluded(scopeKey, bug.id) ??
          (launch?.maxHistoricalBugId != null &&
            bug.id <= launch.maxHistoricalBugId),
      };
      bugs.push(entry);
      listed.push({
        productId,
        row: bug,
        entry,
        listComplete,
      });
    }
  }

  const today = formatLocalDate(scope.clock(), scope.timezone);
  const releaseReadBoundary = boundary(scope);
  const releaseByProduct = new Map<
    number,
    {
      readonly ok: boolean;
      readonly complete: boolean;
      readonly items: readonly ReleaseDetail[];
    }
  >();
  const releaseGapKeys = new Set<string>();
  const addReleaseGap = (
    productId: number,
    reason: string,
    error?: unknown,
  ) => {
    const key = `${productId}:${reason}`;
    if (releaseGapKeys.has(key)) return;
    releaseGapKeys.add(key);
    gap(`releases:${productId}`, reason, error);
  };
  const productsWithCompleteList = [
    ...new Set(
      listed.filter((item) => item.listComplete).map((item) => item.productId),
    ),
  ];
  await mapWithConcurrency(
    productsWithCompleteList,
    releaseCheckConcurrency,
    async (productId) => {
      try {
        const result = await listProductReleases(
          scope.client,
          productId,
          releaseReadBoundary,
        );
        if (result.truncated)
          addReleaseGap(productId, "发布列表达到分页上限或范围不完整。");
        releaseByProduct.set(productId, {
          ok: true,
          complete: !result.truncated,
          items: result.items,
        });
      } catch (error) {
        addReleaseGap(productId, "无法读取该产品的发布。", error);
        releaseByProduct.set(productId, {
          ok: false,
          complete: false,
          items: [],
        });
      }
    },
  );

  const bugKey = (productId: number, bugId: number) => `${productId}:${bugId}`;
  const detailByBug = new Map<string, BugDetailOutcome>();
  await mapWithConcurrency(
    listed.filter(({ listComplete }) => listComplete),
    releaseCheckConcurrency,
    async ({ productId, row }) => {
      try {
        const detail = await getBugDetail(
          scope.client,
          row.id,
          releaseReadBoundary,
        );
        detailByBug.set(bugKey(productId, row.id), { ok: true, detail });
      } catch (error) {
        detailByBug.set(bugKey(productId, row.id), {
          ok: false,
          reasonCode:
            error instanceof BztError ? error.code : "read_unavailable",
        });
        gap(`bug:${row.id}`, "无法读取 Bug 详情。", error);
      }
    },
  );

  const builds = new Map<number, Set<number>>();
  const checked = listed.map((item) => {
    const { row, productId, listComplete } = item;
    const detail = detailByBug.get(bugKey(productId, row.id));
    const fix = verifiedBugBuild({
      bugId: row.id,
      productId,
      listedStatus: row.status,
      listed: row,
      bugListComplete: listComplete,
      detail: detail?.ok ? detail.detail : undefined,
    });
    if (typeof fix === "number") {
      const requested = builds.get(productId) ?? new Set<number>();
      requested.add(fix);
      builds.set(productId, requested);
    }
    return { item, fix };
  });
  const candidateProducts = new Map<number, number>();
  for (const [productId, requested] of builds) {
    const list = releaseByProduct.get(productId);
    if (!list?.ok || !list.complete) continue;
    const matched = new Set<number>();
    for (const row of list.items) {
      if (row.product !== productId) continue;
      for (const id of row.buildIds) {
        if (!requested.has(id)) continue;
        matched.add(id);
        candidateProducts.set(row.id, productId);
      }
    }
    // 任何一个修复构建未命中，都要核实本产品的全部发布明细才能确认未关联。
    if (matched.size !== requested.size)
      for (const row of list.items)
        if (row.product === productId) candidateProducts.set(row.id, productId);
  }
  const releaseDetails = new Map<number, ReleaseDetailCheckEvidence>();
  await mapWithConcurrency(
    [...candidateProducts.entries()],
    releaseCheckConcurrency,
    async ([releaseId, productId]) => {
      try {
        const detail = await getReleaseDetail(
          scope.client,
          releaseId,
          releaseReadBoundary,
        );
        releaseDetails.set(releaseId, { ok: true, detail });
      } catch (error) {
        releaseDetails.set(releaseId, {
          ok: false,
          reasonCode:
            error instanceof BztError ? error.code : "read_unavailable",
        });
        addReleaseGap(productId, "无法读取发布详情。", error);
      }
    },
  );

  const releaseSummary = {
    total: bugs.length,
    verified: 0,
    unlinked: 0,
    pending: 0,
  };
  const checks = new Map<number, (buildId: number) => BugReleaseCheck>();
  for (const productId of builds.keys()) {
    const { forBuild, hasMismatch } = prepareReleaseChecks({
      productId,
      releaseList: releaseByProduct.get(productId),
      releaseDetails,
      today,
    });
    if (hasMismatch) addReleaseGap(productId, "发布明细与列表不一致。");
    checks.set(productId, forBuild);
  }
  for (const { item, fix } of checked) {
    const rawCheck =
      typeof fix === "number" ? checks.get(item.productId)!(fix) : fix;
    if (
      rawCheck.reasonCode === "bug_detail_mismatch" ||
      rawCheck.reasonCode === "bug_deleted"
    )
      gap(`bug:${item.row.id}`, "Bug 详情与列表不一致。");
    let check: BugReleaseCheck = rawCheck;
    if (rawCheck.releaseName !== undefined)
      check = {
        ...rawCheck,
        releaseName:
          sanitizeNotificationInlineText(
            rawCheck.releaseName,
            100,
            scope.env,
          ) ?? null,
      };
    item.entry.releaseCheck = check;
    releaseSummary[check.status]++;
  }

  return {
    mode: config.mode,
    products,
    releaseDisabled: true,
    launches: launches.map((row) => ({
      ...row,
      productId: Number(row.scopeKey.split(":")[2]),
      permanentlySilentCount: row.historicalCount,
    })),
    bugs,
    releaseSummary,
    gaps,
    completeness: gaps.length ? "partial" : "complete",
  };
}
