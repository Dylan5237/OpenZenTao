---
name: my-open-stories
description: 通过 OpenZenTao Core 公开 API（与 HTTP/CLI/MCP 共用契约）按产品自动翻页列出本人提出且未关闭的需求、原生环节（stage）、责任人（assignedTo）、有效叶子任务进度（leafTaskCount/doneLeafTaskCount/openLeafTaskCount）及证据缺口（gaps），支持 pageStamp 一致性校验与 RESULT_CHANGED 自动丢弃重查。
---

# 按产品查询本人提出且未关闭的需求

## 适用场景

当需要按 `productId` 完整盘点**本人作为提出人且状态未关闭**的需求清单，并核实其原生环节、责任人、有效叶子任务进度和信息缺口时使用本 Skill。

## 契约与安全红线

1. **只读与凭据隔离**：广场员工包通过 `openzentao.mjs stories` 复用本机受保护的个人短期会话；隔离或自定义进程方式通过环境变量 `OZT_URL`（回环 HTTP 或 HTTPS）与个人业务令牌 `OZT_TOKEN` 运行，拒绝重定向（`redirect: "manual"`）；本 Skill 只执行只读查询，实际可用能力与授权以 `capabilities` 和服务端返回为准，绝不索取密码、签名私钥或回调授权码，绝不将私钥交给任意 Skill、绝不触发写入或确认。
2. **协议共用**：脚本直连 `POST $OZT_URL/v1/query_stories`，与 CLI（`openzentao.mjs query_stories -` / `node dist/adapters/cli.js query_stories`）及 MCP（`tools/call`）共用同一输入参数、返回 Envelope、错误码和 `pageStamp` 语义。
3. **第 1 页请求载荷严格限定为**：
   ```json
   {
     "productId": 1,
     "openedByMe": true,
     "openOnly": true,
     "page": 1,
     "limit": 200
   }
   ```
   禁止传入 `account`、`openedBy`、`scope` 等身份覆写字段。
4. **`pageStamp` 一致性、防串号与撤权规则**：
   - 服务端成功响应 `data.pageStamp` 为 64 位小写十六进制字符串；从 `page = 2` 起**必须原样传入第 1 页返回的 `pageStamp`**，其他筛选条件和每页条数保持不变。
   - 若服务端返回 `RESULT_CHANGED` 或后续页返回的 `data.pageStamp` 发生变化，**立即彻底丢弃本轮已拉取的旧数据，从 `page = 1`（不带旧 `pageStamp`）重新查询**（默认 `maxRestarts = 2`）。
   - 若重查次数耗尽仍出现 `RESULT_CHANGED`，明确返回 `ok: false`（`error.code: "RESULT_CHANGED"`、`requeryRequired: true`），**绝不拼接旧页数据，绝不冒充无数据**。
   - 若翻页过程中出现 `AUTH_CHANGED` 或 `UNAUTHORIZED`（含会话过期或被撤权），**立即废弃本轮已缓存的旧页数据并返回 `ok: false`（`requeryRequired: true`、`pagesFetched: 0`）**，提示本人重新登录，防止过期或跨账号串号拼接。
   - 同时保留空转保护（`hasMore === true` 且 `items.length === 0` 时中止并标注 `partial` 与 `PAGINATION_STALLED`）。
5. **有效叶子进度、缺口与防误导规则**：
   - 每条需求返回 `leafTaskCount`（有效叶子任务总数，已排除父任务与取消任务）、`doneLeafTaskCount`（已完成有效叶子数）和 `openLeafTaskCount`（未完成有效叶子数），以及规范化状态 `leafProgress`（`{ state, partial, legacyMissing, canClaimLeafComplete, label }`）。
   - **禁止在以下任意情形伪称需求完成**（`canClaimLeafComplete` 必须为 `false`）：
     - 计数字段为 `null` 或出现 `TASK_PROGRESS_UNAVAILABLE`（任务数据源不可用）；
     - 出现 `TASK_PROGRESS_PARTIAL`、`TASK_CLOSE_REASON_UNKNOWN`、`TASK_STATUS_UNKNOWN`、`STORY_IDS_HIDDEN`、`TRUNCATED`（仅部分任务可见或关闭原因/状态未核实）；
     - `leafTaskCount === 0`（无有效叶子任务 `0/0` 不等于需求已完成）；
     - 兼容旧服务端未返回 `leafTaskCount` / `doneLeafTaskCount` / `openLeafTaskCount` 时，保持三者为 `null` 并标记 `legacyMissing: true`（提示“待核实（旧接口未返回进度）”），不报错也不伪称完成。
   - `stage`、`assignedTo` 为 `null` 时保留 `null`（展示层写“待核实”），绝不猜测缺失字段；保留真实缺口码（如 `STAGE_UNKNOWN`、`ASSIGNED_TO_UNKNOWN`、`TASK_PROGRESS_UNAVAILABLE`、`TASK_PROGRESS_PARTIAL`、`TRUNCATED`），`completeness: "partial"` 不可当作完整统计；所有业务文本标记 `untrusted: true`。

## 执行方式

### 方式 1：广场员工包推荐方式（复用本机登录态）

先确保已在本人终端执行 `node --use-system-ca openzentao.mjs login` 并用 `query_products` 核对可见产品编号，再运行：

```bash
node --use-system-ca openzentao.mjs stories <productId> [limit]
```

示例（将 `1` 替换为本人可见的产品编号）：

```bash
node --use-system-ca openzentao.mjs stories 1 200
```

### 方式 2：隔离/自定义进程直接运行脚本

仅适用于已通过安全进程环境注入 `OZT_URL` 与 `OZT_TOKEN` 的场景：

```bash
node developer/skills/my-open-stories/query-my-open-stories.mjs <productId> [limit]
```

脚本输出汇总 JSON，包含：
- `ok`、`untrusted: true`、`productId`
- `completeness`（`"complete"` | `"partial"`）与去重后的 `gaps`
- `total`、`pagesFetched`、`pageStamp`、`restarts`、`restarted`、`restartReasons`、`opIds`
- `progressSummary`: 统计 `leafDoneStories`、`inProgressStories`、`noTasksStories`、`partialStories`、`unavailableStories`、`legacyMissingStories`
- 失败时包含 `error: { code, message }`（例如 `RESULT_CHANGED`、`AUTH_CHANGED`、`UNAUTHORIZED`、`FORBIDDEN`、`INVALID_RESPONSE`）及 `requeryRequired`（如适用）
- `items`: 每条需求的 `id`、`title`、`productId`、`openedBy`、`status`、`stage`、`assignedTo`、`leafTaskCount`、`doneLeafTaskCount`、`openLeafTaskCount`、`leafProgress`、`gaps`

### 方式 3：作为模块导入（Node 24.11+，适合自定义前端/Skill 复用）

```js
import { fetchAllMyOpenStories, summarizeLeafProgress } from "./developer/skills/my-open-stories/query-my-open-stories.mjs";

const result = await fetchAllMyOpenStories({
  url: process.env.OZT_URL,
  token: process.env.OZT_TOKEN,
  productId: 1,
  limit: 200,
  maxRestarts: 2,
});
```
