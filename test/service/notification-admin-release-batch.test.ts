import { describe, expect, it, vi } from "vitest";
import { createZentaoReadClient } from "../../src/api/client.ts";
import { teamConfigSchema } from "../../src/core/config.ts";
import type { RecipientGrantStore } from "../../src/core/store/recipient-grant-store.ts";
import { notificationBugDiagnostics } from "../../src/services/notification-admin-views.ts";

vi.unmock("../../src/api/internal/database-query.ts");

const clock = () => Date.parse("2026-12-16T02:00:00Z");

describe("CR-026 发布核对复用同一数据库投影", () => {
  it("多条 Bug 详情与发布明细只读取各投影一次，不逐条请求外部接口", async () => {
    const parts: string[] = [];
    const paths: string[] = [];
    const payloadFor = (part: string) => {
      if (part === "directory")
        return {
          users: [
            {
              id: 1,
              account: "alice",
              realname: "爱丽丝",
              role: "dev",
              dept: 0,
              pinyin: "",
              deleted: false,
            },
          ],
          departments: [],
        };
      if (part === "catalog")
        return {
          products: [
            { id: 42, name: "离线产品", status: "normal", deleted: false },
          ],
          productScopes: [{ id: 42 }],
          projectScopes: [],
          taskScopes: [],
          teamScopes: [],
          incomplete: [],
          projectBindings: [],
          projects: [],
          executions: [],
          teams: [],
          modules: [],
        };
      if (part === "bugs")
        return {
          bugs: [101, 102, 103].map((id) => ({
            id,
            product: 42,
            module: 7,
            status: "resolved",
            title: "示例标题",
            feedbackBy: "alice",
            deleted: false,
            openedDate: "2026-12-03 10:00:01",
          })),
          projectBugs: [],
          incomplete: [],
          projectIncomplete: [],
          details: [
            {
              id: 101,
              product: 42,
              status: "resolved",
              resolution: "fixed",
              resolvedBuild: { id: "3001", title: "构建一" },
              feedbackBy: "alice",
              deleted: false,
            },
            {
              id: 102,
              product: 42,
              status: "resolved",
              resolution: "fixed",
              resolvedBuild: { id: 3002, title: "构建二" },
              feedbackBy: "alice",
              deleted: false,
            },
            {
              id: 103,
              product: 42,
              status: "resolved",
              resolution: "fixed",
              resolvedBuild: { id: "build-alpha", title: "构建名" },
              feedbackBy: "alice",
              deleted: false,
            },
          ],
        };
      if (part === "releases")
        return {
          releases: [3001, 3002].map((buildId) => ({
            id: 501,
            name: "正式版本甲",
            product: 42,
            date: "2026-12-01",
            releasedDate: "2026-12-10",
            status: "normal",
            deleted: false,
            build: { id: buildId, name: "构建" },
            builds: [
              { id: 3001, name: "构建一" },
              { id: 3002, name: "构建二" },
            ],
          })),
          details: [
            {
              id: 501,
              name: "正式版本甲",
              product: 42,
              date: "2026-12-01",
              releasedDate: "2026-12-10",
              status: "normal",
              deleted: false,
              build: "",
              builds: [
                { id: 3001, name: "构建一" },
                { id: 3002, name: "构建二" },
              ],
            },
          ],
          incomplete: [],
        };
      if (part === "check") return {};
      throw new Error("unexpected part " + part);
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        paths.push(url.pathname);
        if (url.pathname !== "/api.php/v2/my/bztquery")
          throw new Error("unexpected endpoint " + url.pathname);
        const part = url.searchParams.get("part") ?? "";
        parts.push(part);
        return Response.json({
          version: 1,
          part,
          account: "alice",
          viewer: 1,
          revision: "a".repeat(64),
          complete: true,
          payload: payloadFor(part),
        });
      }),
    );
    try {
      const client = createZentaoReadClient({
        baseUrl: "https://zentao.invalid",
        account: "alice",
        token: "offline-token",
        clock,
        logSink: () => {},
      });
      const grants = { list: () => [] } as unknown as RecipientGrantStore;
      const result = await notificationBugDiagnostics(
        {
          client,
          account: "alice",
          instanceId: "primary",
          team: teamConfigSchema.parse({
            products: { "42": { name: "离线产品", state: "runtime" } },
            modules: { "42:7": { name: "列表" } },
          }),
          timezone: "Asia/Shanghai",
          clock,
          isAuthorized: () => true,
        },
        { mode: "dry-run", products: [42] },
        [],
        grants,
        () => [],
        () => undefined,
      );
      expect(result.completeness).toBe("complete");
      expect(result.gaps).toEqual([]);
      expect(result.releaseSummary).toEqual({
        total: 3,
        verified: 2,
        unlinked: 0,
        pending: 1,
      });
      expect(
        result.bugs.map((bug) => [
          (bug as { bugId: number }).bugId,
          (bug as { releaseCheck: { status: string } }).releaseCheck.status,
        ]),
      ).toEqual([
        [103, "pending"],
        [102, "verified"],
        [101, "verified"],
      ]);
      expect(parts.filter((part) => part === "bugs")).toHaveLength(1);
      expect(parts.filter((part) => part === "releases")).toHaveLength(1);
      expect(parts.filter((part) => part === "catalog")).toHaveLength(1);
      expect(parts.filter((part) => part === "directory")).toHaveLength(1);
      expect(parts.filter((part) => part === "check")).toHaveLength(1);
      expect(paths.every((path) => path === "/api.php/v2/my/bztquery")).toBe(
        true,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
