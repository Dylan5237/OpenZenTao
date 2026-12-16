# oztcorelab 合成数据装载（fixtures）

仅用于专属 `oztcorelab` 隔离实验库的合成测试数据装载，直插 MariaDB 合成表，**不是原生 API 写入成功证据**，也不能替代主控的集成验证。

## 命令

```bash
# 在 openzentao-core/ 下，仅允许单一子命令；不接受额外参数、SQL、地址或凭据
node ops/lab/fixtures.mjs scenario
node ops/lab/fixtures.mjs scale
```

- 先调用 `getLab()` 验证实验实例身份、运行状态和无默认路由隔离。
- 结束后 `docker inspect` 解析并校验 `oztcorelab-db` 容器完整 ID（镜像/项目标签/状态），随后 `docker exec -i <锁定ID>`，不再用容器名。
- SQL 全部是源码内固定模板与固定合成常量，经 stdin 送入容器内 `mariadb`；密码只在该容器进程内由既有 `MARIADB_ROOT_PASSWORD` 环境变量注入 `MYSQL_PWD`，脚本不读取/不打印/不持久化任何凭据。
- 只有 `SELECT` 回查与 `INSERT` / 事务语句；无 `UPDATE` / `DELETE` / `REPLACE` / DDL，不修改已有业务记录。

## scenario

唯一前缀：`OZTFIX-SCENARIO-`。基于 `getLab().ids` 的现有产品/执行（当前种子为产品 1、执行 2、项目 1、计划 1）增补：

- 2 条 active `feature` story，均关联执行，负责人 `bob`，`alice` 提出，并写入 `zt_storyspec` 与 `zt_projectstory`。
- 1 条 active `type=story`、`category=design` story，负责人 `alice`，关联执行；与第 1 条 feature 写原生双向 `zt_relation`（`feature -> design linkedto`，`design -> feature linkedfrom`）。
- 1 条 done 任务 `【评审】OZTFIX-SCENARIO-DESIGN-REVIEW`，挂在执行与 design story 下，用作合成设计移交。
- 2 条 `alice` 提出、`resolved/fixed` 的 Bug：
  - 已发布证据：样本私有构建 `BUILD-RELEASED` + 同项目同产品 `normal` 正式发布（`releasedDate` 为 2025 年），相互关联；无验收/确认记录。
  - 缺发布证据：样本私有构建 `BUILD-UNRELEASED` 未被任何发布引用，不伪造验收。
- 标准输出为无秘密 JSON：包含上述 ID、前缀、`insertedRows`/`alreadyLoaded`、数量回查、限制说明。

## scale

唯一前缀：`OZTFIX-SCALE-`。增补到现有执行与计划（`ids.executionId` / `ids.planId`）：

- 1200 条 `OZTFIX-SCALE-STORY-0001..1200`：`alice` 提出、active 未关闭 `feature` story，写入 spec，关联执行（`zt_projectstory`）和计划（`zt_planstory`），负责人 `alice`/`bob` 各 600。
- 2400 条 `OZTFIX-SCALE-TASK-0001-1..1200-2`：每条 story 2 条研发任务，关联执行与 story；状态分布 `wait` 960 / `doing` 720 / `done` 480 / `closed` 120 / `cancel` 120，负责人 `alice`/`bob` 各 1200。
- 未完成任务的 `estStarted`/`deadline` 放在 2030/2031 年，终态任务不设 deadline，避免产生大量临期通知；不写 `zt_action`/通知表。
- 标准输出无秘密 JSON：ID 范围、`insertedRows`/`alreadyLoaded`、数量与分布回查。

## 幂等与回查

- 每次执行先做固定 `SELECT JSON_OBJECT(...)` 回查；全零才在单事务中装载，完整已存在则不再写入（`alreadyLoaded: true`, `insertedRows: 0`），部分/异常状态直接报错拒绝修改，绝不清理既有行。
- 装载后再次回查数量、前缀、字段、关联和发布年份，任一项不符则失败退出。

## 离线测试与限制

- 静态安全测试不启动 Docker、不访问运行实例：`node --test test/lab-fixtures/fixtures.test.mjs`。
- 真实执行须由主控审查后在运行中的 `oztcorelab` 上集成验证；脚本不调用 ZenTao 原生 API，本文件所述装载结果不能作为原生写入成功证据。
