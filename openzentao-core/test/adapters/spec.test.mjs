import { test } from "node:test";
import assert from "node:assert/strict";
import { adapterUrl, createFakeTools } from "./_helper.mjs";

const { openapi, toolsToMcpTools, toolsFromOpenApi, isValidToolName } = await import(adapterUrl("adapters/spec.js"));
const { loadCatalogTools } = await import(adapterUrl("adapters/catalog.js"));

test("openapi(tools) 生成合规 OpenAPI 3.1.0 文档并支持动态工具与 Bearer 鉴权", () => {
  const tools = createFakeTools();
  const doc = openapi(tools);

  assert.equal(doc.openapi, "3.1.0");
  assert.equal(doc.info.version, "1.0.0");
  assert.ok(doc.components?.securitySchemes?.bearerAuth);
  assert.equal(doc.components.securitySchemes.bearerAuth.type, "http");
  assert.equal(doc.components.securitySchemes.bearerAuth.scheme, "bearer");
  assert.ok(doc.components?.schemas?.Envelope);

  assert.ok(doc.paths["/healthz"]?.get);
  assert.ok(doc.paths["/v1/openapi.json"]?.get);
  assert.equal(doc.paths["/healthz"].get.security?.length ?? 0, 0);

  for (const tool of tools) {
    const op = doc.paths[`/v1/${tool.name}`]?.post;
    assert.ok(op, `missing POST /v1/${tool.name}`);
    assert.equal(op.operationId, tool.name);
    assert.equal(op["x-ozt-access"], tool.access);
    assert.deepEqual(op.security, [{ bearerAuth: [] }]);
    assert.ok(op.requestBody?.content?.["application/json"]?.schema);
    assert.ok(op.responses?.["200"]?.content?.["application/json"]?.schema);
  }

  const customDoc = openapi([
    {
      name: "custom_probe",
      description: "Custom dynamically registered tool",
      access: "preview",
      inputSchema: { type: "object", properties: { targetId: { type: "integer" } } },
    },
  ]);
  assert.ok(customDoc.paths["/v1/custom_probe"]?.post);
  assert.equal(customDoc.paths["/v1/query_stories"], undefined);
});

test("openapi(tools) 拒绝非法或重复工具名", () => {
  assert.equal(isValidToolName("query_stories"), true);
  assert.equal(isValidToolName("QueryStories"), false);
  assert.equal(isValidToolName("../secret"), false);
  assert.equal(isValidToolName("a/b"), false);

  assert.throws(() =>
    openapi([
      {
        name: "BadName",
        description: "bad",
        access: "read",
        inputSchema: { type: "object", properties: {} },
      },
    ]),
  );

  assert.throws(() =>
    openapi([
      {
        name: "dup_tool",
        description: "a",
        access: "read",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "dup_tool",
        description: "b",
        access: "read",
        inputSchema: { type: "object", properties: {} },
      },
    ]),
  );
});

test("toolsToMcpTools 剥离传输凭据字段但保留业务确认凭据字段", () => {
  const dirtyTools = [
    ...createFakeTools(),
    {
      name: "polluted_tool",
      description: "Tool with accidental transport auth properties",
      access: "read",
      inputSchema: {
        type: "object",
        required: ["productId", "authorization", "oztToken"],
        properties: {
          productId: { type: "integer" },
          authorization: { type: "string" },
          bearerToken: { type: "string" },
          oztToken: { type: "string" },
          api_key: { type: "string" },
          cookie: { type: "string" },
          headers: { type: "object" },
        },
      },
    },
  ];

  const mcpTools = toolsToMcpTools(dirtyTools);
  assert.equal(mcpTools.length, dirtyTools.length);

  const polluted = mcpTools.find((t) => t.name === "polluted_tool");
  assert.ok(polluted);
  assert.equal(polluted.inputSchema.type, "object");
  assert.deepEqual(Object.keys(polluted.inputSchema.properties), ["productId"]);
  assert.deepEqual(polluted.inputSchema.required, ["productId"]);

  const confirm = mcpTools.find((t) => t.name === "confirm_operation");
  assert.ok(confirm);
  assert.ok("opId" in confirm.inputSchema.properties);
  assert.ok("previewAck" in confirm.inputSchema.properties);
  assert.ok("proof" in confirm.inputSchema.properties);
  assert.equal(confirm.annotations.readOnlyHint, false);
  assert.equal(confirm.annotations.destructiveHint, true);

  const query = mcpTools.find((t) => t.name === "query_stories");
  assert.ok(query);
  assert.equal(query.annotations.readOnlyHint, true);
  assert.equal(query.annotations.destructiveHint, false);
});

test("toolsFromOpenApi(openapi(tools)) 可无损还原 Tool[]", () => {
  const tools = createFakeTools();
  const doc = openapi(tools);
  const roundTripped = toolsFromOpenApi(doc);
  assert.deepEqual(roundTripped, tools);
});

test("loadCatalogTools 动态加载真实 src/core/catalog.ts 并完整生成 OpenAPI 与 MCP 工具", async () => {
  const catalogTools = await loadCatalogTools();
  assert.ok(catalogTools.length >= 18);

  const names = new Set(catalogTools.map((t) => t.name));
  for (const requiredName of [
    "query_stories",
    "list_notifications",
    "open_link",
    "preview_operation",
    "confirm_operation",
    "get_operation",
  ]) {
    assert.ok(names.has(requiredName), `catalog missing ${requiredName}`);
  }

  const doc = openapi(catalogTools);
  const mcpTools = toolsToMcpTools(catalogTools);
  assert.equal(mcpTools.length, catalogTools.length);

  const confirm = mcpTools.find((t) => t.name === "confirm_operation");
  assert.ok(confirm);
  assert.ok("proof" in confirm.inputSchema.properties);
  assert.ok("previewAck" in confirm.inputSchema.properties);
  assert.ok("opId" in confirm.inputSchema.properties);

  const roundTripped = toolsFromOpenApi(doc);
  assert.deepEqual(roundTripped, catalogTools);
  for(const tool of [roundTripped.find(t=>t.name==="list_notifications"),mcpTools.find(t=>t.name==="list_notifications")]){
    const data=tool.dataSchema??tool.outputSchema.properties.data;
    const notice=data.properties.items.items;
    assert.deepEqual(notice.properties.event.enum,["task_due","task_rescheduled","design_handoff","bug_release_check",
      "bug_accepted","task_digest","task_today","task_overdue","task_assigned","manager_rescheduled"]);
    assert.deepEqual(notice.properties.direction.enum,["earlier","later"]);
    assert.ok(notice.properties.actionId && notice.properties.previousDeadline && notice.properties.reason);
    assert.ok(notice.required.includes("deadline"));
    assert.ok(notice.properties.deadline.anyOf.some(d=>d.format==="date"));
    assert.ok(notice.properties.deadline.anyOf.some(d=>d.type==="null"));
  }
});
