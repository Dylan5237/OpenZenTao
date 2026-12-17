import { randomUUID } from "node:crypto";
import { createHttpClient as createUpstreamClient } from "../../dist/adapters/client.js";
import { tools } from "../../dist/core/catalog.js";
import { failure } from "../../dist/core/transport.js";

// Employee CLI/MCP allows read tools, preview_operation and get_operation;
// confirm_operation stays exclusively on the independent signing terminal,
// while production read-only servers keep real writes closed (READ_ONLY).
const allowedNames = new Set(tools
  .filter((tool) => tool.access === "read" || tool.name === "preview_operation")
  .map((tool) => tool.name));

export function createHttpClient(options) {
  const upstream = createUpstreamClient(options);

  return {
    async invoke(name, input) {
      if (!allowedNames.has(name)) {
        return failure(403, "TOOL_NOT_ALLOWED", "员工接入仅提供本版本开放的查询、预览与回执工具", `access_${randomUUID()}`);
      }
      return upstream.invoke(name, input);
    },
    async fetchOpenApiTools() {
      const result = await upstream.fetchOpenApiTools();
      if (!result.ok) return result;
      return { ok: true, tools: result.tools.filter((tool) => allowedNames.has(tool.name)) };
    },
  };
}
