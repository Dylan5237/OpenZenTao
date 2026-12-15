import { expect, it } from "vitest";
import {
  getRequirementDetail,
  listProductRequirements,
} from "../../src/api/requirement.ts";
import { getStoryDetail } from "../../src/api/story.ts";
import { assertNoSensitiveData } from "../helpers/assert-no-sensitive-data.ts";
import { mockReadClient, mockReadFixture } from "./read-fixture.ts";

it("Q3 用户需求页附带研发需求时按用户需求计数，不丢失第二页或混入附带对象", async () => {
  const pages: string[] = [];
  const { client } = mockReadClient((url) => {
    const page = Number(url.searchParams.get("pageID"));
    pages.push(
      [url.searchParams.get("browseType") ?? "default", page].join("-"),
    );
    const count = page === 1 ? 100 : 9;
    const first = page === 1 ? 0 : 100;
    const rows = Array.from({ length: count }, (_, n) => ({
      id: first + n + 1,
      title: "合成",
      product: 1,
      status: "closed",
      type: "requirement",
    }));
    return Response.json({
      stories: [
        ...rows,
        ...Array.from({ length: 12 }, (_, i) => ({
          ...rows[0],
          id: 200 + 20 * page + i,
          type: "story",
        })),
      ],
      pager: { recTotal: 109 },
    });
  });
  const data = await listProductRequirements(client, 1, "all");
  expect(pages).toEqual(["all-1", "all-2"]);
  expect(data.truncated).toBe(false);
  expect(data.items.map((i) => i.id)).toEqual(
    Array.from({ length: 109 }, (_, i) => i + 1),
  );
});

it("Q9 用户需求详情走 v2 requirement/view 并使用 storyID 参数", async () => {
  const { client, fetch } = mockReadFixture("requirement-detail", {
    path: "/api.php/v2/requirement/view",
    query: { storyID: 4845 },
  });

  const detail = await getRequirementDetail(client, 4845);

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(detail).toMatchObject({
    story: {
      id: 4845,
      type: "requirement",
      module: null,
      plan: [],
      openedBy: "acct_264",
      lastEditedBy: null,
      lastEditedDate: null,
      executions: [],
      tasks: [],
    },
    reviewers: ["acct_017"],
    actions: [
      { id: 115628, action: "opened" },
      { id: 115629 },
      { id: 115630, action: "assigned" },
    ],
  });
  assertNoSensitiveData(detail);
});

it("Q9 误查 v1 用户需求返回 400 时只有安全的业务错误", async () => {
  const secret = "synthetic-private-context";
  const { client, fetch } = mockReadFixture("requirement-detail", {
    path: "/api.php/v1/stories/4845",
  });
  fetch
    .mockResolvedValueOnce(
      Response.json({ token: "fixture-session" }, { status: 201 }),
    )
    .mockResolvedValueOnce(Response.json({ message: secret }, { status: 400 }));

  const result = getStoryDetail(client, 4845);

  await expect(result).rejects.toMatchObject({
    code: "ZENTAO_BUSINESS_ERROR",
    details: { status: 400 },
  });
  await result.catch((error: unknown) =>
    assertNoSensitiveData(error, [secret]),
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(new URL(String(fetch.mock.calls[1]?.[0])).pathname).toMatch(
    /\/v1\/stories\/4845$/u,
  );
});
