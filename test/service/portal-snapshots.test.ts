import { expect, it, vi } from "vitest";
import { BztError } from "../../src/core/errors.ts";
import { openLocalStore } from "../../src/core/store/index.ts";
import { createPortalSnapshots } from "../../src/services/portal-snapshots.ts";

const clock = () => 1000;

it("O-11 权限拒绝清理报告、需求和目录缓存，保留永久操作授权", async () => {
  const store = openLocalStore({
    baseUrl: "http://local.test",
    account: "dev",
    clock,
    dbPath: ":memory:",
  });
  try {
    const snapshots = createPortalSnapshots(
      store.cache,
      clock,
      async () => [],
      { disableReportCache: true },
    );
    const keys = [
      "portal-report-v1:test",
      "story:42",
      "stories:29",
      "resolve_context:month:{}",
    ];
    for (const key of keys) store.cache.set(key, "cached", 1000);
    store.cache.setPermanent("portal-op-grant-v1:test", "grant");
    const denied = new BztError("PERMISSION_DENIED", "权限已撤销");
    await expect(
      snapshots.read("RD", "get_my_work", {}, "sync", async () => {
        throw denied;
      }),
    ).rejects.toBe(denied);
    for (const key of keys) expect(store.cache.get(key)).toBeUndefined();
    expect(store.cache.get("portal-op-grant-v1:test")).toBe("grant");
    expect(snapshots.aclVersion()).toBe(1);
    snapshots.invalidate();
    expect(snapshots.aclVersion()).toBe(2);
  } finally {
    store.close();
  }
});

it("O-11 临时 SQLite 锁不阻止其他清理，意外存储错误会向上传播", () => {
  const failure = new Error("broken store");
  const storage = {
    get: () => undefined,
    set: () => {},
    pruneExpired: () => 0,
    trimPrefix: vi
      .fn()
      .mockImplementationOnce(() => {
        throw new BztError("INVALID_INPUT", "SQLite busy", { errcode: 261 });
      })
      .mockImplementationOnce(() => {
        throw failure;
      }),
  };
  const snapshots = createPortalSnapshots(storage, clock, async () => []);
  expect(() => snapshots.invalidate()).toThrow(failure);
  expect(storage.trimPrefix).toHaveBeenCalledTimes(2);
  expect(snapshots.aclVersion()).toBe(1);
});

it("O-11 淘汰失败后禁用报表缓存并改为实时读取", async () => {
  const storage = {
    get: vi.fn(() =>
      JSON.stringify({
        savedAt: 0,
        report: { ok: true, completeness: "complete" },
      }),
    ),
    set: vi.fn(),
    delete: vi.fn(() => {
      throw new Error("broken delete");
    }),
    pruneExpired: () => 0,
    trimPrefix: vi.fn(),
  };
  const snapshots = createPortalSnapshots(
    storage,
    () => 8 * 24 * 60 * 60 * 1000,
    async () => [],
  );
  const first = vi.fn(async () => ({ ok: true, completeness: "complete" }));
  await snapshots.read("RD", "get_my_work", {}, "sync", first);
  expect(first).toHaveBeenCalledTimes(1);
  expect(storage.get).toHaveBeenCalledTimes(1);
  expect(storage.set).not.toHaveBeenCalled();
  const second = vi.fn(async () => ({ ok: true, completeness: "complete" }));
  await snapshots.read("RD", "get_my_work", {}, "sync", second);
  expect(second).toHaveBeenCalledTimes(1);
  expect(storage.get).toHaveBeenCalledTimes(1);
});

it("O-11 权限失效后拦截在途报表，普通数据缺口仍可返回", async () => {
  const storage = {
    get: () => undefined,
    set: vi.fn(),
    pruneExpired: () => 0,
    trimPrefix: vi.fn(),
  };
  const partial = {
    ok: true,
    completeness: "partial",
    gaps: [{ reason: "分页未读完整。" }],
  };
  const direct = createPortalSnapshots(storage, clock, async () => [], {
    disableReportCache: true,
  });
  await expect(
    direct.read("RD", "get_my_work", {}, "sync", async () => partial),
  ).resolves.toBe(partial);
  expect(direct.aclVersion()).toBe(0);

  const cached = createPortalSnapshots(storage, clock, async () => []);
  const pending = Promise.withResolvers<unknown>();
  const reading = cached.read(
    "RD",
    "get_my_work",
    {},
    "sync",
    () => pending.promise,
  );
  const denied = new BztError("AUTH_FAILED", "会话失效");
  await expect(
    cached.read("QA", "get_my_work", {}, "sync", async () => {
      throw denied;
    }),
  ).rejects.toBe(denied);
  pending.resolve({ ok: true, completeness: "complete" });
  await expect(reading).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(storage.set).not.toHaveBeenCalled();
  expect(cached.aclVersion()).toBe(1);
});

it("CR-025 未配置主管团队不撤回同页授权，真实的对象丢失仍然拒绝其余在途结果", async () => {
  const storage = {
    get: () => undefined,
    set: vi.fn(),
    pruneExpired: () => 0,
    trimPrefix: vi.fn(),
  };
  const snapshots = createPortalSnapshots(storage, clock, async () => [], {
    disableReportCache: true,
  });
  for (const [code, reasonCode, stamp] of [
    ["NOT_FOUND", "no_managed_team", 0],
    ["NOT_FOUND", "object_missing", 1],
    ["PERMISSION_DENIED", "no_managed_team", 2],
  ] as const) {
    const err = new BztError(code, "失败", { reasonCode });
    await expect(
      snapshots.read("RM", "get_team_work", {}, "sync", () =>
        Promise.reject(err),
      ),
    ).rejects.toBe(err);
    expect(snapshots.aclVersion()).toBe(stamp);
  }
});

it("CR-026 撤权清除变化摘要，旧探测迟到也不能复用或覆盖新一轮", async () => {
  const store = openLocalStore({
    baseUrl: "http://local.test",
    account: "dev",
    clock,
    dbPath: ":memory:",
  });
  try {
    const snapshots = createPortalSnapshots(
      store.cache,
      clock,
      async () => "first",
    );
    const previous = await snapshots.check("RD");
    snapshots.invalidate();
    const delayed = Promise.withResolvers<string>();
    const old = snapshots.check("RD", undefined, "home", () => delayed.promise);
    snapshots.invalidate();
    const fresh = Promise.withResolvers<string>();
    const sample = vi.fn(() => fresh.promise);
    const next = snapshots.check("RD", undefined, "home", sample);
    const rejection = expect(old).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    delayed.resolve("stale");
    await rejection;
    const same = snapshots.check("QA", undefined, "home", sample);
    fresh.resolve("current");
    const result = await next;
    expect(result).toMatchObject({ available: true, changed: false });
    expect(result.revision).not.toBe(previous.revision);
    expect(await same).toEqual(result);
    expect(await snapshots.check("RD", undefined, "home")).toEqual(result);
    expect(sample).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
  }
});

it.each(["PERMISSION_DENIED", "AUTH_FAILED", "conflict"] as const)(
  "CR-026 活动探测被明确拒绝时清除所有旧基线，普通快照冲突保留比较起点 %s",
  async (reason) => {
    let now = 1000;
    const store = openLocalStore({
      baseUrl: "http://local.test",
      account: "dev",
      clock: () => now,
      dbPath: ":memory:",
    });
    try {
      const snapshots = createPortalSnapshots(
        store.cache,
        () => now,
        async () => "first",
      );
      await snapshots.check("RD");
      await snapshots.check("QA", undefined, "home");
      now += 300001;
      const conflict = reason === "conflict";
      const error = conflict
        ? new BztError("PERMISSION_DENIED", "查询已变化", {
            reasonCode: "read_snapshot_changed",
          })
        : new BztError(reason, "上游拒绝");
      await expect(
        snapshots.check("RD", undefined, "home", async () => {
          throw error;
        }),
      ).rejects.toBe(error);
      for (const key of [
        "portal-activity-v2",
        "portal-activity-base-v2:RD:workbench",
        "portal-activity-base-v2:QA:home",
      ])
        expect(Boolean(store.cache.get(key))).toBe(conflict);
      expect(
        (
          await snapshots.check(
            "RD",
            undefined,
            "workbench",
            async () => "next",
          )
        ).changed,
      ).toBe(conflict);
    } finally {
      store.close();
    }
  },
);

it("CR-026 旧授权下迟到的拒绝不能清除新会话已建立的基线", async () => {
  const store = openLocalStore({
    baseUrl: "http://local.test",
    account: "dev",
    clock,
    dbPath: ":memory:",
  });
  try {
    const delayed = Promise.withResolvers<string>();
    const snapshots = createPortalSnapshots(
      store.cache,
      clock,
      async () => "new",
    );
    const old = snapshots.check("RD", undefined, "home", () => delayed.promise);
    snapshots.invalidate();
    const current = await snapshots.check("RD");
    delayed.reject(new BztError("PERMISSION_DENIED", "上游拒绝"));
    await expect(old).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const sample = vi.fn(async () => "unexpected");
    expect(await snapshots.check("RD", undefined, "workbench", sample)).toEqual(
      current,
    );
    expect(sample).not.toHaveBeenCalled();
  } finally {
    store.close();
  }
});

it("CR-026 同账号重新登录后，旧连接的迟到拒绝不能删除新连接的基线", async () => {
  const store = openLocalStore({
    baseUrl: "http://local.test",
    account: "dev",
    clock,
    dbPath: ":memory:",
  });
  try {
    const delayed = Promise.withResolvers<string>();
    let active = true;
    const old = createPortalSnapshots(
      store.cache,
      clock,
      () => delayed.promise,
    );
    const request = old.check("RD", undefined, "home", undefined, () => {
      if (!active) throw new BztError("AUTH_FAILED", "原会话已结束");
    });
    active = false;
    const next = createPortalSnapshots(store.cache, clock, async () => "new");
    next.invalidate();
    const fresh = await next.check("RD");
    delayed.reject(new BztError("PERMISSION_DENIED", "旧连接被拒绝"));
    await expect(request).rejects.toBeInstanceOf(BztError);
    const sample = vi.fn(async () => "unnecessary");
    expect(await next.check("RD", undefined, "workbench", sample)).toEqual(
      fresh,
    );
    expect(sample).not.toHaveBeenCalled();
  } finally {
    store.close();
  }
});

it("CR-026 探测中清理权限会阻止索引提交前的最后一次核实", async () => {
  const store = openLocalStore({
    baseUrl: "http://local.test",
    account: "dev",
    clock,
    dbPath: ":memory:",
  });
  try {
    const snapshots = createPortalSnapshots(store.cache, clock, async () => []);
    const commit = vi.fn();
    const read = snapshots.check(
      "RD",
      undefined,
      "home",
      async (verify: () => void) => {
        await Promise.resolve();
        verify();
        commit();
        return [];
      },
    );
    snapshots.invalidate();
    await expect(read).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(commit).not.toHaveBeenCalled();
  } finally {
    store.close();
  }
});
