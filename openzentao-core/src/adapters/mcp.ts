import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { failure, version, type Tool } from "../core/transport.js";
import { loadCatalogTools } from "./catalog.js";
import { createHttpClient } from "./client.js";
import { isValidToolName, toolsToMcpTools } from "./spec.js";

const MCP_PROTOCOL_VERSION = "2025-11-25";
const MAX_LINE_BYTES = 256 * 1024;

export interface McpServerOptions {
  env?: NodeJS.ProcessEnv;
  tools?: readonly Tool[];
  fetchImpl?: typeof fetch;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: string | number | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

/**
 * 创建 MCP 2025-11-25 JSON-RPC 请求处理器。
 * 工具清单优先通过 HTTP GET /v1/openapi.json 获取，工具调用通过 HTTP POST /v1/{name} 执行，
 * 凭据仅来自环境变量 OZT_TOKEN，MCP 工具参数不包含任何传输凭据。
 */
export function createMcpServer(options: McpServerOptions = {}) {
  const env = options.env ?? process.env;
  const client = createHttpClient({
    url: env.OZT_URL,
    token: env.OZT_TOKEN,
    fetchImpl: options.fetchImpl,
  });

  async function resolveTools(): Promise<
    | { ok: true; tools: readonly Tool[] }
    | { ok: false; code: number; message: string; data?: unknown }
  > {
    if (options.tools) {
      return { ok: true, tools: options.tools };
    }

    const fetched = await client.fetchOpenApiTools();
    if (fetched.ok) {
      return { ok: true, tools: fetched.tools };
    }

    if (fetched.networkError) {
      try {
        const fallback = await loadCatalogTools();
        if (fallback.length > 0) {
          return { ok: true, tools: fallback };
        }
      } catch {
        // 回退目录异常仍按远端不可达返回
      }
    }

    return {
      ok: false,
      code: -32000,
      message: fetched.reply.body.error?.message ?? "Failed to retrieve tools from HTTP endpoint",
      data: fetched.reply.body,
    };
  }

  async function handleMessage(msg: unknown): Promise<JsonRpcResponse | null> {
    if (!isPlainObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return rpcError(null, -32600, "Invalid Request");
    }

    const hasId = Object.hasOwn(msg, "id") && msg.id !== undefined;
    if (hasId && typeof msg.id !== "string" && typeof msg.id !== "number" && msg.id !== null) {
      return rpcError(null, -32600, "Invalid Request id");
    }

    // JSON-RPC 通知不产生响应
    if (!hasId) {
      return null;
    }

    const id = msg.id as string | number | null;
    const method = msg.method;
    const params = msg.params;

    if (method === "initialize") {
      return rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "openzentao-core",
          version,
        },
      });
    }

    if (method === "ping") {
      return rpcResult(id, {});
    }

    if (method === "tools/list") {
      const resolved = await resolveTools();
      if (!resolved.ok) {
        return rpcError(id, resolved.code, resolved.message, resolved.data);
      }
      return rpcResult(id, {
        tools: toolsToMcpTools(resolved.tools),
      });
    }

    if (method === "tools/call") {
      if (!isPlainObject(params) || typeof params.name !== "string" || !isValidToolName(params.name)) {
        return rpcError(id, -32602, "Invalid params: expected valid tool 'name'");
      }
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!isPlainObject(args)) {
        return rpcError(id, -32602, "Invalid params: 'arguments' must be an object");
      }

      const reply = await client.invoke(params.name, args);
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(reply.body) }],
        structuredContent: reply.body,
        isError: !reply.body.ok,
      });
    }

    return rpcError(id, -32601, `Method not found: ${method}`);
  }

  return { handleMessage };
}

export interface StdioMcpOptions extends McpServerOptions {
  stdin?: NodeJS.ReadableStream;
  stdout?: { write(chunk: string): unknown };
}

export function startStdioMcp(options: StdioMcpOptions = {}) {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const server = createMcpServer(options);

  let buffer = Buffer.alloc(0);
  let droppingLongLine = false;
  let chain: Promise<void> = Promise.resolve();

  const enqueueLine = (line: string) => {
    chain = chain.then(async () => {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        return;
      }

      let hasProto = false;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed, (key, val) => {
          if (key === "__proto__") {
            hasProto = true;
          }
          return val;
        });
      } catch {
        stdout.write(`${JSON.stringify(rpcError(null, -32700, "Parse error"))}\n`);
        return;
      }

      if (hasProto) {
        stdout.write(`${JSON.stringify(rpcError(null, -32600, "Invalid Request: forbidden __proto__ key"))}\n`);
        return;
      }

      if (Array.isArray(parsed)) {
        stdout.write(`${JSON.stringify(rpcError(null, -32600, "JSON-RPC batch requests are not supported"))}\n`);
        return;
      }

      try {
        const reply = await server.handleMessage(parsed);
        if (reply !== null) {
          stdout.write(`${JSON.stringify(reply)}\n`);
        }
      } catch {
        const fallback = failure(500, "INTERNAL_ERROR", "MCP server error", `mcp_${randomUUID()}`);
        stdout.write(`${JSON.stringify(rpcError(null, -32603, "Internal error", fallback.body))}\n`);
      }
    });
  };

  const onData = (chunk: Buffer | string) => {
    const incoming = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    buffer = Buffer.concat([buffer, incoming]);

    while (true) {
      const nlIndex = buffer.indexOf(0x0a);
      if (nlIndex < 0) {
        if (buffer.length > MAX_LINE_BYTES) {
          buffer = Buffer.alloc(0);
          droppingLongLine = true;
          chain = chain.then(() => {
            stdout.write(`${JSON.stringify(rpcError(null, -32600, "Line exceeds maximum allowed size"))}\n`);
          });
        }
        break;
      }

      const rawSlice = buffer.subarray(0, nlIndex);
      buffer = buffer.subarray(nlIndex + 1);
      if (droppingLongLine) {
        droppingLongLine = false;
        continue;
      }
      if (rawSlice.length > MAX_LINE_BYTES) {
        chain = chain.then(() => {
          stdout.write(`${JSON.stringify(rpcError(null, -32600, "Line exceeds maximum allowed size"))}\n`);
        });
        continue;
      }

      const line = rawSlice.toString("utf8").replace(/\r$/, "");
      enqueueLine(line);
    }
  };

  const onEnd = () => {
    if (!droppingLongLine && buffer.length > 0) {
      const line = buffer.toString("utf8").replace(/\r$/, "");
      buffer = Buffer.alloc(0);
      enqueueLine(line);
    }
  };

  stdin.on("data", onData);
  stdin.on("end", onEnd);

  return {
    waitForIdle: () => chain,
    stop: () => {
      stdin.off("data", onData);
      stdin.off("end", onEnd);
    },
  };
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isEntry) {
  startStdioMcp();
}
