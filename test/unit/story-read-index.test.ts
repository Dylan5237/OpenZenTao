import { expect, it } from "vitest";
import { storyDtoFor } from "../../src/core/dto/story.ts";
import { StoryReadIndex } from "../../src/core/store/story-read-index.ts";
const row = storyDtoFor("Asia/Shanghai").parse({
  id: 31,
  product: 29,
  type: "story",
  status: "active",
  title: "敏感标题",
  category: "design",
  openedBy: "owner",
});
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveStoreLocation } from "../../src/core/store/index.ts";
it("CR-024 增量同步跨连接复用，断页保留，变化清除旧阶段，完整页剔除删除项", () => {
  const dir = mkdtempSync(join(tmpdir(), "bzt-index-"));
  const loc = resolveStoreLocation({
    dbPath: join(dir, "state.db"),
    baseUrl: "https://fixture.example",
    account: "alpha",
  });
  const open = (account = "alpha") =>
    new StoryReadIndex({ ...loc, account }, () => 100);
  const index = open(),
    other = open("beta"),
    second = open();
  try {
    const review = new Map([[31, { row, phase: "待审核" }]]);
    expect(index.sync(29, [row], true)).toBe(1);
    index.record(29, review);
    expect(index.sync(29, [row], true)).toBe(0);
    index.sync(29, [], false);
    expect([...second.candidates(29, "design", ["待审核"])]).toEqual([31]);
    expect(other.candidates(29).size).toBe(0);
    expect(index.candidates(30).size).toBe(0);
    const changed = storyDtoFor("Asia/Shanghai").parse({
      ...row,
      status: "closed",
      category: "feature",
    });
    index.sync(29, [changed], false);
    index.record(29, review);
    expect(index.candidates(29, "design").size).toBe(0);
    expect(index.candidates(29, undefined, ["待审核"]).size).toBe(0);
    expect(index.candidates(29).size).toBe(1);
    index.sync(29, [], true);
    expect(index.candidates(29).size).toBe(0);
    index.close();
    other.close();
    second.close();
    expect(readFileSync(index.path, "utf8")).not.toMatch(/敏感标题|owner/);
    writeFileSync(index.path, "corrupt");
    const invalid = open();
    try {
      invalid.sync(29, [row], true);
      expect(invalid.candidates(29).size).toBe(0);
    } finally {
      invalid.close();
    }
  } finally {
    index.close();
    other.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
