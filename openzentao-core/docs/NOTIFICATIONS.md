# Core 1.0 的企微应用

## 正式只读单人试点

普通员工入口维持 `channel=disabled`。使用同版本 Core 的另一份独立状态，固定一个普通账号、一个已授权产品和一个已核准的企微 UserID。没有开放个人订阅接口。禁止使用管理员代查、覆盖在用状态或者用实验账号接入。员工包无需更新。

1. 备份扩展、代理、旧通知策略和账本，核对原生 22.6 权限以及旧服务发送记录。专用 HTTPS 代理仅向原生读取扩展传递 `X-OZT-Notice-Product`。扩展先校验当前原生权限，再收窄到指定产品。缺少产品回证、授权变化、两次快照不一致均不投递。
2. 另行签发采集与接收两个用途的本人原生会话。通过操作系统加密凭据供应 `notice.json`，包含两份独立会话、本人映射、产品、应用、有效期、审批版本和额度上限。配置的 `users` 保持空数组，业务写入保持关闭。不保管本人密码。正式读取持续复核原生权限、`OZT_POLICY_DIR` 下的员工策略和 `OZT_GRANT_DB` 指向的旧授权只读视图。撤权、到期或凭据失效时停止发送，重新签发须复核原始授权。
3. 独立实例的 `server.json` 和 `wecom.json` 同时选择 `wecom`。先设 `selfNotice=observe`，不装应用密钥。并行比对本人数据和历史边界，不取企微令牌，不生成可重放的消息。保留观察证据。新旧交接时保持旧试点限制启用，清空该试点的账号、产品并将其发送上限置零。仅支持既有单人范围且旧发件箱为空的切换。有其他接收人或已有发送记录时必须另行核账。
4. 切换后用独立正式状态重新建立基线，核实没有旧消息。确认授权后使用 `selfNotice=send` 并只读挂载现有应用凭据 `wecom.env`。重启只能复用原正式状态。每次投递前重新核实原生事实、授权、关闭的旧通道和滚动 24 小时限额，可另设累计上限 `quota.lifetimeMax`。未知结果占额且不重发。工作日 09:00 统计本人可见、归属明确的叶任务，临期按三个工作日计入日报。静默为北京时间 20:00 至次日 08:30。正式试点只准个人日报、今日到期、首次逾期、新指派、本人任务原生改期和本人反馈的 Bug 受理。通过受控服务环境变量 `OZT_NATIVE_WEB_ORIGIN` 固定员工实际使用的禅道根地址，不带路径、尾斜杠、账号、参数或片段。优先使用 HTTPS，既有内网 HTTP 入口仅允许私有 IPv4 地址。正式通知直接链接原生任务或 Bug 详情，日报中显示的每条任务单独链接。链接只含原生 GET 路由和条目编号。由原生禅道验证当前浏览器的个人身份和访问权限，链接不附带凭据。
5. 紧急停发时原子替换独立 `wecom.json`，将渠道设为 `disabled`、`limits.quota.max` 设为 `0`，再停止该实例并确认在途结果。先核账再复用原状态恢复。若两端都没有实际发送且停用期无待发事件，可恢复备份中的旧试点策略。存在已受理、未知结果或事件交叠时保持旧端停发，核对原生动作、业务日期和接收人后再单独决定。禁止覆盖任一账本或根据受理成功推断本人实收。

正式演示需在操作系统凭据中额外绑定专用测试账号、原接收授权、演示产品、项目、执行和本轮标记。读取身份只有测试账号的原生权限，消息只能交给已批准的唯一企微接收人。测试任务须由该账号创建并指派给自己，Bug 还须通过原生反馈人核对。历史测试记录和其他员工记录不进入演示。只在演示授权和通知策略都明确写入 `unlimited` 时，取消滚动与累计限额。保留每次发送记录、静默、去重、未知结果停重试和撤权检查。演示权限与个人授权分开撤回。

## 谁可以改通知规则

配置管理员通过运行 Core 的受信系统账号管理完整的 `wecom.json`。个人、管理者、采集和接收用途分别授权。管理者订阅不会增加数据查看或改期权限。没有给工作台、Skill、HTTP、MCP 或个人 CLI 增加改配置或群发的接口。

初始化请用 `node dist/main.js init --state ../ozt-state --port 0 --simulate`。不带 `--simulate` 时停用通知。以下命令在后端包目录执行。候选文件从隔离状态中的 `wecom.json` 复制，按需收窄范围，禁止修改 `server.json` 来绕过校验。

```sh
node dist/main.js notify-check --state ../ozt-state
node dist/main.js notify-check --state ../ozt-state --input ../proposed.json
node dist/main.js notify-apply --state ../ozt-state --input ../proposed.json
node dist/main.js notify-status --state ../ozt-state
```

`notify-check` 核验配置、服务身份和范围，按采集视图列出候选任务、风险分组、管理范围命中、冲突和缺口。它不出站，也不能预言送达或替代发送时的收件人 ACL。原生模式仅访问实验实例。确认每位收件人的身份、授权来源、产品与用途后，由配置管理员提交完整文件。`notify-apply` 再核验并原子替换，限模拟服务的模拟或停用目标。撤销范围可删除相应规则，撤销整人可删除该收件人。紧急停发将候选 `channel` 改为 `disabled`。服务运行中会重新读取设置。

## 一个最小模拟配置

示例只包含隔离身份。使用者可以分别调整两个人的订阅、管理范围和日历。首次扫描只登记原有的改期动作、Bug 和任务状态。请在建立基线后制造新事件。

```json
{
  "version": 1,
  "channel": "simulated",
  "collector": "alice",
  "recipients": [
    {
      "account": "alice", "externalId": "alice.simulated", "productIds": [1],
      "events": ["task_digest","task_rescheduled","task_today","task_overdue","task_assigned"]
    },
    {
      "account": "bob", "externalId": "bob.simulated", "productIds": [1],
      "events": ["manager_rescheduled","bug_accepted","bug_release_check"],
      "manages": [{"kind":"product","productId":1},{"kind":"people","accounts":["alice"]}],
      "feedback": {"verifiedAliases":["sample-b"],"validUntil":1956528000000}
    }
  ],
  "schedule": {
    "defaults": {"digestAt":"09:00","soonWorkdays":3,"quiet":{"from":"20:00","to":"08:30"}},
    "overrides": [{"scope":{"kind":"product","productId":1},"policy":{"alertSoon":false}}],
    "holidays": [], "workdays": []
  },
  "limits": {
    "messageTtlMs":604800000, "linkTtlMs":86400000, "maxAttempts":3,
    "retryBaseMs":60000, "quota":{"max":20,"windowMs":86400000}
  }
}
```

## 范围与时间

- `manages` 和 `schedule.overrides[].scope` 可用以下结构。产品 `{ "kind":"product","productId":1 }`，模块 `{ "kind":"module","productId":1,"moduleId":2 }`，项目 `{ "kind":"project","projectId":1 }`，执行 `{ "kind":"execution","executionId":2 }`，人员 `{ "kind":"people","accounts":["alice"] }`。团队或部门用 `kind` 为 `team` 或 `department`，另填 `name` 和显式 `accounts`，不按职位推定主管。使用当前系统实际编号。所有命中的管理者按人去重。无路由记录待补救，日期照常生效。
- `schedule.defaults` 为全局默认值。范围覆盖只能改指定字段，重叠范围的同字段取值冲突时报告 `POLICY_CONFLICT`，暂停有歧义的提醒。人员策略按收件账号匹配，管理范围内的人员按任务实际责任匹配。
- UTC+8 周一至周五为工作日，用 `holidays`、`workdays` 传不重叠的 ISO 日期数组指定节假日和补班。默认 `workdaysOnly=true`、`digestAt="09:00"`、`sendEmpty=false`、`soonWorkdays=3`。跨产品按人汇总已逾期、今日到期、临期。旧 `limits.dueWithinDays` 仅为读取首轮配置保留，不再决定阈值。
- 默认 `alertToday`、`alertOverdue`、`alertAssigned` 开启，`alertSoon`、`repeatOverdue`、`includeParents` 关闭。相应事件还要有单独订阅。持续逾期默认仅纳入汇总，同日已受理汇总覆盖的相同风险不再单发。单人、并行及串行按在办责任叶子计算。父任务可按范围开启提醒，不能据此获得改期权。
- 静默默认 20:00（含）至次日 08:30（不含）。个人 `quiet` 覆盖策略静默，策略可置 `quiet:null`。静默结束后复核事件与授权。新订阅不等于授权，接收身份不依赖个人保持工作台登录。
- `task_rescheduled` 是本人经 Core 确认的改期回执，管理者为 `manager_rescheduled`，同一动作同一收件人只发一次。经 Core 改期的本人同时命中管理范围并订阅两类事件时，优先保留 `task_rescheduled`。本人仅订阅管理提醒时按管理范围处理。原生直接改期读取 action 和 deadline history，提前、延期均通知管理者，不生成 Core 本人操作回执。无同动作可核实备注显示「未填写（禅道原生修改）」。只修改日期而不记原生历史的路径无法可靠补采，缺口不编造。单任务超过 100 条历史或变更链断裂时保守停发并提示核对。
- 新增 Bug 用原生 `feedbackBy`，按英文逗号分隔逐人精确匹配。管理员先核验人员、别名、外部标识和产品，再以 `feedback.verifiedAliases` 及授权到期毫秒 `validUntil` 登记。重名、缺失、疑似截断等不猜测；不从标题、录入人、负责人或解决人推导。无禅道账号者可单列独立身份及 `minimalOnly:true`，只允许本人反馈、显式产品、最小文本，无详情链接或原生会话。
- `bug_accepted` 只表示新增问题受理。已解决、修复构建、正式发布、渠道受理、本人实收和验收分开记录。模拟 `bug_release_check` 需可见的修复构建和同产品同项目的有效正式发布。真实发布反馈停发。设计移交仅合成演练，原生写入拒绝。

## 故障核对

已确认改期但回读时原生历史暂不完整，日期保持生效，备注不会补写。仅当预览基线完整，恢复后在原操作窗口内有唯一、连续、账号和前后日期均匹配的动作时，才补齐通知归属。仍需复核接收权限、最新期限和有效期。管理者看到的动作编号、操作者、时间及前后日期必须与采集证据一致，冲突时不发送或展示签署原因。预览和回读均缺历史时，不凭相同日期生成本人回执。原生投影缺少整个历史字段时按历史不完整处理。首轮无动作编号的已受理记录只作历史查阅，待发记录不补发。

## 企微通知与 AI 消费协议

接入包根目录的 `notification-templates.json` 由 Core 渲染器生成，覆盖下表十种事件。示例仅供展示和离线对照，省略真实引用。客户端可自定义工作台展示。企微消息由服务端根据当前授权和事件证据生成，客户端不能提交收件人、原始 Markdown、模板参数或发送指令。

| 事件 | 企微标题 | 展示依据 |
| --- | --- | --- |
| task_digest | 【任务日报】个人任务时效汇总 | 逾期、今日、临期的总数和可容纳的明细，明细可能截短 |
| task_due | 【即将到期】任务进度提醒 | 任务、产品、截止日，绿色日期 |
| task_today | 【今日到期】任务提醒 | 任务、产品、截止日，橙色日期 |
| task_overdue | 【已逾期】任务提醒 | 任务、产品、截止日，橙色日期 |
| task_assigned | 【新任务】你有新的任务指派 | 任务和产品 |
| task_rescheduled | 【任务改期】截止日期已调整 | 本人操作回执，旧日期、箭头、橙色新日期、原因和操作信息 |
| manager_rescheduled | 【任务改期】截止日期已调整 | 命中管理范围的同一动作，缺原因如实标注 |
| design_handoff | 【设计移交】请核对接收 | 设计和研发需求，当前仅合成演练 |
| bug_accepted | 【Bug 已受理】产品 | 反馈人的问题、模块、绿色状态和后续提示 |
| bug_release_check | 【Bug 已发布】产品 · 请协助验收 | 需发布证据和明确批准，真实发送关闭 |

管理员可在 `wecom.json` 顶层设置以下核准的对外文案。只允许在对应产品和 Bug 编号下展示审核过的简短描述。不要把真实原文、凭据或个人资料复制进配置。撤回文案时删除对应条目。禁止将测试说明放进产品名。

```json
{"feedbackProducts":[{"productId":1,"name":"协作演示","issues":[{"id":401,"title":"【测试】核对导出结果","module":"报表中心"}]}]}
```

没有核准问题描述时仅展示编号，不从原始缺陷标题或反馈人字段取值。纯企微最小接收身份始终省略问题描述、模块和链接。任务名称与日期取自接收人当前可见任务。改期归属的模块名可在顶层配置 `"taskModules":[{"productId":1,"moduleId":2,"name":"报表中心"}]`，只在产品和模块同时匹配时展示。缺少可见归属或操作人时不推断。业务正文不可信，服务端限制字段长度和标记字符。测试样例的字段不构成真实事件证据。

### 自定义 Skill 和工作台

1. 通过 HTTP 的 `POST /v1/list_notifications`、同名 MCP 工具或 `node dist/adapters/cli.js list_notifications '{"page":1,"limit":20}'` 查询。只用本人凭据。按 `data.hasMore` 翻页，以 `ref` 去重。检查 `gaps`，不能把取数缺口展示成零通知。
2. 读 `event`、`kind`、`objectId` 和 `productId`。改期管理通知另读 `actionId`、`previousDeadline`、`deadline`、`direction` 和 `reason`。列表中的 `title` 和 `body` 是摘要，不能解析企微排版来还原事实。
3. 兼容旧客户端的引用链接时，点击后清除地址栏中的 `#ref=` 片段，通过 `open_link({ref})` 按打开人的当前身份取数。引用不授予权限，不写日志。汇总的对象和产品编号为 null，详情返回 `day/overdue/today/soon`。其余返回当前对象。对撤权、过期、不可见和切换身份立即清空旧内容。
4. `receipt.status` 为 `accepted` 只表示渠道受理。模拟、真实受理、本人实收、业务验收分别记录。`unknown` 不自动重发。通知异常不能重做业务操作。


`notify-status` 只读显示队列状态、异常哈希、待补救类别及额度，不输出收件标识、正文、凭据。默认消息有效 7 天，链接有效 24 小时，取较早期限。默认每个固定 24 小时窗口最多 20 次出站，按来源、渠道及应用分别计额。模拟记录不抵扣自建应用额度。每次实际 POST 均计入，包括明确失败、结果未知和令牌失效后的再次提交。获取令牌本身不计消息额度。达到限额显示 stopped。明确可重试拒绝从 60 秒指数退避，默认最多 3 次。网络中断或响应不可信记 unknown，不自动重发。只抢占但未准备投递的记录可释放，已进入出站阶段的中断按结果未知处理。恢复服务须先确认独占状态目录。仅原渠道接管中断记录。扫描中遇到停用或配置变化时保留未消费事件，恢复后重新核验。

按异常哈希和时间核实授权或映射缺口。扫描结果中 `ok:false` 时先看 `gaps`，例如 `RECIPIENT_UNAVAILABLE`，再核对 `accepted` 等独立计数，一位接收人失败不代表整批失败。修复配置后由下一轮在有效期内按原动作和原接收关系复核。不要重新执行改期、清零额度或把未知回执改成成功。接收身份撤权和映射变更使原消息失效。深链仅含不透明引用，打开人需要当前个人权限、有效接收身份与仍成立的业务事实。

## 团队正式模式

使用团队名册、channel=wecom 和 teamNotice=observe 先核对基线。与 selfNotice 互斥。配置 OZT_NATIVE_WEB_ORIGIN、独立的 OZT_WECOM_SECRET_FILE 和 CREDENTIALS_DIRECTORY 下的 team-notice.json。文件只允许服务读取，勿进入仓库、客户端或状态备份。结构如下，session 使用独立签发的原生只读会话，expiresAt 为毫秒，以下占位无效。

```json
{"version":1,"expiresAt":0,"collector":{"account":"collector","session":"<采集会话>"},"recipients":[{"account":"alice","session":"<接收会话>","expiresAt":0}]}
```

逐人维护 wecom.json 中的 account、externalId、events、productIds、manages、quiet 和反馈别名。采集身份、接收人和交互登录分开。用 notify-check 和 notify-apply 校验并应用，确认人员、应用及限额后才可另行批准切换 teamNotice=send，切换模式需重启。每分钟扫描，凭据到期前用私有文件原子轮换，过期停用对应身份。观察模式不发送。服务重启保留 core.sqlite 和关联日志，unknown 不重放。

发布核对还需按产品、修复构建与正式发布记录逐条配置 approvedReleases（元素为 productId、buildId、releaseId），订阅 bug_release_check 并在收件人和采集端核实。没有批准时省略此字段及该订阅，D1 保持停发。设计移交仅消费有评审依据的确认记录，原生缺少权威结论时拒绝新移交。
