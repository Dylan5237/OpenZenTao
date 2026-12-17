# Core 1.0 业务规则追溯

这里列出能决定服务行为的依据。个人可自行选择展示、提示和流程，服务统一执行授权、写入前检查、结果回读和通知。历史产品提案与已批准的决策分开处理。没有合并旧工作台或依赖其运行时。

- [#17 的 19 项通知决定](https://github.com/Dylan5237/OpenZenTao/issues/17#issuecomment-7404107837) 以下记为 Q1–Q19，方案 B 确认改期流程。
- [#17 补充决定](https://github.com/Dylan5237/OpenZenTao/issues/17#issuecomment-7511606544) 以下记为 A1–A6 和五项补充，冲突时以此为准。
- [#30 开放方向](https://github.com/Dylan5237/OpenZenTao/issues/30) 约束客户端边界。[#40 的三条公开意见](https://github.com/Dylan5237/OpenZenTao/pull/40/files) 用于检查同类风险，不引入其实现。
- [#41 正式审查](https://github.com/Dylan5237/OpenZenTao/pull/41#pullrequestreview-6370944549) 以下按行评顺序记为 R1–R6。
- 旧实现与测试路径均固定在 [74ed1a1](https://github.com/Dylan5237/OpenZenTao/tree/74ed1a1a1398030862ab128c815d2394a6eac8ed)，见[复用记录](REUSE.md)。下表代码相对 `src/`，测试相对 `test/`，省略 `.test.mjs` 后缀。22.6 指隔离开源版配合合成记录，协议替身不接入企微。

| 规则编号 | 业务场景 | 规则内容 | 决策来源 | 适用范围 | 当前实现 | 回归测试 | 验证结果 | 剩余缺口 |
|---|---|---|---|---|---|---|---|---|
| I01 | 自定义工具 | 原生本人 ACL 与动作、职责、产品、执行按有效授权配对，禁止客户端自报 | #30、A2、A6 | HTTP、MCP、CLI | core/policy、services/application | domain/authority、service/round2、contract/parity | 三端同拒，跨执行不可拼授权 | 原生直达需另行治理 |
| I02 | 授权变更 | 会话、授权和可见性复核，撤权不回填，不跨账号复用页 | #30、#40 首条 | 续页、确认、回读 | core/trust、services/operations | service/continuation、service/revocation-scope | 变更后拒绝旧结果，重新取首页 | 两系统无分布式事务 |
| I03 | 信息缺失 | 隐藏关联只报缺口，不以不可见、截断或无权限代替空记录 | #30、#40 首条 | 批量读取 | domain/query、api/native | domain/query、native/read | 授权差分、503 与 409 分流通过 | 不复用旧检索提示 |
| W01 | 正式提需 | 同产品可见标题含已关闭项查重，预览展示，连同内容一起签署 | 旧 central-agent 测试、#30 | story.create | domain/changes、core/signature | service/round2、contract/parity | 已关闭项、十项后的变化及来源缺口均绑定本人确认 | 标题相同或互相包含，非全文语义查重 |
| W02 | 任务关联 | 激活的 story + feature，目标与执行同产品且双向关联，负责人为可见成员 | Core 范围、#30 | 单建、批量、子任务、模板、改关联 | domain/changes、api/write | domain/changes、native/write、contract/parity | 合法写入与不合法关联拒绝 | 设计和独立新建例外待定，历史仍可见 |
| W03 | 安全写入 | 独立本人确认，执行前再核实，已派发不重发，部分成功逐项查 | #30、方案 B | 所有变更 | services/operations、core/store | service/late-receipt、service/critical、package/upgrade | 过期、在途撤权、并发和重启通过 | 无可信编号需人工核对 |
| W04 | 设计移交 | 设计任务完成或改名不能证明通过。分离需求当前轮次与任务事实 | R4、旧 services/flow | 设计需求、功能需求、评审、接收 | domain/util、api/native、projection-detail.php | native/projection、service/round2、domain/changes | 退回、过期、同版本重审沿用旧任务和仅凭标题均拒绝。合成正例绑定同轮动作 | 原生移交关闭，见下方决策 |
| P01 | 统计进度 | 叶子去重，取消及取消关闭不入分母。关闭原因不明报缺口 | R3、#40 第二、三条 | 计划、执行、成员、需求及详情 | domain/progress | domain/progress、adapters/developer-round2 | done + cancel 为 1/1/0，保留明细 | 无有效叶子不能声称未建过任务 |
| P02 | 多人责任 | 并行取未结束成员，串行取当下执行人，默认只提醒责任叶子 | A3、补充 4 | 明细、统计、汇总与提醒 | domain/util、wecom/reminders | domain/progress、wecom/reminders | 多人和独立历史单列，部分可见有缺口 | 个人自助改期仍限本人单人研发叶子 |
| B01 | 代录和多人 | 只认原生 feedbackBy，按已核验别名逐人匹配，冲突者停发 | Q2、Q14、Q17、Q19、A5、R1 | 新增 Bug | projection.php、wecom/facts、discovery | wecom/routing、lab-fixtures/round2-fixtures | 多人、空值、重名、变更、无录入人回退 | 22.6 varchar(100)，英文逗号为隔离样例，待现场核对填写约定 |
| B02 | 仅企微反馈者 | 显式产品和授权期限，仅本人反馈最小文本，无业务登录和详情权限 | Q4、A5、补充 5 | minimalOnly | wecom/configuration、index、app-transport | wecom/routing、wecom/app-transport | 无原生账号、无链接、过期拒绝 | 真实映射待管理员核实 |
| B03 | 受理与隐私 | 不补发上线前 Bug，受理含经核准产品名、编号和状态，标题不可证明安全时省略 | Q15、Q18、R1 | 受理消息 | wecom/discovery、app-transport | wecom/protocol-queue、wecom/routing | 历史基线与协议替身通过 | 不将原生标题自动当作脱敏标题 |
| B04 | 正式发布 | 明确区分已解决、修复构建、正式发布、受理、收到、反馈人验收 | Q1、R1 | 缺陷、发布、深链 | domain/query、wecom/event-view | domain/query、wecom/routing | fixed + 匹配构建 + 同项目正式发布可模拟核对，缺证据保持待核实 | 正式发布事实源未批准，真实 D1 停发，无真人验收写入 |
| M01 | 自助改期 | 必填日期与原因，本人确认后生效，不增加审批。备注和通知失败不回滚 | 方案 B、补充 3、R2 | task.reschedule | api/comment、services/operations | native/comment、service/round2 | v2 备注回查，失败和未知无重复 PUT | 缺唯一动作时不盲写备注 |
| M02 | 管理范围 | 产品、模块、项目、执行、人员、团队、部门全命中，逐人授权去重 | Q3、Q6–Q8、A2、R2 | 配置、预览、管理者通知 | wecom/admin、schedule、facts | wecom/admin、wecom/routing | 多管理者、缺路由、补配通过 | 团队、部门成员须显式登记 |
| M03 | 原生直接改期 | 原生提前与延期均采集，缺原因如实显示，与 Core 按原动作归并 | A4、补充 2、R2 | 任务历史 | projection-detail.php、wecom/discovery | native/projection、wecom/routing | 两次原生 PUT 与签名路径独立验证 | 无 history 无法证明，历史不连续、归属有疑义时停发 |
| N01 | 个人汇总 | 工作日 09:00，跨产品三组，临期 3 个工作日，空汇总可配 | Q5、Q9–Q12、R5 | UTC+8 | wecom/schedule、reminders | wecom/schedule、wecom/reminders | 节假日、调休和冲突通过 | 缺省不发空汇总，冲突由管理员消解 |
| N02 | 关键节点 | 今日、首次逾期、新指派单发；已实际覆盖的同一风险去重 | Q10、Q11、A3 | 个人事件 | wecom/discovery、index | wecom/routing | 首次基线和扩产品防历史补发；静默后复核 | 不把单发临期设为默认 |
| N03 | 服务与接收 | 只读采集独立于工作台会话，管理员核对映射、产品和事件，接收独立授权 | Q4、Q13、Q14、Q16、A2 | 采集、出站、重启 | wecom/configuration、admin、services/runtime | wecom/protocol-queue、package/upgrade | 分离凭据、撤权与恢复通过 | 现有目录同步由管理员维护，Core 不连接真实目录 |
| N04 | 渠道安全 | 20:00 至 08:30 静默，出站前再鉴权，限额持久，未知不重发 | Q11、R5 | 应用卡片与单人文本 | wecom/driver、index | wecom/driver、wecom/protocol-queue、wecom/final-review | 替身覆盖刷新、限流、逐人撤权、扫描中停用、分渠道计额和恢复 | 真实受理和真人收到均未验证 |
| N05 | 打开消息 | 可信 HTTPS 入口，当前打开人独立鉴权，旧消息不能扩大范围 | A1、A6 | 桌面深链 | wecom/event-view、index | wecom/repair、adapters/developer-round2 | 模拟开链、重放与拒绝通过 | 真实域名与证书需企业批准 |
| E01 | 工程交付 | 独立锁文件、跨平台测试、双包复现、全新目录安装 | R6 | Ubuntu 和 Windows | 根目录 OpenZenTao Core CI、ops/package | package/ci-verify、package/upgrade | 自动校验并单列远程结果 | CI 不替代 22.6、生产性能和真人采用 |

## 与原有 19 个工具的关系

旧版 `src/contracts/tools/` 仅作语义核对。现有 MCP、工作台和 Skills 继续运行。Core 提供 18 个入口，其中身份与能力 2 个、对象查询 9 个、本人工作和详情 2 个、操作 3 个、通知 2 个。不能把原工具名直接当作兼容别名。迁移时先按相同账号比对查询，写入切换前逐项核对确认和回执，保留旧调用端。

| 原工具 | Core 对应方式与差异 |
|---|---|
| query_stories、get_my_work | query_stories、my_work，按本人过滤并复核分页标记 |
| get_story_progress、get_plan_progress | query_stories、query_plans、query_tasks、get_detail，返回可见叶子进度和缺口，未复制旧阶段推理 |
| get_team_work、get_member_schedule、get_monthly_dev_queue | 按许可组合 query_members、query_executions、query_tasks 和日期筛选，无整套队列排班算法 |
| resolve_context、scan_workflow_risks | query_products、get_detail、关联与缺口供客户端组合，不承诺同名解析或完整风险扫描 |
| create_story、assign_story、decompose_stories | preview_operation 受控提需、指派和批量建任务，独立确认后查证 |
| import_stories、reschedule_story、set_story_meta | 可按条提需及对本人任务改期。没有通用导入、整需求联动改期或任意字段编辑 |
| handoff_story、close_stories | 当前原生拒绝，不能以改名、普通指派或其他命令绕过 |
| confirm_operation、get_operation | 同名，新契约要求本人独立签名，旧预览及确认材料不可跨系统重用 |

## 需要产品确认的事实

1. 22.6 原生 `zt_task.type` 有 design 和 devel，标准枚举无 review。`zt_storyreview` 按 story、version、reviewer 记录结果和日期，配合 action 轮次及版本历史可证明需求自身的结论。它不能单独证明设计成果被指定接收人验收。合成样本的评审任务额外绑定 `reviewActionId`，表示可核实的同轮关联。22.6 原生投影不会补造这个字段。可选择以有明确关联的专门评审结论为移交依据，或确认当前版本需求评审本身是否足够。建议前者，保留设计与研发需求双向关联和明确接收人。还需定下移交是仅改变设计指派，还是同步建立或推进研发需求。在此之前只读原生证据。
2. 修复发布可按构建及正式发布对应关系、独立部署证据或人工登记定义。建议用经过批准的正式发布记录与修复构建精确对应，渠道反馈仅邀请验收。确认前模拟核验，不开真实发布提醒。
3. 研发新任务约束仅允许激活的功能类研发需求。若需允许独立或设计任务例外，请明确对象类型、许可人和适用范围。建议维持现有拒绝并保留历史可见性。
