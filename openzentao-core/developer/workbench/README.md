# OpenZenTao Core 1.0 · 最小只读桌面工作台

用于本地联调与契约验收的极简桌面工作台（支持宽屏左右分栏与半屏自动堆叠分屏）：
- **只读与凭据隔离**：仅监听 `127.0.0.1` 回环地址，严格 CSP（`script-src 'self'`、`img-src 'none'`、`form-action 'none'`、`frame-ancestors 'none'`）与 CSRF 同源校验；个人令牌 `OZT_TOKEN` 和跳转 `ref` 仅保存在页面私有内存变量中，不持久化、不记录日志；服务端仅放行只读查询工具白名单，拒绝写入工具（`403 WRITE_NOT_ALLOWED`）及未授权工具（`403 TOOL_NOT_ALLOWED`）；工作台绝不索取独立确认私钥。
- **防误导与防旧返回覆盖**：基于凭据代际（`credentialEpoch`）、分通道递增序号与 `AbortController` 拦截快速连续点击或切换凭据时的旧请求回包；切换凭据立即清空上一账号的已加载业务数据。
- **分页快照与 `pageStamp` 一致性**：按产品分批加载本人提出且未关闭的需求（`query_stories`），第 2 批起原样回传第 1 批的 `pageStamp`；若发生 `RESULT_CHANGED` 或回传 `pageStamp` 变化，立即丢弃旧数据并提示重新从第 1 页查询，绝不拼接旧页或冒充无数据。
- **企微个人通知与 `#ref=` 鉴权跳转**：支持 `list_notifications`（提示模拟渠道受理不代表真实送达）、`open_link({ ref })` 与 `#ref=<不透明ref>` 跳转；捕获 `#ref` 后立即清除 URL hash 并将 `ref` 仅留浏览器内存，等待用户以本人个人凭据授权后再调用 `open_link` 鉴权打开；不加载外链，无写入或群发/广播入口。

## 启动方式

```bash
node developer/workbench/server.mjs --port 4173
```

打开本地终端打印的回环地址（默认 `http://127.0.0.1:4173`），也可带 `#ref=<不透明ref>` 进入。

## 验收步骤

1. 在工作台输入服务地址（例如 `http://127.0.0.1:7819`）并存入本人业务令牌（授权后自动核验 `whoami`），点击“检查健康与能力”，确认仅展示只读工具、写入工具已被屏蔽。
2. 在左栏“本人提出且未关闭的需求”点击“拉取产品”或输入 `productId`，点击“查询第 1 批”与“加载下一批”，核对 `pageStamp` 锁定、`stage` / `assignedTo` 为 `null` 时显示“待核实”、`STAGE_UNKNOWN` / `ASSIGNED_TO_UNKNOWN` 缺口与错误状态（含 `error.code`、`error.message`、`opId`），以及 `RESULT_CHANGED` 时丢弃旧数据重查。
3. 在右栏“企微个人通知与 `#ref` 鉴权跳转”点击“拉取个人通知”，点击条目“鉴权打开”或通过 `#ref=<不透明ref>` 访问：验证未授权时先清除 hash 并等待个人凭据授权，授权后以当前本人令牌调用 `open_link` 读取当前详情。成功时从 `data.id` 核对编号，换用无权限账号时返回 `403 NOT_VISIBLE`，不展示上一个账号的内容。
