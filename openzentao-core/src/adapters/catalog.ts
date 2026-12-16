import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Tool } from "../core/transport.js";

const CATALOG_MODULE: string = "../core/catalog.js";
const VALID_ACCESS = new Set<Tool["access"]>(["read", "preview", "confirm"]);

function isValidToolShape(value: unknown): value is Tool {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    record.name.length > 0 &&
    typeof record.description === "string" &&
    typeof record.access === "string" &&
    VALID_ACCESS.has(record.access as Tool["access"]) &&
    typeof record.inputSchema === "object" &&
    record.inputSchema !== null &&
    !Array.isArray(record.inputSchema)
  );
}

/**
 * 动态加载主控提供的 ../core/catalog.js (导出 tools: Tool[])。
 * 仅在 ../core/catalog.js 文件尚未落盘时返回空数组，避免遮蔽模块内部异常。
 */
export async function loadCatalogTools(): Promise<Tool[]> {
  let resolvedUrl: string;
  try {
    resolvedUrl = import.meta.resolve(CATALOG_MODULE);
  } catch {
    return [];
  }

  if (resolvedUrl.startsWith("file://")) {
    const targetPath = fileURLToPath(resolvedUrl);
    if (!existsSync(targetPath)) {
      return [];
    }
  }

  const mod = (await import(CATALOG_MODULE)) as { tools?: unknown };
  if (!Array.isArray(mod.tools)) {
    throw new Error("Invalid catalog module: expected exported array 'tools'");
  }
  for (const item of mod.tools) {
    if (!isValidToolShape(item)) {
      throw new Error("Invalid catalog entry: each tool must conform to Tool");
    }
  }
  return mod.tools;
}
