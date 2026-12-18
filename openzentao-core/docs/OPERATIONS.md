# 安装、授权和回退

## 使用范围

区分三种运行模式。synthetic 使用合成数据，zentao-22.6 只连隔离回环。production 只接受独立 HTTPS 上游，拒绝实验账号文件，默认关闭业务写入。员工服务使用本人短期会话，默认停用通知。另行批准的单人通知使用同一运行包及独立状态，见[单人试点](NOTIFICATIONS.md#正式只读单人试点)。三种模式使用不同的私有状态目录。以下示例域名均须替换，真实参数只保存在运维环境。

## 正式只读接入

1. 核对开源 22.6、PHP 8.1、原生权限基线、容器及挂载，停在任何不一致处。在宿主机受限目录留存容器与镜像标识、已有 custom 完整备份及摘要。后端包根目录使用 Python 3.10+，在 Bash 下运行 `python3 ops/zentao/package.py > ozt.sh`。记录 SHA-256。对指定容器依次运行 `docker exec -i "$CID" bash -s -- check < ozt.sh`、同命令的 install 和 verify。撤下时先停独立 Core 服务，校验同一个包和扩展，再用 rollback。只操作本包固定路径。扩展不在持久卷时容器重建后先检查并恢复。核对旧接口、原生工作台和服务连续性。
2. 原生 TLS 代理只接受 Core 主机请求。登录和查询保持原规则，写入在同一 server 中引入 ops/zentao/relay-writes.conf 并先执行 nginx -t，保持其他路径默认拒绝、代理不重试、只转发必要请求头。正式网页仅从本站加载 access.js，响应头 Content-Security-Policy 至少包含 default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'。根页和代理关闭访问日志与缓存，禁止记录企微回调参数、登录和订阅正文。正式企微应用登记根页 HTTPS 回调域，禁止转发给其他域。
3. 新建独立受限状态目录，写入 server.json。accounts 显式列出允许接入的原生账号，或在批准开放员工自助只读时使用字符串 native-employees。revoked 优先拒绝。可选 productIds 对原生可见产品再次取交集，空数组不授权。reads 为查询对象上限。

```json
{"mode":"production","nativeUrl":"https://native.example.invalid","port":7819,"channel":"disabled","users":[],"access":{"origin":"https://core.example.invalid","accounts":[],"revoked":[],"readOnly":true,"ttlSeconds":28800,"reads":["product","execution","member","story","task","plan","bug","release","build"]}}
```

4. 使用独立服务账号和固定版本目录运行 `node dist/main.js serve --state "$STATE"`。状态目录只允许服务账号读写，旧服务、原生库和 TLS 私钥均不由 Core 管理。核对健康、匿名拒绝、本人登录和 whoami。POST /session/login 只接受 account 与 password，返回本人短期 token 和 expiresAt。POST /session/logout 使用 Bearer 与空 JSON 对象，仅终止当前 Core 会话。两个入口均不注册为 AI 工具。员工登录密码不落盘，该会话的原生令牌只驻内存。修改授权文件须原子替换，策略变化会使现有会话在下一次校验时失效。重启也清空会话。紧急撤权将账号加入 revoked 并保留，核对旧会话拒绝后才能解除。
5. 更新时先验证新包、来源与摘要，停止本服务并保存最新完整状态，在独立目录切换版本。参见 [回退操作](ROLLBACK.md)。不升级、不停止旧 Better ZenTao。首次独立上线回退可只停新入口及新服务，继续使用旧服务。

## 合成环境和隔离环境

## 安装顺序

1. 准备 Node 24.11.0 至 24.x、仅运行人可读写的本地目录、支持文件锁的本地磁盘。Node 自带的 SQLite 在本次 24.11.0 环境打印实验特性提示，禁止把同一状态目录跨进程或跨主机共享。Windows 应通过 NTFS 权限隔离，不能依赖 POSIX 模式位。
2. 从受信任来源核对两份归档和 `manifest.json` 的 SHA-256，再在同目录执行 `sha256sum -c SHA256SUMS`。摘要不能证明发布者身份。先在新目录解包，禁止覆盖旧服务或把状态放入程序目录。后端已附 Zod 4.3.6 和许可，运行无需联网安装依赖。
3. 合成模式跳至第 5 步。原生验收使用下文专属实例。已验证环境为开源 22.6、研发视图 rnd、PHP 8.1.31、MariaDB 10.6.20、单主库，读写分离配置主动拒绝。核对两个镜像的 RepoDigest 和平台，脚本仅读取本地镜像。
4. 禅道加载前将后端包的 `ops/zentao/custom` 下 6 个 PHP 文件按相对路径置入独立实验实例的 `/apps/zentao/extension/custom`。先保留该实例原文件，遇同名或同模块冲突先停止。依次为 `oztcore/access.php`、`oztcore/projection-detail.php`、`oztcore/projection.php`、`oztcore/read.php`、`my/ext/control/oztcore.php` 和 `common/ext/config/oztcore.php`。专属实验脚本已只读挂载整套扩展。扩展只为 my.work 下的个人会话提供固定只读快照和复核，使用原生模型与固定 SELECT，不建业务表。原生写通过既有 v1/v2 端点。扩展不应对外网开放。
5. 在后端包目录执行 `node dist/main.js init --state ../ozt-state --port 7819`。追加 `--simulate` 可启用模拟企微。只有专属原生验收才追加 `--lab <本次实验的runtime.json路径>`。已有状态拒绝再次初始化，不要误建第二本操作台账。端口为 0 时系统分配，Core 会跳过 [Fetch 禁用的端口](https://fetch.spec.whatwg.org/#port-blocking)，使用启动输出的回环地址。指定固定端口时，若被占用或禁用则明确停止启动，不自动换址。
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

普通客户端完成预览，仅把操作编号交给本人。本人在可信终端配置已核实的 OZT_URL 和个人 OZT_TOKEN，使用接入包或后端包执行 `node scripts/approve.mjs --key ../private-signing/approver.json --op <预览编号>`。演示可将 --key 换成本人测试文件。确认端从服务重新取预览，校验账号、编号、摘要和有效期，展示全部原值与影响；本人核对后手工输入编号末 8 位，回车取消。签名直接发给 Core，禁止把私钥或签名回贴给工作台、Skill 或模型。这个隔离步骤必须由受信终端或独立进程权限保障。

- `preview` 最长 5 分钟。内容、权限、账号、目标或日期相关影响变化时须重新核对。已提交的意图用原编号查，不以更换键规避未决保护。
- `executing` 等待原回执。只有 `confirmed` 表示有可信原生接收编号且结果已经个人权限回读。再查当前详情可发现后续变化。
- `partial` 保留每一步的 confirmed、failed 或 not_executed。先逐项核实，只为明确失败或未执行且仍必要的项重新预览。不能把批量当成跨请求数据库事务。
- `unknown` 用 `get_operation` 查证。仅当有可信接收编号且身份授权未变化，才可回读补证。超时无可信编号、原生回执模糊或旧身份已失效时保持未知，保留去重锁，受信人员需对照原生历史核查。禁止凭同名对象判定、直接改库解锁或自动重发。
- 调用失败、`AUTH_CHANGED` 或 `RESULT_CHANGED` 时清除旧视图和分页结果。错误码在 `error.code`，数据缺口在 `gaps`。原生单语句有 1.5 秒与扫描行预算，单结果最多 100000 行，快照体积上限 32 MiB，服务端投影预算 5 秒。超限拒绝整批。减少客户端页大小不能修复上游范围过大。

## 企微应用与独立试点

[通知配置和演练](NOTIFICATIONS.md)说明十类事件、授权、范围、工作日历、冲突和补救。先在本地以 `simulated` 验证。真实驱动在进程内，只有明确选择 `wecom`、服务和应用配置一致、原生模式与接收身份有效时才允许准备投递。缺少配置不会回退到模拟成功。渠道停用不阻塞普通业务。

### 独立试点前置条件

本轮只使用本地协议替身。以下步骤供另行批准的运维人员核对。未获批准不要连接渠道、初始化真实账号或修改现有应用设置。

1. 固定授权窗口、单个合成或自愿接收身份、应用可见性、产品、事件、配额和停发负责人。采集账号独立，只有纳管范围必要的只读权限，不能复用个人账号或令牌。逐个核实接收授权、原生凭据与有效期。纯企微身份使用明确的最小授权，不生成原生会话。真实目录同步与生产开户不在本次演练内。
2. 使用已有授权 HTTPS 域名和证书，或企业 IT 管理的可信证书。先单独验证工作台登录、跨账号拒绝和 `#ref` 跳转，不把凭据放到链接。Core 与实验禅道仍限定回环地址，跨主机部署须另行验证可信内网接入。
3. 在隔离副本核对两个配置文件的 `channel` 选择。受信运维侧才可配置 `server.json` 与 `wecom.json` 的 `wecom` 模式。后者还需 `app.corpId`、正整数 `app.agentId`、不含账号、查询串或片段的固定 HTTPS `app.workbenchUrl`、显式产品与独立逐人映射。新增 Bug 受理还需 `feedbackProducts` 核准产品名。禁止订阅真实 `bug_release_check`。先运行 `notify-check` 预览，不会取企微令牌。不要在运行中更换应用主体。
4. 通过服务账号专属的受控文件挂载应用密钥，`OZT_WECOM_SECRET_FILE` 仅存绝对路径。要求状态及普通备份目录之外的单链接普通文件，POSIX 权限 0600，Windows 独立配置并核验 NTFS ACL。不要写入 Git、命令参数、日志或业务状态。以原子替换方式轮换文件。服务在内存缓存令牌，失效时只刷新一次，重新核对权限、映射和额度后方可重试。生产代理和诊断系统必须禁记令牌请求 URL。停止服务后再移除密钥。
5. 获得单独授权后才可按单人白名单在批准窗口进行一次受控投递。另存脱敏受理时间与回执摘要，由当事人独立确认收到和打开，单独核对反馈人验收。真实渠道限制、错误码与租户策略须由运维对照[应用消息说明](https://developer.work.weixin.qq.com/document/path/90236)复核。出现异常即停发、保留台账，禁止扩大范围、重放未知记录或改写回执。

## 升级和回退

停写停发并等待在途请求结束。完整备份已停止的程序、状态目录含可能存在的 WAL/SHM、扩展和访问控制信息，校验备份摘要。先在新位置核对候选校验值和扩展兼容性，再安装扩展、解压新目录、复用原状态独占启动和执行只读校验。超过支持版本的数据库拒绝启动。核对业务编号、原回执、消息去重、额度和停发状态后方可恢复相应隔离操作。

若校验失败，保持旧应用不变。回退时停止新进程，恢复匹配的程序和扩展。只有在能证明备份后无新写入、投递或授权变化时才恢复同时间点的状态。否则保留新台账并逐项对照原生记录和通知回执，避免恢复旧授权或重复提交。回退程序不能撤销已发生的原生写入。演练覆盖同一 1.0.0 的重新安装和首轮到本轮的状态保留。首轮程序读取新增字段的改期回执会返回 `OUTPUT_SCHEMA`，应保持停写停发，用本轮程序只读查证并保留最新台账。未验证跨版本降级。

## 从源码运行可重复验收

仅在专属开发机执行。先安装依赖并构建本目录。预置 `hub.zentao.net/app/zentao:22.6` 和 `mariadb:10.6.20`，脚本按 `ops/lab/identity.mjs` 固定镜像摘要并核实绑定。专属 Docker 项目使用两个独立卷、仅回环发布 HTTP、禁用地址伪装并移除默认路由。首次启动前确保实验网段可用。不能用现有业务数据库替代。

```sh
node ops/lab/lab.mjs up
node ops/lab/lab.mjs seed
node ops/lab/lab.mjs verify
node ops/lab/fixtures.mjs scenario
node scripts/accept-enrollment.mjs
node ops/package/build.mjs artifacts/review-41
node ops/package/drill.mjs artifacts/review-41
node scripts/accept-lab.mjs
# 用上一行 Evidence 输出中 evidence.json 的父目录替换下方路径
node ops/package/drill.mjs artifacts/review-41 --lab-state .local/validation-XXXXXX
node ops/lab/fixtures.mjs scale
node ops/lab/lab.mjs verify
node scripts/benchmark-lab.mjs --simulate
node scripts/benchmark-lab.mjs --simulate --portfolio
node scripts/benchmark-lab.mjs
node scripts/accept-notifications.mjs
```

构建目标须为尚未创建的目录。验收状态和原生库必须处在同一时间点。原生恢复演练应紧接 `accept-lab`，其间不要做其他写入。恢复扫描发现模拟投递时以 `LAB_QUEUE_NOT_QUIET` 失败，按原生动作和原有回执核对新增与重复。通知专项会新增任务、Bug 和原生改期，放在基准计时后运行。已经完成其他写入时，保留原证据，用一组新隔离操作重新形成配对的验收状态，不能用旧备份覆盖新台账。

场景与规模脚本只为锁定的隔离数据库插入合成对照样本。真实写入验收另经个人原生 API，重复运行会新增合成对象。测试与计时分开运行。计时分别覆盖关闭渠道、启用模拟扫描和跨产品分组的情况，个人查询调用数与后台采集调用数分开记录。详见 `ops/lab/README.md`、`ops/lab/FIXTURES.md`。只有明确需要丢弃整个实验环境时才执行专属 `node ops/lab/lab.mjs destroy --yes`，随后单独处理包含测试凭据的私有状态目录。

## 团队名册与授权

新团队使用上方 production 示例，保持 users 和 access.accounts 为空，在 access 中增加 "members":[]。不要覆盖原本人试点。按账号逐份保存私有输入，示例如下。

```json
{"account":"alice","grants":[{"productId":1,"reads":["product","execution","story","task"],"executionIds":[11,12],"actions":[]},{"productId":2,"reads":["product","story"],"actions":[]}]}
```

运行 `node dist/main.js member-set --state "$STATE" --input member.json` 新增或完整替换该人的授权。账号必须是本人原生登录名。产品及读取类型受 access.productIds（如设置）和 reads 上限约束。通过 query_executions 按可见 projectId 核对执行编号。executionIds 限制到指定执行，省略则在原生可见产品内授权。交叉职责使用多条 grant。此命令也会恢复该账号的个人接入并更新授权版本，原会话失效，其他员工无需重登。

离职先执行 `node dist/main.js revoke --state "$STATE" --account alice --purpose personal`，再删除该人的通知身份、订阅、反馈别名和管理范围，撤销原生会话。确认旧会话拒绝，保留历史账本。复职须重新核对个人密钥与企微映射。所有变更均使用同一个实例，无需重构建。名册、通知规则和凭据分别管理，停用任一人的通知无需撤销其查询。

写入须同时满足 access.readOnly 为 false、成员有独立 Ed25519 publicKey、同一产品 grant.actions 明列动作以及原生权限。七个值为 task.create、task.reschedule、task.assign、task.relink、story.create、story.edit、story.assign。未授权时保持 readOnly 为 true 和 actions 为空。已获批的代理仅按需增加 POST v2/task/create、v2/story/create、v2/action/comment、v1/stories/{id}/change 或 assign、PUT v1/tasks/{id}，路径前缀 /api.php/。禁止代理自动重试。读扩展不执行写入。停写时先关闭授权，核实未决回执后再变更服务版本。

### 员工自助运行
生产模式 personalNotice=true、channel=wecom、access.accounts=native-employees。用 systemd LoadCredential 提供 wecom.env 和独立的 notice.key（32 个随机字节，64 位十六进制，加密保管并随备份保护）。配置 OZT_NATIVE_WEB_ORIGIN。wecom.json 的 recipients 取自已核准员工目录，不接受终端提交的收件人。扫码结果和可信目录一一匹配后才允许订阅，目录缺失或冲突仅阻断该员工。停发将 wecom.json 的 channel 设为 disabled。
access.selfWrites 按 productId、accounts 和 actions 授权，accounts 是账号数组或明确授权的 native-employees。登记密钥不授予新权限，未授权动作默认关闭。
