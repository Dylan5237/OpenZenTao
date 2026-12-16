import { databasePayload } from "../core/dto/database.ts";
import {
  myContributeQuery,
  myWorkQuery,
  toMyContributePage,
  toMyWorkPage,
  type MyContributePage,
  type MyContributeQuery,
  type MyWorkPage,
  type MyWorkQuery,
} from "../core/dto/my.ts";
import { BztError } from "../core/errors.ts";
import type { ZentaoReadClient } from "./client.ts";
import { readMyPage } from "./internal/my-response.ts";
import { getReadClient } from "./internal/read-client.ts";

// CR-026 个人更新探测只取摘要，只有变更编号段才传检索所需的字段。
export function sampleMyActivity(client: ZentaoReadClient) {
  return getReadClient(client).http.read(
    {
      pathTemplate: "/api.php/v2/my/bztquery",
      query: { part: "activity" },
      schemaFields: ["activity", "blocks"],
    },
    databasePayload.activity,
  );
}

export async function readStoryHints(
  client: ZentaoReadClient,
  blocks: readonly number[],
) {
  const { hints } = await getReadClient(client).http.read(
    {
      pathTemplate: "/api.php/v2/my/bztquery",
      query: { part: "hints", blocks: blocks.join(".") },
      schemaFields: ["hints"],
    },
    databasePayload.hints,
  );
  return hints;
}

export async function listMyWork(
  client: ZentaoReadClient,
  query: MyWorkQuery,
): Promise<MyWorkPage> {
  const parsed = myWorkQuery.safeParse(query);
  if (!parsed.success)
    throw new BztError("INVALID_INPUT", "待办查询参数不合法。");
  return toMyWorkPage(await readMyPage(client, "work", parsed.data));
}

export async function listMyContributions(
  client: ZentaoReadClient,
  query: MyContributeQuery,
): Promise<MyContributePage> {
  const parsed = myContributeQuery.safeParse(query);
  if (!parsed.success)
    throw new BztError("INVALID_INPUT", "贡献查询参数不合法。");
  return toMyContributePage(
    await readMyPage(client, "contribute", parsed.data),
  );
}
