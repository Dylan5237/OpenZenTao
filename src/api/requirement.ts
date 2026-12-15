import { requirementDetailDtoFor, storyDtoFor } from "../core/dto/story.ts";
import type { RequirementDetail, Story } from "../core/dto/story.ts";
import type { ZentaoReadClient } from "./client.ts";
import { paginate } from "./internal/paginate.ts";
import { getReadClient } from "./internal/read-client.ts";
import { pageSchema } from "./internal/read-page.ts";

export async function listProductRequirements(
  client: ZentaoReadClient,
  productId: number,
  status?: "all" | "unclosed",
): Promise<{ items: Story[]; truncated: boolean }> {
  const { http, timezone } = getReadClient(client);
  const result = await paginate(
    http,
    {
      pathTemplate: "/api.php/v2/product/browse",
      query: {
        productID: productId,
        storyType: "requirement",
        ...(status && { browseType: status }),
      },
      objectId: productId,
      schemaFields: ["stories", "total", "pager"],
    },
    {
      mode: "v2",
      pageSize: 100,
      schema: pageSchema("stories", storyDtoFor(timezone)),
      // 06 Q3，appendChildren 附带的研发需求不占用户需求的分页名额。
      countItems: (items) =>
        items.filter((item) => item.type === "requirement").length,
    },
  );

  return {
    items: result.items.filter((item) => item.type === "requirement"),
    truncated: result.truncated,
  };
}

export function getRequirementDetail(
  client: ZentaoReadClient,
  requirementId: number,
  options?: { readonly evidenceOnly?: true },
): Promise<RequirementDetail> {
  const { http, timezone } = getReadClient(client);
  return http.read(
    {
      pathTemplate: "/api.php/v2/requirement/view",
      query: { storyID: requirementId },
      objectId: requirementId,
      evidenceOnly: options?.evidenceOnly,
      schemaFields: ["story", "actions", "bugs", "relations"],
    },
    requirementDetailDtoFor(timezone),
  );
}
