import { describe, expect, it } from "vitest";
import { releaseDetailDto } from "../../src/core/dto/release.ts";
import {
  evaluateBugReleaseCheck,
  isConfirmedFormalRelease,
} from "../../src/domain/bug-release-check.ts";

const today = "2026-12-16";
const detail = {
  id: 101,
  product: 42,
  status: "resolved",
  resolution: "fixed",
  resolvedBuildId: 3001,
  deleted: false,
} as const;
const release = (overrides: Record<string, unknown> = {}) => ({
  id: 501,
  name: "正式版本",
  product: 42,
  date: "2026-12-01",
  releasedDate: "2026-12-10",
  status: "normal",
  deleted: false,
  buildIds: [3001],
  ...overrides,
});
const detailMap = (value: unknown, ok = true) =>
  new Map([
    [501, ok ? { ok: true as const, detail: value } : { ok: false as const }],
  ]);

describe("CR-026 正式发布核对", () => {
  it("同产品修复构建出现在未删除正常发布且明细一致时已核实", () => {
    expect(isConfirmedFormalRelease(release(), 42, today)).toBe(true);
    expect(
      evaluateBugReleaseCheck({
        bugId: 101,
        productId: 42,
        listedStatus: "resolved",
        bugListComplete: true,
        detail,
        releaseList: { ok: true, complete: true, items: [release() as never] },
        releaseDetails: detailMap(release()) as never,
        today,
      }),
    ).toMatchObject({
      status: "verified",
      label: "已核实",
      releaseId: 501,
      releaseName: "正式版本",
      resolvedBuildId: 3001,
    });
  });

  it.each([
    ["状态非正常", { status: "wait" }],
    ["终止", { status: "terminate" }],
    ["已删除", { deleted: true }],
    ["发布日期缺失", { releasedDate: null }],
    ["无效日历日期", { releasedDate: "2026-02-30" }],
    ["发布日期在未来", { releasedDate: "2026-12-17" }],
  ])("%s 时证据待核实，不能以计划日期或状态替代发布日期", (_label, change) => {
    const item = release(change);
    expect(isConfirmedFormalRelease(item, 42, today)).toBe(false);
    expect(
      evaluateBugReleaseCheck({
        bugId: 101,
        productId: 42,
        listedStatus: "resolved",
        bugListComplete: true,
        detail,
        releaseList: { ok: true, complete: true, items: [item as never] },
        releaseDetails: detailMap(item) as never,
        today,
      }),
    ).toMatchObject({ status: "pending", label: "待核实" });
  });

  it.each([
    ["构建缺失", { ...detail, resolvedBuildId: null }],
    ["构建为主干", { ...detail, resolvedBuildId: "trunk" }],
    ["未修复", { ...detail, resolution: "wontfix" }],
  ])("%s 时标待核实而不是未关联", (_label, bug) => {
    expect(
      evaluateBugReleaseCheck({
        bugId: 101,
        productId: 42,
        listedStatus: "resolved",
        bugListComplete: true,
        detail: bug as never,
        releaseList: { ok: true, complete: true, items: [release() as never] },
        releaseDetails: detailMap(release()) as never,
        today,
      }),
    ).toMatchObject({ status: "pending", label: "待核实" });
  });

  it("列表、明细、权限或范围有缺口时保留待核实", () => {
    for (const evidence of [
      { bugListComplete: false },
      { detail: undefined, detailFailed: true },
      { releaseList: { ok: false, complete: false, items: [] } },
      { releaseList: { ok: true, complete: false, items: [release()] } },
      { releaseDetails: new Map() },
      { releaseDetails: detailMap(release(), false) },
      {
        releaseList: {
          ok: true,
          complete: true,
          items: [release({ product: 43 })],
        },
      },
    ]) {
      expect(
        evaluateBugReleaseCheck({
          bugId: 101,
          productId: 42,
          listedStatus: "resolved",
          bugListComplete: true,
          detail,
          releaseList: {
            ok: true,
            complete: true,
            items: [release() as never],
          },
          releaseDetails: detailMap(release()) as never,
          today,
          ...evidence,
        } as never),
      ).toMatchObject({ status: "pending", label: "待核实" });
    }
  });

  it("空发布、构建缺失或 Bug 已重新激活均缺少证据。完整的正式发布只含其他构建时才算未关联", () => {
    const check = (rows: ReturnType<typeof release>[], status = "resolved") =>
      evaluateBugReleaseCheck({
        bugId: 101,
        productId: 42,
        listedStatus: status,
        bugListComplete: true,
        detail: { ...detail, status },
        releaseList: { ok: true, complete: true, items: rows as never },
        releaseDetails: detailMap(rows[0]) as never,
        today,
      });
    expect(check([]).status).toBe("pending");
    expect(check([release({ buildIds: [] })]).status).toBe("pending");
    expect(check([release({ buildIds: [4001] })]).status).toBe("unlinked");
    expect(check([release()], "active").status).toBe("pending");
  });

  it.each([
    [3001, "normal", "release_detail_unavailable"],
    [4001, "normal", "release_detail_mismatch"],
    [4001, "wait", "release_not_found"],
  ] as const)(
    "多项证据异常时保留构建 %i、发布 %s 的核对原因",
    (resolvedBuildId, status, reasonCode) => {
      const first = releaseDetailDto.parse({
        ...release(),
        build: { id: 3001 },
      });
      const second = { ...first, id: 502, status };
      expect(
        evaluateBugReleaseCheck({
          bugId: 101,
          productId: 42,
          bugListComplete: true,
          detail: { ...detail, resolvedBuildId },
          releaseList: { ok: true, complete: true, items: [first, second] },
          releaseDetails: new Map([
            [first.id, { ok: true, detail: { ...first, name: "版本不一致" } }],
          ]),
          today,
        }),
      ).toMatchObject({ status: "pending", reasonCode });
    },
  );

  it("列表与详情不一致时标待核实", () => {
    expect(
      evaluateBugReleaseCheck({
        bugId: 101,
        productId: 42,
        listedStatus: "resolved",
        bugListComplete: true,
        detail,
        releaseList: { ok: true, complete: true, items: [release() as never] },
        releaseDetails: detailMap(release({ status: "wait" })) as never,
        today,
      }),
    ).toMatchObject({ status: "pending", label: "待核实" });
  });
});
