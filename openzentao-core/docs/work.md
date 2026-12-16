# Core 1.0 专项审查入口

本候选仅供代码审查和隔离验收。先看[架构与接口决定](contract.md)、[能力矩阵](CAPABILITIES.md)和[验收报告](validation.md)。下表按风险列出入口，测试与证明范围可交叉核对。

| 专项 | 建议核对 | 代码和证据 |
|---|---|---|
| 身份与读取 | 原生可见性和团队授权是否取交集，续页和响应交付前能否发现撤权 | [身份](../src/core/trust.ts)、[范围](../src/core/policy.ts)、[授权投影](../ops/zentao/custom/oztcore/access.php)、[隔离结果](evidence/zentao-22.6.json) |
| 强制规则与写入 | 新建、拆解、模板、批量及改关联是否核实研发需求，确认签名是否绑定目标，回执不明时是否避免二次写入 | [领域规则](../src/domain/changes.ts)、[操作状态](../src/services/operations.ts)、[原生适配](../src/api/write.ts)、[服务测试](../test/service/) |
| 查询与契约 | HTTP、MCP、CLI 的查询、缺口和错误码是否一致，是否可能将旧页当作最新结果 | [统一入口](../src/services/application.ts)、[查询](../src/domain/query.ts)、[工具契约](../src/core/catalog.ts)、[独立接入记录](evidence/consumption.json) |
| 企微应用 | 接收权限、事件状态、额度和深链是否逐次复核，受理与真实送达是否区分 | [队列与鉴权](../src/wecom/index.ts)、[单人卡片](../src/wecom/app-transport.ts)、[故障与重放测试](../test/wecom/) |
| 安装与恢复 | 重装是否保留操作回执、撤权和额度，恢复时是否存在重放风险 | [运维边界](OPERATIONS.md)、[离线演练](evidence/installation.json)、[原生状态恢复](evidence/native-reinstall.json) |
| 性能 | 全部分页的完整时间、上游调用、缺口与超标样本是否可追溯 | [计时脚本](../scripts/benchmark-lab.mjs)、[归档实测](evidence/performance-package.json)、[跨产品实测](evidence/performance-portfolio.json) |

复现步骤请从 [Core 目录](../README.md) 开始。独立运行包可由源码构建，私有运行状态、临时凭据及本地归档不随 Git 提交分发。
