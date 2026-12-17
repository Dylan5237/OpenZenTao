# OpenZenTao 员工接入与安装说明

通过团队网页入口、官方日常 Skill、本地工作台、CLI 或 stdio MCP，以本人权限只读查询禅道工作信息。**当前正式环境真实写入关闭；普通员工入口默认停用企微通知，真实企微仅经单独批准的本人单人试点运行，真实发布反馈（D1 / `bug_release_check`）保持停发。**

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

## 2. 本人自主登录、授权核验与一键自检

在**本人交互式终端**运行以下命令。账号密码只在终端提示时输入（输入不回显），**切勿把密码粘贴给 AI、写入脚本或命令行参数**。

```sh
# 1) 本人自主登录（有效期内复用，重登自动尽力撤销旧本机会话）
node --use-system-ca openzentao.mjs login

# 2) 一键自检（检查 Node 版本、包文件、HTTPS 证书、/healthz、whoami 与 capabilities）
node --use-system-ca openzentao.mjs doctor

# 3) 查看当前授权状态与只读/通知边界
node --use-system-ca openzentao.mjs status
node --use-system-ca openzentao.mjs whoami
node --use-system-ca openzentao.mjs capabilities
node --use-system-ca openzentao.mjs my_work
```

- **复用旧 Better ZenTao 配置（可选）**：仅当本机已安装 Better ZenTao 且为本人配置、已核对新包摘要与服务地址并同意复用时，可运行：
  ```sh
  node --use-system-ca openzentao.mjs login --from-better
  ```
  该命令只校验原禅道地址匹配并向当前 Core 的 HTTPS 登录入口提交本人凭据，不修改旧配置、不向 AI 暴露。无旧配置时直接使用 `login`。
- **会话保护机制**：个人短期会话仅保存在用户主目录的 `.openzentao/session.dat`（Windows 由当前用户 DPAPI 保护；macOS/Linux 使用个人私有目录 `0700` 与 `0600` 文件），**密码绝不落盘**。
- **使用 CLI 传业务 JSON**：登录成功后可通过标准输入 `-` 调用公开只读工具（PowerShell 推荐管道传入避免转义问题）：
  ```powershell
  '{"openedByMe":true,"openOnly":true,"limit":100}' | node --use-system-ca openzentao.mjs query_stories -
  ```
  运行 `node --use-system-ca openzentao.mjs help` 查看全部内置子命令。

## 3. 接入 AI 客户端（stdio MCP 与官方 Skill）

### 3.1 一键生成并注册 MCP 配置

先完成本人登录，再运行以下命令生成当前目录的绝对路径 MCP 配置（不含账号、密码或令牌）：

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

### 3.2 安装官方与开发者 Skill

| Skill 目录 | 用途与适用对象 |
| --- | --- |
| `developer/skills/openzentao-daily/` | **官方员工日常只读 Skill**：盘点待办、查需求与有效叶子进度、核对缺陷解决/发布/验收证据、引导自主登录与退出撤权。 |
| `developer/skills/my-open-stories/` | **专项自动翻页需求 Skill**：按产品完整遍历本人提出且未关闭的需求，内置 `pageStamp` 锁与 `RESULT_CHANGED` 自动丢弃重查。 |
| `developer/skills/openzentao-developer/` | **开发者与自定义前端/Skill 规范**：复用现有接口（不改后端）构建自定义前端、自定义 Skill 或隔离环境集成。 |

将所需 Skill 目录安装到 AI 客户端的 Skill 目录，或在会话中加载对应 `SKILL.md`。若客户端不支持 MCP，可将解压目录设为会话可访问路径，由 Skill 引导使用 `node --use-system-ca openzentao.mjs <工具名> -` 通过 CLI 只读查询。

连接成功后可直接向 AI 提问：
- “查看当前指派给我的未完成工作，按需求、任务、缺陷分组。”
- “看我提出的未关闭需求，列出负责人、当前环节和有效叶子任务进度。”
- “看产品 1 里我这周到期的任务，以及产品计划的进度。”
- “核对产品 1 的缺陷 401 关联了哪个构建，修复是否已正式发布，验收证据有哪些？”

> 上述编号为示例，实际请先通过 `query_products` 核对本人可见产品。员工 CLI 与 MCP 工具范围以 `tools.json` 及在线 OpenAPI 交集为准（开放查询、`preview_operation` 与 `get_operation`，本地拒绝 `confirm_operation`，独立确认签名留给独立终端；当前正式只读环境下服务端真实写入保持关闭），MCP `tools/call` 的业务 Envelope 在 `structuredContent`。

## 4. 团队网页入口、本地工作台与自定义前端

1. **团队正式只读网页入口**：使用浏览器访问团队提供的 Core HTTPS 入口，使用本人禅道账号密码登录即可查看“指派给我的工作”、“我提出的未关闭需求”和实时对象详情，随时复核授权并在离开前点击「退出并撤销会话」。网页会话仅存浏览器内存，不写入本地存储。
2. **自带本地只读工作台**：登录后运行：
   ```sh
   node --use-system-ca openzentao.mjs workbench
   ```
   打开终端显示的本机 `127.0.0.1` 地址，直接复用已绑定的本人会话（浏览器不接触令牌），支持查看我的待办、我提出的未关闭需求、对象详情与本地模拟通知，也可在页面直接点击「退出并撤销会话」同步撤销服务端与本机会话。按 `Ctrl+C` 关闭进程。
3. **自动翻页需求快捷命令**：运行 `node --use-system-ca openzentao.mjs stories <产品编号> [每页条数]`。
4. **构建自定义前端或 Skill**：请 AI 或研发人员阅读 `developer/AI_QUICKSTART.md`、`developer/skills/openzentao-developer/SKILL.md` 与 `developer/workbench/README.md`，对照 `openapi.json`、`tools.json`、`examples.json` 复用现有公开接口开发，无需改动后端。个人通知协议见 `NOTIFICATIONS.md`，合成展示样例见 `notification-templates.json`。
5. **旧版隔离进程接入**：仅限已安全注入 `OZT_URL` 和 `OZT_TOKEN` 的隔离进程，可使用 `node --use-system-ca dist/adapters/cli.js whoami -`。严禁导出或解密本机 `.openzentao/session.dat`。

## 5. 自主退出、撤权与紧急处置

| 场景 | 操作方式与生效结果 |
| --- | --- |
| 本机 CLI / MCP 自主退出 | 运行 `node --use-system-ca openzentao.mjs logout`：立即调用 `POST /session/logout` 撤销当前服务端 Core 会话并删除本机 `.openzentao/session.dat`；随后重启或关闭 MCP 客户端与本地工作台。 |
| 网页入口 / 绑定工作台退出 | 点击页面「退出并撤销会话」：立即调用 `POST /session/logout` 销毁服务端当前会话，并清空页面内存令牌与全部已加载数据（绑定工作台同步删除本机 `session.dat`）。 |
| 会话到期或权限变化 | 服务端实时复核策略与原生权限；到期、策略变更或服务重启后返回 `UNAUTHORIZED` / `AUTH_CHANGED`，客户端自动丢弃旧数据，运行 `status` 或重新 `login` 即可。 |
| 紧急全端撤权（丢失设备/离岗） | 联系运维管理员将本人账号加入 `server.json` 的 `revoked` 名单并停用原生会话（或立即修改原生禅道密码）。撤权后所有既有 Core 会话在下一次核验即刻拒绝。 |

## 6. 升级、回退与卸载

- **升级前清理**：先执行 `node --use-system-ca openzentao.mjs logout`，关闭本地工作台并停用/重载 MCP 客户端，保留个人自定义文件。
- **安装新版本**：核对新版本来源与 SHA-256，解压到新的独立版本目录，重新运行 `login` 与 `mcp-config`，更新 AI 客户端中的 MCP 路径与 Skill 目录，重载后用 `doctor` / `whoami` 验证。
- **回退**：如新版本异常，先 `logout`，切回已保留的旧版本目录并恢复对应 MCP 路径后重新登录。
- **卸载**：先运行 `logout`，移除 AI 客户端中的 `openzentao` MCP 配置及已安装的 OpenZenTao Skill，再删除本版本目录。旧 Better ZenTao 保持独立，勿删除其配置。

## 7. 常见故障速查

| 现象 / 错误码 | 排查与处理 |
| --- | --- |
| 找不到 `node` 或版本不符 | 运行 `node -v` 核对是否为 `24.11.0` 至 `24.x`；CLI 需在解压目录执行，MCP 需用 `mcp-config` 生成的绝对路径。 |
| `TLS_CERT_ERROR` / 证书校验失败 | 确认命令包含 `--use-system-ca` 且本机系统已安装公司内网根证书；联系维护人核对信任链，**切勿跳过 TLS 校验**。 |
| `MISSING_CONFIG`、`UNAUTHORIZED`、`INVALID_TOKEN` | 会话未建立、已过期或已被撤权。在本人终端运行 `node --use-system-ca openzentao.mjs doctor` 排查，再运行 `login` 并重启 MCP/工作台。 |
| 登录返回 `NOT_VISIBLE` | 当前账号在 Core 暂无获准读取的产品，请联系管理员核对产品授权范围。 |
| 登录返回 `请求频繁`（HTTP 429） | 触发登录入口限流，稍候片刻再重试。 |
| `INVALID_URL`、`REDIRECT_FORBIDDEN`、`UPSTREAM_UNREACHABLE`、`OPENAPI_FETCH_FAILED` | 核对正式 Core HTTPS API 基址与公司网络连通性；仅接受 API 基址，跳转页或非 HTTPS 地址会被拒绝。 |
| `FORBIDDEN`、`TOOL_NOT_ALLOWED`、`READ_ONLY` | 核对本人产品授权与 `tools.json`。正式员工只读环境真实写入关闭，且员工包本地拒绝 `confirm_operation`（独立确认签名留给独立终端）。 |
| `RESULT_CHANGED` 或 `AUTH_CHANGED` | 立即丢弃本轮已拉取数据；核验当前身份与权限后从第 1 页重新查询。 |
| `completeness: "partial"`、通知 `CHANNEL_DISABLED` / `RECIPIENT_UNAVAILABLE` | 如实报告可见结果与缺口；普通员工入口默认停用通知属正常状态，不影响业务查询。联系支持时提供工具名、错误码、发生时间和 `opId`，凭据及业务正文留在本机。 |

## 另行批准写入时

在受信终端执行 `node scripts/approve.mjs --keygen --account alice --out personal-key`，将 alice 换成本人账号，只交给管理员 public.json。使用本人登录会话预览，核对操作编号后，在独立终端运行 `node --use-system-ca openzentao.mjs approve personal-key/approver.json <操作编号>`。核对全部目标、变更和影响，逐次手工确认。私钥禁止交给 AI。回执不明时只用 get_operation 核实。
