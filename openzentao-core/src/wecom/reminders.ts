import type { Entity } from "../core/model.js";
import { leafTasks, responsibleAccounts } from "../domain/util.js";
import {
  dayAt,
  digestReady,
  resolvePolicy,
  risk,
  type Policy,
  type Schedule,
} from "./schedule.js";
import type { RecipientSettings } from "./settings.js";

export type Risk = "today" | "soon" | "overdue";

export type Unit = {
  id: number;
  productId: number;
  deadline: string | null;
  assignmentId: number | null;
  risk: Risk | null;
  alert: boolean;
  assigned: boolean;
  repeatOverdue: boolean;
  quiet: Policy["quiet"];
};

export type Digest = {
  day: string;
  overdue: number;
  today: number;
  soon: number;
  items: { id: number; productId: number; deadline: string; risk: Risk }[];
  quiet: Policy["quiet"];
};

type Prepared = { unit: Unit; policy: Policy };

const GAP_POLICY_CONFLICT = "POLICY_CONFLICT";
const RISK_ORDER: Record<Risk, number> = { overdue: 0, today: 1, soon: 2 };

function effectiveQuiet(cfg: RecipientSettings, policy: Policy): Policy["quiet"] {
  if (cfg.quiet) return { from: cfg.quiet.from, to: cfg.quiet.to };
  return policy.quiet === null ? null : { ...policy.quiet };
}

function hasEvent(cfg: RecipientSettings, event: string): boolean {
  return (cfg.events as readonly string[]).includes(event);
}

function sameQuiet(a: Policy["quiet"], b: Policy["quiet"]): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.from === b.from && a.to === b.to;
}

function alertFor(cfg: RecipientSettings, policy: Policy, value: Risk | null): boolean {
  switch (value) {
    case "today":
      return policy.alertToday && hasEvent(cfg, "task_today");
    case "overdue":
      return policy.alertOverdue && hasEvent(cfg, "task_overdue");
    case "soon":
      return policy.alertSoon && hasEvent(cfg, "task_due");
    default:
      return false;
  }
}

export function reminders(
  tasks: readonly Entity<"task">[],
  cfg: RecipientSettings,
  now: number,
  schedule?: Schedule,
): { units: Unit[]; digest: Digest | null; gaps: string[] } {
  const gaps: string[] = [];
  const addGap = (gap: string): void => {
    if (!gaps.includes(gap)) gaps.push(gap);
  };
  const products = cfg.productIds === undefined ? null : new Set(cfg.productIds);
  const leafIds = new Set(leafTasks(tasks).map((task) => task.id));
  const seen = new Set<number>();
  const units: Unit[] = [];
  const prepared: Prepared[] = [];
  let conflict = false;

  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    if (products !== null && !products.has(task.productId)) continue;
    if (!responsibleAccounts(task).includes(cfg.account)) continue;

    const policy = resolvePolicy(schedule, task, cfg.account);
    if (policy === null) {
      conflict = true;
      addGap(GAP_POLICY_CONFLICT);
      continue;
    }
    if (!leafIds.has(task.id) && !policy.includeParents) continue;

    const taskRisk = risk(task.deadline, now, policy, schedule);
    const unit: Unit = {
      id: task.id,
      productId: task.productId,
      deadline: task.deadline,
      assignmentId: task.assignmentId ?? null,
      risk: taskRisk,
      alert: alertFor(cfg, policy, taskRisk),
      assigned: policy.alertAssigned && hasEvent(cfg, "task_assigned"),
      repeatOverdue: policy.repeatOverdue,
      quiet: effectiveQuiet(cfg, policy),
    };
    units.push(unit);
    prepared.push({ unit, policy });
  }

  let digest: Digest | null = null;
  if (hasEvent(cfg, "task_digest")) {
    let digestPolicy: Policy | null = null;

    if (conflict) {
      addGap(GAP_POLICY_CONFLICT);
    } else if (prepared.length === 0) {
      digestPolicy = resolvePolicy(schedule, undefined, cfg.account);
      if (digestPolicy === null) {
        addGap(GAP_POLICY_CONFLICT);
      }
    } else {
      const first = prepared[0]!.policy;
      const firstQuiet = effectiveQuiet(cfg, first);
      let mismatch = false;
      for (let index = 1; index < prepared.length; index += 1) {
        const candidate = prepared[index]!.policy;
        if (
          candidate.digestAt !== first.digestAt ||
          candidate.workdaysOnly !== first.workdaysOnly ||
          candidate.sendEmpty !== first.sendEmpty ||
          !sameQuiet(effectiveQuiet(cfg, candidate), firstQuiet)
        ) {
          mismatch = true;
          break;
        }
      }
      if (mismatch) {
        addGap(GAP_POLICY_CONFLICT);
      } else {
        digestPolicy = first;
      }
    }

    if (digestPolicy !== null) {
      const quiet = effectiveQuiet(cfg, digestPolicy);
      const effectivePolicy: Policy = { ...digestPolicy, quiet };
      if (digestReady(effectivePolicy, now, schedule)) {
        const items: Digest["items"] = [];
        for (const { unit } of prepared) {
          if (unit.risk !== null && unit.deadline !== null) {
            items.push({
              id: unit.id,
              productId: unit.productId,
              deadline: unit.deadline,
              risk: unit.risk,
            });
          }
        }
        items.sort(
          (a, b) =>
            RISK_ORDER[a.risk] - RISK_ORDER[b.risk] ||
            (a.deadline < b.deadline ? -1 : a.deadline > b.deadline ? 1 : 0) ||
            a.id - b.id ||
            a.productId - b.productId,
        );
        if (items.length > 0 || digestPolicy.sendEmpty) {
          let overdue = 0;
          let today = 0;
          let soon = 0;
          for (const item of items) {
            if (item.risk === "overdue") overdue += 1;
            else if (item.risk === "today") today += 1;
            else soon += 1;
          }
          digest = { day: dayAt(now), overdue, today, soon, items, quiet };
        }
      }
    }
  }

  return { units, digest, gaps };
}
