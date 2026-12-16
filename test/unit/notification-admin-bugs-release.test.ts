import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Native browser module.
import { renderBugsPage } from "../../web/notification-admin-bugs.js";
import { deadlineDocument } from "../helpers/task-deadline-dom.ts";

afterEach(() => vi.unstubAllGlobals());

describe("通知管理 Bug 页发布核对展示", () => {
  it("逐条显示已核实/未关联/待核实与汇总，保留原反馈人诊断且不显示已验收/已送达", async () => {
    const root = deadlineDocument();
    const data = {
      mode: "send",
      releaseDisabled: true,
      products: [{ id: 42, name: "离线产品" }],
      launches: [],
      gaps: [],
      completeness: "complete",
      releaseSummary: { total: 3, verified: 1, unlinked: 1, pending: 1 },
      bugs: [
        {
          bugId: 101,
          productId: 42,
          productName: "离线产品",
          status: "resolved",
          moduleName: "列表",
          title: "脱敏标题甲",
          hasStructuredFeedback: true,
          feedbackByTokens: [
            {
              rawToken: "alice",
              status: "resolved",
              resolvedAccount: "alice",
              mappingStatus: "approved",
              grantApproved: true,
              minimalDisclosureApproved: false,
              productAllowed: true,
              deliveryState: "pending",
              reasonCode: "recipient_scenario_denied",
            },
          ],
          releaseCheck: {
            status: "verified",
            label: "已核实",
            reasonCode: "release_verified",
            releaseId: 501,
            releaseName: "正式版本甲",
            resolvedBuildId: 3001,
          },
        },
        {
          bugId: 102,
          productId: 42,
          productName: "离线产品",
          status: "resolved",
          moduleName: "列表",
          title: "脱敏标题乙",
          hasStructuredFeedback: false,
          feedbackByTokens: [{ rawToken: "", status: "missing" }],
          releaseCheck: {
            status: "unlinked",
            label: "未关联",
            reasonCode: "release_not_published",
          },
        },
        {
          bugId: 103,
          productId: 42,
          productName: "离线产品",
          status: "active",
          moduleName: "列表",
          title: "脱敏标题丙",
          hasStructuredFeedback: false,
          feedbackByTokens: [{ rawToken: "", status: "missing" }],
          releaseCheck: {
            status: "pending",
            label: "待核实",
            reasonCode: "missing_resolved_build",
          },
        },
      ],
    };
    const ctx = {
      catalog: {
        users: [],
        products: [{ id: 42, name: "离线产品" }],
        modules: [],
      },
      current: () => true,
      request: vi.fn(async () => data),
    };
    await renderBugsPage(root, ctx);
    const text = root.text;
    expect(ctx.request).toHaveBeenCalledWith("bugs");
    expect(text).toContain("发布核对");
    expect(text).toContain("已核实 1");
    expect(text).toContain("修复构建 #3001");
    expect(text).toContain("未关联 1");
    expect(text).toContain("待核实 1");
    expect(text).toContain("已核实");
    expect(text).toContain("未关联");
    expect(text).toContain("待核实");
    expect(text).toContain("正式版本甲");
    expect(text).toContain("脱敏标题甲");
    expect(text).toContain("alice");
    expect(text).toContain("已识别");
    expect(text).toContain("BUG 通知授权 已批准");
    expect(text).toContain("待发送");
    expect(text).toContain("D1 待确认");
    expect(text).not.toMatch(/已验收|已送达/u);
  });
});

it("CR-026 发布核对按完整筛选结果分页，可到达第 51 条并保留全量计数", async () => {
  const root = deadlineDocument();
  const all = (tag: string) => {
    const nodes = [root];
    for (const node of nodes) nodes.push(...node.children);
    return nodes.filter((n) => n.tag === tag);
  };
  const request = vi.fn(async () => ({
    mode: "dry-run",
    products: [{ id: 42, name: "产品甲" }],
    releaseDisabled: true,
    launches: [],
    gaps: [],
    completeness: "complete",
    bugs: Array.from({ length: 51 }, (_, i) => ({
      bugId: 100 + i,
      productId: 42,
      productName: "产品甲",
      status: "resolved",
      title: "脱敏" + i,
      feedbackByTokens: [],
      hasStructuredFeedback: false,
      releaseCheck: { status: "pending" },
    })),
  }));
  await renderBugsPage(root, {
    catalog: { users: [], products: [], modules: [] },
    current: () => true,
    request,
  });
  expect(root.text).toContain("共 51 条");
  expect(root.text).not.toContain("#150");
  for (let i = 0; i < 2; i++)
    all("button")
      .find((n) => n.text.trim() === "下一页")!
      .dispatchEvent(new Event("click"));
  expect(root.text).toContain("#150");
  expect(root.text).not.toContain("#100");
  expect(request).toHaveBeenCalledTimes(1);
});
