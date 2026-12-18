import type { EventKind } from "./settings.js";

type NoticeData = "task" | "story" | "bug";

const EVENT_DATA: Readonly<Record<EventKind, readonly NoticeData[]>> = {
  task_due: ["task"],
  task_today: ["task"],
  task_overdue: ["task"],
  task_assigned: ["task"],
  task_rescheduled: ["task"],
  task_digest: ["task"],
  manager_rescheduled: ["task"],
  design_handoff: ["story"],
  bug_accepted: ["bug"],
  bug_release_check: ["bug"],
};

// Only gaps proven to withhold one data kind are scoped. Unknown and global gaps block every event.
const SCOPED_GAPS: Readonly<Record<string, NoticeData>> = {
  STORY_TYPE_RESTRICTED: "story",
};

/** Snapshot gaps that still prevent these notice events from being discovered or delivered. */
export function blockingNoticeGaps(
  events: readonly EventKind[],
  gaps: readonly string[],
): string[] {
  return gaps.filter(gap => {
    // The native projection omits unassigned product rows before returning tasks.
    // Personal reminders use only verified rows, never aggregate progress.
    if ((gap === "TASK_PRODUCT_UNVERIFIED" || gap === "TASK_PROGRESS_PARTIAL") &&
        events.length && events.every(event => event === "task_assigned" || event === "task_today" ||
          event === "task_due" || event === "task_overdue" || event === "task_digest" || event === "task_rescheduled")) {
      return false;
    }
    const scope = SCOPED_GAPS[gap];
    if (!scope) return true;
    return events.some(event => {
      const needed = EVENT_DATA[event];
      return !needed || needed.includes(scope);
    });
  });
}
