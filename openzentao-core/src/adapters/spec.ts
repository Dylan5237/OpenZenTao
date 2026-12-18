import { version, type Tool } from "../core/transport.js";

export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

const TRANSPORT_CREDENTIAL_KEY_NORMALIZED = new Set([
  "authorization",
  "bearer",
  "bearertoken",
  "ozttoken",
  "apikey",
  "cookie",
  "cookies",
  "headers",
  "accesstoken",
  "authtoken",
  "authheader",
  "tokenheader",
]);

const VALID_ACCESS_LEVELS = new Set<Tool["access"]>(["read", "preview", "confirm"]);

export const ENVELOPE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["ok", "opId", "completeness", "gaps", "untrusted"],
  oneOf: [
    { properties: { ok: { const: true } }, required: ["data"], not: { required: ["error"] } },
    { properties: { ok: { const: false } }, required: ["error"], not: { required: ["data"] } },
  ],
  properties: {
    ok: { type: "boolean" },
    opId: { type: "string" },
    completeness: { type: "string", enum: ["complete", "partial"] },
    gaps: { type: "array", items: { type: "string" } },
    untrusted: { type: "boolean", const: true },
    data: {},
    error: {
      type: "object",
      additionalProperties: false,
      required: ["code", "message"],
      properties: {
        code: { type: "string" },
        message: { type: "string" },
      },
    },
  },
};

function envelopeFor(tool:Tool) {
  const out=cloneJsonValue(ENVELOPE_JSON_SCHEMA) as Record<string,unknown>;
  if(tool.dataSchema)(out.properties as Record<string,unknown>).data=cloneJsonValue(tool.dataSchema);
  return out;
}

export interface OpenApiDocument {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
    description: string;
  };
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http";
        scheme: "bearer";
        description: string;
      };
    };
    schemas: {
      Envelope: Record<string, unknown>;
    };
  };
  paths: Record<string, Record<string, unknown>>;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
  };
}

export function isValidToolName(name: string): boolean {
  return typeof name === "string" && TOOL_NAME_PATTERN.test(name);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizePropertyKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function isTransportCredentialKey(key: string): boolean {
  return TRANSPORT_CREDENTIAL_KEY_NORMALIZED.has(normalizePropertyKey(key));
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      out[key] = cloneJsonValue(value[key]);
    }
    return out;
  }
  return value;
}

function stripCredentialPropertiesFromSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const cloned = cloneJsonValue(schema) as Record<string, unknown>;
  if (isPlainRecord(cloned.properties)) {
    const filteredProps: Record<string, unknown> = {};
    const removedKeys = new Set<string>();
    for (const [key, propSchema] of Object.entries(cloned.properties)) {
      if (isTransportCredentialKey(key)) {
        removedKeys.add(key);
        continue;
      }
      filteredProps[key] = isPlainRecord(propSchema)
        ? stripCredentialPropertiesFromSchema(propSchema)
        : propSchema;
    }
    cloned.properties = filteredProps;
    if (Array.isArray(cloned.required)) {
      cloned.required = cloned.required.filter(
        (item): item is string => typeof item === "string" && !removedKeys.has(item) && !isTransportCredentialKey(item),
      );
    }
  }
  return cloned;
}

/**
 * 深拷贝并标准化工具输入 JSON Schema，确保根节点为 object 且剥离传输级凭据字段，
 * 同时保留如 confirmToken / previewAck / opId 等业务参数。
 */
export function sanitizeInputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainRecord(schema)) {
    return { type: "object", properties: {} };
  }
  const sanitized = stripCredentialPropertiesFromSchema(schema);
  if (sanitized.type !== "object") {
    sanitized.type = "object";
  }
  return sanitized;
}

function assertValidTool(tool: Tool): void {
  if (!isPlainRecord(tool)) {
    throw new Error("Tool entry must be a plain object");
  }
  if (!isValidToolName(tool.name)) {
    throw new Error(`Invalid tool name: ${String(tool.name)}`);
  }
  if (typeof tool.description !== "string" || tool.description.length === 0) {
    throw new Error(`Tool '${tool.name}' must have a non-empty description`);
  }
  if (!VALID_ACCESS_LEVELS.has(tool.access)) {
    throw new Error(`Tool '${tool.name}' has invalid access level: ${String(tool.access)}`);
  }
  if (!isPlainRecord(tool.inputSchema)) {
    throw new Error(`Tool '${tool.name}' inputSchema must be a plain object`);
  }
}

/**
 * 从主控导出的 tools: Tool[] 生成 OpenAPI 3.1.0 文档。
 */
export function openapi(tools: Tool[], sessions=false): OpenApiDocument {
  if (!Array.isArray(tools)) {
    throw new Error("tools must be an array");
  }

  const seen = new Set<string>();
  const paths: Record<string, Record<string, unknown>> = {
    "/healthz": {
      get: {
        operationId: "healthz",
        summary: "Service health and version check",
        security: [],
        responses: {
          "200": {
            description: "Healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["ok", "status", "version"],
                  properties: {
                    ok: { type: "boolean", const: true },
                    status: { type: "string", const: "ok" },
                    version: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/openapi.json": {
      get: {
        operationId: "get_openapi",
        summary: "OpenAPI specification generated from registered tools",
        security: [],
        responses: {
          "200": {
            description: "OpenAPI 3.1.0 document",
            content: {
              "application/json": {
                schema: { type: "object" },
              },
            },
          },
        },
      },
    },
  };

  for (const tool of tools) {
    assertValidTool(tool);
    if (seen.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${tool.name}`);
    }
    seen.add(tool.name);

    paths[`/v1/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.description,
        description: tool.description,
        "x-ozt-access": tool.access,
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: sanitizeInputSchema(tool.inputSchema),
            },
          },
        },
        responses: {
          "200": {
            description: "Uniform OpenZenTao Envelope response",
            content: {
              "application/json": {
                schema: envelopeFor(tool),
              },
            },
          },
          "4XX": {
            description: "Uniform OpenZenTao error Envelope",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Envelope" },
              },
            },
          },
          "5XX": {
            description: "Upstream, projection or service unavailable",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Envelope" } } },
          },
        },
      },
    };
  }

  if(sessions)for(const login of [true,false]){
    const op=login?"login":"logout";
    paths["/session/"+op]={post:{
      operationId:op,security:login?[]:[{bearerAuth:[]}],
      summary:login?"本人登录，返回 account、token 和 expiresAt":"撤销当前个人会话",
      requestBody:{required:true,content:{"application/json":{schema:{
        type:"object",additionalProperties:false,required:login?["account","password"]:[],
        properties:login?{account:{type:"string"},password:{type:"string",format:"password",writeOnly:true},
          registration:{oneOf:[{const:"revoke"},{type:"object",additionalProperties:false,
            required:["publicKey","proof"],properties:{publicKey:{type:"string"},proof:{type:"string"}}}]}}:{}
      }}}},
      responses:{"200":{description:"个人会话结果",content:{"application/json":{schema:{$ref:"#/components/schemas/Envelope"}}}}}
    }};
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "OpenZenTao Core API",
      version,
      description: "OpenZenTao Core API with individual sessions and scoped product grants.",
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Opaque personal token sent via Authorization Bearer header.",
        },
      },
      schemas: {
        Envelope: cloneJsonValue(ENVELOPE_JSON_SCHEMA) as Record<string, unknown>,
      },
    },
    paths,
  };
}

const _openapiSignatureCheck: (tools: Tool[]) => OpenApiDocument = openapi;
void _openapiSignatureCheck;

export function toolsToMcpTools(tools: readonly Tool[]): McpToolDefinition[] {
  const seen = new Set<string>();
  const out: McpToolDefinition[] = [];
  for (const tool of tools) {
    assertValidTool(tool);
    if (seen.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${tool.name}`);
    }
    seen.add(tool.name);
    out.push({
      name: tool.name,
      description: tool.description,
      inputSchema: sanitizeInputSchema(tool.inputSchema),
      outputSchema: envelopeFor(tool),
      annotations: {
        readOnlyHint: tool.access === "read" && tool.name !== "get_operation",
        destructiveHint: tool.access === "confirm",
        idempotentHint: tool.access === "read" || tool.access === "preview",
      },
    });
  }
  return out;
}

export function toolsFromOpenApi(doc: unknown): Tool[] {
  if (!isPlainRecord(doc) || !isPlainRecord(doc.paths)) {
    throw new Error("Invalid OpenAPI document: missing paths");
  }
  const result: Tool[] = [];
  for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
    if (!pathKey.startsWith("/v1/") || pathKey === "/v1/openapi.json") {
      continue;
    }
    const name = pathKey.slice("/v1/".length);
    if (!isValidToolName(name) || !isPlainRecord(pathItem) || !isPlainRecord(pathItem.post)) {
      continue;
    }
    const postOp = pathItem.post;
    const access = postOp["x-ozt-access"];
    if (typeof access !== "string" || !VALID_ACCESS_LEVELS.has(access as Tool["access"])) {
      throw new Error(`Invalid x-ozt-access on path ${pathKey}`);
    }
    const description =
      typeof postOp.description === "string"
        ? postOp.description
        : typeof postOp.summary === "string"
          ? postOp.summary
          : name;
    const reqBody = isPlainRecord(postOp.requestBody) ? postOp.requestBody : undefined;
    const content = reqBody && isPlainRecord(reqBody.content) ? reqBody.content : undefined;
    const appJson = content && isPlainRecord(content["application/json"]) ? content["application/json"] : undefined;
    const rawSchema = appJson && isPlainRecord(appJson.schema) ? appJson.schema : { type: "object" };

    let data:unknown=postOp;
    for(const key of ["responses","200","content","application/json","schema","properties","data"])
      data=isPlainRecord(data)?data[key]:undefined;
    result.push({
      ...(isPlainRecord(data) && Object.keys(data).length ? {dataSchema:data} : {}),
      name,
      description,
      access: access as Tool["access"],
      inputSchema: sanitizeInputSchema(rawSchema),
    });
  }
  return result;
}
