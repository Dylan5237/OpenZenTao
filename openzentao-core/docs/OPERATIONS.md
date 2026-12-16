# 安装、授权和回退

## 使用范围

本候选只接受合成数据或专属回环开源版禅道 22.6。全部服务仅监听 127.0.0.1。默认关闭企微，显式启用后仅模拟单人应用卡片。没有生产切换、外发开关、真实凭据或共享管理员入口。保留现行应用、工作台、个人 CLI/MCP 和既有发送策略。

## 安装顺序

1. 准备 Node 24.11.0 至 24.x、仅运行人可读写的本地目录、支持文件锁的本地磁盘。Node 自带的 SQLite 在本次 24.11.0 环境打印实验特性提示，禁止把同一状态目录跨进程或跨主机共享。Windows 应通过 NTFS 权限隔离，不能依赖 POSIX 模式位。
2. 从受信任来源核对两份归档和 `manifest.json` 的 SHA-256，再在同目录执行 `sha256sum -c SHA256SUMS`。摘要不能证明发布者身份。先在新目录解包，禁止覆盖旧服务或把状态放入程序目录。后端已附 Zod 4.3.6 和许可，运行无需联网安装依赖。
3. 合成模式跳至第 5 步。原生验收使用下文专属实例。已验证环境为开源 22.6、研发视图 rnd、PHP 8.1.31、MariaDB 10.6.20、单主库，读写分离配置主动拒绝。核对两个镜像的 RepoDigest 和平台，脚本仅读取本地镜像。
4. 禅道加载前将后端包的 `ops/zentao/custom` 下 5 个 PHP 文件按相对路径置入独立实验实例的 `/apps/zentao/extension/custom`。先保留该实例原文件，遇同名或同模块冲突先停止。依次为 `oztcore/access.php`、`oztcore/projection.php`、`oztcore/read.php`、`my/ext/control/oztcore.php` 和 `common/ext/config/oztcore.php`。专属实验脚本已只读挂载整套扩展。扩展只为 my.work 下的个人会话提供固定只读快照和复核，使用原生模型与固定 SELECT，不建业务表。原生写通过既有 v1/v2 端点。扩展不应对外网开放。
5. 在后端包目录执行 `node dist/main.js init --state ../ozt-state --port 7819`。追加 `--simulate` 可启用模拟企微。只有专属原生验收才追加 `--lab <本次实验的runtime.json路径>`。已有状态拒绝再次初始化，不要误建第二本操作台账。端口为 0 时系统分配，使用启动输出的地址。
6. 运行 `node dist/main.js serve --state ../ozt-state`。检查启动输出中的 mode、url、channel。GET `/healthz` 只证明进程正常。另用接入包和本人的短期凭据核实 `whoami`、`capabilities`、`query_products`、一笔跨账号拒绝和一笔当前详情。原生模式异常时没有合成数据回退。停止用 Ctrl+C 或 SIGTERM，等待进程退出和在途事务结束。

## 凭据与权限

初始化仅为可重复演示生成 Alice 和 Bob。实验目录 `clients` 分别保存个人业务令牌，`approvers` 为隔离测试的独立签名材料。只把本人那份业务凭据交给消费端，禁止让自定义工具或同一个不可信运行人读取签名材料和服务目录。演示同一系统账号持有测试目录，不能据此证明终端之间已有物理隔离。

受信配置管理员由操作系统目录权限确定。无远程管理方法，业务令牌无法添加身份。个人账号的授权变更可在线生效。

1. 本人在独立受信终端用后端包执行 `node dist/main.js keygen --account outsider --out ../private-signing`，保管其中的 `approver.json`，只经可信渠道转交 `public.json` 并核对账号。目录必须未创建。
2. 管理员从该隔离账号的原生登录会话取得独立短期凭据，在私有文件中配置 `account`、`purpose`、`nativeToken`、毫秒时间戳 `expiresAt`、`grants`。个人用途另配已核实的 `publicKey`。每条职责含 `productId`、可选 `executionIds`、可选 `mineOnly`、`reads` 对象名数组与 `actions` 动作名数组。只读示例为 `{"productId":1,"reads":["product","story"],"actions":[]}`。明确授权最小范围，客户端不能提供这些字段。原生范围收窄后团队配置不能重新放宽。
3. 运行 `node dist/main.js enroll --state ../ozt-state --input ../private-input.json --out ../personal-client.json`。仅限原生隔离模式。服务核实个人身份、产品和执行范围后签发新的业务凭据，文件必须未创建。重新签发会使同账号同用途的旧凭据和预览失效。用后妥善移除私有输入。若签发中断，核对配置和已生成文件再试，不覆盖凭据。
4. `recipient` 和 `collector` 仅允许读授权，需不同的原生凭据，不传 publicKey 或 --out，不签发业务令牌。初始化合成及隔离样例复用同账号原生会话来模拟这些角色，仍独立检查服务端用途、有效期和范围。独立试点前必须换成分离的会话并复核撤权。
5. 运行 `node dist/main.js revoke --state ../ozt-state --account outsider --purpose personal` 撤销该用途。接收和采集分别撤销，不能用业务撤权代替收件停发。撤销 Core 权限不会删除禅道用户，原生凭据应另按原生治理流程失效。密钥轮换与撤权应保留操作员记录。授权管理进程异常退出时，先核实无人更新、核对配置与备份，再处理残留 `.policy.lock`。

`server.json` 保存原生凭据、用途、授权、公钥和业务令牌摘要。数据库保存操作的原始业务内容以供可信确认和核实，另有脱敏审计、待决写入、事件、去重、额度和回执。审计不保存明文账号、确认签名或凭据。状态、备份和临时文件均按敏感数据管理，不得上传仓库或放入接入包。

## 独立确认与故障处理

普通客户端完成预览，仅把操作编号交给本人。本人在可信终端配置已核实的 OZT_URL 和个人 OZT_TOKEN，使用后端包执行 `node scripts/approve.mjs --key ../private-signing/approver.json --op <预览编号>`。演示可将 --key 换成本人测试文件。确认端从服务重新取预览，校验账号、编号、摘要和有效期，展示全部原值与影响；本人核对后手工输入编号末 8 位，回车取消。签名直接发给 Core，禁止把私钥或签名回贴给工作台、Skill 或模型。这个隔离步骤必须由受信终端或独立进程权限保障。

- `preview` 最长 5 分钟。内容、权限、账号、目标或日期相关影响变化时须重新核对。已提交的意图用原编号查，不以更换键规避未决保护。
- `executing` 等待原回执。只有 `confirmed` 表示有可信原生接收编号且结果已经个人权限回读。再查当前详情可发现后续变化。
- `partial` 保留每一步的 confirmed、failed 或 not_executed。先逐项核实，只为明确失败或未执行且仍必要的项重新预览。不能把批量当成跨请求数据库事务。
- `unknown` 用 `get_operation` 查证。仅当有可信接收编号且身份授权未变化，才可回读补证。超时无可信编号、原生回执模糊或旧身份已失效时保持未知，保留去重锁，受信人员需对照原生历史核查。禁止凭同名对象判定、直接改库解锁或自动重发。
- 调用失败、`AUTH_CHANGED` 或 `RESULT_CHANGED` 时清除旧视图和分页结果。错误码在 `error.code`，数据缺口在 `gaps`。原生单语句有 1.5 秒与扫描行预算，单结果最多 100000 行，快照体积上限 32 MiB，服务端投影预算 5 秒。超限拒绝整批。减少客户端页大小不能修复上游范围过大。

## 企微应用与独立试点

运行配置只允许 `disabled`、`simulated`。模拟模式由同一进程串行扫描，上一轮结束 5 秒后再运行。无配置或解析失败时不投递，其他业务仍可用。运行中可通过 `wecom.json` 停用或调整已签发的收件订阅，新增运行渠道需停机核实后再启动。

| 事件 | 可信输入和收件目标 |
|---|---|
| task_due | 采集身份扫描临期和逾期的未结束任务，再按当前负责人收件授权核实 |
| task_rescheduled | 本人改期确认后的事件，负责人和当前截止日仍相符 |
| design_handoff | 已确认设计移交，当前接手人与双向关联的功能需求仍相符 |
| bug_release_check | 采集可见的 fixed 缺陷，经收件人可见范围再判定构建和发布。当前使用 openedBy，不推断原始反馈人或验收人 |

`wecom.json` 含 version、channel、collector、recipients 和 limits。每个账号与外部标识一一映射，显式订阅 events，可进一步限 productIds 及 quiet 的 from/to。静默按 UTC+8，消息默认 7 天，链接默认 24 小时，受较早期限限制。默认提前 14 天，单个固定 24 小时窗口 20 次尝试，失败和未知都占额度。静默保留排队，限额显示 stopped。明确拒绝才按 60 秒起指数退避，最多 3 次。超时、非可信回执、发出中断标为 unknown 且不重发。过期、撤权、映射改变和事件失效使旧链接不可用。

模拟环境通过真实的单人 textcard 序列化与本地回执函数，使用不可路由的示例域名，不访问企微。实际打开时将 `#ref=<引用>` 交给本地工作台验证。accepted 只代表相应模拟或渠道受理。没有已读、真实送达或验收证明。

**真实试点须另获授权。以下是复核清单，本次未执行。**

1. 单独批准一个测试应用、一名自愿接收人、一个合成产品和一条通知。核实身份和外部标识来源、独立 Token、当前 ACL、时间窗和停发责任人。其他接收人不可加入。
2. 在受信宿主独立审查 `WecomAppTransport` 的固定应用编号、固定 HTTPS 工作台和单人白名单。真实渠道需另接经审查的服务端 post 函数、密钥管理和准确显示试点状态的启动配置。候选没有真实外发驱动。不得把 post、收件地址或群发接口交给业务客户端。对照[企微应用消息文档](https://developer.work.weixin.qq.com/document/path/90236)复核租户版本、令牌刷新、配额和失败码。
3. 先用模拟回执覆盖无权、静默、重复、限额、过期、超时和撤权，确认消息无业务明文、凭据或可写链接。再由授权人在批准窗口单次发起。只保留事件类型、受理时间、去标识回执和当前权限核对结果。
4. 单列渠道受理、接收人主动确认收到、开链重新登录、拒绝跨账号打开、反馈人验收证据。真实送达须由接收人独立确认。任一环节不明立即停发，保留台账，不重放、不扩大范围。

## 升级和回退

停写停发并等待在途请求结束。完整备份已停止的程序、状态目录含可能存在的 WAL/SHM、扩展和访问控制信息，校验备份摘要。先在新位置核对候选校验值和扩展兼容性，再安装扩展、解压新目录、复用原状态独占启动和执行只读校验。超过支持版本的数据库拒绝启动。核对业务编号、原回执、消息去重、额度和停发状态后方可恢复相应隔离操作。

若校验失败，保持旧应用不变。回退时停止新进程，恢复匹配的程序和扩展。只有在能证明备份后无新写入、投递或授权变化时才恢复同时间点的状态。否则保留新台账并逐项对照原生记录和通知回执，避免恢复旧授权或重复提交。回退程序不能撤销已发生的原生写入。演练为同一个 1.0.0 候选重新安装并恢复快照，未验证跨版本降级。

## 从源码运行可重复验收

仅在专属开发机执行。先安装依赖并构建本目录。预置 `hub.zentao.net/app/zentao:22.6` 和 `mariadb:10.6.20`，脚本按 `ops/lab/identity.mjs` 固定镜像摘要并核实绑定。专属 Docker 项目使用两个独立卷、仅回环发布 HTTP、禁用地址伪装并移除默认路由。首次启动前确保实验网段可用。不能用现有业务数据库替代。

```sh
node ops/lab/lab.mjs up
node ops/lab/lab.mjs seed
node ops/lab/lab.mjs verify
node ops/lab/fixtures.mjs scenario
node scripts/accept-enrollment.mjs
node scripts/accept-lab.mjs
node ops/lab/fixtures.mjs scale
node ops/lab/lab.mjs verify
node scripts/benchmark-lab.mjs
node scripts/benchmark-lab.mjs --simulate
node ops/package/build.mjs artifacts/core-1.0
node ops/package/drill.mjs artifacts/core-1.0
```

场景与规模脚本只为锁定的隔离数据库插入合成对照样本。真实写入验收另经个人原生 API，重复运行会新增合成对象。测试与计时分开运行。两次计时分别覆盖关闭渠道和启用模拟扫描的情况，个人查询调用数与后台采集调用数分开记录。详见 `ops/lab/README.md`、`ops/lab/FIXTURES.md`。只有明确需要丢弃整个实验环境时才执行专属 `node ops/lab/lab.mjs destroy --yes`，随后单独处理包含测试凭据的私有状态目录。
