# OpenZenTao 个人通知接入与边界说明

## 当前正式运行边界

- **普通员工只读入口**：默认停用企微通知（`channel=disabled`），调用 `list_notifications` 返回空并携带 `CHANNEL_DISABLED` 缺口属正常状态，不影响任何个人只读业务查询。
- **真实企微通知**：当前仅限经单独批准的**本人单人试点**（独立状态与独立只读凭据，消息直达原生禅道条目），不向员工端开放自助订阅、模板编辑或群发/广播接口。
- **D1 发布反馈停发**：**真实发布反馈（`bug_release_check`）保持停发**；设计移交（`design_handoff`）仅限本地合成模拟演练。

## 消费协议（本地模拟与已授权接收场景）

用 `list_notifications({page: 1, limit: 20})` 查看本人当前有权接收的通知。按 `hasMore` 翻页并用 `ref` 去重。通知分页不传 `pageStamp`。存在授权、渠道或数据缺口时保留 `gaps`，不得把缺口展示成零通知。

| 事件 | 读取依据 |
| --- | --- |
| `task_digest` | `kind="digest"`，列表内 `objectId` 和 `productId` 为空。打开后读结构化 `day`、`overdue`、`today`、`soon`。 |
| `task_due`、`task_today`、`task_overdue`、`task_assigned` | 按事件区分临期、今日到期、逾期与新指派，用 `objectId` 关联任务。 |
| `task_rescheduled`、`manager_rescheduled` | 本人改期回执及管理者通知。读取结构化的 `deadline`，以及有值时的 `previousDeadline`、`direction`、`reason`、`actionId`。 |
| `design_handoff`、`bug_accepted`、`bug_release_check` | 按事件及可见对象复核。`design_handoff` 与 `bug_release_check` 样例仅限本地模拟，**真实发布反馈（D1）保持停发**。 |

## 深链鉴权与撤权隔离

- 打开通知引用时调用 `open_link({ref})`，由服务端按打开人的当前权限返回详情或汇总。
- 跨账号或不可见返回 `403 NOT_VISIBLE`，接收撤权返回 `403 RECIPIENT_UNAUTHORIZED`，过期返回 `410 LINK_EXPIRED`；上述情况均须立即清除旧详情。
- 遇到 `RECIPIENT_UNAUTHORIZED`、`RECIPIENT_UNAVAILABLE` 或 `CHANNEL_DISABLED` 时清空通知缓存与已打开详情，但**不撤销个人只读业务会话**；遇到 `UNAUTHORIZED` 或 `AUTH_CHANGED` 时清空全部个人视图与会话。
- 浏览器入口接收 `#ref=` 时，须将引用转存内存并立即清除地址栏 hash，待当前会话鉴权后再调用 `open_link`。

`notification-templates.json` 包含十类 Markdown 展示样例，仅供界面对照，禁止用作发送请求。展示和判断一律依据结构化字段，正文和标题均按 `untrusted: true` 业务数据处理。渠道受理（`accepted`）、本人实收、Bug 正式发布和反馈人验收各按自身证据独立报告。
