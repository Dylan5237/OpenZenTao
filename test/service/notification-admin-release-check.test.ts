import { describe, expect, it, vi } from "vitest";
import { civilDate } from "../../src/core/calendar.ts";
import { teamConfigSchema } from "../../src/core/config.ts";
import type { RecipientGrantStore } from "../../src/core/store/recipient-grant-store.ts";
import {
  notificationBugDiagnostics,
  type ReporterNotifications,
} from "../../src/services/notification-admin-views.ts";
import { mockReadClient } from "../contract/read-fixture.ts";

interface FakeBug {
  id: number;
  product?: number;
  status?: string;
  title?: string;
  module?: number;
  feedbackBy?: string | null;
  deleted?: boolean;
  detail?: {
    product?: number;
    status?: string;
    resolution?: string;
    resolvedBuild?: unknown;
    feedbackBy?: string | null;
    deleted?: boolean;
  };
}

interface FakeRelease {
  id: number;
  name?: string;
  product?: number;
  status?: string;
  deleted?: boolean;
  releasedDate?: string | null;
  buildIds?: number[];
  detail?: {
    product?: number;
    name?: string;
    status?: string;
    deleted?: boolean;
    releasedDate?: string | null;
    buildIds?: number[];
  };
}

interface FakeState {
  bugs: FakeBug[];
  releases: FakeRelease[];
  bugListCalls: number;
  bugDetailCalls: number[];
  releaseListCalls: number;
  releaseDetailCalls: number[];
  faults: {
    bugList?: number;
    bugDetail?: Record<number, number>;
    releaseList?: number;
    releaseTruncated?: boolean;
    releaseDetail?: Record<number, number>;
  };
}

const todayClock = () => Date.parse("2026-12-16T02:00:00Z");

function releaseRow(release: FakeRelease, buildId: number | undefined) {
  const builds = (release.buildIds ?? []).map((id) => ({
    id,
    name: "构建名称",
  }));
  return {
    id: release.id,
    name: release.name ?? "正式版本",
    product: release.product ?? 42,
    date: "2026-12-01",
    releasedDate:
      release.releasedDate === undefined ? "2026-12-10" : release.releasedDate,
    status: release.status ?? "normal",
    deleted: release.deleted ?? false,
    build: buildId === undefined ? "" : { id: buildId, name: "构建名称" },
    builds,
  };
}

function router(state: FakeState) {
  return (url: URL): Response => {
    const path = url.pathname.replace(/^\/zentao/u, "");
    if (path === "/api.php/v2/users") {
      return Response.json({
        total: 2,
        users: [
          {
            id: 1,
            account: "alice",
            realname: "爱丽丝",
            dept: 0,
            role: "dev",
            pinyin: "",
            deleted: false,
          },
          {
            id: 2,
            account: "bob",
            realname: "鲍勃",
            dept: 0,
            role: "dev",
            pinyin: "",
            deleted: false,
          },
        ],
      });
    }
    const bugList = /^\/api\.php\/v1\/products\/(\d+)\/bugs$/u.exec(path);
    if (bugList) {
      state.bugListCalls++;
      if (state.faults.bugList !== undefined)
        return Response.json({}, { status: state.faults.bugList });
      const productId = Number(bugList[1]);
      const rows = state.bugs.filter(
        (bug) => (bug.product ?? 42) === productId,
      );
      return Response.json({
        page: 1,
        limit: 100,
        total: rows.length,
        bugs: rows.map((bug) => ({
          id: bug.id,
          product: bug.product ?? 42,
          module: bug.module ?? 7,
          title: bug.title ?? "示例标题",
          status: bug.status ?? "resolved",
          severity: 3,
          feedbackBy: bug.feedbackBy ?? "",
          deleted: bug.deleted ?? false,
          // 列表中的构建字段是名称，不能用于发布关联。
          resolvedBuild: "构建名称",
          openedDate: "2026-12-03 10:00:01",
        })),
      });
    }
    const bugDetail = /^\/api\.php\/v1\/bugs\/(\d+)$/u.exec(path);
    if (bugDetail) {
      const id = Number(bugDetail[1]);
      state.bugDetailCalls.push(id);
      const fault = state.faults.bugDetail?.[id];
      if (fault !== undefined) return Response.json({}, { status: fault });
      const bug = state.bugs.find((candidate) => candidate.id === id);
      if (!bug) return new Response(null, { status: 404 });
      const detail = bug.detail ?? {};
      return Response.json({
        id: bug.id,
        product: detail.product ?? bug.product ?? 42,
        status: detail.status ?? bug.status ?? "resolved",
        resolution: detail.resolution ?? "fixed",
        resolvedBuild:
          detail.resolvedBuild !== undefined
            ? detail.resolvedBuild
            : { id: "3001", title: "构建一" },
        feedbackBy:
          detail.feedbackBy === undefined
            ? (bug.feedbackBy ?? null)
            : detail.feedbackBy,
        deleted: detail.deleted ?? bug.deleted ?? false,
      });
    }
    const releaseList = /^\/api\.php\/v1\/products\/(\d+)\/releases$/u.exec(
      path,
    );
    if (releaseList) {
      state.releaseListCalls++;
      if (state.faults.releaseList !== undefined)
        return Response.json({}, { status: state.faults.releaseList });
      const matched = state.releases;
      const rows = matched.flatMap((release) => {
        const buildIds = release.buildIds ?? [];
        return buildIds.length === 0
          ? [releaseRow(release, undefined)]
          : buildIds.map((buildId) => releaseRow(release, buildId));
      });
      return Response.json({
        page: 1,
        limit: 100,
        total: state.faults.releaseTruncated ? rows.length + 1 : rows.length,
        releases: rows,
      });
    }
    const releaseDetail = /^\/api\.php\/v1\/releases\/(\d+)$/u.exec(path);
    if (releaseDetail) {
      const id = Number(releaseDetail[1]);
      state.releaseDetailCalls.push(id);
      const fault = state.faults.releaseDetail?.[id];
      if (fault !== undefined) return Response.json({}, { status: fault });
      const release = state.releases.find((candidate) => candidate.id === id);
      if (!release) return new Response(null, { status: 404 });
      const detail = release.detail ?? {};
      const buildIds = detail.buildIds ?? release.buildIds ?? [];
      const base = releaseRow(
        {
          ...release,
          ...detail,
          buildIds,
        },
        buildIds[0],
      );
      return Response.json(
        { ...base, name: detail.name ?? release.name ?? "正式版本" },
        { status: 200 },
      );
    }
    return new Response(null, { status: 404 });
  };
}

async function diagnose(
  state: FakeState,
  options: {
    delivery?: (productId: number, bugId: number) => ReporterNotifications;
    products?: number[];
  } = {},
) {
  const { client } = mockReadClient(router(state));
  const grants = { list: () => [] } as unknown as RecipientGrantStore;
  const scope = {
    client,
    account: "alice",
    instanceId: "primary",
    team: teamConfigSchema.parse({
      products: { "42": { name: "离线产品", state: "runtime" } },
      modules: { "42:7": { name: "列表" } },
    }),
    timezone: "Asia/Shanghai",
    clock: todayClock,
    isAuthorized: () => true,
  };
  const result = await notificationBugDiagnostics(
    scope,
    { mode: "send", products: options.products ?? [42] },
    [],
    grants,
    options.delivery ?? (() => []),
    () => undefined,
  );
  return result;
}

const resolved = (id: number, detail: FakeBug["detail"]): FakeBug => ({
  id,
  status: "resolved",
  feedbackBy: "alice",
  detail,
});

describe("CR-026 通知管理 Bug 发布核对", () => {
  it("逐条核对同产品正式发布与详情正整数构建，保留反馈人授权与受理结果且继续停发", async () => {
    const state: FakeState = {
      bugs: [
        resolved(101, {
          resolvedBuild: { id: 3001, title: "构建名称" },
        }),
        resolved(102, {
          resolvedBuild: { id: "3001", title: "构建名称" },
        }),
        resolved(103, {
          resolvedBuild: { id: 3002, title: "构建名称" },
        }),
      ],
      releases: [
        {
          id: 501,
          name: "正式版本甲",
          releasedDate: "2026-12-10",
          buildIds: [3001],
        },
        {
          id: 502,
          name: "正式版本乙",
          releasedDate: "2026-12-10",
          buildIds: [3002],
        },
      ],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: {},
    };
    const result = await diagnose(state, {
      delivery: () => [
        {
          scopeKey: "primary:product:42",
          bugId: 101,
          recipientAccount: "alice",
          eventType: "accepted",
          state: "accepted",
          outboxId: null,
          releaseId: null,
          updatedAt: 0,
        },
      ],
    });
    expect(result.releaseDisabled).toBe(true);
    expect(result.completeness).toBe("complete");
    expect(result.gaps).toEqual([]);
    expect(result.releaseSummary).toEqual({
      total: 3,
      verified: 3,
      unlinked: 0,
      pending: 0,
    });
    expect(result.bugs).toEqual([
      expect.objectContaining({
        bugId: 103,
        releaseCheck: expect.objectContaining({
          status: "verified",
          label: "已核实",
          releaseId: 502,
        }),
      }),
      expect.objectContaining({
        bugId: 102,
        releaseCheck: expect.objectContaining({
          status: "verified",
          label: "已核实",
          releaseId: 501,
        }),
      }),
      expect.objectContaining({
        bugId: 101,
        title: "示例标题",
        feedbackByTokens: [
          expect.objectContaining({
            rawToken: "alice",
            resolvedAccount: "alice",
            grantApproved: false,
            deliveryState: "accepted",
          }),
        ],
        releaseCheck: expect.objectContaining({
          status: "verified",
          label: "已核实",
          releaseId: 501,
          releaseName: "正式版本甲",
          resolvedBuildId: 3001,
        }),
      }),
    ]);
    expect(JSON.stringify(result)).not.toMatch(/已验收|已送达/u);
  });

  it.each([
    ["构建名", { resolvedBuild: { id: "build-alpha", title: "构建名称" } }],
    ["trunk", { resolvedBuild: { id: "trunk", title: "主干" } }],
    ["缺失构建", { resolvedBuild: null }],
    ["未修复", { resolution: "wontfix" }],
  ])("%s 标待核实，不当作未关联", async (_label, detail) => {
    const result = await diagnose({
      bugs: [resolved(101, detail)],
      releases: [{ id: 501, name: "正式版本甲", buildIds: [3001] }],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: {},
    });
    expect(result.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
      label: "待核实",
    });
    expect(result.releaseSummary).toMatchObject({ verified: 0, pending: 1 });
  });

  it.each([
    ["状态 wait", { status: "wait" }],
    ["状态 fail", { status: "fail" }],
    ["状态 terminate", { status: "terminate" }],
    ["已删除", { deleted: true }],
    ["发布日期缺失", { releasedDate: null }],
    ["发布日期未来", { releasedDate: "2026-12-17" }],
  ])("%s 的发布缺少有效正式发布证据，标待核实", async (_label, change) => {
    const result = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [
        {
          id: 501,
          name: "候选中非正式版本",
          buildIds: [3001],
          ...change,
        },
      ],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: {},
    });
    expect(result.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
      label: "待核实",
    });
    expect(JSON.stringify(result)).not.toContain("候选中非正式版本");
  });

  it("列表、明细、构建和权限缺口保留 gaps 且不泄露受限发布编号或名称", async () => {
    const listFailure = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [{ id: 501, name: "受限发布名称", buildIds: [3001] }],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: { releaseList: 403 },
    });
    expect(listFailure.completeness).toBe("partial");
    expect(listFailure.gaps).toEqual([
      expect.objectContaining({ source: "releases:42" }),
    ]);
    expect(listFailure.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
      label: "待核实",
    });
    expect(JSON.stringify(listFailure)).not.toMatch(/受限发布名称|501/u);

    const truncated = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [{ id: 501, name: "受限发布名称", buildIds: [3001] }],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: { releaseTruncated: true },
    });
    expect(truncated.completeness).toBe("partial");
    expect(truncated.gaps).toEqual([
      expect.objectContaining({ source: "releases:42" }),
    ]);
    expect(truncated.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
    });

    const detailFailure = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [{ id: 501, name: "正式版本", buildIds: [3001] }],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: { bugDetail: { 101: 403 } },
    });
    expect(detailFailure.completeness).toBe("partial");
    expect(detailFailure.gaps).toEqual([
      expect.objectContaining({ source: "bug:101" }),
    ]);
    expect(detailFailure.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
    });

    const releaseDetailFailure = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [{ id: 501, name: "受限发布名称", buildIds: [3001] }],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: { releaseDetail: { 501: 403 } },
    });
    expect(releaseDetailFailure.completeness).toBe("partial");
    expect(releaseDetailFailure.gaps).toEqual([
      expect.objectContaining({ source: "releases:42" }),
    ]);
    expect(releaseDetailFailure.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
    });
    expect(JSON.stringify(releaseDetailFailure)).not.toMatch(
      /受限发布名称|501/u,
    );
  });

  it("跨产品、明细与列表不一致以及未来或缺失发布日期都不能已核实", async () => {
    const crossProduct = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [
        {
          id: 501,
          name: "其他产品发布名称",
          product: 43,
          buildIds: [3001],
        },
      ],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: {},
    });
    expect(crossProduct.completeness).toBe("partial");
    expect(crossProduct.gaps).toEqual([
      expect.objectContaining({ source: "releases:42" }),
    ]);
    expect(crossProduct.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
    });
    expect(JSON.stringify(crossProduct)).not.toMatch(/其他产品发布名称|43/u);

    const mismatch = await diagnose({
      bugs: [resolved(101, { resolvedBuild: { id: "3001" } })],
      releases: [
        {
          id: 501,
          name: "正式版本",
          buildIds: [3001],
          detail: { buildIds: [3002] },
        },
      ],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: {},
    });
    expect(mismatch.completeness).toBe("partial");
    expect(mismatch.gaps).toEqual([
      expect.objectContaining({ source: "releases:42" }),
    ]);
    expect(mismatch.bugs[0]?.releaseCheck).toMatchObject({
      status: "pending",
    });
  });
});

it("CR-026 同产品未命中构建只核实一次全量发布证据，每条 Bug 仍分别判断", async () => {
  const state: FakeState = {
    bugs: [
      ...Array.from({ length: 60 }, (_, i) =>
        resolved(100 + i, { resolvedBuild: { id: i < 30 ? 3001 : 3002 } }),
      ),
      resolved(201, { status: "active", resolvedBuild: { id: 3001 } }),
      resolved(202, { resolution: "wontfix", resolvedBuild: { id: 3001 } }),
    ],
    releases: Array.from({ length: 20 }, (_, i) => ({
      id: 501 + i,
      buildIds: [4001 + i],
    })),
    bugListCalls: 0,
    bugDetailCalls: [],
    releaseListCalls: 0,
    releaseDetailCalls: [],
    faults: {},
  };
  const dates = vi.spyOn(civilDate, "safeParse");
  try {
    const result = await diagnose(state);
    expect(result.releaseSummary).toEqual({
      total: 62,
      verified: 0,
      unlinked: 60,
      pending: 2,
    });
    expect(state.bugDetailCalls).toHaveLength(62);
    expect(state.releaseDetailCalls).toHaveLength(20);
    // 只统计正式发布日期，避免把其他日期字段的校验计入性能断言。
    expect(
      dates.mock.calls.filter(([value]) => value === "2026-12-10").length,
    ).toBeLessThanOrEqual(20);
  } finally {
    dates.mockRestore();
  }
});

it("CR-026 每个纳管产品按完整集合核对，较早的已发布 Bug 不能被最近 50 条挤掉", async () => {
  const state: FakeState = {
    bugs: Array.from({ length: 63 }, (_, i) =>
      resolved(100 + i, { resolvedBuild: i === 0 ? { id: 3001 } : null }),
    ),
    releases: [{ id: 501, name: "发布甲", buildIds: [3001] }],
    bugListCalls: 0,
    bugDetailCalls: [],
    releaseListCalls: 0,
    releaseDetailCalls: [],
    faults: {},
  };
  const result = await diagnose(state);
  expect(result.releaseSummary).toEqual({
    total: 63,
    verified: 1,
    unlinked: 0,
    pending: 62,
  });
  expect(result.bugs.at(-1)).toMatchObject({
    bugId: 100,
    releaseCheck: { status: "verified", releaseId: 501 },
  });
  expect(state.releaseDetailCalls).toEqual([501]);
  expect(result.releaseDisabled).toBe(true);
});

it.each([
  ["缺少明细权限", 403, undefined, "pending"],
  ["明细另有本次修复构建", undefined, [3001], "pending"],
  ["明细也只含其他构建", undefined, [4001], "unlinked"],
] as const)(
  "CR-026 列表只含其他构建，%s",
  async (_case, status, builds, expected) => {
    const state: FakeState = {
      bugs: [
        resolved(101, { resolvedBuild: { id: 3001 } }),
        resolved(102, { resolvedBuild: { id: 3001 } }),
      ],
      releases: [
        {
          id: 501,
          name: "待验证记录",
          buildIds: [4001],
          ...(builds && { detail: { buildIds: [...builds] } }),
        },
      ],
      bugListCalls: 0,
      bugDetailCalls: [],
      releaseListCalls: 0,
      releaseDetailCalls: [],
      faults: status ? { releaseDetail: { 501: status } } : {},
    };
    const result = await diagnose(state);
    expect(result.bugs.map((bug) => bug.releaseCheck)).toEqual([
      expect.objectContaining({ status: expected }),
      expect.objectContaining({ status: expected }),
    ]);
    expect(JSON.stringify(result)).not.toContain("待验证记录");
    expect(state.releaseDetailCalls).toEqual([501]);
    expect(result.completeness).toBe(
      expected === "pending" ? "partial" : "complete",
    );
    expect(result.releaseDisabled).toBe(true);
  },
);
