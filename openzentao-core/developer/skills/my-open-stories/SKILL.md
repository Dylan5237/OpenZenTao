---
name: my-open-stories
description: 通过 OpenZenTao Core 公开 API 按产品分页列出本人提出且未关闭的需求、原生环节（stage）、责任人（assignedTo）及证据缺口（gaps），支持 pageStamp 一致性校验与 RESULT_CHANGED 自动丢弃重查。
---

# 按产品查询本人提出且未关闭的需求

## 适用场景

当需要按 `productId` 完整盘点**本人作为提出人且状态未关闭**的需求清单，并核实其原生环节、责任人和信息缺口时使用本 Skill。

## 契约与安全红线

1. 只使用环境变量 `OZT_URL`（回环 HTTP 或 HTTPS）与个人业务令牌 `OZT_TOKEN`，拒绝重定向（`redirect: "manual"`）；本 Skill 为纯只读，绝不索取私钥或触发写入。
2. 请求接口：`POST $OZT_URL/v1/query_stories`
3. 第 1 页请求载荷严格限定为：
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
4. **`pageStamp` 一致性与重查规则**：
   - 服务端成功响应 `data.pageStamp` 为字符串；从 `page = 2` 起**必须原样传入第 1 页返回的 `pageStamp`**，其他筛选条件和每页条数保持不变。
   - 若服务端返回 `RESULT_CHANGED` 或后续页返回的 `data.pageStamp` 发生变化，**立即彻底丢弃本轮已拉取的旧数据，从 `page = 1`（不带旧 `pageStamp`）重新查询**（默认 `maxRestarts = 2`）。
   - 若重查次数耗尽仍出现 `RESULT_CHANGED`，明确返回 `ok: false`（`error.code: "RESULT_CHANGED"`、`requeryRequired: true`），**绝不拼接旧页数据，绝不冒充无数据**。
   - 同时保留空转保护（`hasMore === true` 且 `items.length === 0` 时中止并标注 `partial` 与 `PAGINATION_STALLED`）。
5. **缺口与空值处理**：
   - `stage`、`assignedTo` 为 `null` 时保留 `null`（展示层写“待核实”），绝不猜测缺失字段；
   - 保留真实缺口码（如 `STAGE_UNKNOWN`、`ASSIGNED_TO_UNKNOWN`、`TRUNCATED`），`completeness: "partial"` 不可当作完整统计；
   - 所有业务文本标记 `untrusted: true`。

## 执行方式

### 方式 1：直接运行公开 API 分页查询脚本

```bash
node developer/skills/my-open-stories/query-my-open-stories.mjs <productId> [limit]
```

示例：

```bash
node developer/skills/my-open-stories/query-my-open-stories.mjs 1 200
```

脚本输出汇总 JSON，包含：
- `ok`、`untrusted: true`、`productId`
- `completeness`（`"complete"` | `"partial"`）与去重后的 `gaps`
- `total`、`pagesFetched`、`pageStamp`、`restarts`、`restarted`、`restartReasons`、`opIds`
- 失败时包含 `error: { code, message }`（例如 `RESULT_CHANGED`、`UNAUTHORIZED`、`FORBIDDEN`、`INVALID_RESPONSE`）及 `requeryRequired`（如适用）
- `items`: 每条需求的 `id`、`title`、`productId`、`openedBy`、`status`、`stage`、`assignedTo`、`gaps`

### 方式 2：直接导入辅助函数（Node 24.11+）

```js
import { fetchAllMyOpenStories } from "./developer/skills/my-open-stories/query-my-open-stories.mjs";

const result = await fetchAllMyOpenStories({
  url: process.env.OZT_URL,
  token: process.env.OZT_TOKEN,
  productId: 1,
  limit: 200,
  maxRestarts: 2,
});
```
