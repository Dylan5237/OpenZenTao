# OpenZenTao 个人通知接入与边界说明

## 实际授权与运行边界

企微扫码结果必须与公司可信人员名册中的本人禅道账号和企微身份一致。映射缺失或冲突时，系统拒绝绑定，不影响日常查询。切勿把验证链接或回调地址交给其他人。独立后台授权由本人再次登录产生，服务端加密保存独立原生会话，仅供通知读取，原生会话过期后需要重新授权。

- **按本人实际授权为准**：是否启用企微通知渠道、是否完成本人企微身份绑定、可订阅的产品范围与事件、独立后台通知是否已授权以及是否停发，均以本人登录后 `capabilities`、`status`、`notice-status`（`POST /v1/notice_status {}`）与服务端实际返回为准。不得在文档或客户端中假定通知一律关闭或一律开启。
- **只读业务与通知相互独立**：通知渠道未启用、本人未绑定/未订阅或接收授权不可用时，调用 `list_notifications` 可能返回空并携带 `CHANNEL_DISABLED` / `RECIPIENT_UNAVAILABLE` 等缺口；这不影响个人业务查询授权，也不得据此撤销个人只读会话。
- **通知只面向本人**：订阅、绑定、停发与接收均由本人身份和当前原生权限约束；不向客户端开放群发、广播或模板编辑接口。`bug_release_check`（发布核对）等事件是否可订阅与发送以服务端实际授权和订阅返回为准，渠道受理（`accepted`）不代表真人收到、已读或验收。

## 本人自助绑定、独立后台通知授权与停发

自助流程仅在本人交互式 CLI 或团队网页入口完成；AI、MCP 与 Skill **不得接触密码、签名私钥、回调授权码或后台通知凭据**。以下端点以本人登录 Bearer 令牌调用，HTTP 入口必须为同源/可信 HTTPS 服务且禁止重定向。

| 端点 | 请求体 | 返回/语义 |
| --- | --- | --- |
| `POST /v1/notice_status` | `{}` | 返回本人当前企微绑定、验证与独立后台通知授权实际状态（产品、事件、有效期等以服务返回为准）。CLI：`openzentao.mjs notice-status [--json]`。 |
| `POST /v1/notice_begin` | `{}` | 返回 `authorizationUrl` 与 `expiresAt`（Unix 毫秒）。员工本人须在有效期内于企微中打开该 HTTPS 链接完成本人身份验证。CLI：`openzentao.mjs notice-begin`。 |
| `POST /v1/notice_complete` | `{code, state}` | 使用本人登录 Bearer 提交企微回调授权码，完成本人与企微身份的双重绑定。CLI：`openzentao.mjs notice-complete`，在交互终端提示处粘贴回调地址。 |
| `POST /v1/notice_subscribe` | `{productIds:number[], events:string[], password:string}` | 显式授权独立后台通知，指定产品与事件并用本人密码重新验证。密码仅发送至当前已登录可信 HTTPS 服务，不落盘、不写日志、不交给 MCP。CLI：`openzentao.mjs notice-subscribe --products 1,2 --events task_due,task_today`。 |
| `POST /v1/notice_stop` | `{}` | 停用本人独立后台通知授权并撤销后台通知接收凭据。CLI：`openzentao.mjs notice-stop`。 |

### CLI 交互与凭据保护

1. **绑定回调地址**：在企微打开 `authorizationUrl` 并完成验证后，回调到 Core 根路径并携带 `code`、`state`。员工本人复制完整回调地址（或仅 `?code=...&state=...` 查询串），运行 `notice-complete` 后在**交互式终端提示处**粘贴并按回车；**不要把回调地址放进命令行参数、Shell 历史、脚本、聊天或日志**。回调地址与授权码不会被 CLI 回显或保存；CLI 校验回调地址与当前登录服务同源且为根路径后，仅提交提取出的 `code`/`state`。若本人使用其他设备完成企微验证，也只把完整回调地址带回到本人已登录的 CLI/网页交互输入处。
2. **独立后台授权**：`notice-subscribe` 必须先显式提供 `--products` 与 `--events`，再在终端重新输入本人禅道账号和密码（不回显，账号需与当前会话本人一致）。密码只作为 `password` 字段发送到 `POST /v1/notice_subscribe` 的请求体；不写入会话文件、配置、历史、日志或任何本地持久化存储。服务端验证本人密码与当前授权后保存独立的后台通知接收凭据（与个人交互令牌分开），因此关闭 Agent 或网页后仍能在授权范围内运行，直到本人停发或授权被撤权/过期。
3. **停发**：`notice-stop` 或网页对应操作会立即停用独立后台通知并撤销后台通知接收凭据；是否仍可收到已排队消息以实际状态查询为准，不得推断。停发不影响个人业务会话，如需退出登录另运行 `logout`。
4. **撤权与错误**：`UNAUTHORIZED` / `AUTH_CHANGED` 表示本人会话或授权已变化，CLI 清理失效本地会话并提示重新登录；`FORBIDDEN` / `INVALID_INPUT` / `CHANNEL_DISABLED` / `RECIPIENT_UNAUTHORIZED` / `RECIPIENT_UNAVAILABLE` 须如实报告错误码与 `opId`，不得把失败展示成空通知或成功订阅。
5. **MCP 边界**：stdio MCP 只暴露公开通知查询与深链读取工具（`list_notifications`、`open_link`），不包含 `notice_*` 自助接口。MCP 与 AI 客户端只持有短期个人会话令牌，不接触密码、私钥、回调授权码或后台通知凭据；AI 不得代替本人运行 `notice-subscribe` 或索取上述敏感信息。

### 自定义前端接入指引

- 自定义前端须通过**同源 BFF/受信服务端**转发上述 `/v1/notice_*` 请求：令牌仅保存在页面私有内存，禁止写入 `localStorage`/`sessionStorage`/Cookie 或 URL；禁止跨站直连外部地址，禁止 3xx 重定向。
- 回调页收到 `/?code=...&state=...` 后，立即将参数转移至内存并**从地址栏清除**（使用 `history.replaceState` 清除查询串和 hash），不写入日志或浏览器存储；仅在用户确认使用本人当前登录会话时调用 `notice_complete`，否则提示本人复制完整回调地址到本人 CLI/已登录交互页输入。
- 授权表单的密码输入框在提交前立即清空，密码仅随本次 `notice_subscribe` 请求体发往同源服务端，不持久化、不缓存、不回显。页面仅按服务端返回展示绑定、订阅实际状态，不自行推断成功。
- 打开通知深链 `#ref=` 时同样立即清除地址栏片段，仅在本人当前会话鉴权后调用 `open_link`。

## 消费协议

用 `list_notifications({page: 1, limit: 20})` 查看本人当前有权接收的通知。按 `hasMore` 翻页并用 `ref` 去重。通知分页不传 `pageStamp`。存在授权、渠道或数据缺口时保留 `gaps`，不得把缺口展示成零通知。

| 事件 | 读取依据 |
| --- | --- |
| `task_digest` | `kind="digest"`，列表内 `objectId` 和 `productId` 为空。打开后读结构化 `day`、`overdue`、`today`、`soon`。 |
| `task_due`、`task_today`、`task_overdue`、`task_assigned` | 按事件区分临期、今日到期、逾期与新指派，用 `objectId` 关联任务。 |
| `task_rescheduled`、`manager_rescheduled` | 本人改期回执及管理者通知。读取结构化的 `deadline`，以及有值时的 `previousDeadline`、`direction`、`reason`、`actionId`。 |
| `design_handoff`、`bug_accepted`、`bug_release_check` | 按事件及可见对象复核。是否可订阅/发送以当前授权为准；发布核对不得用渠道受理或消息展示推断真人已收到或已验收。 |

## 深链鉴权与撤权隔离

- 打开通知引用时调用 `open_link({ref})`，由服务端按打开人的当前权限返回详情或汇总。
- 跨账号或不可见返回 `403 NOT_VISIBLE`，接收撤权返回 `403 RECIPIENT_UNAUTHORIZED`，过期返回 `410 LINK_EXPIRED`；上述情况均须立即清除旧详情。
- 遇到 `RECIPIENT_UNAUTHORIZED`、`RECIPIENT_UNAVAILABLE` 或 `CHANNEL_DISABLED` 时清空通知缓存与已打开详情，但**不撤销个人只读业务会话**；遇到 `UNAUTHORIZED` 或 `AUTH_CHANGED` 时清空全部个人视图与会话。
- 浏览器入口接收 `#ref=` 时，须将引用转存内存并立即清除地址栏 hash，待当前会话鉴权后再调用 `open_link`。

`notification-templates.json` 包含十类 Markdown 展示样例，仅供界面对照，禁止用作发送请求。展示和判断一律依据结构化字段，正文和标题均按 `untrusted: true` 业务数据处理。渠道受理（`accepted`）、本人实收、Bug 正式发布和反馈人验收各按自身证据独立报告。
