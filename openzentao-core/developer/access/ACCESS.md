# OpenZenTao 员工接入指南

解压 `openzentao-access-1.0.0.tar.gz` 后，可通过日常 Skill、CLI 或 MCP 查询本人已获授权的工作信息。终端需要 Node 24.11.0 至 24.x（`node --version`）。查询走团队提供的 OpenZenTao 地址，本机只需运行客户端，无需安装 npm 依赖或启动服务。

## 安装和首次查询

1. 对照团队发布的 SHA-256 校验员工压缩包。Windows 用 `Get-FileHash ./openzentao-access-1.0.0.tar.gz -Algorithm SHA256`，Linux 用 `sha256sum openzentao-access-1.0.0.tar.gz`，macOS 用 `shasum -a 256 openzentao-access-1.0.0.tar.gz`。
2. 在个人目录解压，进入含本说明的目录。用系统解压工具，或运行 `tar -xzf openzentao-access-1.0.0.tar.gz`。
3. 在解压目录外建立个人文件。Windows 示例路径为 `%USERPROFILE%\.openzentao\access.env`，macOS 和 Linux 示例为 `~/.openzentao/access.env`。把下列地址换成团队正式提供的 HTTPS 入口。通过团队的身份接入流程向当前终端或 AI 客户端进程注入本人短期业务令牌 `OZT_TOKEN`。令牌留在进程环境或客户端的凭据设施中，个人文件只写服务地址。

   ```dotenv
   OZT_URL=https://openzentao.example.invalid
   ```

4. 按下例调用 `whoami`，核对返回的本人账号和授权有效期。账号一致后调用 `capabilities` 了解服务状态，再用 `query_products` 查看可见产品。服务端每次重验本人权限，切换身份后重新核对。

### CLI

在解压目录执行。PowerShell 用 `-` 从标准输入传 JSON，避免命令行引号影响参数。

```powershell
$oztConfig = Join-Path $env:USERPROFILE '.openzentao\access.env'
'{}' | node --env-file "$oztConfig" dist/adapters/cli.js whoami -
'{}' | node --env-file "$oztConfig" dist/adapters/cli.js capabilities -
'{"openOnly":true,"page":1,"limit":20}' | node --env-file "$oztConfig" dist/adapters/cli.js my_work -
```

```sh
node --env-file "$HOME/.openzentao/access.env" dist/adapters/cli.js whoami '{}'
node --env-file "$HOME/.openzentao/access.env" dist/adapters/cli.js capabilities '{}'
node --env-file "$HOME/.openzentao/access.env" dist/adapters/cli.js my_work '{"openOnly":true,"page":1,"limit":20}'
```

进程已有 `OZT_URL` 与 `OZT_TOKEN` 时，沿用原先的命令即可，例如 `node dist/adapters/cli.js whoami '{}'`。Node 优先采用已有的环境变量。更多查询参数见 `examples.json`。单次调用只返回请求的那一页。成功时退出码为 0，失败从 JSON 的 `error.code` 和 `opId` 定位。

### MCP 和日常 Skill

在支持本地 stdio MCP 的 AI 客户端递交以下启动配置。将两个占位路径改为本机绝对路径。Windows 的 JSON 路径可用正斜线。客户端需要从安全环境继承 `OZT_TOKEN`，JSON 里的参数只存路径。客户端若已注入 `OZT_URL`，可直接用 `node` 和入口脚本路径启动。

```json
{
  "mcpServers": {
    "openzentao": {
      "command": "node",
      "args": ["--env-file", "<个人 access.env 的绝对路径>", "<解压目录>/dist/adapters/mcp.js"]
    }
  }
}
```

安装 `developer/skills/openzentao-daily/` 到 AI 客户端支持的 Skill 目录，或用客户端打开其中的 `SKILL.md`。若客户端没有 MCP 功能，可把解压目录设为会话可访问路径，让 Skill 在已注入本人授权的环境中通过 CLI 执行。连接成功后可直接提问。

- “查看当前指派给我的未完成工作，按需求、任务、缺陷分组。”
- “看我提出的未关闭需求，列出负责人、当前环节和有效叶子任务进度。”
- “看产品 1 里我这周到期的任务，以及产品计划的进度。”
- “核对产品 1 的缺陷 401 关联了哪个构建，修复是否已正式发布，验收证据有哪些？”

以上编号是示例。员工工具范围以 `tools.json` 为准。MCP `tools/list` 以在线服务目录和本包只读工具的交集为准，`tools/call` 的业务 Envelope 在 `structuredContent`。服务返回的全局能力可能包含由其他入口处理的操作。

### 开发者入口和示例

从 `developer/AI_QUICKSTART.md` 和 `developer/skills/openzentao-developer/SKILL.md` 开始。可以使用只读版 `openapi.json`、`tools.json`、`examples.json` 对照接口和样例。用下面的示例一次查完某个可见产品内本人提出且未关闭的需求。将 `1` 换成实际产品编号，沿用上一步的个人环境文件或已有环境变量。

```powershell
node --env-file "$oztConfig" developer/skills/my-open-stories/query-my-open-stories.mjs 1
```

`NOTIFICATIONS.md` 和 `notification-templates.json` 提供个人通知的消费协议和合成展示样例。开发者可用 Node 的内置 `fetch` 或现有 HTTP 客户端接入公开接口。

## 更新与卸载

- 更新时先核对新压缩包的 SHA-256，解压到单独目录。更新 MCP 的脚本路径和已安装的 Skill，重载客户端后再核对 `whoami` 和首次查询。沿用解压目录外的个人配置，核对地址和授权有效期。新目录验证后按需移除旧版。
- 卸载时先关闭运行中的 MCP，删除客户端对应的 MCP 注册项和已安装的 OpenZenTao Skill，再删除对应的解压目录。若不再使用其他 OpenZenTao 入口，可删除个人地址文件、清除本地令牌和终端环境变量。令牌撤销通过团队的身份管理流程办理。

## 常见故障

| 现象 | 处理 |
| --- | --- |
| 找不到 `node`、入口脚本或 `access.env` | 核对 Node 版本和 PATH。CLI 从解压目录执行，MCP 注册使用绝对路径。Windows 用 `Get-Content -Encoding utf8` 读取指南。 |
| `MISSING_CONFIG`、`UNAUTHORIZED`、`INVALID_TOKEN` | 检查个人文件中的地址和客户端进程是否具备本人业务令牌。通过团队入口更新授权并重启客户端。 |
| `INVALID_URL`、`REDIRECT_FORBIDDEN`、`UPSTREAM_UNREACHABLE`、`OPENAPI_FETCH_FAILED` | 核对正式 Core API 基址、HTTPS 和团队网络。使用 API 基址，浏览器登录页或跳转地址会失败。 |
| `FORBIDDEN`、`NOT_VISIBLE`、`TOOL_NOT_ALLOWED` | 核对本人账号、产品范围和 `tools.json`。按团队流程确认授权或使用对应业务入口处理。 |
| `RESULT_CHANGED` 或 `AUTH_CHANGED` | 丢弃本轮结果。核验当前身份与权限，从第一页重新查询。 |
| `completeness: "partial"`、通知 `RECIPIENT_UNAVAILABLE` | 报告可见结果和缺口。联系支持时提供工具名、错误码、发生时间和 `opId`，凭据及业务内容留在本机。 |
