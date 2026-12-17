# OpenZenTao Core 1.0
仅在 `openzentao-core/` 工作，按需读取上下文，不自动加载旧项目资料。
未经明确授权，不接触生产或真实业务数据，不执行真实写入、发送、推送、合并或部署。
仅在必要时定点读取旧代码，使用 `git show 74ed1a1a1398030862ab128c815d2394a6eac8ed:<仓库相对路径>`。

## Core 看板维护

接手先读 PROGRESS.md 相关章节和 docs/progress-protocol.md。每次业务提交后由唯一写入者逐项更新能力、证据、缺口和关联概览，运行 node scripts/progress.mjs record 登记，交付前执行 node scripts/progress.mjs check。子任务向主控提供条目编号和验证结果。不得自动推送或提前标成已验证。
