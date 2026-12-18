# OpenZenTao Core 1.0 · 最小只读桌面工作台与自定义前端参考

广场包登录后，运行 `node --use-system-ca openzentao.mjs workbench` 并打开终端显示的回环地址，即可以绑定的本人会话浏览工作清单、提出的需求与详情，并支持在页面一键点击「退出并撤销会话」同步撤销服务端会话与本机 `.openzentao/session.dat`。独立启动与账号密码自主登录/令牌模式适用于本地模拟联调与团队自定义前端开发。

## 核心特性与安全边界

- **只读与凭据隔离**：仅监听 `127.0.0.1` 回环地址，严格 CSP（`script-src 'self'`、`img-src 'none'`、`form-action 'none'`、`frame-ancestors 'none'`）与 CSRF 同源校验；密码在提交前即刻清空输入框、个人令牌 `OZT_TOKEN` 和跳转 `ref` 仅保存在页面私有闭包内存变量中，不持久化、不写日志；服务端仅放行只读查询工具白名单，拒绝写入工具（`403 WRITE_NOT_ALLOWED`）及未授权工具（`403 TOOL_NOT_ALLOWED`）；绑定模式禁止浏览器读取或替换本机会话令牌，也屏蔽可能触发对账的 `get_operation`；工作台绝不索取独立确认私钥。
- **员工自主登录、退出与撤权**：
  - 绑定模式（`openzentao.mjs workbench`）：复用本机受保护会话，页面点击「退出并撤销会话」调用 `/workbench/session/logout` -> 上游 `POST /session/logout`，同步清空内存会话并移除本地会话文件。
  - 独立模式（`node developer/workbench/server.mjs`）：支持通过 `/workbench/session/login`（复用上游 `POST /session/login`）使用本人禅道账号密码自主登录，或直接输入短期个人令牌；点击「退出并撤销会话」调用 `/workbench/session/logout` 撤销当前会话。
  - 防误导、防串号与撤权响应：基于凭据代际（`credentialEpoch`）、分通道递增序号与 `AbortController` 拦截快速连续点击或切换凭据时的旧请求回包；切换服务地址或切换/清空凭据立即清空上一账号的已加载待办、需求、详情与通知；遇到 `UNAUTHORIZED` / `AUTH_CHANGED` 立即废弃当前分页游标并要求重新核验身份与重查。
- **我的待办、对象详情、`pageStamp` 一致性与有效叶子进度**：
  - 支持 `my_work`（按类型/产品筛选指派给本人的未关闭需求、任务、Bug）与 `get_detail` 实时复核对象详情。
  - 按产品分批加载本人提出且未关闭的需求（`query_stories`），第 2 批起原样回传第 1 批的 `pageStamp`；若发生 `RESULT_CHANGED` 或回传 `pageStamp` 变化，立即丢弃旧数据并提示重新从第 1 页查询，绝不拼接旧页或冒充无数据。
  - 展示 `leafTaskCount` / `doneLeafTaskCount` / `openLeafTaskCount` 有效叶子进度与缺口，`null`、`TASK_PROGRESS_UNAVAILABLE`、`TASK_PROGRESS_PARTIAL`、`TASK_CLOSE_REASON_UNKNOWN`、`TASK_STATUS_UNKNOWN`、`0/0` 无有效任务及旧接口缺字段均明确标示不可判完成；`stage` / `assignedTo` 为 `null` 时保留“待核实”与 `STAGE_UNKNOWN` / `ASSIGNED_TO_UNKNOWN` 缺口。
- **个人通知事件展示、专门授权/已关闭边界与 `#ref=` 鉴权跳转**：支持 `list_notifications` 和 `open_link({ ref })`，兼容展示服务端可返回的十类事件，但**本人自助仅可订阅六类个人任务事件**：`task_digest`（工作日 09:00 日报，含逾期、今日到期与未来 3 个工作日临期任务）、`task_today`、`task_overdue`、`task_assigned`、`task_rescheduled`、`task_due`（临期单发，按未来 3 个工作日识别）；`bug_accepted` 与 `manager_rescheduled` 仅管理员专门授权时可用，`bug_release_check`（D1）与 `design_handoff`（设计移交）已关闭（仅保留展示兼容与合成演练样例）。严禁解析正文，直接展示 `manager_rescheduled` 结构化字段（`previousDeadline`、`deadline`、`direction`、`reason`、`actionId`）；`task_digest` 展示为 `kind="digest"`（`objectId=null`、`productId=null`），通过 `open_link` 打开后渲染 `{ kind: "digest", day, overdue, today, soon }`，其他事件仍展示各自对象详情。
- **正式企微开通与本地模拟边界**：正式企微通知请使用广场安装说明中的正式引导页——本人禅道账号一次登录后须在 15 分钟内完成企微扫码并复制回调地址、从本人可读产品中自主选择产品与六类个人任务事件、确认开通；首次网页成功开通会发送订阅确认消息，但静默时段（默认 20:00–08:30）、发送限额（默认每 24 小时最多 20 次尝试）、渠道或授权变化可能使其延后或未确认送达，**不保证本人实收**，可在页面停止发送通知；CLI `notice-subscribe` 仍独立重验密码。本地工作台的通知仅用于本地模拟联调，不代表真实企微开通或送达。
- **当前运行边界（以本人实际授权为准）**：是否开放写入、可确认动作、企微通知及可订阅事件，均以登录后 `capabilities`、`status`、`notice-status` 与服务端实际返回为准；渠道受理不代表本人收到或验收；不加载外链，无写入或群发/广播入口，不接触密码、签名私钥、回调授权码或后台通知凭据。

## 启动方式

### 方式 1：广场员工包启动（推荐）

```bash
node --use-system-ca openzentao.mjs login
node --use-system-ca openzentao.mjs workbench
```

本地工作台只读查询并支持本地模拟通知展示，不代替正式企微通知开通；正式开通请使用广场安装说明中的正式引导页，完成一次登录后 15 分钟内的本人扫码、复制回调地址、可读产品与六类个人任务事件选择及确认开通。

### 方式 2：独立模式启动（本地模拟联调或自定义前端开发）

```bash
node developer/workbench/server.mjs --port 4173
```

打开本地终端打印的回环地址（默认 `http://127.0.0.1:4173`），也可带 `#ref=<不透明ref>` 进入。

## 自定义前端接入参考

团队或个人如需在 `developer/workbench` 之外构建自定义前端（Web/桌面应用），必须复用现有公开接口，不得修改后端：

1. **同源 BFF 或代理层（参考 `server.mjs`）**：
   - 仅监听回环或受信 HTTPS 同源代理，强制严格 CSP、同源 `Origin` / `Sec-Fetch-Site` 与 CSRF 校验；
   - 仅转发 `GET /healthz`、`GET /v1/openapi.json`、`POST /session/login`、`POST /session/logout` 与白名单只读 `POST /v1/{tool}`；禁止 HTTP 3xx 重定向（`redirect: "manual"`），禁止把令牌放入 URL 查询串或响应日志。
2. **前端状态机（参考 `controller.mjs`）**：
   - 令牌与 `#ref=` 仅存私有内存变量，禁止使用浏览器持久化存储与 `innerHTML`；
   - 使用 `credentialEpoch` + 分通道 `AbortController` 避免切号串数据与慢请求回填；
   - 完整保留 `untrusted: true`、`completeness`、`gaps`、`opId`、`pageStamp` 锁定、`RESULT_CHANGED` 整轮丢弃、以及 `UNAUTHORIZED`/`AUTH_CHANGED`（清全部个人数据）与 `RECIPIENT_UNAUTHORIZED`/`RECIPIENT_UNAVAILABLE`/`CHANNEL_DISABLED`（仅清通知缓存）的隔离处理。
3. **无后端依赖接入**：也可直接将自定义界面对接本地 `node --use-system-ca openzentao.mjs <工具名> -`（stdin JSON）或 stdio MCP，完全无需自行处理登录态与本地加密存储。
4. **本人自助企微通知（仅同源前端或本人 CLI）**：自定义前端如提供企微绑定、通知授权或停发，须通过同源受信 BFF 调用 `POST /session/login`（引导式开通带 `noticeSetup: true`）与 `POST /v1/notice_status|notice_begin|notice_complete|notice_subscribe|notice_stop`，接口契约与回调处理见 `NOTIFICATIONS.md` 与 `developer/skills/openzentao-developer/SKILL.md` 第 7 节；这些接口不得注册为 MCP/AI 工具。
   - **两种订阅路径择一**：与正式引导页一致的引导式开通，在带 `noticeSetup: true` 的登录后 **15 分钟内**提交 `notice_subscribe {productIds, events}`（不传密码），超时返回 `INVALID_INPUT` 须重新登录并在 15 分钟内确认开通；未采用该流程的自定义前端以及 CLI `notice-subscribe` 仍须以 `{productIds, events, password}` 独立重验本人密码，密码提交前清空且不落盘。
   - **可读产品自主选**：只按 `notice_status` 返回的 `availableProductIds` / `availableEvents` 渲染可选项并由本人自主选择；自助仅六类个人任务事件（`task_digest`、`task_today`、`task_overdue`、`task_assigned`、`task_rescheduled`、`task_due`），`bug_accepted`/`manager_rescheduled` 仅专门授权，`bug_release_check`（D1）与 `design_handoff` 关闭。
   - **回调与确认消息**：令牌仅存内存；扫码后复制完整回调地址粘贴提交，收到 `/?code=...&state=...` 立即转存内存并用 `history.replaceState` 清除地址栏参数；密码、私钥或回调授权码不得交给 MCP、AI 模型或写入页面日志、浏览器存储。首次网页成功开通会发送订阅确认消息，但静默时段、发送限额、渠道状态或授权变化可能使其延迟、被拒或未确认送达，`welcome` 与页面提示均**不保证实收**；不要自动重复订阅，停发调用 `notice_stop {}`（不撤销个人业务会话）。员工个人电脑上可直接使用 `openzentao.mjs notice-*` 交互命令，其中 `notice-subscribe` 独立重验密码。

## 本地合成验收步骤

1. 在工作台输入本地合成 Core 地址（例如 `http://127.0.0.1:7819`），通过账号密码自主登录或存入本人业务令牌（授权后自动核验 `whoami` 与 `capabilities`），点击“检查服务”，确认仅展示只读工具、写入工具已被屏蔽。
2. 在“指派给我的未关闭工作（my_work）”按类型/产品筛选并点击条目“详情”，核实 `get_detail` 与 `pageStamp` 分页；验证点击“退出并撤销会话”后服务端会话失效且页面全部数据清空。
3. 在左栏“我提出的未关闭需求”点击“拉取产品”或输入 `productId`，点击“查询第 1 批”与“加载下一批”，核对 `pageStamp` 锁定、`stage` / `assignedTo` 为 `null` 时显示“待核实”、有效叶子进度列对 `null`/部分可见/无有效任务/旧缺字段的防误导提示、`STAGE_UNKNOWN` / `ASSIGNED_TO_UNKNOWN` / `TASK_PROGRESS_*` 缺口与错误状态（含 `error.code`、`error.message`、`opId`），以及 `RESULT_CHANGED` 或 `AUTH_CHANGED` 时丢弃旧数据重查。
4. 在右栏“我的企微通知”点击“查询通知”，核对兼容展示的事件（含六类个人任务事件、`manager_rescheduled` 结构化改期原因与方向、`task_digest` 条目；`bug_accepted` 与 `bug_release_check`/`design_handoff` 等仅在服务端实际返回或本地合成数据出现时按实际授权/关闭边界展示，不解析正文）；点击“鉴权打开”或通过 `#ref=<不透明ref>` 访问：验证未授权时先清除 hash 并等待个人凭据授权，授权后以当前本人令牌调用 `open_link` 读取当前详情（`task_digest` 返回 `{ kind: "digest", day, overdue, today, soon }`，对象通知按 `data.id` 核对编号）。跨账号打开返回 `403 NOT_VISIBLE`，接收授权失效可返回 `403 RECIPIENT_UNAUTHORIZED`，过期返回 `410 LINK_EXPIRED`，不展示上一个账号的内容。本地模拟通知仅用于联调展示，渠道受理不代表本人实收。
