import { civilDate } from "../core/calendar.ts";
import type { BugDetail, BugPreviewRow } from "../core/dto/bug.ts";
import type { ReleaseDetail } from "../core/dto/release.ts";

export type BugReleaseCheckStatus = "verified" | "unlinked" | "pending";

export const bugReleaseCheckLabels: Readonly<
  Record<BugReleaseCheckStatus, string>
> = {
  verified: "已核实",
  unlinked: "未关联",
  pending: "待核实",
};

export interface BugReleaseCheck {
  readonly status: BugReleaseCheckStatus;
  readonly label: string;
  readonly reasonCode: string;
  readonly releaseId?: number;
  readonly releaseName?: string | null;
  readonly resolvedBuildId?: number;
}

export interface ReleaseListCheckEvidence {
  readonly ok: boolean;
  readonly complete: boolean;
  readonly items: readonly ReleaseDetail[];
}

export type ReleaseDetailCheckEvidence =
  | { readonly ok: true; readonly detail: ReleaseDetail }
  | { readonly ok: false; readonly reasonCode?: string };

export interface BugReleaseCheckInput {
  readonly bugId: number;
  readonly productId: number;
  readonly listedStatus?: string;
  readonly listed?: BugPreviewRow;
  readonly bugListComplete: boolean;
  readonly detail?: Pick<
    BugDetail,
    | "id"
    | "product"
    | "status"
    | "resolution"
    | "resolvedBuildId"
    | "deleted"
    | "unverifiedDeletion"
  > &
    Partial<Pick<BugDetail, "feedbackBy" | "title" | "project" | "module">>;
  readonly detailFailed?: boolean;
  readonly releaseList?: ReleaseListCheckEvidence;
  readonly releaseDetails?: ReadonlyMap<number, ReleaseDetailCheckEvidence>;
  readonly today: string;
}

export function isPositiveBuildId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * CR-026：正式发布必须同产品、未删除、status=normal，且实际发布日期非空
 * 并不晚于业务当天。计划日期 date、构建名和 trunk 都不作为发布证据。
 */
export function isConfirmedFormalRelease(
  release: Pick<
    ReleaseDetail,
    "product" | "status" | "deleted" | "releasedDate" | "unverifiedDeletion"
  >,
  productId: number,
  today: string,
): boolean {
  return (
    release.product === productId &&
    release.deleted === false &&
    !release.unverifiedDeletion &&
    release.status === "normal" &&
    typeof release.releasedDate === "string" &&
    civilDate.safeParse(release.releasedDate).success &&
    civilDate.safeParse(today).success &&
    release.releasedDate <= today
  );
}

function sameRelease(
  listed: ReleaseDetail,
  detail: ReleaseDetail,
  productId: number,
): boolean {
  if (
    listed.id !== detail.id ||
    listed.product !== productId ||
    detail.product !== productId ||
    listed.name !== detail.name ||
    listed.status !== detail.status ||
    listed.unverifiedDeletion ||
    detail.unverifiedDeletion ||
    listed.deleted !== detail.deleted ||
    (listed.releasedDate ?? null) !== (detail.releasedDate ?? null)
  )
    return false;
  const left = [...new Set(listed.buildIds)].sort((a, b) => a - b);
  const right = [...new Set(detail.buildIds)].sort((a, b) => a - b);
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function result(
  status: BugReleaseCheckStatus,
  reasonCode: string,
  extra: Partial<
    Pick<BugReleaseCheck, "releaseId" | "releaseName" | "resolvedBuildId">
  > = {},
): BugReleaseCheck {
  return {
    status,
    label: bugReleaseCheckLabels[status],
    reasonCode,
    ...extra,
  };
}

const pending = (reasonCode: string) => result("pending", reasonCode);

export function verifiedBugBuild(
  input: Omit<BugReleaseCheckInput, "releaseList" | "releaseDetails" | "today">,
): number | BugReleaseCheck {
  if (!input.bugListComplete) return pending("bug_list_incomplete");
  if (input.detailFailed || !input.detail)
    return pending("bug_detail_unavailable");
  const detail = input.detail;
  if (detail.id !== input.bugId || detail.product !== input.productId)
    return pending("bug_detail_mismatch");
  if (detail.deleted) return pending("bug_deleted");
  const listed = input.listed;
  if (
    detail.unverifiedDeletion ||
    (input.listedStatus !== undefined &&
      detail.status !== input.listedStatus) ||
    (listed &&
      (listed.deleted !== false ||
        (listed.feedbackBy ?? "") !== (detail.feedbackBy ?? "") ||
        (["title", "project", "module"] as const).some(
          (field) =>
            listed[field] !== undefined &&
            detail[field] !== undefined &&
            listed[field] !== detail[field],
        )))
  )
    return pending("bug_detail_mismatch");
  if (
    !["resolved", "closed"].includes(detail.status) ||
    detail.resolution !== "fixed"
  )
    return pending("bug_not_fixed");
  if (!isPositiveBuildId(detail.resolvedBuildId))
    return pending("missing_resolved_build");
  return detail.resolvedBuildId;
}

// 同一批次内每个产品只核对一遍发布。任一命中条目的明细受限或冲突时，
// 不能用另一条正常记录掩盖缺口。未命中时必须有全量、非空且一致的反证。
export function prepareReleaseChecks({
  productId,
  releaseList,
  releaseDetails,
  today,
}: Pick<
  BugReleaseCheckInput,
  "productId" | "releaseList" | "releaseDetails" | "today"
>) {
  const unavailable = pending("release_detail_unavailable");
  const mismatch = pending("release_detail_mismatch");
  const byBuild = new Map<number, BugReleaseCheck>();
  const incomplete = (reason: string) => ({
    hasMismatch: false,
    forBuild: () => pending(reason),
  });
  if (!releaseList?.ok) return incomplete("release_list_unavailable");
  if (!releaseList.complete) return incomplete("release_list_incomplete");
  if (releaseList.items.some((row) => row.product !== productId))
    return incomplete("release_list_mismatch");
  let allFormal = releaseList.items.length > 0;
  let firstIssue: BugReleaseCheck | undefined;
  let hasMismatch = false;
  for (const row of releaseList.items) {
    const evidence = releaseDetails?.get(row.id);
    const issue = !evidence?.ok
      ? unavailable
      : !sameRelease(row, evidence.detail, productId)
        ? mismatch
        : undefined;
    const formal = isConfirmedFormalRelease(row, productId, today);
    firstIssue ??= issue;
    hasMismatch ||= issue === mismatch;
    allFormal &&=
      formal &&
      row.buildIds.length > 0 &&
      row.buildIds.every(isPositiveBuildId);
    for (const buildId of row.buildIds) {
      const previous = byBuild.get(buildId);
      // 命中多条发布时，读取受限优先于明细冲突。两类缺口均由服务层记录。
      if (
        previous === unavailable ||
        (previous === mismatch && issue !== unavailable)
      )
        continue;
      if (issue) byBuild.set(buildId, issue);
      else if (formal && (previous?.releaseId ?? Infinity) > row.id)
        byBuild.set(
          buildId,
          result("verified", "release_verified", {
            releaseId: row.id,
            releaseName: row.name,
            resolvedBuildId: buildId,
          }),
        );
      else if (!previous)
        byBuild.set(buildId, pending("release_not_published"));
    }
  }
  const unmatched = allFormal
    ? (firstIssue ?? result("unlinked", "release_not_found"))
    : pending("release_not_found");
  return {
    hasMismatch,
    forBuild: (buildId: number) => byBuild.get(buildId) ?? unmatched,
  };
}

export function evaluateBugReleaseCheck(
  input: BugReleaseCheckInput,
): BugReleaseCheck {
  const build = verifiedBugBuild(input);
  return typeof build === "number"
    ? prepareReleaseChecks(input).forBuild(build)
    : build;
}
