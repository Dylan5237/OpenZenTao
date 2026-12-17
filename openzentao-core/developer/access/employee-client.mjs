import { randomUUID } from "node:crypto";
import { createHttpClient as createUpstreamClient } from "../../dist/adapters/client.js";
import { tools } from "../../dist/core/catalog.js";
import { failure } from "../../dist/core/transport.js";

// get_operation can reconcile pending receipts even though the public catalog labels it read.
const allowedNames = new Set(tools
  .filter((tool) => tool.access === "read" && tool.name !== "get_operation")
  .map((tool) => tool.name));

export function createHttpClient(options) {
  const upstream = createUpstreamClient(options);

  return {
    async invoke(name, input) {
      if (!allowedNames.has(name)) {
        return failure(403, "TOOL_NOT_ALLOWED", "员工接入仅提供本版本的只读查询", `access_${randomUUID()}`);
      }
      return upstream.invoke(name, input);
    },
    async fetchOpenApiTools() {
      const result = await upstream.fetchOpenApiTools();
      if (!result.ok) return result;
      return { ok: true, tools: result.tools.filter((tool) => tool.access === "read" && allowedNames.has(tool.name)) };
    },
  };
}
