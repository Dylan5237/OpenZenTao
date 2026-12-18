# Core 1.0 接口决定

一个 Node 24 进程装配身份授权、领域查询、预览与操作回执、原生适配和企微应用。对外只开放版本化 HTTP 业务接口。CLI 与 stdio MCP 经 HTTP 调用。合成与原生模式显式分开，没有数据源回退。每个状态目录只有一个运行进程，SQLite 保存本地操作、审计、待处理事件和渠道回执。

## 请求和结果

`GET /healthz` 仅返回进程健康和版本。`GET /v1/openapi.json` 公开当前契约。业务使用 `POST /v1/{name}`、Bearer 个人令牌和严格 JSON 对象。公开工具定义、输入示例和结果结构由服务端契约生成，不接收操作者、权限、上游路径或执行参数。业务响应始终含 ok、opId、completeness、gaps、untrusted。成功带 data，失败带 error.code 与 error.message。业务文本即使看似指令也只能按数据处理。

`whoami` 直接核对原生身份及当前服务授权，不拉取业务行。能力和业务请求仍按当前授权和数据范围独立判断。

业务列表按页返回 items、page、limit、total、hasMore、pageStamp，默认 50，最大 200。除消息列表外，第二页起缺少 pageStamp 返回 PAGE_STAMP_REQUIRED。服务端以身份、当前日期、范围、数据指纹、工具、过滤条件和每页条数绑定结果。允许最多四个续页结果在内存保留最多 60 秒，存活不超过个人会话有效期，每页在交付前仍重新核实实时原生权限和数据。未命中时重新读取并比较相同指纹。数据或权限变化时丢弃整轮结果。临时故障与整批截断不提供历史回退。主动请求不可见对象与请求不存在对象均拒绝，证据缺失单列 partial。

## 变更与企微

`preview_operation` 绑定账号、幂等键、授权版本、有效期、规范化内容、目标快照与影响。正式提需传入的描述与验收标准包含在 changes 中，查重候选摘要覆盖全部命中项，详见[接入说明](ACCESS.md)。确认端重取预览并复算摘要，用本人独立密钥签名。签名域含版本、操作编号、账号、到期时间和摘要。确认只接收 opId、previewAck 和 proof。重复确认只会读取原操作的进展。超时无可信编号不自动重试。已撤权身份不得补记成功或补发过时事件。

每一步在调用原生接口前持久记录派发状态，接收后使用同一账号重新读取并核对。确认、脱敏审计、待处理事件在同一 SQLite 事务中落库。跨禅道与 Core 没有分布式事务，原生权限和外部写入仍可能在两次请求之间变化，必须处理部分成功和不确定回执。

任务、Bug 和原生改期从授权快照发现，本人改期与合成设计移交来自已确认操作。原生动作编号合并两条改期来源。日期、改期原因备注和通知各自记回执，不回滚已确认日期。任务有效叶子进度在四类视图共用同一索引，关闭原因不明和部分可见均显式标记。

通知扫描、收件和个人打开分别复核身份、订阅、产品、业务证据与有效期。发送前在令牌获取之后再次核对，在每次实际 POST 前持久预占。明确拒绝和结果未知分开处理。`open_link` 仅接受不透明引用，返回当前可见详情或当日汇总，不触发业务写入或消息重放。默认停用，演练采用本地替身，详见[通知策略](NOTIFICATIONS.md)。

## 团队会话

正式服务 OpenAPI 列出 POST /session/login（account、password）和 POST /session/logout（Bearer、空对象），均不作为 MCP 工具。员工 CLI 和 MCP 提供查询、preview_operation 与 get_operation，confirm_operation 由本人独立终端提交。以 capabilities 和实际对象授权为准。query_executions 支持可选 projectId，隐藏项目不匹配。策略变更只使受影响的会话失效。重新登录后须重新查询及预览，禁止沿用旧 pageStamp 或签名。

本人改期通知在当前登录人与接收授权都能核实同一动作时返回 actionId、previousDeadline、direction 和 reason。没有原截止日时不推断方向，旧回执缺证时不补造字段。

### 正式员工自助授权

所有请求只发往已核实的正式 HTTPS 地址。密码、公钥登记证明、企微回调仅由本人交互终端或同源页面处理，不作为 MCP 工具参数。私钥留在本机。普通登录不改变授权。

- 在登录请求中附加 `registration: {publicKey, proof}`，使用 Ed25519 对 UTF-8 编码的 `JSON.stringify(["openzentao/enroll/1",account,publicKey])` 签名，公钥为 SPKI PEM，证明为无填充 base64url。不同密钥不能覆盖已登记密钥。附加 `registration: "revoke"` 重新验证本人后撤销公钥和现有会话，返回 `{account,revoked:true}`。停订与签名撤销独立。
- 以下为员工交互专用 POST 请求，沿用 Bearer 本人会话及统一响应。调用 `/v1/notice_status`、`/v1/notice_begin` 和 `/v1/notice_stop` 时传空对象。先查可用事件和产品，再由本人打开 begin 返回的 authorizationUrl，回调中的 code 和 state 仅提交给原登录会话的 `/v1/notice_complete`，不得交给其他人。
- 本人明确同意后台读取后，向 `/v1/notice_subscribe` 提交 `{productIds,events,password}`。服务端另行登录并加密保存独立通知会话，不保存密码。退出日常会话不停止通知。原生会话失效后需要本人重新订阅。停订删除通知会话，保留企微绑定。
- 查询返回 partial 时必须展示实际缺口，不能将空列表当作无工作。RESULT_CHANGED 时丢弃整轮分页结果后重查，不能自动重放写入。
