# Core 1.0 的企微应用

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

模拟时可在顶层加入 `"feedbackProducts":[{"productId":1,"name":"协作演示"}]` 验证受理卡片。真实受理通知必须逐产品配置管理员核准的对外名称。名称禁止链接和标记语言。仅使用核准产品名、Bug 编号、固定受理文案和适用的深链。未核实标题能否安全公开时直接省略，禁止把缺陷标题或正文复制到标签。

`notify-status` 只读显示队列状态、异常哈希、待补救类别及额度，不输出收件标识、正文、凭据。默认消息有效 7 天，链接有效 24 小时，取较早期限。默认每个固定 24 小时窗口最多 20 次出站，按来源、渠道及应用分别计额。模拟记录不抵扣自建应用额度。每次实际 POST 均计入，包括明确失败、结果未知和令牌失效后的再次提交。获取令牌本身不计消息额度。达到限额显示 stopped。明确可重试拒绝从 60 秒指数退避，默认最多 3 次。网络中断或响应不可信记 unknown，不自动重发。只抢占但未准备投递的记录可释放，已进入出站阶段的中断按结果未知处理。恢复服务须先确认独占状态目录。仅原渠道接管中断记录。扫描中遇到停用或配置变化时保留未消费事件，恢复后重新核验。

按异常哈希和时间核实授权或映射缺口。扫描结果中 `ok:false` 时先看 `gaps`，例如 `RECIPIENT_UNAVAILABLE`，再核对 `accepted` 等独立计数，一位接收人失败不代表整批失败。修复配置后由下一轮在有效期内按原动作和原接收关系复核。不要重新执行改期、清零额度或把未知回执改成成功。接收身份撤权和映射变更使原消息失效。深链仅含不透明引用，打开人需要当前个人权限、有效接收身份与仍成立的业务事实。
