import { z } from "zod";
import {
  brandDto,
  dateTimeSchema,
  zAccount,
  zBool,
  zCount,
  zDate,
  zId,
  zNullableId,
} from "./common.ts";

const bugBrand: unique symbol = Symbol("Bug");

function bugFieldsFor(timezone: string) {
  const datetime = dateTimeSchema(timezone);
  return z.object({
    id: zId,
    product: zId,
    project: zNullableId.optional(),
    module: zNullableId.optional(),
    execution: zNullableId.optional(),
    story: zNullableId.optional(),
    task: zNullableId.optional(),
    title: z.string().min(1),
    status: z.string().min(1),
    severity: zCount,
    pri: zNullableId.optional(),
    feedbackBy: z.string().nullable().optional(),
    openedBy: zAccount.optional(),
    assignedTo: zAccount.optional(),
    openedDate: datetime.optional(),
    assignedDate: datetime.optional(),
    deadline: zDate.optional(),
    resolvedDate: datetime.optional(),
    closedDate: datetime.optional(),
    deleted: zBool.optional(),
    unverifiedStory: z.boolean().optional(),
    unverifiedTask: z.boolean().optional(),
  });
}

export function bugDtoFor(timezone: string) {
  return bugFieldsFor(timezone).transform((bug) => brandDto(bug, bugBrand));
}

export function bugLifecycleDtoFor(timezone: string) {
  return bugFieldsFor(timezone)
    .pick({
      id: true,
      product: true,
      project: true,
      status: true,
      module: true,
      feedbackBy: true,
      deleted: true,
      resolvedDate: true,
      openedDate: true,
      closedDate: true,
    })
    .extend({
      title: z.string().optional(),
      // 列表中的构建名称只用于判定是否需要刷新详情，不能用于发布关联。
      resolvedBuild: z.string().nullish().catch(undefined),
      lastEditedDate: dateTimeSchema(timezone).optional(),
    });
}

export type BugLifecycleRow = z.output<ReturnType<typeof bugLifecycleDtoFor>>;

export function bugPreviewDtoFor(timezone: string) {
  return bugLifecycleDtoFor(timezone).pick({
    id: true,
    product: true,
    project: true,
    status: true,
    title: true,
    module: true,
    feedbackBy: true,
    deleted: true,
  });
}

export type BugPreviewRow = z.output<ReturnType<typeof bugPreviewDtoFor>>;

export type Bug = z.output<ReturnType<typeof bugDtoFor>>;

const bugDetailBrand: unique symbol = Symbol("BugDetail");

const resolvedBuildValue = z.union([
  z.literal(""),
  z.null(),
  z.number(),
  z.object({
    id: z.union([z.number(), z.string()]),
    title: z.string().optional(),
  }),
]);

function positiveBuildId(value: number | string): number | null {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  const id = value.trim();
  if (!/^[1-9]\d*$/u.test(id)) return null;
  const parsed = Number(id);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function projectResolvedBuild(value: z.output<typeof resolvedBuildValue>): {
  resolvedBuildId: number | "trunk" | null;
  resolvedBuildTitle: string | null;
} {
  // 列表端点会把 resolvedBuild 改写成构建名称，只有详情端点给出可关联的构建 ID。
  // 禅道原生响应可能给数字，数据库投影给数字字符串；构建名、trunk 和非正整数都不是构建 ID。
  if (value === "" || value === null)
    return { resolvedBuildId: null, resolvedBuildTitle: null };
  if (typeof value === "number")
    return {
      resolvedBuildId: positiveBuildId(value),
      resolvedBuildTitle: null,
    };
  const title = value.title?.trim() ?? "";
  const rawId = value.id;
  const resolvedBuildId =
    typeof rawId === "string" && rawId.trim() === "trunk"
      ? "trunk"
      : positiveBuildId(rawId);
  return {
    resolvedBuildId,
    resolvedBuildTitle: title === "" ? null : title,
  };
}

export function bugDetailDtoFor(timezone: string) {
  const datetime = dateTimeSchema(timezone);
  return z
    .object({
      id: zId,
      product: zId,
      project: zNullableId.optional(),
      title: z.string().optional(),
      module: zNullableId.optional(),
      status: z.string().min(1),
      resolution: z
        .string()
        .optional()
        .transform((value) => value?.trim() ?? ""),
      resolvedBuild: resolvedBuildValue.optional(),
      feedbackBy: z.string().nullable().optional(),
      resolvedBy: zAccount.optional(),
      closedBy: zAccount.optional(),
      openedDate: datetime.optional(),
      lastEditedDate: datetime.optional(),
      deleted: zBool.optional(),
    })
    .transform((bug) => {
      const { title, module, project } = bug;
      const build = projectResolvedBuild(bug.resolvedBuild ?? null);
      return brandDto(
        {
          id: bug.id,
          product: bug.product,
          ...(title !== undefined && { title }),
          ...(module !== undefined && { module }),
          ...(project !== undefined && { project }),
          status: bug.status,
          resolution: bug.resolution,
          resolvedBuildId: build.resolvedBuildId,
          resolvedBuildTitle: build.resolvedBuildTitle,
          feedbackBy: bug.feedbackBy ?? null,
          resolvedBy: bug.resolvedBy ?? null,
          closedBy: bug.closedBy ?? null,
          openedDate: bug.openedDate ?? null,
          lastEditedDate: bug.lastEditedDate ?? null,
          deleted: bug.deleted ?? false,
          ...(bug.deleted === undefined && {
            unverifiedDeletion: true as const,
          }),
        },
        bugDetailBrand,
      );
    });
}

export type BugDetail = z.output<ReturnType<typeof bugDetailDtoFor>>;
