import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CORE_ROOT = path.resolve(HERE, "..", "..");
export const DIST_BUILD_DIR = path.join(CORE_ROOT, "dist");

export const VALID_ALICE_REF = "ref_story_101_000000000001";
export const VALID_BOB_REF = "ref_story_107_000000000007";
export const VALID_SECRET_REF = "ref_secret_999_000000000999";

export function resolveAdapterBuildDir() {return DIST_BUILD_DIR;}

export function adapterPath(relPath) {
  return path.join(resolveAdapterBuildDir(), relPath);
}

export function adapterUrl(relPath) {
  return pathToFileURL(adapterPath(relPath)).href;
}

export function createFakeTools() {
  return [
    {
      name: "query_stories",
      description: "Query open stories opened by the current user within a product.",
      access: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["productId"],
        properties: {
          productId: { type: "integer", minimum: 1 },
          openedByMe: { type: "boolean" },
          openOnly: { type: "boolean" },
          page: { type: "integer", minimum: 1 },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
      },
    },
    {
      name: "list_notifications",
      description: "List personal notifications with opaque item references.",
      access: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          page: { type: "integer", minimum: 1 },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
      },
    },
    {
      name: "open_link",
      description: "Resolve an opaque notification link reference under the current user's permissions.",
      access: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["ref"],
        properties: {
          ref: { type: "string", minLength: 24 },
        },
      },
    },
    {
      name: "confirm_operation",
      description: "Confirm a previously previewed write operation with one-time proof.",
      access: "confirm",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["opId", "previewAck", "proof"],
        properties: {
          opId: { type: "string", minLength: 1 },
          previewAck: { type: "boolean", const: true },
          proof: { type: "string", minLength: 24 },
        },
      },
    },
  ];
}

const SYNTHETIC_STORIES = [
  {
    id: 101,
    title: "Support personal token query pagination",
    productId: 1,
    openedBy: "alice",
    status: "active",
    stage: "developing",
    assignedTo: "bob",
    gaps: [],
  },
  {
    id: 102,
    title: "Show missing assignee gap without guessing",
    productId: 1,
    openedBy: "alice",
    status: "active",
    stage: "wait",
    assignedTo: null,
    gaps: ["ASSIGNEE_UNVERIFIED"],
  },
  {
    id: 103,
    title: "Track stage gap on draft story",
    productId: 1,
    openedBy: "alice",
    status: "draft",
    stage: null,
    assignedTo: "alice",
    gaps: ["STAGE_UNVERIFIED"],
  },
  {
    id: 104,
    title: "Verify WeCom opaque ref open_link check",
    productId: 1,
    openedBy: "alice",
    status: "changed",
    stage: "planned",
    assignedTo: "carol",
    gaps: [],
  },
  {
    id: 105,
    title: "Expose incomplete upstream evidence flag",
    productId: 1,
    openedBy: "alice",
    status: "active",
    stage: null,
    assignedTo: null,
    gaps: ["STAGE_UNVERIFIED", "ASSIGNEE_UNVERIFIED"],
  },
  {
    id: 106,
    title: "Closed story by alice",
    productId: 1,
    openedBy: "alice",
    status: "closed",
    stage: "released",
    assignedTo: "alice",
    gaps: [],
  },
  {
    id: 107,
    title: "Open story by bob in product 1",
    productId: 1,
    openedBy: "bob",
    status: "active",
    stage: "developing",
    assignedTo: "bob",
    gaps: [],
  },
  {
    id: 201,
    title: "Product 2 story by alice",
    productId: 2,
    openedBy: "alice",
    status: "active",
    stage: "planned",
    assignedTo: "alice",
    gaps: [],
  },
];

const SYNTHETIC_NOTIFICATIONS = {
  alice: [
    {
      id: "notif_1",
      title: "Story #101 updated",
      summary: "Status moved to developing (untrusted upstream text)",
      ref: VALID_ALICE_REF,
      createdAt: "2026-12-16T08:00:00Z",
    },
    {
      id: "notif_2",
      title: "Secret audit item",
      summary: "Only visible to security scope",
      ref: VALID_SECRET_REF,
      createdAt: "2026-12-16T08:10:00Z",
    },
  ],
  bob: [
    {
      id: "notif_b1",
      title: "Story #107 assigned to you",
      summary: "Assigned to bob",
      ref: VALID_BOB_REF,
      createdAt: "2026-12-16T08:05:00Z",
    },
  ],
};

const FORBIDDEN_INPUT_KEYS = new Set(["account", "openedBy", "scope", "writeLevel", "method", "confirmState"]);

function makeEnvelope(ok, opId, extra) {
  return {
    ok,
    opId,
    completeness: extra.completeness ?? "complete",
    gaps: extra.gaps ?? [],
    untrusted: true,
    ...(extra.data !== undefined ? { data: extra.data } : {}),
    ...(extra.error !== undefined ? { error: extra.error } : {}),
  };
}

export function createFakeBackend() {
  const tokens = {
    alice: "tok_synth_alice_001",
    bob: "tok_synth_bob_002",
  };
  const calls = [];
  let seq = 0;

  async function invoke(name, input, token) {
    seq += 1;
    const opId = `op_synth_${seq}`;
    calls.push({ name, input, token, opId });

    const actor = token === tokens.alice ? "alice" : token === tokens.bob ? "bob" : null;
    if (!actor) {
      return {
        status: 401,
        body: makeEnvelope(false, opId, {
          completeness: "partial",
          gaps: ["UNAUTHORIZED"],
          error: { code: "UNAUTHORIZED", message: "Invalid or missing personal token" },
        }),
      };
    }

    const payload = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    for (const key of FORBIDDEN_INPUT_KEYS) {
      if (Object.hasOwn(payload, key)) {
        return {
          status: 400,
          body: makeEnvelope(false, opId, {
            completeness: "partial",
            gaps: ["FORBIDDEN_OVERRIDE_FIELD"],
            error: { code: "FORBIDDEN_OVERRIDE_FIELD", message: `Override field '${key}' is forbidden` },
          }),
        };
      }
    }

    if (name === "query_stories") {
      const productId = payload.productId;
      if (typeof productId !== "number" || !Number.isInteger(productId) || productId < 1) {
        return {
          status: 400,
          body: makeEnvelope(false, opId, {
            completeness: "partial",
            gaps: ["INVALID_PRODUCT_ID"],
            error: { code: "INVALID_PRODUCT_ID", message: "productId must be a positive integer" },
          }),
        };
      }
      if (actor === "bob" && productId === 2) {
        return {
          status: 403,
          body: makeEnvelope(false, opId, {
            completeness: "partial",
            gaps: ["PRODUCT_FORBIDDEN"],
            error: { code: "FORBIDDEN", message: "Actor has no access to productId 2" },
          }),
        };
      }

      const openedByMe = payload.openedByMe ?? true;
      const openOnly = payload.openOnly ?? true;
      const page = Number.isInteger(payload.page) && payload.page >= 1 ? payload.page : 1;
      const limit = Number.isInteger(payload.limit) && payload.limit >= 1 ? payload.limit : 2;

      const filtered = SYNTHETIC_STORIES.filter((item) => {
        if (item.productId !== productId) return false;
        if (openedByMe && item.openedBy !== actor) return false;
        if (openOnly && item.status === "closed") return false;
        return true;
      });

      const start = (page - 1) * limit;
      const items = filtered.slice(start, start + limit);
      const total = filtered.length;
      const hasMore = start + items.length < total;
      const itemGaps = [...new Set(items.flatMap((it) => it.gaps))];
      const completeness = itemGaps.length > 0 ? "partial" : "complete";

      return {
        status: 200,
        body: makeEnvelope(true, opId, {
          completeness,
          gaps: itemGaps,
          data: { items, page, limit, total, hasMore, pageStamp: "f".repeat(64) },
        }),
      };
    }

    if (name === "list_notifications") {
      const page = Number.isInteger(payload.page) && payload.page >= 1 ? payload.page : 1;
      const limit = Number.isInteger(payload.limit) && payload.limit >= 1 ? payload.limit : 20;
      const all = SYNTHETIC_NOTIFICATIONS[actor] ?? [];
      const start = (page - 1) * limit;
      const items = all.slice(start, start + limit);
      return {
        status: 200,
        body: makeEnvelope(true, opId, {
          completeness: "complete",
          gaps: [],
          data: { items, page, limit, total: all.length, hasMore: start + items.length < all.length },
        }),
      };
    }

    if (name === "open_link") {
      const ref = payload.ref;
      if (typeof ref !== "string" || ref.length === 0) {
        return {
          status: 400,
          body: makeEnvelope(false, opId, {
            completeness: "partial",
            gaps: ["INVALID_REF"],
            error: { code: "INVALID_REF", message: "ref must be a non-empty string" },
          }),
        };
      }
      if (ref === VALID_ALICE_REF && actor === "alice") {
        return {
          status: 200,
          body: makeEnvelope(true, opId, {
            completeness: "complete",
            gaps: [],
            data: { ref, kind: "story", item: SYNTHETIC_STORIES[0] },
          }),
        };
      }
      if (ref === VALID_BOB_REF && actor === "bob") {
        return {
          status: 200,
          body: makeEnvelope(true, opId, {
            completeness: "complete",
            gaps: [],
            data: { ref, kind: "story", item: SYNTHETIC_STORIES[6] },
          }),
        };
      }
      return {
        status: 404,
        body: makeEnvelope(false, opId, {
          completeness: "partial",
          gaps: ["NOT_VISIBLE"],
          error: { code: "NOT_VISIBLE", message: "Referenced resource is not visible to current actor" },
        }),
      };
    }

    if (name === "confirm_operation") {
      return {
        status: 200,
        body: makeEnvelope(true, opId, {
          completeness: "complete",
          gaps: [],
          data: {
            confirmedOpId: payload.opId,
            previewAck: payload.previewAck,
            proofSeen: typeof payload.proof === "string" && payload.proof.length >= 24,
          },
        }),
      };
    }

    return {
      status: 404,
      body: makeEnvelope(false, opId, {
        completeness: "partial",
        gaps: ["UNKNOWN_TOOL"],
        error: { code: "UNKNOWN_TOOL", message: `Unknown tool: ${name}` },
      }),
    };
  }

  return { invoke, tokens, calls };
}

export async function startServer(server) {
  await new Promise((resolve, reject) => {
    const onErr = (err) => {
      server.off("listening", onListen);
      reject(err);
    };
    const onListen = () => {
      server.off("error", onErr);
      resolve();
    };
    server.once("error", onErr);
    server.once("listening", onListen);
    server.listen(0, "127.0.0.1");
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const url = `http://127.0.0.1:${addr.port}`;
  return {
    url,
    port: addr.port,
    close: () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          server.closeAllConnections?.();
          resolve();
        }, 1500);
        server.closeAllConnections?.();
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
  };
}

export async function startRedirectServer(targetUrl, statusCode = 302) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      hasAuth: Boolean(req.headers.authorization),
    });
    res.writeHead(statusCode, {
      Location: targetUrl,
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify({ redirected: true }));
  });
  const started = await startServer(server);
  return { ...started, requests };
}
