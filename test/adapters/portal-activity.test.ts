import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startPortal } from "../../src/adapters/web/server.ts";
import { CacheRepository } from "../../src/core/store/repositories.ts";
import { StoryReadIndex } from "../../src/core/store/story-read-index.ts";
import { loginPortal } from "../../src/services/portal.ts";

vi.unmock("../../src/api/internal/database-query.ts");

it.each(
  ["updates", "call"].flatMap((path) =>
    ["normal", "logout", "idle", "relogin", "otherViewer"].map((mode) => ({
      path,
      mode,
    })),
  ),
)(
  "CR-026 本机 $path 仅在原会话和原用户仍有效时提交 $mode",
  async ({ path, mode }) => {
    const home = await mkdtemp(join(tmpdir(), "bzt-activity-"));
    const file = join(home, "team.json");
    await writeFile(
      file,
      JSON.stringify({
        roles: { RM: ["reader"] },
        products: { 29: { name: "产品", state: "runtime" } },
      }),
    );
    const checking = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const pause = mode === "logout" || mode === "idle";
    let now = Date.UTC(2026, 11, 16);
    const clock = () => now;
    const runtime = {
      env: {
        ZENTAO_BASE_URL: "https://activity.invalid",
        BZT_HOME: home,
        BZT_CONFIG: file,
      },
      clock,
      logSink: () => {},
    };
    const hint = { id: 42, product: 29, design: false, stamp: "c".repeat(64) };
    const digest = createHash("sha256")
      .update("42:29:0:" + hint.stamp)
      .digest("hex");
    let sessions = 0;
    const reader = {
      account: "reader",
      id: 1,
      realname: "Reader",
      dept: 0,
      role: "dev",
      deleted: false,
    };
    const story = { id: 42, product: 29, type: "story", version: 1 };
    const reports: Record<string, unknown> = {
      directory: { departments: [], users: [reader] },
      catalog: {
        products: [{ id: 29, name: "产品", deleted: false, status: "normal" }],
        executions: [],
        productScopes: [{ id: 29 }],
        taskScopes: [],
        teamScopes: [],
        projectScopes: [],
        projects: [],
        incomplete: [],
      },
      stories: {
        stories: [
          {
            ...story,
            status: "active",
            category: "feature",
            title: "样例",
            openedBy: "reader",
            deleted: false,
          },
        ],
        types: [{ type: "story" }],
      },
      details: {
        details: [
          {
            ...story,
            spec: "",
            verify: "",
            executions: [],
            tasks: [],
            actions: [],
            bugs: [],
            relations: [],
          },
        ],
      },
      bugs: {
        bugs: [],
        details: [],
        incomplete: [],
        projectIncomplete: [],
        projectBugs: [],
      },
      tasks: { tasks: [], incomplete: [] },
      plans: { plans: [], links: [] },
      check: {},
    };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/api.php/v1/tokens")
        return Response.json(
          { token: "offline-" + ++sessions },
          { status: 201 },
        );
      const viewer = mode === "otherViewer" && sessions > 1 ? 2 : 1;
      if (url.pathname === "/api.php/v1/user")
        return Response.json({ profile: { ...reader, id: viewer } });
      const part = url.searchParams.get("part");
      if (
        part === (path === "updates" ? "activity" : "directory") &&
        sessions === 1 &&
        (mode === "relogin" || mode === "otherViewer")
      )
        return Response.json({}, { status: 401 });
      if (part === "check" && pause) {
        checking.resolve();
        await resume.promise;
      }
      const payload =
        part === "activity"
          ? {
              activity: [{ digest: "a".repeat(64) }],
              blocks: [{ block: 1, digest }],
            }
          : part === "hints"
            ? { hints: [hint] }
            : reports[part ?? ""];
      return Response.json({
        version: 1,
        account: "reader",
        viewer,
        part,
        revision: "f".repeat(64),
        complete: true,
        payload,
      });
    });
    const apply = vi.spyOn(StoryReadIndex.prototype, "applyChanges");
    const sync = vi.spyOn(StoryReadIndex.prototype, "sync");
    const save = vi.spyOn(CacheRepository.prototype, "set");
    const portal = await startPortal({
      port: 0,
      clock,
      login: (user, password) => loginPortal(runtime, user, password),
    });
    try {
      let cookie = "";
      const send = (endpoint: string, data: unknown) =>
        new Promise<IncomingMessage>((resolve, reject) => {
          const req = request(
            portal.url + "/api/" + endpoint,
            {
              method: "POST",
              headers: {
                Origin: portal.url,
                "Content-Type": "application/json",
                Cookie: cookie,
                "X-Bzt-Account": "reader",
              },
            },
            (response) => {
              response.on("error", reject);
              response.on("end", () => resolve(response));
              response.resume();
            },
          );
          req.on("error", reject);
          req.end(JSON.stringify(data));
        });
      const login = await send("login", {
        account: "reader",
        password: "offline",
      });
      expect(login.statusCode).toBe(200);
      cookie = login.headers["set-cookie"]![0]!.split(";")[0]!;
      if (mode === "idle" && path === "updates") now += 8 * 3600_000 - 1;
      const update = send(
        path,
        path === "updates"
          ? { role: "RM", section: "home" }
          : {
              role: "RM",
              tool: "query_stories",
              input: { product: "29", status: ["all"] },
            },
      );
      if (pause) {
        await Promise.race([
          checking.promise,
          update.then(() => {
            throw Error("提前结束探测");
          }),
        ]);
        if (mode === "logout")
          expect((await send("logout", {})).statusCode).toBe(200);
        else now += path === "updates" ? 500 : 8 * 3600_000;
        resume.resolve();
      }
      const response = await update;
      const valid = mode === "normal" || mode === "relogin";
      expect(response.statusCode).toBe(valid ? 200 : 401);
      expect(apply).toHaveBeenCalledTimes(valid && path === "updates" ? 1 : 0);
      expect(sync).toHaveBeenCalledTimes(valid && path === "call" ? 1 : 0);
      expect(
        save.mock.calls.filter(([key]) => key.startsWith("portal-activity-")),
      ).toHaveLength(valid && path === "updates" ? 2 : 0);
      if (mode === "relogin" || mode === "otherViewer")
        expect(sessions).toBe(2);
    } finally {
      resume.resolve();
      await portal.close();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      await rm(home, { recursive: true, force: true });
    }
  },
);
