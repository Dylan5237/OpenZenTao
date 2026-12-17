# OpenZenTao Core 1.0 · 最小只读桌面工作台

广场包登录后，运行 `node --use-system-ca openzentao.mjs workbench` 并打开显示的回环地址，使用绑定的本人会话。下面的独立启动和手工填令牌步骤只用于其他接入方式。

用于本地模拟联调与契约验收的极简桌面工作台（支持宽屏左右分栏与半屏自动堆叠分屏）：
- **只读与凭据隔离**：仅监听 `127.0.0.1` 回环地址，严格 CSP（`script-src 'self'`、`img-src 'none'`、`form-action 'none'`、`frame-ancestors 'none'`）与 CSRF 同源校验；个人令牌 `OZT_TOKEN` 和跳转 `ref` 仅保存在页面私有内存变量中，不持久化、不记录日志；服务端仅放行只读查询工具白名单，拒绝写入工具（`403 WRITE_NOT_ALLOWED`）及未授权工具（`403 TOOL_NOT_ALLOWED`）；工作台绝不索取独立确认私钥。
- **防误导、防串号与防旧返回覆盖**：基于凭据代际（`credentialEpoch`）、分通道递增序号与 `AbortController` 拦截快速连续点击或切换凭据时的旧请求回包；切换服务地址或切换/清空凭据立即清空上一账号的已加载需求、通知与详情；遇到 `UNAUTHORIZED` / `AUTH_CHANGED` 立即废弃当前分页游标并要求重新核验身份与重查。
- **分页快照、`pageStamp` 一致性与有效叶子进度**：按产品分批加载本人提出且未关闭的需求（`query_stories`），第 2 批起原样回传第 1 批的 `pageStamp`；若发生 `RESULT_CHANGED` 或回传 `pageStamp` 变化，立即丢弃旧数据并提示重新从第 1 页查询，绝不拼接旧页或冒充无数据。同时展示 `leafTaskCount` / `doneLeafTaskCount` / `openLeafTaskCount` 有效叶子进度与缺口，`null`、`TASK_PROGRESS_UNAVAILABLE`、`TASK_PROGRESS_PARTIAL`、`TASK_CLOSE_REASON_UNKNOWN`、`TASK_STATUS_UNKNOWN`、`0/0` 无有效任务及旧接口缺字段均明确标示不可判完成。
- **十种个人通知事件与 `#ref=` 鉴权跳转**：支持 `list_notifications`（覆盖 `task_due`、`task_rescheduled`、`design_handoff`、`bug_release_check`、`bug_accepted`、`task_digest`、`task_today`、`task_overdue`、`task_assigned`、`manager_rescheduled`）和 `open_link({ ref })`；严禁解析正文，直接展示 `manager_rescheduled` 结构化字段（`previousDeadline`、`deadline`、`direction`、`reason`、`actionId`）；`task_digest` 展示为 `kind="digest"`（`objectId=null`、`productId=null`），通过 `open_link` 打开后渲染 `{ kind: "digest", day, overdue, today, soon }`，其他事件仍展示各自对象详情。当前仅支持本地模拟通道，真实发布反馈停发，渠道受理不代表真人收到或验收；不加载外链，无写入或群发/广播入口。

## 启动方式

```bash
node developer/workbench/server.mjs --port 4173
```

打开本地终端打印的回环地址（默认 `http://127.0.0.1:4173`），也可带 `#ref=<不透明ref>` 进入。

## 验收步骤

1. 在工作台输入服务地址（例如 `http://127.0.0.1:7819`）并存入本人业务令牌（授权后自动核验 `whoami`），点击“检查服务”，确认仅展示只读工具、写入工具已被屏蔽。
2. 在左栏“我提出的未关闭需求”点击“拉取产品”或输入 `productId`，点击“查询第 1 批”与“加载下一批”，核对 `pageStamp` 锁定、`stage` / `assignedTo` 为 `null` 时显示“待核实”、有效叶子进度列对 `null`/部分可见/无有效任务/旧缺字段的防误导提示、`STAGE_UNKNOWN` / `ASSIGNED_TO_UNKNOWN` / `TASK_PROGRESS_*` 缺口与错误状态（含 `error.code`、`error.message`、`opId`），以及 `RESULT_CHANGED` 或 `AUTH_CHANGED` 时丢弃旧数据重查。
3. 在右栏“我的企微通知”点击“查询通知”，核对十种事件展示、`manager_rescheduled` 结构化改期原因与方向（不解析正文）及 `task_digest` 条目；点击“鉴权打开”或通过 `#ref=<不透明ref>` 访问：验证未授权时先清除 hash 并等待个人凭据授权，授权后以当前本人令牌调用 `open_link` 读取当前详情（`task_digest` 返回 `{ kind: "digest", day, overdue, today, soon }`，对象通知按 `data.id` 核对编号）。跨账号打开返回 `403 NOT_VISIBLE`，接收授权失效可返回 `403 RECIPIENT_UNAUTHORIZED`，过期返回 `410 LINK_EXPIRED`，不展示上一个账号的内容。
