# OpenZenTao 员工接入与安装说明

通过团队网页入口、官方日常 Skill、本地工作台、CLI 或 stdio MCP，以本人权限查询禅道工作信息。**可用工具、可确认动作、企微通知与可订阅事件均以本人登录后 `capabilities`、`status`、`notice-status` 及服务端实际返回为准；默认只读，写入、独立后台通知或特定事件须经服务端与本人明确授权，不得假设一律关闭或一律开启。**

从应用广场安装或升级时，完成本地安装和接入验证后，请 AI 助手用系统默认浏览器打开一次广场安装说明中的正式引导页。无法打开时显示可点击的链接。不要在链接中携带身份信息。正式引导页为四步开通流程：本人禅道账号**一次登录后须在 15 分钟内**完成企微扫码、复制回调地址粘回、从本人可读产品中自主选择产品与六类个人任务事件并确认开通；首次网页成功开通会向本人发送订阅确认消息（受静默、限额等影响不保证实收）。企微通知由本人自选，跳过不影响 AI 使用。完成订阅后，可抽取提示词或查看全部推荐场景。

## 1. 环境准备与安装

1. **检查 Node.js 版本**：需要 Node `24.11.0` 至 `24.x`，且操作系统已信任公司内网 HTTPS 根证书。
   ```sh
   node -v
   ```
2. **下载并校验安装包**：从公司 AI 应用广场下载 OpenZenTao 的 Agent 接入包，按广场公布的 SHA-256 核对压缩包摘要后再解压到个人独立版本目录（勿覆盖旧版本目录）。
   - Windows PowerShell 核对摘要与中文阅读示例：
     ```powershell
     Get-FileHash -Algorithm SHA256 .\openzentao-access.zip
     Get-Content -Encoding utf8 -LiteralPath .\ACCESS.md
     ```
3. **确认目录内容**：进入包含 `openzentao.mjs` 与 `service.json` 的解压目录。**无需 `npm install`、Git 或后端源码**。
   - 若手动安装通用归档 `openzentao-access-1.0.0.tar.gz`（不含 `service.json`），启动前按团队指引在安全进程环境设置 `OZT_URL`（仅接受 `https://` 正式 API 基址）。

## 2. 本人自主登录、签名密钥登记、授权核验与一键自检

在**本人交互式终端**运行以下命令。账号密码只在终端提示时输入（输入不回显），**切勿把密码粘贴给 AI、写入脚本或命令行参数**。

```sh
# 1) 本人自主登录（有效期内复用，重登自动尽力撤销旧本机会话）
node --use-system-ca openzentao.mjs login

# 2) 个人签名密钥自助登记（可选；本地生成 Ed25519 密钥并随本人登录提交公钥）
node --use-system-ca openzentao.mjs enroll <本人私有目录>

# 3) 一键自检（检查 Node 版本、包文件、HTTPS 证书、/healthz、whoami 与 capabilities）
node --use-system-ca openzentao.mjs doctor

# 4) 查看当前授权状态与实际边界
node --use-system-ca openzentao.mjs status
node --use-system-ca openzentao.mjs whoami
node --use-system-ca openzentao.mjs capabilities
node --use-system-ca openzentao.mjs my_work
```

- **本地签名密钥保护（`enroll` / `revoke-key`）**：
  - `enroll <本人私有目录>` 首次会在指定目录本地生成 `approver.json`（私钥）与 `public.json`（公钥），校验密钥对匹配与本地文件权限后，仅向当前登录服务提交 `publicKey` 与本人私钥签名证明；**私钥始终留在本机，切勿交给 AI、写入共享目录或上传**。同一目录可重复用于重新登记，已有密钥不会被覆盖；目录或密钥文件不完整、权限过宽、账号不符或密钥对不匹配时会在发起请求前直接拒绝。
  - 在 macOS/Linux 上目录须为 `0700` 且文件须为 `0600`（属主为当前用户，无组/其他权限），并拒绝符号链接；在 Windows 上使用当前用户私有目录（建议位于个人用户配置目录并限制其他用户访问），会话仍由当前用户 DPAPI 保护。操作系统的文件权限与目录归属须由本人自行保护。
  - `revoke-key` 会重新交互式验证本人账号密码，向服务端撤销个人签名公钥登记并使原有会话失效；成功后可清理归属本人的本地失效会话。本地密钥文件不会自动删除，如需重新登记可再次运行 `enroll <目录>`。
- **复用旧 Better ZenTao 配置（可选）**：仅当本机已安装 Better ZenTao 且为本人配置、已核对新包摘要与服务地址并同意复用时，可运行：
  ```sh
  node --use-system-ca openzentao.mjs login --from-better
  ```
  该命令只校验原禅道地址匹配并向当前 Core 的 HTTPS 登录入口提交本人凭据，不修改旧配置、不向 AI 暴露。无旧配置时直接使用 `login`。`enroll <目录> --from-better` 可在登记密钥时复用该配置。
- **会话保护机制**：个人短期会话仅保存在用户主目录的 `.openzentao/session.dat`（Windows 由当前用户 DPAPI 保护；macOS/Linux 使用个人私有目录 `0700` 与 `0600` 文件），**密码绝不落盘**。
- **使用 CLI 传业务 JSON**：登录成功后可通过标准输入 `-` 调用公开只读工具（PowerShell 推荐管道传入避免转义问题）：
  ```powershell
  '{"openedByMe":true,"openOnly":true,"limit":100}' | node --use-system-ca openzentao.mjs query_stories -
  ```
  运行 `node --use-system-ca openzentao.mjs help` 查看全部内置子命令。

## 3. 本人自助企微通知（引导页一次登录开通、CLI 独立重验与停发）

企微通知采用“本人禅道登录 + 本人企微身份验证 + 显式订阅授权”的独立后台流程。是否已绑定、已授权、可订阅产品与事件、停发状态**均以 `notice-status` 与服务端实际返回为准**；通知能力未启用或未授权时不影响个人业务查询。

### 3.1 正式引导页（推荐）：一次登录，15 分钟内开通

在正式引导页完成四步：① 本人禅道账号登录一次（提交前清空密码输入框）；② 打开授权链接由本人在企微扫码验证，在回调页复制完整回调地址并粘贴回引导页（或本人已登录的交互入口）；③ 从引导页展示的**本人可读产品**中自主选择，并选择六类个人任务提醒；④ 确认开通。**登录后须在 15 分钟内完成确认开通**；引导页在该窗口内直接以本次登录提交 `POST /v1/notice_subscribe {productIds, events}`，无需再次输入密码；超过 15 分钟会提示重新登录，请重新登录并在 15 分钟内确认。

自助可订阅六类个人任务事件：`task_digest`（工作日 09:00 个人任务日报，含逾期、今日到期与未来 3 个工作日内临期任务）、`task_today`（今日到期）、`task_overdue`（已逾期）、`task_assigned`（新任务指派）、`task_rescheduled`（本人经 Core 确认的改期回执）、`task_due`（临期单发，按未来 3 个工作日识别）。`bug_accepted`（Bug 已受理）与 `manager_rescheduled`（管理范围改期）**仅管理员专门授权时开放**，不开放自助订阅；`bug_release_check`（D1 发布核对）与 `design_handoff`（设计移交）**关闭/保持停发**（仅合成演练与展示样例），不得承诺可订阅或发送。

首次网页成功开通后，服务端向本人企微发送一条订阅确认消息；该消息受静默时段、发送限额、渠道状态、授权变化或上游失败影响，可能被延后或未确认送达，页面提示“已受理开通消息”或“订阅暂未确认送达”。**渠道受理与页面提示均不保证本人实际收到**，不要重复开通；先用 `notice-status` 核实订阅状态。

### 3.2 CLI 自助（独立重验密码）

```sh
# 1) 查看本人当前企微绑定与独立后台通知授权实际状态
node --use-system-ca openzentao.mjs notice-status

# 2) 生成本人企微绑定授权链接（返回 authorizationUrl 与 expiresAt）
node --use-system-ca openzentao.mjs notice-begin

# 3) 在企微中由本人打开链接并完成验证后，在交互终端粘贴回调地址完成绑定
node --use-system-ca openzentao.mjs notice-complete

# 4) 显式授权独立后台通知：CLI 独立重验本人密码，并明确指定可读产品与六类个人任务事件
node --use-system-ca openzentao.mjs notice-subscribe --products 1,2 --events task_digest,task_today,task_overdue,task_assigned,task_rescheduled,task_due

# 5) 停用本人独立后台通知授权
node --use-system-ca openzentao.mjs notice-stop
```

- **绑定流程与回调地址**：`notice-begin` 使用本人登录 Bearer 调用 `POST /v1/notice_begin {}`，输出带有效期的 `authorizationUrl`（须为 HTTPS 且未过期）。员工本人在企微中打开该链接完成本人身份验证，回调到 Core 根路径并立即清除地址栏参数后，**复制完整回调地址并粘贴到 `notice-complete` 的交互式终端提示处**（或正式引导页/本人已登录交互页的输入处）。回调地址（含一次性 `code` 与 `state`）**不得放入命令行参数、Shell 历史、脚本、聊天记录或日志**；CLI 会校验回调地址与当前服务地址同源且为根路径，仅提取 `code`/`state` 提交给 `POST /v1/notice_complete {code,state}`，不会回显或保存回调地址。
- **CLI 独立重验与授权边界**：CLI `notice-subscribe` 不走引导页的 15 分钟一次登录免密窗口，必须显式传入 `--products`（本人可读的正整数产品编号，逗号分隔）与 `--events`（事件名，逗号分隔），随后在终端重新输入本人禅道账号与密码（密码输入不回显，账号须与当前登录账号一致）。CLI 仅把 `{productIds, events, password}` 发送至当前已登录的 HTTPS 服务 `POST /v1/notice_subscribe`，**密码只用于本次独立重验，不写入会话文件、配置文件、日志或命令历史**，也不交给 MCP。授权成功后服务端独立保存加密后的通知接收凭据并据此在后台发送，关闭 Agent 或网页后仍按授权范围运行，直到本人运行 `notice-stop` 或授权被撤销/到期。CLI 开通不承诺发送首次网页订阅确认消息。
- **静默、限额、实收与停发**：默认为 UTC+8 20:00–次日 08:30 静默（消息保持待发），默认每个固定 24 小时窗口最多尝试 20 次出站（含失败或结果未知）；限额耗尽后停止出站，`unknown` 不自动重发。遇到静默、限额、渠道或授权变化时可能延迟或未送达，`accepted` 仅表示渠道受理，**不保证本人实际收到、已读或验收**。`notice-stop` 或正式引导页「停止发送通知」使用本人登录 Bearer 调用 `POST /v1/notice_stop {}`，停用独立后台通知并撤销后台通知接收凭据；是否仍有已受理在途消息以服务端实际状态为准，不得推断。如需同时退出个人业务登录，再运行 `logout`。服务端策略变化、会话或授权过期/被撤权时返回 `UNAUTHORIZED` / `AUTH_CHANGED` 等错误码，CLI 会清理失效会话，需重新 `login` 后按实际状态操作。
- **MCP 与 AI 边界**：自助企微流程仅在本人交互式 CLI 或正式引导页/同源受信网页入口完成。stdio MCP、官方 Skill 与 AI 客户端**不接触密码、签名私钥、回调授权码或后台通知凭据**；AI 不得向用户索取密码、私钥或 `code`/`state`，也不得代替用户执行 `notice-subscribe`。MCP 仅使用已建立的短期会话令牌调用公开通知查询与深链读取工具。
- 自定义前端接入同源自助流程时，须复用同一契约（详见 `developer/skills/openzentao-developer/SKILL.md` 与 `NOTIFICATIONS.md`）：可使用与引导页一致的 `noticeSetup: true` 一次登录且须在 15 分钟内提交 `notice_subscribe {productIds, events}`，或使用独立重验的 `password` 流程；产品与事件只按 `notice-status` 返回的可选项由本人自主选择；密码输入提交前立即清空且不持久化；回调地址参数在页面加载后立即从地址栏清除；仅由同源受信服务转发；不把令牌或回调码写入浏览器存储、URL 日志或页面外链；首次开通确认消息的 `welcome`/页面提示不保证实收，不要自动重复订阅。

## 4. 接入 AI 客户端（stdio MCP 与官方 Skill）

### 4.1 一键生成并注册 MCP 配置

先完成本人登录，再运行以下命令生成当前目录的绝对路径 MCP 配置（不含账号、密码、私钥或令牌）：

```sh
node --use-system-ca openzentao.mjs mcp-config
```

输出结构如下（路径会自动替换为当前解压目录的正斜线绝对路径）：

```json
{
  "mcpServers": {
    "openzentao": {
      "command": "node",
      "args": ["--use-system-ca", "<解压目录的绝对路径>/openzentao.mjs", "mcp"]
    }
  }
}
```

将输出粘贴到支持 stdio MCP 的 AI 客户端配置中，重载客户端后请 AI 调用 `whoami` 验证本人身份与有效期。

### 4.2 安装官方与开发者 Skill

| Skill 目录 | 用途与适用对象 |
| --- | --- |
| `developer/skills/openzentao-daily/` | **官方员工日常只读 Skill**：盘点待办、查需求与有效叶子进度、核对缺陷解决/发布/验收证据、引导自主登录与退出撤权，以及说明本人自助企微通知入口。 |
| `developer/skills/my-open-stories/` | **专项自动翻页需求 Skill**：按产品完整遍历本人提出且未关闭的需求，内置 `pageStamp` 锁与 `RESULT_CHANGED` 自动丢弃重查。 |
| `developer/skills/openzentao-developer/` | **开发者与自定义前端/Skill 规范**：复用现有接口（不改后端）构建自定义前端、自定义 Skill 或隔离环境集成。 |

将所需 Skill 目录安装到 AI 客户端的 Skill 目录，或在会话中加载对应 `SKILL.md`。若客户端不支持 MCP，可将解压目录设为会话可访问路径，由 Skill 引导使用 `node --use-system-ca openzentao.mjs <工具名> -` 通过 CLI 只读查询。

连接成功后可直接向 AI 提问：
- “查看当前指派给我的未完成工作，按需求、任务、缺陷分组。”
- “看我提出的未关闭需求，列出负责人、当前环节和有效叶子任务进度。”
- “看产品 1 里我这周到期的任务，以及产品计划的进度。”
- “核对产品 1 的缺陷 401 关联了哪个构建，修复是否已正式发布，验收证据有哪些？”

> 上述编号为示例，实际请先通过 `query_products` 核对本人可见产品。员工 CLI 与 MCP 工具范围以 `tools.json` 及在线 OpenAPI 交集为准（开放查询、`preview_operation` 与 `get_operation`，本地拒绝 `confirm_operation`，独立确认签名留给独立终端；真实写入、可确认动作、通知及可订阅事件以登录后 `capabilities` 与服务端实际授权为准；自助通知仅六类个人任务事件，Bug 受理与管理改期仅专门授权，D1 与设计移交关闭），MCP `tools/call` 的业务 Envelope 在 `structuredContent`。

## 5. 团队网页入口、本地工作台与自定义前端

1. **团队正式网页入口**：使用浏览器访问团队提供的 Core HTTPS 入口，使用本人禅道账号密码登录即可查看“指派给我的工作”、“我提出的未关闭需求”和实时对象详情；网页入口提供正式企微通知引导（一次登录后须在 15 分钟内完成企微扫码与复制回调地址、从可读产品与六类个人任务事件中自主选择并确认开通、首次成功开通发送订阅确认消息但受静默/限额影响不保证实收、可随时停止发送通知），并随时复核授权，离开前点击「退出并撤销会话」。网页会话仅存浏览器内存，不写入本地存储。
2. **自带本地只读工作台**：登录后运行：
   ```sh
   node --use-system-ca openzentao.mjs workbench
   ```
   打开终端显示的本机 `127.0.0.1` 地址，直接复用已绑定的本人会话（浏览器不接触令牌），支持查看我的待办、我提出的未关闭需求、对象详情与本地模拟通知（仅联调展示，不等于真实企微开通或送达），也可在页面直接点击「退出并撤销会话」同步撤销服务端与本机会话。按 `Ctrl+C` 关闭进程。
3. **自动翻页需求快捷命令**：运行 `node --use-system-ca openzentao.mjs stories <产品编号> [每页条数]`。
4. **构建自定义前端或 Skill**：请 AI 或研发人员阅读 `developer/AI_QUICKSTART.md`、`developer/skills/openzentao-developer/SKILL.md` 与 `developer/workbench/README.md`，对照 `openapi.json`、`tools.json`、`examples.json` 复用现有公开接口开发，无需改动后端。个人通知协议、一次登录 15 分钟开通与独立重验两种订阅契约、前端回调指引见 `NOTIFICATIONS.md` 与开发者 Skill，合成展示样例见 `notification-templates.json`（十类展示样例，不代表均可自助订阅）。自助通知接口仅限本人交互式 CLI 或同源网页受信后端调用，不得注册为 AI/MCP 工具；CLI 仍独立重验密码，也不得把密码、私钥或回调码暴露给模型或前端日志。
5. **旧版隔离进程接入**：仅限已安全注入 `OZT_URL` 和 `OZT_TOKEN` 的隔离进程，可使用 `node --use-system-ca dist/adapters/cli.js whoami -`。严禁导出或解密本机 `.openzentao/session.dat`。

## 6. 自主退出、撤权与紧急处置

| 场景 | 操作方式与生效结果 |
| --- | --- |
| 本机 CLI / MCP 自主退出 | 运行 `node --use-system-ca openzentao.mjs logout`：立即调用 `POST /session/logout` 撤销当前服务端 Core 会话并删除本机 `.openzentao/session.dat`；随后重启或关闭 MCP 客户端与本地工作台。 |
| 网页入口 / 绑定工作台退出 | 点击页面「退出并撤销会话」：立即调用 `POST /session/logout` 销毁服务端当前会话，并清空页面内存令牌与全部已加载数据（绑定工作台同步删除本机 `session.dat`）。 |
| 撤销个人签名登记 | 运行 `node --use-system-ca openzentao.mjs revoke-key`：重新验证本人账号密码后撤销服务端公钥绑定并使既有签名会话失效；归属本人的本地失效会话会被清理。 |
| 停用独立后台通知 | 运行 `node --use-system-ca openzentao.mjs notice-stop`（或网页入口对应操作）：停发并撤销后台通知接收凭据；不影响个人业务查询授权。 |
| 会话到期或权限变化 | 服务端实时复核策略与原生权限；到期、策略变更或服务重启后返回 `UNAUTHORIZED` / `AUTH_CHANGED`，客户端自动丢弃旧数据，运行 `status` 或重新 `login` 即可。 |
| 紧急全端撤权（丢失设备/离岗） | 联系运维管理员将本人账号加入 `server.json` 的 `revoked` 名单并停用原生会话（或立即修改原生禅道密码）。撤权后所有既有 Core 会话在下一次核验即刻拒绝。 |

## 7. 升级、回退与卸载

- **升级前清理**：先执行 `node --use-system-ca openzentao.mjs logout`，关闭本地工作台并停用/重载 MCP 客户端；确认是否需要保留独立后台通知授权（升级不会自动停用，按实际需要运行 `notice-stop`），保留个人自定义文件。
- **安装新版本**：核对新版本来源与 SHA-256，解压到新的独立版本目录，重新运行 `login`（或 `enroll`）与 `mcp-config`，更新 AI 客户端中的 MCP 路径与 Skill 目录，重载后用 `doctor` / `whoami` / `notice-status` 验证。
- **回退**：如新版本异常，先 `logout`，切回已保留的旧版本目录并恢复对应 MCP 路径后重新登录。
- **卸载**：先运行 `logout`，移除 AI 客户端中的 `openzentao` MCP 配置及已安装的 OpenZenTao Skill，再删除本版本目录。旧 Better ZenTao 保持独立，勿删除其配置；本地个人签名密钥目录由本人决定是否保留或安全删除。

## 8. 常见故障速查

| 现象 / 错误码 | 排查与处理 |
| --- | --- |
| 找不到 `node` 或版本不符 | 运行 `node -v` 核对是否为 `24.11.0` 至 `24.x`；CLI 需在解压目录执行，MCP 需用 `mcp-config` 生成的绝对路径。 |
| `TLS_CERT_ERROR` / 证书校验失败 | 确认命令包含 `--use-system-ca` 且本机系统已安装公司内网根证书；联系维护人核对信任链，**切勿跳过 TLS 校验**。 |
| `MISSING_CONFIG`、`UNAUTHORIZED`、`INVALID_TOKEN` | 会话未建立、已过期或已被撤权。在本人终端运行 `node --use-system-ca openzentao.mjs doctor` 排查，再运行 `login` 并重启 MCP/工作台。 |
| `enroll` 提示请使用本人私有目录 / 密钥文件权限无效 / 密钥不匹配 / 撤销未确认 | 确认密钥目录仅本人可读写（POSIX `0700` 目录、`0600` 常规文件，非符号链接）且账号与当前登录账号一致；不完整或损坏的目录请用新的私有目录重新 `enroll`。撤销未确认时检查账号密码与网络后重试。 |
| `notice-complete` 提示回调地址无效或与服务地址不匹配 | 确认在企微验证后复制的是当前 Core 服务根路径的完整回调地址（包含唯一的 `code` 与 `state`，回调页已清除地址栏参数时请使用其复制按钮），且服务地址与当前登录实例一致；不要手工拼接或把回调地址放到命令行参数。 |
| `notice-begin` 提示授权链接无效 | 检查服务端返回的 `authorizationUrl` 为有效 HTTPS 链接且 `expiresAt` 未过期；过期后重新运行 `notice-begin`。 |
| 引导页开通提示 `INVALID_INPUT` / 请重新登录，在 15 分钟内确认开通 | 引导页一次登录免密开通自登录起 15 分钟内有效，超时后重新登录并在 15 分钟内完成扫码、选择与确认。CLI `notice-subscribe` 走独立重验密码路径，不使用该免密窗口。 |
| 首次订阅确认消息未收到或提示暂未确认送达 | 订阅可能已保存；静默时段（默认 20:00–08:30）、发送限额、渠道状态、授权变化或上游失败都会影响确认消息，渠道受理不保证本人实收。不要重复开通或反复提交订阅；先查 `notice-status`，必要时在引导页停止发送通知。 |
| 登录返回 `NOT_VISIBLE` | 当前账号在 Core 暂无获准读取的产品，请联系管理员核对产品授权范围。 |
| 登录返回 `请求频繁`（HTTP 429） | 触发入口限流，稍候片刻再重试。 |
| `INVALID_URL`、`REDIRECT_FORBIDDEN`、`UPSTREAM_UNREACHABLE`、`OPENAPI_FETCH_FAILED` | 核对正式 Core HTTPS API 基址与公司网络连通性；仅接受 API 基址，跳转页或非 HTTPS 地址会被拒绝。 |
| `FORBIDDEN`、`TOOL_NOT_ALLOWED`、`READ_ONLY`、`UNSUPPORTED` | 核对本人产品授权、`capabilities` 与 `tools.json`。员工包本地拒绝 `confirm_operation`（独立确认签名留给独立终端）；真实写入、可确认动作与自助通知是否开放以服务端实际授权为准；自助订阅仅六类个人任务事件，`bug_accepted`/`manager_rescheduled` 仅专门授权，D1 与 `design_handoff` 已关闭。 |
| `RESULT_CHANGED` 或 `AUTH_CHANGED` | 立即丢弃本轮已拉取数据并清理失效会话；核实当前身份与授权后重新登录并从第 1 页重新查询，不要自动重放写操作或重复提交订阅。 |
| `completeness: "partial"`、通知 `CHANNEL_DISABLED` / `RECIPIENT_UNAVAILABLE` | 如实报告可见结果与缺口；通知未启用或接收授权不可用不影响普通业务查询，以 `capabilities` / `notice-status` 实际返回为准。联系支持时提供工具名、错误码、发生时间和 `opId`，凭据、密码、私钥与业务正文留在本机。 |

## 另行批准写入与独立确认时

若服务端按当前策略为本人开放可确认动作，需使用本人登记密钥在独立终端逐次确认：先 `enroll <本人私有目录>` 登记公钥（或由管理员在隔离环境执行 `node scripts/approve.mjs --keygen --account alice --out personal-key` 并将 `public.json` 交给管理员），由本人在会话中预览并核对操作编号、全部目标、变更和影响，再在独立终端运行 `node --use-system-ca openzentao.mjs approve <本人私有目录>/approver.json <操作编号>`。核对后逐次手工确认；私钥禁止交给 AI、MCP 或工作台。回执不明时只用 `get_operation` 核实。
