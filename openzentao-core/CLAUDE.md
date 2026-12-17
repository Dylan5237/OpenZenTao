先遵守本目录 AGENTS.md。

## Core 看板维护

接手先读 PROGRESS.md 相关章节和 docs/progress-protocol.md。每次业务提交后由唯一写入者逐项更新能力、证据、缺口和关联概览，运行 node scripts/progress.mjs record 登记，交付前执行 node scripts/progress.mjs check。子任务向主控提供条目编号和验证结果。不得自动推送或提前标成已验证。
