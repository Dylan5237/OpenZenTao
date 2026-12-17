import type { Action, Change } from "../core/catalog.js";
import type { Principal, Snapshot } from "../core/model.js";
import { explicitActionGrant } from "../core/policy.js";

/** The seven native writes verified for the formal production adapter. */
export const teamWriteActions = [
  "task.create", "task.reschedule", "task.relink", "task.assign",
  "story.create", "story.edit", "story.assign",
] as const satisfies readonly Action[];
export type TeamWriteAction = (typeof teamWriteActions)[number];
const teamWriteSet: ReadonlySet<Action> = new Set(teamWriteActions);
export function isTeamWriteAction(action: Action): action is TeamWriteAction {
  return teamWriteSet.has(action);
}

/** Runtime options for the formal adapter. Absent productionWrites keeps writes off. */
export type ProductionOptions = {
  productionWrites?: () => boolean;
  fetch?: typeof fetch;
};

export function productionWritesEnabled(options: ProductionOptions | undefined): boolean {
  try { return options?.productionWrites?.() === true; } catch { return false; }
}

/** Explicit person x product x action grant plus visible target product. */
export function allowsTeamWrite(principal: Principal, change: Change, snapshot: Snapshot): boolean {
  if (!principal || typeof principal !== "object" || !change || typeof change !== "object"
    || !snapshot || typeof snapshot !== "object" || typeof change.kind !== "string") return false;
  if (!isTeamWriteAction(change.kind as Action)) return false;
  return explicitActionGrant(principal, change, snapshot);
}
