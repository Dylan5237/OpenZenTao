# 复用记录

来源 SHA `74ed1a1a1398030862ab128c815d2394a6eac8ed`。以下路径均为该提交的仓库相对路径。

| 路径 | 用途 | 依赖 | 已验证的行为 | 适用限制 |
|---|---|---|---|---|
| `src/contracts/tools/query_stories.ts`、`test/contract/database-query.test.ts` | 查询语义和差分样例 | 个人提出人、状态、产品投影 | 本人提出与当前指派可分别查询，空责任人与阶段显式留缺口 | Core 使用独立版本化工具和分页凭据 |
| `src/services/effective-authorization.ts`、`test/unit/effective-authorization.test.ts` | 复用权限交集与拒绝反例 | 原生会话和团队授权 | 错绑账号、无授权产品、用途混用、过期和在途撤权拒绝 | 不继承工作台凭据、配置或运行时 |
| `ops/zentao-query/extension/custom/bztquery/access.php`、`ops/zentao-query/extension/custom/bztquery/read.php` | 按原生权限批量读取与交付复核 | 22.6 原生 ACL、个人 Token、MariaDB 只读一致性快照 | 账号产品差分、会话与实时范围核对、超限拒绝、关联投影 | 独立扩展，不复用旧路由，只核实指定开源版本 |
| `ops/zentao-query/test/stories.php`、`ops/zentao-query/test/tasks.php`、`ops/zentao-query/test/catalog.php`、`ops/zentao-query/test/quality.php` | 批量读取的关联与证据检查 | 合成测试数据 | 关联不可见会过滤，叶子任务去重，构建和正式发布分开判断 | 重建测试数据，无历史快照 |
| `src/domain/roles.ts`、`src/domain/stage.ts`、`src/domain/progress.ts` | 分类、评审标识和进度语义 | 任务、类别和原生阶段 | 取消、关闭和有效叶子统计。标题命名仅是线索，任务完成不能证明评审通过 | 原生移交停用，缺口不推断阶段 |
| `src/services/operation.ts`、`src/api/task-write.ts`、`src/api/task-deadline-write.ts`、`src/api/story-write.ts` | 预览、原生写入和结果核验 | 22.6 v1/v2 接口、独立签名、SQLite | 需求和任务分别完成创建、变更、指派与回读 | 请求体和路径按隔离镜像重新核实，无任意方法透传 |
| `test/contract/task-write.test.ts`、`test/contract/task-deadline-write.test.ts`、`test/service/task-deadline-notify.test.ts` | 安全写与事件负例 | 合成异常及模拟渠道 | 任务关联校验、改期本人限制、回执不明不重发、撤权后拒绝 | 不能证明生产送达或生产采纳 |
| `test/adapters/central-agent.test.ts`、`src/services/flow.ts` | 核对提需查重、从设计进入研发的语义差异 | 同产品可见需求、相关版本与接收人 | 已关闭同名需求进入签名预览，设计任务标题不可授权 | 未移植旧流程的自动建单或标题推断 |
