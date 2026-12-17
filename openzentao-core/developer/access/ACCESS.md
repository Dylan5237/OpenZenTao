# OpenZenTao 员工接入指南

用日常 Skill、CLI 或 MCP 查询本人已获授权的工作信息。

## 安装和首次查询

从公司 AI 应用广场下载 OpenZenTao 的 Agent 包。先按广场给的 SHA-256 核对 ZIP，再解压到个人的独立版本目录。进入有 `openzentao.mjs` 和 `service.json` 的目录。需要 Node 24.11.0 至 24.x，并且系统信任公司内网服务的 HTTPS 证书。无需 npm install、Git 或后端。

在自己的终端运行以下命令。账号密码只在终端提示时填写。不要把登录信息粘贴给 AI。

```sh
node --use-system-ca openzentao.mjs login
node --use-system-ca openzentao.mjs whoami
node --use-system-ca openzentao.mjs capabilities
node --use-system-ca openzentao.mjs my_work
```

若这台电脑已安装 Better ZenTao 且使用本人配置，可选择 `node --use-system-ca openzentao.mjs login --from-better`。仅在包摘要和服务地址已核对、本人同意使用原个人配置重新登录时使用。该命令检查原禅道地址，只向当前 Core 的 HTTPS 登录入口提交本人登录信息，不改旧文件，不传给 AI。若没有原配置，请直接使用 login。

账号核对成功后，使用 `node --use-system-ca openzentao.mjs <工具名> -` 从标准输入传 JSON。PowerShell 示例：

```powershell
'{"openedByMe":true,"openOnly":true,"limit":100}' | node --use-system-ca openzentao.mjs query_stories -
```

个人短期会话保存在用户主目录的 `.openzentao/session.dat`。Windows 由当前用户 DPAPI 保护，其他系统使用本人私有目录及权限为 0600 的会话文件。密码不落盘。退出运行 `node --use-system-ca openzentao.mjs logout`，再关闭本地示例和 MCP。到期后重新登录并重启 MCP。服务证书错误请联系维护人核对信任链，切勿跳过 TLS 校验。

## MCP 和日常 Skill

支持本地 stdio MCP 的客户端可使用以下配置。把占位路径换成实际绝对路径，Windows 可使用正斜线。先完成本人登录，再重载客户端并请 AI 调用 `whoami`。配置只存脚本路径，无需账号、密码或令牌。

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

安装 `developer/skills/openzentao-daily/` 到 AI 客户端支持的 Skill 目录，或用客户端打开其中的 `SKILL.md`。若客户端没有 MCP 功能，可把解压目录设为会话可访问路径，让 Skill 使用上面的命令通过 CLI 查询。连接成功后可直接提问。

- “查看当前指派给我的未完成工作，按需求、任务、缺陷分组。”
- “看我提出的未关闭需求，列出负责人、当前环节和有效叶子任务进度。”
- “看产品 1 里我这周到期的任务，以及产品计划的进度。”
- “核对产品 1 的缺陷 401 关联了哪个构建，修复是否已正式发布，验收证据有哪些？”

以上编号是示例。员工工具范围以 `tools.json` 为准。MCP `tools/list` 以在线服务目录和本包只读工具的交集为准，`tools/call` 的业务 Envelope 在 `structuredContent`。服务返回的全局能力可能包含由其他入口处理的操作。

## 开发者入口

运行 `node --use-system-ca openzentao.mjs workbench` 后打开终端显示的本机地址。示例只使用登录时的服务和本人会话，网页不展示令牌。用 Ctrl+C 关闭。运行 `node --use-system-ca openzentao.mjs stories 1 20` 按产品自动翻页，示例编号 1 需替换为自己可见的产品。

请 AI 阅读 `developer/AI_QUICKSTART.md` 和 `developer/skills/openzentao-developer/SKILL.md`，对照 `openapi.json`、`tools.json`、`examples.json` 接入 MCP 或 CLI。个人通知与深链协议见 `NOTIFICATIONS.md`，合成样例见 `notification-templates.json`。正式只读服务不发送通知。

旧版独立接入可继续从安全进程环境提供 `OZT_URL` 和 `OZT_TOKEN`，使用 `node --use-system-ca dist/adapters/cli.js whoami -` 从标准输入读取 `{}`。如果手动安装通用归档 `openzentao-access-1.0.0.tar.gz`，请在启动前按团队指引设置 `OZT_URL`，广场版已附服务地址。不要导出或解密本机会话。单次 CLI 调用只返回一页，成功退出码为 0，失败看 `error.code` 和 `opId`。

## 更新与卸载

- 先执行 `node --use-system-ca openzentao.mjs logout`，关闭本地工作台和 MCP，保留个人定制文件。
- 更新时核对新版本的来源和摘要，解压到新目录。重新登录，修改 MCP 的路径并更新 Skill，重载后用 `whoami` 和首次查询验证。
- 卸载时移除对应 MCP 注册项和自己安装的 OpenZenTao Skill，删除本版本目录。旧 Better ZenTao 保持独立，勿删除它的配置。

## 常见故障

| 现象 | 处理 |
| --- | --- |
| 找不到 `node`或入口脚本 | 核对 Node 版本和 PATH。CLI 从解压目录执行，MCP 注册使用绝对路径。Windows 用 `Get-Content -Encoding utf8` 读取指南。 |
| `MISSING_CONFIG`、`UNAUTHORIZED`、`INVALID_TOKEN` | 确认公司网络与服务地址，本人在终端重新运行 login 并重启 MCP 和示例工作台。 |
| `INVALID_URL`、`REDIRECT_FORBIDDEN`、`UPSTREAM_UNREACHABLE`、`OPENAPI_FETCH_FAILED` | 核对正式 Core API 基址、HTTPS 和团队网络。使用 API 基址，浏览器登录页或跳转地址会失败。 |
| `FORBIDDEN`、`NOT_VISIBLE`、`TOOL_NOT_ALLOWED` | 核对本人账号、产品范围和 `tools.json`。按团队流程确认授权或使用对应业务入口处理。 |
| `RESULT_CHANGED` 或 `AUTH_CHANGED` | 丢弃本轮结果。核验当前身份与权限，从第一页重新查询。 |
| `completeness: "partial"`、通知 `RECIPIENT_UNAVAILABLE` | 报告可见结果和缺口。联系支持时提供工具名、错误码、发生时间和 `opId`，凭据及业务内容留在本机。 |
