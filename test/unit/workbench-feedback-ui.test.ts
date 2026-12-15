import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Native browser module.
import * as feedback from "../../web/workbench-feedback.js";
// @ts-expect-error Native browser module.
import { createPortalSession } from "../../web/app.js";

const identity = {
  account: "designer",
  serverMode: true,
  workbenchFeedback: true,
  csrfToken: "csrf",
  roles: [{ id: "DS", actions: [] }],
};

describe("工作台标注反馈", () => {
  it("只响应明确的组合键提交，中文输入法确认选词和普通换行不提交", () => {
    const enter = { key: "Enter", ctrlKey: true };
    expect(feedback.feedbackSubmitKey(enter)).toBe(true);
    expect(feedback.feedbackSubmitKey({ key: "Enter", metaKey: true })).toBe(
      true,
    );
    expect(feedback.feedbackSubmitKey({ ...enter, isComposing: true })).toBe(
      false,
    );
    expect(feedback.feedbackSubmitKey({ ...enter, repeat: true })).toBe(false);
    expect(feedback.feedbackSubmitKey({ key: "Enter" })).toBe(false);
    expect(feedback.feedbackSubmitKey({ ...enter, key: "v" })).toBe(false);
  });

  it("只开放给明确授权的本人集中会话", () => {
    expect(feedback.feedbackEnabled(identity)).toBe(true);
    for (const other of [
      null,
      { ...identity, account: "" },
      { ...identity, csrfToken: "" },
      { ...identity, serverMode: false },
      { ...identity, workbenchFeedback: "true" },
    ])
      expect(feedback.feedbackEnabled(other)).toBe(false);
  });

  it("图标取父按钮，仅提取结构和整数坐标，不读取业务内容", () => {
    const body = { localName: "body", parentElement: { localName: "html" } };
    const button = {
      localName: "button",
      parentElement: { localName: "dialog", parentElement: body },
      previousElementSibling: {
        localName: "span",
        previousElementSibling: { localName: "button" },
      },
      id: "story-1234",
      className: "secret",
      value: "private",
      get textContent() {
        throw new Error("不可读取正文");
      },
      getBoundingClientRect: () => ({
        x: 5.8,
        y: 7.3,
        width: 120,
        height: 31.9,
      }),
    };
    expect(
      feedback.feedbackTarget(
        { localName: "svg", parentElement: button },
        728,
        600,
      ),
    ).toEqual({
      tag: "button",
      selector: "html>body>dialog:nth-of-type(1)>button:nth-of-type(2)",
      rect: [6, 7, 120, 32],
      viewport: [728, 600],
    });
  });

  it("深层元素只保留完整结构段，重选后更新提交编号", () => {
    let parent: object = { localName: "body" };
    for (let depth = 0; depth < 40; depth++)
      parent = { localName: "div", parentElement: parent };
    const target = feedback.feedbackTarget(
      {
        localName: "input",
        parentElement: parent,
        getBoundingClientRect: () => ({ x: -2, y: 2, width: 8, height: 9 }),
      },
      1366,
      768,
    );
    expect(target.selector.length).toBeLessThanOrEqual(500);
    expect(target.selector).toMatch(
      /^(div:nth-of-type\(1\)>)+input:nth-of-type\(1\)$/,
    );
    const draft = feedback.createFeedbackDraft();
    const value = "字".repeat(1000);
    const body = draft("设计进展", value, target);
    expect(body).toEqual({
      id: expect.any(String),
      kind: "element",
      page: "设计进展",
      message: value,
      target,
    });
    expect(draft("设计进展", value, target)).toEqual(body);
    expect(draft("设计进展", value).id).not.toBe(body.id);
  });

  it("整页省略元素，重试保留编号，修改意见后分配新编号", () => {
    const draft = feedback.createFeedbackDraft();
    const first = draft("首页", "  间距过小  ");
    expect(first).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      kind: "page",
      page: "首页",
      message: "间距过小",
    });
    expect(draft("首页", "间距过小")).toEqual(first);
    expect(draft("首页", "间距过大").id).not.toBe(first.id);
    expect(draft("首页", " ")).toBeUndefined();
    expect(draft("首页", "字".repeat(1001))).toBeUndefined();
  });

  it("请求携带同源凭证和防伪头，撤销权限使工作区失效", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(Response.json({ ok: true, ref: "123456789A" }))
      .mockResolvedValueOnce(
        Response.json({ ...identity, workbenchFeedback: false }),
      );
    const session = createPortalSession(send);
    await session.restore();
    const body = feedback.createFeedbackDraft()("首页", "间距过小");
    await session.submitFeedback(body);
    expect(send).toHaveBeenCalledWith(
      "/api/workbench-feedback",
      expect.objectContaining({
        credentials: "same-origin",
        method: "POST",
        referrerPolicy: "origin",
        headers: expect.objectContaining({
          "X-Bzt-Csrf": "csrf",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify(body),
      }),
    );
    expect(await session.sync()).toBe("workspace");
    await expect(session.submitFeedback(body)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
  });
});

it("标注仅在当前弹窗提示选中内容，输入控件的值和大块正文不回显", () => {
  const node = {
    localName: "button",
    innerText: "  查看需求 #107  ",
    value: "不要读取",
  };
  expect(feedback.feedbackSelectionLabel(node)).toContain("查看需求 #107");
  for (const localName of ["input", "textarea", "select", "div"])
    expect(
      feedback.feedbackSelectionLabel({
        ...node,
        localName,
        innerText: "内部原文",
      }),
    ).not.toMatch(/不要读取|内部原文/);
  expect(
    feedback.feedbackSelectionLabel({ ...node, innerText: "内".repeat(200) })
      .length,
  ).toBeLessThan(48);
});
