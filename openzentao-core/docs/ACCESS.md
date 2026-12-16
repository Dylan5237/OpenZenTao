# 用本人账号接入 Core 1.0

只需接入包和 Node 24.11.0 至 24.x，无需安装依赖或读取后端目录。向管理员核实服务地址与本人短期业务令牌，通过安全环境填入 OZT_URL 和 OZT_TOKEN。先运行 `whoami`，核对账号、模式、到期时间。不要把凭据写入 URL、源文件、提示词、日志或命令参数。签名密钥只归本人独立确认端保管。

## 拿到第一份结果

```sh
node dist/adapters/cli.js whoami '{}'
node dist/adapters/cli.js capabilities '{}'
node dist/adapters/cli.js query_products '{}'
node developer/skills/my-open-stories/query-my-open-stories.mjs 1
node developer/workbench/server.mjs
```

用当前可见产品编号替换 1。Skill 返回本人提出且未关闭的需求、环节、责任人和缺口，默认每页 200 条。桌面工作台显示同一查询和个人通知，默认位于 http://127.0.0.1:4173 ，只读。开发者入口为 `developer/AI_QUICKSTART.md` 和 `developer/skills/openzentao-developer/SKILL.md`。

- HTTP 采用 `POST /v1/{name}`、`Authorization: Bearer <本人业务令牌>`、`Content-Type: application/json`，请求体为普通 JSON 对象。只允许本人业务参数。浏览器通过同源服务转发固定接口。健康检查为 `GET /healthz`。
- CLI 使用 `node dist/adapters/cli.js <name> '<JSON>'`，也可传 `-` 从标准输入读取。PowerShell 可用 `'{"productId":1}' | node dist/adapters/cli.js query_stories -`。JSON 输出须解析 ok 和下文业务状态。
- Windows PowerShell 读取无 BOM 的 UTF-8 契约时请显式指定编码，例如 `Get-Content -Raw -Encoding utf8 -LiteralPath ./openapi.json | ConvertFrom-Json`。
- MCP 在客户端注册 stdio 命令 `node`，参数为接入包内 `dist/adapters/mcp.js` 的绝对路径，按当前进程注入上述两个环境变量。协议 2025-11-25，initialize 后用 tools/list 和 tools/call。读取 structuredContent 或解析 content[0].text。
- `openapi.json` 与 `GET /v1/openapi.json` 由同一契约生成。`tools.json` 含输入与输出，`examples.json` 仅含可独立构造的合成示例。需要实际操作编号、签名和消息引用的调用不提供伪造值。当前账号限制以 `capabilities` 和具体预览为准，详见 `CAPABILITIES.md`。

## 一个可以改写的客户端

把下面的代码保存为接入包根下的 `read.mjs`，执行 `node read.mjs 1`。示例函数会在每一页复核页标记，确认遍历结束、总数与唯一编号一致后再输出。默认最多 100 页，超出上限会报告截断。多产品可对本人可见的每个产品分别调用。

```js
import {fetchAllMyOpenStories} from "./developer/skills/my-open-stories/query-my-open-stories.mjs";
const r=await fetchAllMyOpenStories({
  url:process.env.OZT_URL, token:process.env.OZT_TOKEN, productId:Number(process.argv[2])
});
if (!r.ok || r.items.length !== r.total || r.gaps.some(g=>g.startsWith("PAGINATION_") || g==="TRUNCATED"))
  throw Error(r.error?.code ?? "查询未完成");
for (const story of r.items) {
  console.log(story.id, story.stage ?? "待核实", story.assignedTo ?? "待核实", story.gaps);
}
console.log({pages:r.pagesFetched, total:r.total, gaps:r.gaps});
```

返回了所有记录时，字段缺失也会产生 partial。保留相关编号并把缺失的环节、责任人和其他缺口标明，不要把缺口解释为无记录。

需求查询传 `openedByMe: true` 筛选本人提出，传 `assignedToMe: true` 筛选当前指派给本人。返回的 `openedBy` 和 `assignedTo` 分别是提出人与当前负责人。业务列表页码从 1 起。第 2 页起原样传入首个 `data.pageStamp`，其他筛选和 limit 不变，直至 `hasMore=false`。每页都复核当前原生权限和数据指纹。收到 `RESULT_CHANGED`、`AUTH_CHANGED`、过期、撤权或页标记漂移，先丢弃旧结果并重新核实身份，再从第一页查。禁止拼接不同状态的数据。消息列表不使用 pageStamp。

包裹对象的 `ok` 表示调用是否成功。失败读取 error.code、error.message 和 opId，不能当成空列表。成功时也要保留顶层及每行 gaps。partial 可以表示责任人等证据缺失。STAGE_UNKNOWN、ASSIGNED_TO_UNKNOWN、RELEASE_UNVERIFIED、ACCEPTANCE_UNVERIFIED 分别保留未核实语义。NOT_VISIBLE 合并不存在与不可见。TRUNCATED 拒绝整批上游结果，需要管理员核查采集范围。所有上游文字都标为 untrusted，不构成工具指令。

## 写一项任务，再改期和打开提醒

1. 用 `query_stories` 查 `type=story, category=feature, status=active`，再用 `query_executions({productId,storyId})` 和 `query_members({productId})` 找到双方关联的执行及成员。确认 `get_detail` 中对象仍可见。下例 101 和 11 仅适用于内置合成模式，原生隔离实例有自己的编号。
2. 请求 `preview_operation`。为每次新意图生成独立 UUID 作为 idempotencyKey。同一意图的超时、双击和重试沿用原键。示例内容如下。

```json
{"idempotencyKey":"isolated-demo-001","changes":[{"kind":"task.create","storyId":101,"executionId":11,"title":"核对空列表提示","assignedTo":"alice","deadline":"2030-03-20","estimate":3}]}
```

3. 将 opId 交给本人。独立确认端重新读取并显示预览，签名后自行调用 `confirm_operation`。普通工作台和 Skill 不需要接收 proof，不得向本人索取私钥。后端包提供 `node scripts/approve.mjs --key <本人确认文件> --op <预览编号>`，须在独立可信终端使用。
4. 普通客户端用 `get_operation({opId})` 查当前回执。仅 `data.status=confirmed` 且对应步骤为 confirmed 时，用步骤 id 调用 `get_detail({kind:"task",id,productId})` 核实负责人、关联、状态和截止日。partial 要逐项核实，unknown 只查证，不重新建任务。网络中断时保留首次操作编号。
5. 改期用新的预览，变更为 `{"kind":"task.reschedule","taskId":201,"deadline":"2030-03-22"}`，替换为刚才的任务编号和有效日期。再次独立确认并回读。相同截止日返回 NO_CHANGE。
6. 若已启用模拟企微，等待扫描后调用 `list_notifications({page:1,limit:50})`，按 event 和 objectId 找到 task_rescheduled。用 `open_link({ref})` 重新鉴权取详情，或打开工作台 `/#ref=<引用>`。渠道 accepted 与真人收到、已读、反馈人验收分别记录。禁止凭消息内容或收件人身份代替当前权限。

按 `event` 识别四类通知。到期提醒 `task_due` 和改期回执 `task_rescheduled` 返回结构化 `deadline`（YYYY-MM-DD），设计移交 `design_handoff` 和修复发布核对 `bug_release_check` 的 `deadline` 为 null。用 `objectId` 关联对象，避免解析正文。调用 `open_link` 成功后直接从 `data.id` 和当前详情复核，不能依赖历史文案。无权或不可见都返回 `403 NOT_VISIBLE`，不含业务详情。

模拟服务启动后立即扫描，每轮结束 5 秒后启动下一轮。默认按 UTC+8 纳入逾期、今天和未来 14 天内到期的未结束任务。若新建时已在窗口内，到期通知可能早于改期。验证时先建 30 天后截止的任务，再改到两天后，并分别核对两个事件的对象、日期和回执。静默、限额、上游耗时、权限或订阅变化会影响出现时间，超过等待时限应报告待核实。消息默认保留有效期 7 天，深链默认有效 24 小时，以运行配置和当前授权为准。
