import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { databasePayload } from "../../core/dto/database.ts";
import { BztError } from "../../core/errors.ts";
import {
  currentReadScope,
  currentReadSignal,
  withReadCache,
} from "../../core/read-cache.ts";
import type { Clock } from "../../core/clock.ts";
import type { ReadRequest } from "./http.ts";
import { databaseProjection } from "./database-projection.ts";

// CR-025 每个业务请求拥有独立的已授权字段投影。凭据及未投影的上游响应均不进入这里。
const batchSchema = z.strictObject({
  version: z.literal(1),
  part: z.string(),
  account: z.string().min(1),
  viewer: z.int().positive(),
  revision: z.string().regex(/^[a-f0-9]{64}$/u),
  complete: z.literal(true),
  payload: z.unknown(),
});
export type Part = keyof typeof databasePayload;
const groups = {
  overview: z.object({
    catalog: databasePayload.catalog.nullable(),
    directory: databasePayload.directory.nullable(),
    plans: databasePayload.plans.nullable(),
    stories: databasePayload.stories.nullable(),
    details: databasePayload.details.nullable(),
  }),
  progress: z.object({
    tasks: databasePayload.tasks.nullable(),
    bugs: databasePayload.bugs.nullable(),
  }),
};
type Group = keyof typeof groups;
export type Row = Record<string, unknown>;
type Transport = <T>(request: ReadRequest, schema: z.ZodType<T>) => Promise<T>;
export function mismatch(): never {
  throw new BztError(
    "ZENTAO_SCHEMA_MISMATCH",
    "禅道数据库读取的范围或字段不完整。",
  );
}
function isRows(value: unknown): value is Row[] {
  return (
    Array.isArray(value) &&
    value.every((r) => r !== null && typeof r === "object" && !Array.isArray(r))
  );
}
export class Projection {
  private readonly collections = new Map<string, Row[]>();
  private readonly indices = new Map<string, Map<number, Row[]>>();
  private readonly data: Row;
  constructor(data: Row) {
    this.data = data;
  }
  rows(key: string) {
    let found = this.collections.get(key);
    if (!found) {
      const value = this.data[key];
      if (value === null)
        throw new BztError("PERMISSION_DENIED", "未授予所需的禅道功能权限。");
      if (!isRows(value)) mismatch();
      found = value;
      this.collections.set(key, found);
    }
    return found;
  }
  by(key: string, column: string, id: number) {
    let groups = this.indices.get(key + "." + column);
    if (!groups) {
      groups = new Map();
      for (const row of this.rows(key)) {
        const value = Number(row[column]);
        if (!Number.isSafeInteger(value)) mismatch();
        const group = groups.get(value) ?? [];
        group.push(row);
        groups.set(value, group);
      }
      this.indices.set(key + "." + column, groups);
    }
    return groups.get(id) ?? [];
  }
  one(key: string, id: number) {
    const rows = this.by(key, "id", id);
    if (rows.length === 0)
      throw new BztError("NOT_FOUND", "对象不存在或当前账号无权读取。");
    if (rows.length !== 1) mismatch();
    return rows[0]!;
  }
}
type Boundary = Pick<ReadRequest, "signal" | "isAuthorized" | "roundDeadline">;
class Query {
  private readonly data = new Map<string, Promise<Projection>>();
  private readonly storyProducts = new Set<number>();
  private revision?: string;
  private viewer?: number;
  private failure?: BztError;
  private boundary?: Boundary;
  private dirty = false;
  private readonly checks = new Set<() => boolean>();
  private readonly signals = new Set<AbortSignal>();
  private readonly transport: Transport;
  private readonly account: string;
  private readonly clock: Clock;
  constructor(transport: Transport, account: string, clock: Clock) {
    this.transport = transport;
    this.account = account;
    this.clock = clock;
  }
  assertCurrent(boundary: Boundary) {
    if (this.failure) throw this.failure;
    currentReadSignal()?.throwIfAborted();
    boundary.signal?.throwIfAborted();
    if (boundary.isAuthorized?.() === false)
      throw new BztError("AUTH_FAILED", "读取权限已撤销。");
    if (
      boundary.roundDeadline != null &&
      this.clock() >= boundary.roundDeadline
    )
      throw new BztError("ZENTAO_TIMEOUT", "禅道读取轮次已达到截止时间。");
  }
  private async request(
    part: Part | Group,
    boundary: Boundary,
    product?: number,
    blocks?: string,
  ) {
    this.assertCurrent(boundary);
    const answer = await this.transport(
      {
        pathTemplate: "/api.php/v2/my/bztquery",
        query: {
          part,
          ...(product !== undefined && { product }),
          ...(blocks !== undefined && { blocks }),
        },
        ...boundary,
        schemaFields: [
          "version",
          "part",
          "viewer",
          "account",
          "revision",
          "complete",
          "payload",
        ],
      },
      batchSchema,
    ).catch((error: unknown) => {
      // 409 是原生一致性快照与实时范围不一致。上层即便将单项失败记为缺口，
      // 也不得交付此前已读的行。普通功能权限缺失保留为该来源的缺口。
      if (error instanceof BztError) {
        if (error.code === "AUTH_FAILED") this.failure = error;
        if (error.details?.status === 409)
          this.failure = new BztError(
            "PERMISSION_DENIED",
            "查询期间禅道身份或授权范围发生变化，请刷新。",
          );
      }
      throw this.failure ?? error;
    });
    this.assertCurrent(boundary);
    // 自动重新认证可能发生在第一批响应之前，不能仅比较批次内的用户编号。
    const expectedViewer = context.getStore()?.expectedViewer;
    if (expectedViewer !== undefined && answer.viewer !== expectedViewer) {
      this.failure = new BztError(
        "AUTH_FAILED",
        "禅道登录身份已变化，请重新登录。",
      );
      throw this.failure;
    }
    if (
      answer.part !== part ||
      answer.account !== this.account ||
      (this.viewer !== undefined && this.viewer !== answer.viewer)
    ) {
      this.failure = new BztError(
        "PERMISSION_DENIED",
        "查询期间禅道身份或授权范围发生变化，请刷新。",
      );
      throw this.failure;
    }
    if (this.revision !== undefined && this.revision !== answer.revision) {
      // 相同身份下新增一个可见 Bug 也会改变指纹。拒绝本批所有数据，不能据此断定员工被撤权。
      this.failure = new BztError(
        "PERMISSION_DENIED",
        "读取期间禅道数据或权限发生变化，本次结果已丢弃，请重新读取。",
        { conflict: true, reasonCode: "read_snapshot_changed" },
      );
      throw this.failure;
    }
    this.viewer = answer.viewer;
    this.revision = answer.revision;
    return answer.payload;
  }
  private async load(
    part: Part,
    boundary: Boundary,
    product?: number,
    blocks?: string,
  ) {
    const payload = databasePayload[part].safeParse(
      await this.request(part, boundary, product, blocks),
    );
    if (!payload.success) mismatch();
    return new Projection(payload.data);
  }
  private readonly grouped = new Map<
    Group,
    Promise<Record<string, Row | null>>
  >();
  private group(group: Group, boundary: Boundary) {
    let pending = this.grouped.get(group);
    if (!pending) {
      pending = this.request(group, boundary).then((raw) => {
        const parsed = groups[group].safeParse(raw);
        if (!parsed.success) mismatch();
        return parsed.data;
      });
      this.grouped.set(group, pending);
    }
    return pending;
  }
  private async loadMember(group: Group, part: Part, boundary: Boundary) {
    const pending = this.group(group, boundary);
    if (
      group === "overview" &&
      context.getStore()?.progress &&
      !this.grouped.has("progress")
    ) {
      // 即使台账没有匹配项，仍在 verify 等待授权结果。并行请求服从原有账号与实例预算。
      void this.group("progress", boundary).catch(() => undefined);
    }
    const value = (await pending)[part];
    if (value === null)
      throw new BztError("PERMISSION_DENIED", "未授予所需的禅道功能权限。");
    if (!value) mismatch();
    return new Projection(value);
  }
  async read<T>(request: ReadRequest, schema: z.ZodType<T>, overview: boolean) {
    const { signal, isAuthorized, roundDeadline } = request;
    if (isAuthorized) this.checks.add(isAuthorized);
    if (signal) this.signals.add(signal);
    const boundary = { signal, isAuthorized, roundDeadline };
    const until = this.boundary?.roundDeadline;
    this.boundary = {
      roundDeadline:
        until === undefined
          ? roundDeadline
          : Math.min(until, roundDeadline ?? until),
    };
    this.dirty = true;
    this.assertCurrent(boundary);
    const productId = request.params?.id ?? request.query?.productID;
    if (
      typeof productId === "number" &&
      [
        "/api.php/v1/products/{id}/stories",
        "/api.php/v2/product/browse",
      ].includes(request.pathTemplate)
    )
      this.storyProducts.add(productId);
    const part = (kind: Part, product?: number) => {
      // 组合只提供台账实际使用的历史和未关闭产品 Bug。完整接口即使在同一请求中也要独立读取。
      const groupable =
        (kind !== "details" || request.evidenceOnly) &&
        (kind !== "bugs" ||
          (request.pathTemplate === "/api.php/v1/products/{id}/bugs" &&
            request.query?.status === "unclosed"));
      const group =
        overview && groupable
          ? Object.hasOwn(groups.overview.shape, kind)
            ? "overview"
            : Object.hasOwn(groups.progress.shape, kind)
              ? "progress"
              : undefined
          : undefined;
      if (group) product = undefined;
      if (kind === "details" && product !== undefined) {
        this.storyProducts.add(product);
        if (this.storyProducts.size > 1) product = undefined;
      }
      const blocks =
        kind === "hints" ? String(request.query?.blocks ?? "") : undefined;
      if (
        blocks !== undefined &&
        !/^[1-9][0-9]{0,6}(?:\.[1-9][0-9]{0,6}){0,127}$/u.test(blocks)
      )
        mismatch();
      const key = (group ?? "") + "." + kind + "." + (blocks ?? product ?? "");
      let pending = this.data.get(key);
      if (!pending) {
        pending = group
          ? this.loadMember(group, kind, boundary)
          : this.load(kind, boundary, product, blocks);
        this.data.set(key, pending);
      }
      return pending;
    };
    const raw = await databaseProjection(request, part);
    this.assertCurrent(boundary);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) mismatch();
    return parsed.data;
  }
  async verify(force = false) {
    if (this.grouped.size) await Promise.allSettled(this.grouped.values());
    if (this.failure) throw this.failure;
    if (!this.revision || !this.boundary || (!force && !this.dirty)) return;
    const isAuthorized = () => {
      for (const check of this.checks) if (!check()) return false;
      return true;
    };
    await this.load("check", {
      ...this.boundary,
      isAuthorized,
      signal: this.signals.size
        ? AbortSignal.any([...this.signals])
        : undefined,
    });
    this.dirty = false;
  }
}
const context = new AsyncLocalStorage<{
  expectedViewer?: number;
  queries: Map<Transport, Query>;
  pending: Array<() => void>;
  active: boolean;
  overview: boolean;
  progress: boolean;
}>();

// 仅为当前个人工作台请求选择组合。单项查询、写入和采集仍使用各自的最小范围。
export function preferDatabaseOverview(progress = false): void {
  const batch = context.getStore();
  if (batch?.active) {
    batch.overview = true;
    batch.progress ||= progress;
  }
}

// 可重建的本地索引只能在整次查询完成复核后更新。取消或迟到的结果不写回。
export function afterDatabaseCheck(save: () => void): void {
  const batch = context.getStore();
  if (!batch) save();
  else if (batch.active) batch.pending.push(save);
}
export async function verifyDatabaseQuery(): Promise<void> {
  const batch = context.getStore();
  if (batch?.active)
    await Promise.all([...batch.queries.values()].map((q) => q.verify(true)));
}
export function withDatabaseQuery<T>(run: () => Promise<T>): Promise<T> {
  return context.getStore()?.active ? run() : withIsolatedDatabaseQuery(run);
}
export function withIsolatedDatabaseQuery<T>(
  run: () => Promise<T>,
  expectedViewer?: number,
): Promise<T> {
  const batch = {
    expectedViewer,
    queries: new Map<Transport, Query>(),
    pending: new Array<() => void>(),
    active: true,
    overview: false,
    progress: false,
  };
  return withReadCache(() =>
    context.run(batch, async () => {
      try {
        const value = await run();
        await Promise.all([...batch.queries.values()].map((q) => q.verify()));
        currentReadSignal()?.throwIfAborted();
        for (const save of batch.pending) save();
        return value;
      } finally {
        batch.active = false;
        batch.pending.length = 0;
        batch.queries.clear();
      }
    }),
  );
}
export function databaseReader(
  transport: Transport,
  account: string,
  clock: Clock,
  allowOverview = false,
) {
  return async <T>(request: ReadRequest, schema: z.ZodType<T>): Promise<T> => {
    // 登录与配置没有业务集合。写前原生校验和写后回执不参与请求内的投影复用。
    if (
      [
        "/api.php/v1/user",
        "/index.php",
        "/api.php/v1/requiredFields",
        "/api.php/v2/story/create",
      ].includes(request.pathTemplate)
    )
      return transport(request, schema);
    const batch = context.getStore();
    const cache =
      currentReadScope() !== null && batch?.active ? batch.queries : undefined;
    let query = cache?.get(transport);
    if (!query) {
      query = new Query(transport, account, clock);
      cache?.set(transport, query);
    }
    const value = await query.read(
      request,
      schema,
      !!cache && allowOverview && !!batch?.overview,
    );
    if (!cache) await query.verify();
    return value;
  };
}
