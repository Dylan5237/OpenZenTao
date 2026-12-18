# OpenZenTao Core 1.0

将自己的 Skill 或工作台接入禅道，用 AI 管理需求和任务，在企微应用接收禅道通知。

- 将禅道数据接入自己的 Skill 或工作台，自动整理个人待办、项目进度和团队晨报。
- 用 AI 跟进禅道需求，查看负责人、关联任务和延期风险，按权限创建、指派任务或调整排期。
- 在企微应用接收任务日报、新指派、临期、到期、逾期提醒和改期回执，点击消息直达禅道任务。

## 员工和开发者

在公司 AI 应用广场搜索 **OpenZenTao**，点击「接入我的 Agent」，将安装指令交给本地 AI。广场 1.0.6 更新了应用简介和主要用途，员工接入包仍为 1.0.0，已安装的同事无需重装。

- **日常查询**　用本人禅道账号登录后，让 AI 使用 `openzentao-daily`。例如「按产品列出我提出但还没关闭的需求，告诉我负责人、当前阶段和关联任务进度」。
- **通知订阅**　在引导页关联本人企微，自选产品和提醒类型。关闭网页后仍可接收通知，随时可在引导页调整或停发。详见[个人通知说明](developer/access/NOTIFICATIONS.md)。
- **自定义接入**　让 AI 使用 `openzentao-developer`，参考 [CLI 与 MCP 接入指南](developer/AI_QUICKSTART.md)和[自定义前端示例](developer/workbench/README.md)，将禅道数据接入已有工具。

可用操作取决于本人禅道权限和团队授权。业务变更须先预览，再由本人在独立终端签名确认。管理员参见[生产接入](docs/OPERATIONS.md)和[回退](docs/ROLLBACK.md)。

## 本地合成体验

使用 Node 24.11.0 至 24.x。分别在两个空目录解压后端包与接入包。后端已带运行依赖。用可信渠道取得的 SHA-256 核对两包和清单，并限制状态目录只对运行人可读写。

在后端包根目录运行以下命令。新建的同级目录 `ozt-state` 只存本次合成实例，端口冲突可在初始化时改为 `--port 0` 并使用启动输出的地址。

```sh
node dist/main.js init --state ../ozt-state --simulate
node dist/main.js serve --state ../ozt-state
```

另开终端，在接入包根目录运行以下 PowerShell 命令。示例假定两个解压目录与状态目录同级。只从个人业务文件读令牌，不能把目录或密钥发给 AI。

```powershell
$env:OZT_URL = "http://127.0.0.1:7819"
$env:OZT_TOKEN = (Get-Content -Raw -LiteralPath "../ozt-state/clients/alice.json" | ConvertFrom-Json).token
Invoke-RestMethod "$env:OZT_URL/healthz"
node dist/adapters/cli.js whoami
node developer/skills/my-open-stories/query-my-open-stories.mjs 1
Remove-Item Env:OZT_TOKEN
node developer/workbench/server.mjs
```

打开工作台输出的本地地址，以本人业务令牌查询产品 1。合成账号 Alice 提出且未关闭的需求包括 #101 和 #102。前者有原生环节和责任人，后者保留“待核实”。切换 Bob 后，产品 2 不可见。工作台只读。员工 CLI 和 MCP 提供查询、预览与回执。隔离环境的写入预览和确认演练见后端包 `docs/ACCESS.md`，确认人在单独的受信终端运行后端包的 `scripts/approve.mjs`。正式业务凭据不得用于这些例子。

演示服务可用 Ctrl+C 停止。默认不带 `--simulate` 时渠道停用，查询和本人确认仍可使用。合成身份默认有效 24 小时。

## 交付内容

- 后端包提供业务服务、内置企微应用、只读禅道扩展、独立确认程序和运维资料。详见 [规则追溯](docs/rules.md)、[能力和边界](docs/CAPABILITIES.md)、[通知策略](docs/NOTIFICATIONS.md)、[运维与试点](docs/OPERATIONS.md)、[接口决定](docs/contract.md) 与 [复用依据](docs/REUSE.md)。
- 接入包提供 `ACCESS.md`、AI 短入口、OpenAPI、工具定义、输入示例、CLI、stdio MCP、桌面工作台与开发者和查询 Skill。仅向员工分发接入包，个人短期会话由本人登录获取。
- 源码另有 `docs/validation.md` 和脱敏证据，记录验证范围、独立开发时间、性能与交付限制。实验脚本、项目源码和私有状态不随运行包分发。

## 从本目录源码复现

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run coverage
node ops/package/build.mjs artifacts/review-41
node ops/package/drill.mjs artifacts/review-41
```

构建目标须为未创建目录。上面只使用合成数据。原生集成与规模验收按 [运维说明](docs/OPERATIONS.md) 另行运行。合成服务、测试和运行包均不依赖外层仓库、旧工作台或旧 Agent 配置。
