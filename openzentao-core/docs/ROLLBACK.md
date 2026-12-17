# 首轮 Core 1.0 回退与回执恢复

首轮 Core 1.0.0 能读取升级后的任务和旧操作回执，但读取本轮新增字段的改期回执时会返回 HTTP 502，错误码为 `OUTPUT_SCHEMA`。看到这个错误时，保持停写、停发和停止自动重试，用写入该回执的匹配程序按原操作编号核对。任务详情和 `/healthz` 正常时也应检查回执。[首轮到本轮的升级证据](evidence/round2/upgrade.json)

## 停机并保存最新状态

1. 暂停客户端的预览、确认、重试和采集，停止自动重启。让 Core 退出并等待在途事务结束。备份期间暂停原生写入、凭据轮换及授权配置变更。记录停机时间、运行包和扩展的摘要、受影响的操作编号及已知通知回执。
2. 保存旧程序、对应扩展和升级前备份。另给**停机后的最新完整状态**建一份新备份，以每次停机的时间点标识。保留整个目录，包括 `core.sqlite`、存在的 WAL/SHM、服务租约、配置和授权文件。将备份和核对副本放在仅受信运维人员可访问的本地目录。
3. 从源码工作目录运行下面的 PowerShell 命令，将三个变量换成绝对路径。目标的父目录须已存在，目标目录须从未创建。命令在复制期间锁定状态租约，阻止 Core 并发写入，并核对复制前后来源和副本的文件摘要。租约被占用、目标已存在或摘要不一致时保持停机，核对此次状态后改用新的目标目录。保留成功备份的摘要。

```powershell
$latestState = '<已停机的最新状态目录>'
$backupState = '<私有目录下尚未创建的备份目录>'
$checkState = '<私有目录下尚未创建的核对目录>'
$copyStoppedState = @'
import { backupStoppedState } from './ops/package/drill.mjs';
const [, source, target] = process.argv;
console.log(JSON.stringify(await backupStoppedState(source, target)));
'@
node --input-type=module --eval $copyStoppedState -- $latestState $backupState
if ($LASTEXITCODE -ne 0) { throw '备份失败，保持停机' }
node --input-type=module --eval $copyStoppedState -- $backupState $checkState
if ($LASTEXITCODE -ne 0) { throw '核对副本创建失败，保持停机' }
```

## 核对与恢复

1. 校验匹配程序与扩展的摘要。在独立副本中核对原操作编号、任务截止日、通知去重、回执、额度和最新撤权。程序查询会写本地审计，启动也可能整理未决状态。只让核对进程打开核对副本，保留备份原件。
2. 如需启动核对进程，只在核对副本的 `server.json` 设置 `channel` 为 `disabled`、`port` 为 `0`。在匹配的运行包目录执行 `node dist/main.js serve --state <核对副本路径>`，将进程与原客户端和后台任务隔离。用已有的个人凭据按原操作编号调用 `get_operation`，按原任务编号调用 `get_detail`。原生场景同时对照对应的原生动作历史。核对完成后停止这个进程。
3. `OUTPUT_SCHEMA` 是读取失败。保留原操作编号和幂等键，暂停确认、补发及未知回执重试，禁止改写记录来绕过契约。确认匹配程序能读取最新回执、业务记录、消息台账和撤权后，由运维负责人决定何时恢复业务写入和渠道发送。
4. 只有记录能证明自备份以来没有新操作、原生写入、投递、额度占用或授权变化时，才可用对应程序、扩展和同一时间点的状态在新目录恢复。只要存在变化或结果未知，就保留最新状态，用匹配程序核对原回执和原生历史。程序回退无法撤销禅道已经接收的写入。

## 离线复现

在独立构建副本中运行以下命令。两个候选目录均使用核验过的双包归档。升级演练生成自己的合成状态。安装演练另检查同一候选的停机备份、重装与恢复。成功后，脚本保存脱敏证据并清理本次的合成状态。

```powershell
node ops/package/upgrade.mjs '<首轮双包目录>' '<当前双包目录>'
node ops/package/drill.mjs '<当前双包目录>'
```

对照升级证据的 `snapshotRestore.oldSnapshotDirectOverwriteRejected`、`rollback.blocked`、`rollback.newOperationErrorCode` 与 `rollback.matchingPackageRecovery`。首轮归档和本轮归档组合应复现旧程序读取失败、匹配程序在另一份最新状态副本上读取成功。两份核对副本的业务写入、发送和扫描调用均应为 0。`result: passed` 表示演练断言通过，`rollback.blocked: true` 表示旧程序回退受阻。相同候选互测只覆盖同版重装。跨版本降级仍未验证。[安装与授权说明](OPERATIONS.md)

## 团队配置回退

先将 access.readOnly 设为 true，保留原成员授权版本用于核对已派发回执。同步将 channel 设为 disabled 并删除 teamNotice，再停机保存最新完整账本。只读核对副本使用非零空闲回环端口，原员工重登后用 get_operation 核对未决记录。个人权限版本或原生授权已变化时禁止沿用旧权限。未知结果不重发。

旧程序无法识别 members、teamNotice 和已批准发布范围。回退到旧程序时恢复其原有、已核准的只读账号策略，保持通知与写入关闭。不能将团队名册展平为共享产品权限。先在副本验证该版本可读性，旧版不兼容时保留匹配版本只读核账。禁止将旧账本覆盖新状态或让两套服务同时采集。
