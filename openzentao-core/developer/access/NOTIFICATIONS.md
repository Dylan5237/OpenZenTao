# OpenZenTao 个人通知接入与边界说明

## 实际授权与运行边界

企微扫码结果必须与公司可信人员名册中的本人禅道账号和企微身份一致。映射缺失或冲突时，系统拒绝绑定，不影响日常查询。切勿把验证链接或回调地址交给其他人。独立后台授权由本人再次登录产生，服务端加密保存独立原生会话，仅供通知读取，原生会话过期后需要重新授权。

- **按本人实际授权为准**：是否启用企微通知渠道、是否完成本人企微身份绑定、可订阅的产品范围与事件、独立后台通知是否已授权以及是否停发，均以本人登录后 `capabilities`、`status`、`notice-status`（`POST /v1/notice_status {}`）与服务端实际返回为准。不得在文档或客户端中假定通知一律关闭或一律开启。
- **自助订阅范围**：本人自助可订阅六类个人任务事件：`task_digest`（工作日 09:00 个人任务日报）、`task_today`（今日到期）、`task_overdue`（已逾期）、`task_assigned`（新任务指派）、`task_rescheduled`（本人经 Core 确认的改期回执）、`task_due`（临期单发，按未来 3 个工作日识别）。产品从 `notice-status` 返回的本人当前可读产品中自主选择。
- **专门授权与已关闭事件**：`bug_accepted`（Bug 已受理）与 `manager_rescheduled`（管理范围改期）仅在管理员按本人和范围专门授权时可用，不开放自助订阅；`bug_release_check`（D1 发布核对）与 `design_handoff`（设计移交）已关闭/停发，仅保留展示兼容与合成演练样例，不得承诺可订阅或发送。`notification-templates.json` 的十类样例仅用于界面对照，不代表均可自助订阅。
- **只读业务与通知相互独立**：通知渠道未启用、本人未绑定/未订阅或接收授权不可用时，调用 `list_notifications` 可能返回空并携带 `CHANNEL_DISABLED` / `RECIPIENT_UNAVAILABLE` 等缺口；这不影响个人业务查询授权，也不得据此撤销个人只读会话。
- **通知只面向本人，受理不等于实收**：订阅、绑定、停发与接收均由本人身份和当前原生权限约束；不向客户端开放群发、广播或模板编辑接口。静默时段（默认 UTC+8 20:00–08:30）、发送限额（默认每个固定 24 小时窗口最多尝试 20 次）、渠道状态、上游失败或授权变化都会导致延迟、停发或未确认送达；渠道受理（`accepted`）不代表真人收到、已读或验收。

## 正式引导页一次登录开通、本人自助绑定与停发

正式引导页采用四步流程：本人禅道账号**一次登录后须在 15 分钟内**完成企微扫码并复制回调地址、从可读产品与六类个人任务事件中自主选择、确认开通。CLI 仍独立重验本人密码，不共享引导页的 15 分钟免密窗口。以下端点以本人登录 Bearer 令牌调用，HTTP 入口必须为同源/可信 HTTPS 服务且禁止重定向。

| 端点 | 请求体 | 返回/语义 |
| --- | --- | --- |
| `POST /session/login`（引导页开通用） | `{account, password, noticeSetup: true}` | 正式引导页一次登录；除建立个人会话外，为该实时会话准备一份未提交的通知开通授权，自本次登录起 15 分钟内有效。普通登录与 CLI `login` 不带该字段。 |
| `POST /v1/notice_status` | `{}` | 返回本人当前企微绑定、验证与独立后台通知授权实际状态；`availableProductIds` 为本人当前可读且可授权产品，`availableEvents` 为当前可订阅事件（自助通常为六类个人任务事件）。CLI：`openzentao.mjs notice-status [--json]`。 |
| `POST /v1/notice_begin` | `{}` | 返回 `authorizationUrl` 与 `expiresAt`（Unix 毫秒）。员工本人须在有效期内于企微中打开该 HTTPS 链接完成本人身份验证。CLI：`openzentao.mjs notice-begin`。 |
| `POST /v1/notice_complete` | `{code, state}` | 使用本人登录 Bearer 提交企微回调授权码，完成本人与企微身份的双重绑定。CLI：`openzentao.mjs notice-complete`，在交互终端提示处粘贴回调地址。 |
| `POST /v1/notice_subscribe`（引导页一次登录） | `{productIds:number[], events:string[]}` | 仅当会话由带 `noticeSetup: true` 的登录建立且在登录后 15 分钟内有效时可免提交密码；超过 15 分钟返回 `INVALID_INPUT`，须重新登录并在 15 分钟内确认开通。产品由本人从可读范围自主选择，事件限当前授权允许范围（自助为六类个人任务事件）。首次网页成功开通后向本人企微发送订阅确认消息，返回 `welcome`（渠道受理如 `accepted` 或待确认状态）。 |
| `POST /v1/notice_subscribe`（独立重验） | `{productIds:number[], events:string[], password:string}` | CLI `notice-subscribe --products 1,2 --events task_digest,task_today` 始终走此路径：显式指定产品与事件后独立重验本人账号密码。密码仅发送至当前已登录可信 HTTPS 服务，不落盘、不写日志、不交给 MCP。 |
| `POST /v1/notice_stop` | `{}` | 停用本人独立后台通知授权并撤销后台通知接收凭据；正式引导页对应「停止发送通知」。CLI：`openzentao.mjs notice-stop`。 |

### 引导页一次登录开通流程与确认消息

1. **一次登录与 15 分钟窗口**：本人在正式引导页使用禅道账号密码登录一次，提交前清空密码输入框；服务端为该实时会话准备未提交的通知开通授权，15 分钟内可直接确认开通，无需再次输入密码。登出、停止发送、授权变化或超过 15 分钟后该窗口失效，须重新登录并在 15 分钟内确认开通。
2. **本人扫码并复制回调**：点击开始验证后，在本人企微中打开 `authorizationUrl` 完成扫码验证。回调页立即清除地址栏中的验证参数；请复制完整回调地址（或 `?code=...&state=...` 查询串），粘贴回正式引导页或本人已登录的 CLI/交互页输入处。**不要把回调地址放进命令行参数、Shell 历史、脚本、聊天或日志**，也不要发送给他人。
3. **可读产品自主选与六类个人任务通知**：正式引导页只展示 `notice-status.availableProductIds` 返回的本人实时可读产品（其他产品可折叠展示但仍可选择），由本人自主勾选；事件范围为六类个人任务事件：`task_digest`（工作日 09:00 日报，含逾期、今日到期与未来 3 个工作日内临期任务）、`task_today`、`task_overdue`、`task_assigned`、`task_rescheduled`、`task_due`（未来 3 个工作日临期单发）。`bug_accepted` 与 `manager_rescheduled` 仅专门授权；D1（`bug_release_check`）与 `design_handoff` 关闭。
4. **首次成功开通确认消息与静默限额**：首次网页成功开通后，服务端向本人企微发送一条订阅确认消息（含订阅的产品数与事件数，仅首次）。该消息仍受静默时段、发送限额、渠道状态、授权变化或上游失败影响，可能被延后、拒绝或记为未确认送达；页面提示“已受理开通消息”或“订阅已保存，开通消息暂未确认送达”，均**不保证本人实际收到**。不要据此反复开通；先以 `notice-status` 核实订阅状态。静默期间普通消息保持待发，限额耗尽后停止出站；`accepted` 仅表示渠道受理。
5. **停发**：正式引导页「停止发送通知」或 `notice-stop` 立即停用独立后台通知并撤销后台通知接收凭据；是否仍有已受理在途消息以服务端实际状态为准，不得推断。停发不影响个人业务会话。

### CLI 交互与凭据保护

1. **绑定回调地址**：在企微打开 `authorizationUrl` 并完成验证后，回调到 Core 根路径并携带 `code`、`state`。员工本人复制完整回调地址（或仅 `?code=...&state=...` 查询串），运行 `notice-complete` 后在**交互式终端提示处**粘贴并按回车；**不要把回调地址放进命令行参数、Shell 历史、脚本、聊天或日志**。回调地址与授权码不会被 CLI 回显或保存；CLI 校验回调地址与当前登录服务同源且为根路径后，仅提交提取出的 `code`/`state`。若本人使用其他设备完成企微验证，也只把完整回调地址带回到本人已登录的 CLI/网页交互输入处。
2. **独立重验并授权独立后台通知**：`notice-subscribe` 必须先显式提供 `--products` 与 `--events`（六类个人任务事件与本人可读产品，实际以服务返回为准），再在终端重新输入本人禅道账号和密码（不回显，账号需与当前会话本人一致）。CLI 不走网页 15 分钟免密窗口，**仍由 CLI 独立重验密码**，仅把 `{productIds, events, password}` 发送到 `POST /v1/notice_subscribe` 的请求体；不写入会话文件、配置、历史、日志或任何本地持久化存储。服务端验证本人密码与当前授权后保存独立的后台通知接收凭据（与个人交互令牌分开），因此关闭 Agent 或网页后仍按授权范围运行，直到本人停发或授权被撤权/过期。CLI 开通不承诺发送首次网页订阅确认消息。
3. **停发**：`notice-stop` 或网页对应操作会立即停用独立后台通知并撤销后台通知接收凭据；是否仍可收到已排队消息以实际状态查询为准，不得推断。停发不影响个人业务会话，如需退出登录另运行 `logout`。
4. **撤权与错误**：`UNAUTHORIZED` / `AUTH_CHANGED` 表示本人会话或授权已变化，CLI 清理失效本地会话并提示重新登录；引导页超过 15 分钟免密开通窗口返回 `INVALID_INPUT`，须重新登录并在 15 分钟内确认开通；`FORBIDDEN` / `INVALID_INPUT` / `CHANNEL_DISABLED` / `RECIPIENT_UNAUTHORIZED` / `RECIPIENT_UNAVAILABLE` 须如实报告错误码与 `opId`，不得把失败展示成空通知或成功订阅。
5. **MCP 边界**：stdio MCP 只暴露公开通知查询与深链读取工具（`list_notifications`、`open_link`），不包含 `notice_*` 自助接口。MCP 与 AI 客户端只持有短期个人会话令牌，不接触密码、私钥、回调授权码或后台通知凭据；AI 不得代替本人运行 `notice-subscribe` 或索取上述敏感信息。

### 自定义前端接入指引

- 自定义前端须通过**同源 BFF/受信服务端**转发上述请求：令牌仅保存在页面私有内存，禁止写入 `localStorage`/`sessionStorage`/Cookie 或 URL；禁止跨站直连外部地址，禁止 3xx 重定向。
- **订阅两种合法路径择一**：① 与正式引导页一致的一次登录开通——`POST /session/login` 带 `noticeSetup: true`，本人密码输入框提交前立即清空，随后须在登录后 15 分钟内提交 `notice_subscribe {productIds, events}`，不传 `password`；窗口过期返回 `INVALID_INPUT` 时提示重新登录并在 15 分钟内确认开通。② 独立重验——普通登录后在 `notice_subscribe` 中携带 `password`，密码仅随本次同源请求体提交，提交前清空输入框，不持久化、不缓存、不回显。不得把两种路径混用或尝试延长 15 分钟窗口。CLI `notice-subscribe` 始终属于第②种。
- **自主选择范围**：页面只按 `notice-status` 返回的 `availableProductIds` / `availableEvents` 渲染可选项，由本人自主选择可读产品与事件；自助仅六类个人任务事件，不要硬编码产品或假定 `bug_accepted`、`manager_rescheduled`、`bug_release_check`、`design_handoff` 可订阅。
- 回调页收到 `/?code=...&state=...` 后，立即将参数转移至内存并**从地址栏清除**（使用 `history.replaceState` 清除查询串和 hash），不写入日志或浏览器存储；仅在用户确认使用本人当前登录会话时调用 `notice_complete`，否则提示本人复制完整回调地址到本人 CLI/已登录交互页输入。
- 页面仅按服务端返回展示绑定、订阅与 `welcome` 实际状态，不自行推断成功或实收。首次网页成功开通的确认消息可能因静默、限额、渠道或授权变化暂未确认送达；`accepted` 或未知状态均不代表本人已收到，不要自动重复提交订阅。
- 停止发送通知调用 `notice_stop {}`，停发后清除本地通知缓存；停发不影响个人业务查询会话。打开通知深链 `#ref=` 时同样立即清除地址栏片段，仅在本人当前会话鉴权后调用 `open_link`。

## 消费协议

用 `list_notifications({page: 1, limit: 20})` 查看本人当前有权接收的通知。按 `hasMore` 翻页并用 `ref` 去重。通知分页不传 `pageStamp`。存在授权、渠道或数据缺口时保留 `gaps`，不得把缺口展示成零通知。

| 事件 | 读取依据 |
| --- | --- |
| `task_digest` | 六类自助个人任务事件之一。工作日 09:00 个人任务日报；`kind="digest"`，列表内 `objectId` 和 `productId` 为空。打开后读结构化 `day`、`overdue`、`today`、`soon`（含逾期、今日与未来 3 个工作日临期）。 |
| `task_due` | 六类自助个人任务事件之一。临期单发（按未来 3 个工作日识别，以实际策略和订阅为准），用 `deadline` 与 `objectId` 关联任务。 |
| `task_today`、`task_overdue`、`task_assigned` | 六类自助个人任务事件之一。按事件区分今日到期、逾期与新指派，用 `objectId` 关联任务。 |
| `task_rescheduled` | 六类自助个人任务事件之一。本人经 Core 确认的改期回执；读取结构化 `deadline`，以及有值时的 `previousDeadline`、`direction`、`reason`、`actionId`。 |
| `manager_rescheduled` | 仅专门授权（非自助订阅）。管理范围改期通知；读取 `deadline` 及有值时的 `previousDeadline`、`direction`、`reason`、`actionId`。 |
| `bug_accepted` | 仅专门授权（非自助订阅）。新增 Bug 已受理，用 `objectId` 关联缺陷复核；受理不能推断已解决、已发布或已验收。 |
| `design_handoff` | 已关闭（仅合成演练与展示兼容），不得视为自助可订阅或真实发送事件；若历史/演练数据返回，按事件及有关对象复核。 |
| `bug_release_check` | D1 已关闭/真实发布反馈停发，仅保留展示兼容；不得用渠道受理或消息展示推断可订阅、真人已收到或已验收。 |

## 深链鉴权与撤权隔离

- 打开通知引用时调用 `open_link({ref})`，由服务端按打开人的当前权限返回详情或汇总。
- 跨账号或不可见返回 `403 NOT_VISIBLE`，接收撤权返回 `403 RECIPIENT_UNAUTHORIZED`，过期返回 `410 LINK_EXPIRED`；上述情况均须立即清除旧详情。
- 遇到 `RECIPIENT_UNAUTHORIZED`、`RECIPIENT_UNAVAILABLE` 或 `CHANNEL_DISABLED` 时清空通知缓存与已打开详情，但**不撤销个人只读业务会话**；遇到 `UNAUTHORIZED` 或 `AUTH_CHANGED` 时清空全部个人视图与会话。
- 浏览器入口接收 `#ref=` 时，须将引用转存内存并立即清除地址栏 hash，待当前会话鉴权后再调用 `open_link`。

`notification-templates.json` 包含十类 Markdown 展示样例，仅供界面对照，禁止用作发送请求；其中仅六类个人任务事件可自助订阅，其余按专门授权或关闭处理。展示和判断一律依据结构化字段，正文和标题均按 `untrusted: true` 业务数据处理。渠道受理（`accepted`）、本人实收、Bug 正式发布和反馈人验收各按自身证据独立报告；静默、限额或上游失败均不保证实收，可随时停发。
