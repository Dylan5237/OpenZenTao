import type { BztError } from "../core/errors.ts";

const authRecheckReasons = {
  ZENTAO_UNAVAILABLE: "禅道身份复核暂不可用，请稍后重试。",
  ZENTAO_TIMEOUT: "禅道身份复核超时，请稍后重试。",
} as const;

export function authRecheckGapCode(reason: string) {
  if (reason === authRecheckReasons.ZENTAO_UNAVAILABLE)
    return "ZENTAO_UNAVAILABLE";
  if (reason === authRecheckReasons.ZENTAO_TIMEOUT) return "ZENTAO_TIMEOUT";
  return undefined;
}

// CR-025 保留既有 truncated 防护，区分数据库关联缺口和真正的分页中断。
export function pageGapReason(
  source: string,
  page: { truncated: boolean; scopeIncomplete?: boolean },
) {
  if (!page.scopeIncomplete) return "分页未读完整。";
  if (source.startsWith("tasks:") || source === "myWork:assignedTo")
    return "部分任务的归属或父子关系无法核实。";
  if (source.startsWith("bugs:"))
    return "部分 Bug 的归属、关联对象或构建无法核实。";
  if (source.startsWith("plans:"))
    return "部分计划成员的产品、分支或需求关系无法核实。";
  if (source === "executions") return "部分迭代的所属项目无法核实。";
  return "部分记录的访问范围或关联关系无法核实。";
}

export function readGapReason(source: string, error: BztError) {
  if (
    error.details?.phase === "auth_recheck" &&
    (error.code === "ZENTAO_UNAVAILABLE" || error.code === "ZENTAO_TIMEOUT")
  )
    return authRecheckReasons[error.code];
  if (source.startsWith("tasks:") && error.code === "PERMISSION_DENIED")
    return "当前账号没有该迭代的查看权限。需纳入统计时，请联系项目负责人在禅道核对迭代访问授权。";
  return `读取失败（${error.code}）。`;
}
