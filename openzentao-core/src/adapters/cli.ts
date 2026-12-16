import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { failure, type Reply } from "../core/transport.js";
import { createHttpClient } from "./client.js";
import { isValidToolName } from "./spec.js";

const MAX_STDIN_BYTES = 64 * 1024;

export interface CliIo {
  env?: NodeJS.ProcessEnv;
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  stdout?: { write(chunk: string): unknown };
  fetchImpl?: typeof fetch;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseJsonObjectText(text: string, opId: string): { ok: true; data: Record<string, unknown> } | { ok: false; reply: Reply } {
  let hasProto = false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, (key, val) => {
      if (key === "__proto__") {
        hasProto = true;
      }
      return val;
    });
  } catch {
    return {
      ok: false,
      reply: failure(400, "INVALID_JSON", "Input must be a valid JSON object", opId),
    };
  }
  if (hasProto || !isPlainObject(parsed)) {
    return {
      ok: false,
      reply: failure(400, "INVALID_INPUT", "Input must be a plain JSON object", opId),
    };
  }
  return { ok: true, data: parsed };
}

async function readBoundedStdin(stream: NodeJS.ReadableStream, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("STDIN_TOO_LARGE");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function writeEnvelope(stdout: { write(chunk: string): unknown }, reply: Reply): number {
  stdout.write(`${JSON.stringify(reply.body)}\n`);
  return reply.body.ok ? 0 : 1;
}

/**
 * CLI 入口函数：
 * 用法: node dist/adapters/cli.js <tool_name> ['{...}' | -]
 * 仅从环境变量 OZT_URL 与 OZT_TOKEN 读取连接凭据并通过 HTTP 请求执行。
 */
export async function runCli(argv: readonly string[], io: CliIo = {}): Promise<number> {
  const env = io.env ?? process.env;
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const opId = `cli_${randomUUID()}`;

  for (const arg of argv) {
    if (arg === "--token" || arg === "-t" || arg.startsWith("--token=") || arg.startsWith("-t=")) {
      return writeEnvelope(
        stdout,
        failure(400, "INVALID_ARGS", "Credentials must be provided via OZT_TOKEN, never CLI arguments", opId),
      );
    }
  }

  if (argv.length < 1 || argv.length > 2) {
    return writeEnvelope(
      stdout,
      failure(400, "INVALID_ARGS", "Usage: cli <tool_name> [json_object | -]", opId),
    );
  }

  const toolName = argv[0] ?? "";
  if (!isValidToolName(toolName)) {
    return writeEnvelope(
      stdout,
      failure(400, "INVALID_TOOL_NAME", "Tool name must match /^[a-z][a-z0-9_]{0,63}$/", opId),
    );
  }

  let inputData: Record<string, unknown>;
  const secondArg = argv[1];
  if (secondArg !== undefined && secondArg !== "-") {
    const parsed = parseJsonObjectText(secondArg, opId);
    if (!parsed.ok) {
      return writeEnvelope(stdout, parsed.reply);
    }
    inputData = parsed.data;
  } else if (secondArg === undefined && stdin.isTTY) {
    inputData = {};
  } else {
    let rawStdin: string;
    try {
      rawStdin = await readBoundedStdin(stdin, MAX_STDIN_BYTES);
    } catch {
      return writeEnvelope(
        stdout,
        failure(413, "PAYLOAD_TOO_LARGE", "stdin input exceeds maximum allowed size", opId),
      );
    }
    const trimmed = rawStdin.trim();
    if (trimmed.length === 0) {
      inputData = {};
    } else {
      const parsed = parseJsonObjectText(trimmed, opId);
      if (!parsed.ok) {
        return writeEnvelope(stdout, parsed.reply);
      }
      inputData = parsed.data;
    }
  }

  const client = createHttpClient({
    url: env.OZT_URL,
    token: env.OZT_TOKEN,
    fetchImpl: io.fetchImpl,
  });

  const reply = await client.invoke(toolName, inputData);
  return writeEnvelope(stdout, reply);
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isEntry) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      const reply = failure(500, "INTERNAL_ERROR", "CLI internal error", `cli_${randomUUID()}`);
      process.stdout.write(`${JSON.stringify(reply.body)}\n`);
      process.exitCode = 1;
    });
}
