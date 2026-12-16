import { civilDate } from "../core/calendar.ts";
import type { BugDetail } from "../core/dto/bug.ts";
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
  readonly bugListComplete: boolean;
  readonly detail?: Pick<
    BugDetail,
    "id" | "product" | "status" | "resolution" | "resolvedBuildId" | "deleted"
  >;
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
    "product" | "status" | "deleted" | "releasedDate"
  >,
  productId: number,
  today: string,
): boolean {
  return (
    release.product === productId &&
    release.deleted === false &&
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

export function evaluateBugReleaseCheck(
  input: BugReleaseCheckInput,
): BugReleaseCheck {
  const pending = (reasonCode: string) => result("pending", reasonCode);
  if (!input.bugListComplete) return pending("bug_list_incomplete");
  if (input.detailFailed || !input.detail)
    return pending("bug_detail_unavailable");
  const detail = input.detail;
  if (detail.id !== input.bugId || detail.product !== input.productId)
    return pending("bug_detail_mismatch");
  if (detail.deleted) return pending("bug_deleted");
  if (input.listedStatus !== undefined && detail.status !== input.listedStatus)
    return pending("bug_detail_mismatch");
  if (
    !["resolved", "closed"].includes(detail.status) ||
    detail.resolution !== "fixed"
  )
    return pending("bug_not_fixed");
  if (!isPositiveBuildId(detail.resolvedBuildId))
    return pending("missing_resolved_build");
  const buildId = detail.resolvedBuildId;
  const releaseList = input.releaseList;
  if (!releaseList || !releaseList.ok)
    return pending("release_list_unavailable");
  if (!releaseList.complete) return pending("release_list_incomplete");
  if (releaseList.items.some((release) => release.product !== input.productId))
    return pending("release_list_mismatch");
  const candidates = releaseList.items.filter(
    (release) =>
      release.product === input.productId && release.buildIds.includes(buildId),
  );
  if (candidates.length === 0) {
    // 只有完整的正式记录明确指向其他构建时才显示未关联。没有记录本身并非反证。
    const known =
      releaseList.items.length > 0 &&
      releaseList.items.every(
        (release) =>
          isConfirmedFormalRelease(release, input.productId, input.today) &&
          release.buildIds.length > 0 &&
          release.buildIds.every(isPositiveBuildId),
      );
    if (!known) return pending("release_not_found");
    for (const listed of releaseList.items) {
      const evidence = input.releaseDetails?.get(listed.id);
      if (!evidence?.ok) return pending("release_detail_unavailable");
      if (!sameRelease(listed, evidence.detail, input.productId))
        return pending("release_detail_mismatch");
    }
    return result("unlinked", "release_not_found");
  }
  const details = input.releaseDetails;
  let unavailable = false;
  let mismatch = false;
  const formal: ReleaseDetail[] = [];
  for (const candidate of candidates) {
    const evidence = details?.get(candidate.id);
    if (!evidence || !evidence.ok) {
      unavailable = true;
      continue;
    }
    if (!sameRelease(candidate, evidence.detail, input.productId)) {
      mismatch = true;
      continue;
    }
    if (isConfirmedFormalRelease(evidence.detail, input.productId, input.today))
      formal.push(evidence.detail);
  }
  if (unavailable) return pending("release_detail_unavailable");
  if (mismatch) return pending("release_detail_mismatch");
  if (formal.length === 0) return pending("release_not_published");
  const chosen = sortedFormal(formal)[0]!;
  return result("verified", "release_verified", {
    releaseId: chosen.id,
    releaseName: chosen.name,
    resolvedBuildId: buildId,
  });
}

function sortedFormal(rows: readonly ReleaseDetail[]): ReleaseDetail[] {
  return [...rows].sort((left, right) => left.id - right.id);
}
