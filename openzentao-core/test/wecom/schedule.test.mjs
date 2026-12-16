import { test } from "node:test";
import assert from "node:assert/strict";
import {
  digestReady,
  dayAt,
  isQuiet,
  isWorkday,
  matches,
  resolvePolicy,
  risk,
  scheduleSchema,
  scopeSchema,
} from "../../dist/wecom/schedule.js";

const at = (y, m, d, h = 0, min = 0, s = 0, ms = 0) => Date.UTC(y, m - 1, d, h - 8, min, s, ms);

const DEFAULTS = {
  digestAt: "09:00",
  workdaysOnly: true,
  soonWorkdays: 3,
  quiet: { from: "20:00", to: "08:30" },
  sendEmpty: false,
  includeParents: false,
  alertToday: true,
  alertOverdue: true,
  alertAssigned: true,
  alertSoon: false,
  repeatOverdue: false,
};

function task(overrides = {}) {
  return {
    kind: "task",
    id: 1,
    productId: 7,
    title: "task",
    status: "wait",
    gaps: [],
    allowed: [],
    revision: "1",
    assignedTo: "alice",
    openedBy: "pm",
    storyId: null,
    executionId: 5,
    parentId: null,
    type: "dev",
    deadline: null,
    estimate: null,
    ...overrides,
  };
}

test("scopeSchema accepts every strict scope shape", () => {
  const valid = [
    { kind: "product", productId: 1 },
    { kind: "module", productId: 1, moduleId: 2 },
    { kind: "project", projectId: 3 },
    { kind: "execution", executionId: 4 },
    { kind: "people", accounts: ["alice", "bob"] },
    { kind: "team", name: "一组", accounts: ["alice"] },
    { kind: "department", name: "研发部", accounts: ["carol", "dave"] },
  ];
  for (const value of valid) {
    assert.equal(scopeSchema.safeParse(value).success, true, JSON.stringify(value));
  }
});

test("scopeSchema rejects bad ids, accounts, names and extra fields", () => {
  const invalid = [
    { kind: "product", productId: 0 },
    { kind: "product", productId: -1 },
    { kind: "product", productId: 1.5 },
    { kind: "product", productId: "1" },
    { kind: "product", productId: 1, extra: true },
    { kind: "module", productId: 1 },
    { kind: "module", productId: 1, moduleId: 0 },
    { kind: "project", projectId: 0 },
    { kind: "project", projectId: 1, productId: 1 },
    { kind: "execution", executionId: 0 },
    { kind: "people", accounts: [] },
    { kind: "people", accounts: ["alice", "alice"] },
    { kind: "people", accounts: ["bad account"] },
    { kind: "people", accounts: [""] },
    { kind: "people", accounts: ["alice"], name: "nope" },
    { kind: "team", name: "一组", accounts: [] },
    { kind: "team", name: "", accounts: ["alice"] },
    { kind: "team", name: "   ", accounts: ["alice"] },
    { kind: "team", accounts: ["alice"] },
    { kind: "team", name: "一组", accounts: ["alice", "alice"] },
    { kind: "department", name: "研发部", accounts: [] },
    { kind: "other", accounts: ["alice"] },
  ];
  for (const value of invalid) {
    assert.equal(scopeSchema.safeParse(value).success, false, JSON.stringify(value));
  }
});

test("matches explicit task scopes and responsible accounts without guessing supervisors", () => {
  const sample = task({
    productId: 7,
    moduleId: 3,
    projectId: 11,
    executionId: 5,
    assignedTo: "alice",
  });
  assert.equal(matches({ kind: "product", productId: 7 }, sample, []), true);
  assert.equal(matches({ kind: "product", productId: 8 }, sample, []), false);
  assert.equal(matches({ kind: "module", productId: 7, moduleId: 3 }, sample, []), true);
  assert.equal(matches({ kind: "module", productId: 8, moduleId: 3 }, sample, []), false);
  assert.equal(matches({ kind: "module", productId: 7, moduleId: 4 }, sample, []), false);
  assert.equal(matches({ kind: "module", productId: 7, moduleId: 3 }, task({ moduleId: null }), []), false);
  assert.equal(matches({ kind: "project", projectId: 11 }, sample, []), true);
  assert.equal(matches({ kind: "project", projectId: 12 }, sample, []), false);
  assert.equal(matches({ kind: "project", projectId: 11 }, task({ projectId: undefined }), []), false);
  assert.equal(matches({ kind: "execution", executionId: 5 }, sample, []), true);
  assert.equal(matches({ kind: "execution", executionId: 6 }, sample, []), false);

  assert.equal(matches({ kind: "people", accounts: ["alice", "bob"] }, sample, ["alice"]), true);
  assert.equal(matches({ kind: "people", accounts: ["alice"] }, sample, ["bob", "carol"]), false);
  assert.equal(matches({ kind: "people", accounts: [] }, sample, ["alice"]), false);
  assert.equal(matches({ kind: "team", name: "一组", accounts: ["bob"] }, sample, ["alice", "bob"]), true);
  assert.equal(matches({ kind: "team", name: "一组", accounts: ["manager"] }, sample, ["alice"]), false);
  assert.equal(matches({ kind: "department", name: "研发部", accounts: ["carol"] }, sample, ["carol"]), true);
  assert.equal(matches({ kind: "department", name: "研发部", accounts: ["carol"] }, sample, ["alice"]), false);
});

test("scheduleSchema keeps optional input without injecting defaults and validates strictly", () => {
  assert.deepEqual(scheduleSchema.parse({}), {});

  const full = {
    defaults: { digestAt: "10:30", quiet: null },
    overrides: [
      { scope: { kind: "product", productId: 1 }, policy: { alertSoon: true } },
      { scope: { kind: "team", name: "一组", accounts: ["alice"] }, policy: { digestAt: "08:30" } },
    ],
    holidays: ["2026-01-01", "2026-01-05"],
    workdays: ["2026-01-10"],
  };
  const parsed = scheduleSchema.parse(full);
  assert.deepEqual(parsed, full);
  assert.equal("defaults" in scheduleSchema.parse({}), false);

  const invalid = [
    { extra: true },
    { defaults: { extra: true } },
    { defaults: { digestAt: "9:00" } },
    { defaults: { digestAt: "24:00" } },
    { defaults: { soonWorkdays: -1 } },
    { defaults: { soonWorkdays: 1.5 } },
    { defaults: { soonWorkdays: 367 } },
    { defaults: { quiet: { from: "20:00", to: "20:00" } } },
    { defaults: { quiet: { from: "20:00" } } },
    { overrides: [{ scope: { kind: "product", productId: 1 } }] },
    { overrides: [{ policy: { alertSoon: true } }] },
    { overrides: [{ scope: { kind: "product", productId: 0 }, policy: {} }] },
    { overrides: [{ scope: { kind: "people", accounts: [] }, policy: {} }] },
    { holidays: ["2026-02-30"] },
    { holidays: ["2026-1-5"] },
    { holidays: ["2026-01-05", "2026-01-05"] },
    { workdays: ["2026-01-10", "2026-01-10"] },
    { holidays: ["2026-01-05"], workdays: ["2026-01-05"] },
  ];
  for (const value of invalid) {
    assert.equal(scheduleSchema.safeParse(value).success, false, JSON.stringify(value));
  }
});

test("resolvePolicy returns Issue #17 defaults without schedule", () => {
  assert.deepEqual(resolvePolicy(undefined, undefined, "alice"), DEFAULTS);
  assert.deepEqual(resolvePolicy(undefined, task(), "alice"), DEFAULTS);
});

test("resolvePolicy applies global defaults before overrides", () => {
  const schedule = {
    defaults: { digestAt: "10:00", quiet: null, includeParents: true },
  };
  assert.deepEqual(resolvePolicy(schedule, undefined, "alice"), {
    ...DEFAULTS,
    digestAt: "10:00",
    quiet: null,
    includeParents: true,
  });
});

test("resolvePolicy without a task applies only global defaults and people scopes", () => {
  const schedule = {
    defaults: { sendEmpty: true },
    overrides: [
      { scope: { kind: "product", productId: 7 }, policy: { alertSoon: true } },
      { scope: { kind: "people", accounts: ["alice"] }, policy: { digestAt: "08:30" } },
      { scope: { kind: "team", name: "一组", accounts: ["bob"] }, policy: { includeParents: true } },
      { scope: { kind: "department", name: "研发部", accounts: ["carol"] }, policy: { alertToday: false } },
    ],
  };
  const alice = resolvePolicy(schedule, undefined, "alice");
  assert.deepEqual(alice, { ...DEFAULTS, sendEmpty: true, digestAt: "08:30" });
  const bob = resolvePolicy(schedule, undefined, "bob");
  assert.deepEqual(bob, { ...DEFAULTS, sendEmpty: true, includeParents: true });
  const carol = resolvePolicy(schedule, undefined, "carol");
  assert.deepEqual(carol, { ...DEFAULTS, sendEmpty: true, alertToday: false });
  const dave = resolvePolicy(schedule, undefined, "dave");
  assert.deepEqual(dave, { ...DEFAULTS, sendEmpty: true });
});

test("resolvePolicy matches explicit scopes only against a given task", () => {
  const scopes = [
    { scope: { kind: "product", productId: 7 }, field: "alertSoon" },
    { scope: { kind: "module", productId: 7, moduleId: 3 }, field: "includeParents" },
    { scope: { kind: "project", projectId: 11 }, field: "sendEmpty" },
    { scope: { kind: "execution", executionId: 5 }, field: "repeatOverdue" },
  ];
  const schedule = {
    overrides: scopes.map(({ scope, field }) => ({ scope, policy: { [field]: true } })),
  };
  const sample = task({ productId: 7, moduleId: 3, projectId: 11, executionId: 5 });
  assert.deepEqual(resolvePolicy(schedule, sample, "alice"), {
    ...DEFAULTS,
    alertSoon: true,
    includeParents: true,
    sendEmpty: true,
    repeatOverdue: true,
  });
  assert.deepEqual(resolvePolicy(schedule, task({ productId: 8, moduleId: 3, projectId: 11, executionId: 5 }), "alice"), {
    ...DEFAULTS,
    sendEmpty: true,
    repeatOverdue: true,
  });
  assert.deepEqual(resolvePolicy(schedule, task({ productId: 7, moduleId: 4, projectId: 12, executionId: 6 }), "alice"), {
    ...DEFAULTS,
    alertSoon: true,
  });
});

test("resolvePolicy people scopes match explicit account membership without guessing roles", () => {
  const schedule = {
    overrides: [
      { scope: { kind: "people", accounts: ["alice"] }, policy: { digestAt: "08:30" } },
      { scope: { kind: "team", name: "一组", accounts: ["alice", "bob"] }, policy: { includeParents: true } },
      { scope: { kind: "department", name: "研发部", accounts: ["carol"] }, policy: { alertToday: false } },
    ],
  };
  const aliceTask = task({ assignedTo: "alice" });
  assert.deepEqual(resolvePolicy(schedule, aliceTask, "alice"), {
    ...DEFAULTS,
    digestAt: "08:30",
    includeParents: true,
  });
  assert.deepEqual(resolvePolicy(schedule, aliceTask, "bob"), {
    ...DEFAULTS,
    includeParents: true,
  });
  assert.deepEqual(resolvePolicy(schedule, aliceTask, "carol"), {
    ...DEFAULTS,
    alertToday: false,
  });
  assert.deepEqual(resolvePolicy(schedule, aliceTask, "dave"), DEFAULTS);
  // Membership is explicit; task assignment never invents a supervisor policy.
  assert.deepEqual(resolvePolicy(schedule, task({ assignedTo: "alice" }), "lead"), DEFAULTS);
  assert.deepEqual(resolvePolicy(schedule, task({ assignedTo: "dave" }), "alice"), {
    ...DEFAULTS,
    digestAt: "08:30",
    includeParents: true,
  });
  assert.deepEqual(resolvePolicy(schedule, task({ assignedTo: "alice", status: "closed" }), "alice"), {
    ...DEFAULTS,
    digestAt: "08:30",
    includeParents: true,
  });
});

test("resolvePolicy lets each manager match their own explicit scope only", () => {
  const schedule = {
    overrides: [
      { scope: { kind: "people", accounts: ["alice"] }, policy: { digestAt: "08:30" } },
      { scope: { kind: "people", accounts: ["bob"] }, policy: { digestAt: "10:00" } },
      { scope: { kind: "team", name: "二组", accounts: ["carol"] }, policy: { digestAt: "11:00" } },
    ],
  };
  const own = task({ assignedTo: "alice" });
  assert.equal(resolvePolicy(schedule, own, "alice").digestAt, "08:30");
  assert.equal(resolvePolicy(schedule, own, "bob").digestAt, "10:00");
  assert.equal(resolvePolicy(schedule, own, "carol").digestAt, "11:00");
  assert.equal(resolvePolicy(schedule, own, "dave").digestAt, "09:00");
  // A scope listing another account never pulls in an unlisted manager.
  const onlyAlice = { overrides: [{ scope: { kind: "people", accounts: ["alice"] }, policy: { alertSoon: true } }] };
  assert.equal(resolvePolicy(onlyAlice, own, "lead").alertSoon, false);
  assert.equal(resolvePolicy(onlyAlice, own, "alice").alertSoon, true);
});

test("resolvePolicy merges matching overrides and rejects conflicting values without priority", () => {
  const merged = {
    defaults: { sendEmpty: true },
    overrides: [
      { scope: { kind: "product", productId: 7 }, policy: { alertSoon: true, digestAt: "10:00" } },
      { scope: { kind: "people", accounts: ["alice"] }, policy: { includeParents: true, digestAt: "10:00" } },
    ],
  };
  assert.deepEqual(resolvePolicy(merged, task(), "alice"), {
    ...DEFAULTS,
    sendEmpty: true,
    alertSoon: true,
    includeParents: true,
    digestAt: "10:00",
  });

  const conflictA = {
    overrides: [
      { scope: { kind: "product", productId: 7 }, policy: { digestAt: "10:00" } },
      { scope: { kind: "people", accounts: ["alice"] }, policy: { digestAt: "11:00" } },
    ],
  };
  const conflictB = { overrides: [...conflictA.overrides].reverse() };
  assert.equal(resolvePolicy(conflictA, task(), "alice"), null);
  assert.equal(resolvePolicy(conflictB, task(), "alice"), null);
  // Non-matching overrides do not create conflicts.
  assert.equal(resolvePolicy(conflictA, task(), "bob").digestAt, "10:00");
  assert.equal(resolvePolicy(conflictA, task({ productId: 8 }), "alice").digestAt, "11:00");

  const quietConflict = {
    overrides: [
      { scope: { kind: "product", productId: 7 }, policy: { quiet: { from: "20:00", to: "08:30" } } },
      { scope: { kind: "people", accounts: ["alice"] }, policy: { quiet: null } },
    ],
  };
  assert.equal(resolvePolicy(quietConflict, task(), "alice"), null);
  const quietSame = {
    overrides: [
      { scope: { kind: "product", productId: 7 }, policy: { quiet: { from: "21:00", to: "07:00" } } },
      { scope: { kind: "people", accounts: ["alice"] }, policy: { quiet: { from: "21:00", to: "07:00" } } },
    ],
  };
  assert.deepEqual(resolvePolicy(quietSame, task(), "alice").quiet, { from: "21:00", to: "07:00" });
});

test("dayAt uses UTC+8 calendar days", () => {
  assert.equal(dayAt(Date.UTC(2026, 0, 4, 15, 59, 59, 999)), "2026-01-04");
  assert.equal(dayAt(Date.UTC(2026, 0, 4, 16, 0, 0, 0)), "2026-01-05");
  assert.equal(dayAt(Date.UTC(2025, 11, 31, 16, 0, 0, 0)), "2026-01-01");
});

test("isQuiet handles null, overnight and same-day windows with inclusive start and exclusive end", () => {
  const overnight = { from: "20:00", to: "08:30" };
  assert.equal(isQuiet(null, at(2026, 1, 5, 23, 0)), false);
  assert.equal(isQuiet(overnight, at(2026, 1, 5, 19, 59, 59)), false);
  assert.equal(isQuiet(overnight, at(2026, 1, 5, 20, 0, 0)), true);
  assert.equal(isQuiet(overnight, at(2026, 1, 5, 23, 59, 59)), true);
  assert.equal(isQuiet(overnight, at(2026, 1, 6, 0, 0, 0)), true);
  assert.equal(isQuiet(overnight, at(2026, 1, 6, 8, 29, 59)), true);
  assert.equal(isQuiet(overnight, at(2026, 1, 6, 8, 30, 0)), false);
  assert.equal(isQuiet(overnight, at(2026, 1, 6, 12, 0, 0)), false);

  const midday = { from: "12:00", to: "13:30" };
  assert.equal(isQuiet(midday, at(2026, 1, 5, 11, 59, 59)), false);
  assert.equal(isQuiet(midday, at(2026, 1, 5, 12, 0, 0)), true);
  assert.equal(isQuiet(midday, at(2026, 1, 5, 13, 29, 59)), true);
  assert.equal(isQuiet(midday, at(2026, 1, 5, 13, 30, 0)), false);
  assert.equal(isQuiet({ from: "12:00", to: "12:00" }, at(2026, 1, 5, 12, 0)), false);
});

test("isWorkday handles weekends, holidays and adjusted workdays", () => {
  assert.equal(isWorkday("2026-01-05"), true);
  assert.equal(isWorkday("2026-01-10"), false);
  assert.equal(isWorkday("2026-01-11"), false);
  assert.equal(isWorkday("bad"), false);
  assert.equal(isWorkday("2026-02-30"), false);
  assert.equal(isWorkday("2026-01-05", { holidays: ["2026-01-05"] }), false);
  assert.equal(isWorkday("2026-01-10", { workdays: ["2026-01-10"] }), true);
  assert.equal(isWorkday("2026-01-11", { workdays: ["2026-01-10"] }), false);
  assert.equal(isWorkday("2026-01-05", { holidays: ["2026-01-06"] }), true);
});

test("digestReady checks workday, quiet window and digestAt in UTC+8", () => {
  const policy = resolvePolicy(undefined, undefined, "alice");
  assert.equal(digestReady(policy, at(2026, 1, 5, 8, 59, 59)), false);
  assert.equal(digestReady(policy, at(2026, 1, 5, 9, 0, 0)), true);
  assert.equal(digestReady(policy, at(2026, 1, 5, 10, 0, 0)), true);
  assert.equal(digestReady(policy, at(2026, 1, 5, 19, 59)), true);
  assert.equal(digestReady(policy, at(2026, 1, 5, 20, 0, 0)), false);
  assert.equal(digestReady(policy, at(2026, 1, 5, 23, 0, 0)), false);
  assert.equal(digestReady(policy, at(2026, 1, 10, 10, 0, 0)), false);
  assert.equal(digestReady({ ...policy, workdaysOnly: false }, at(2026, 1, 10, 10, 0, 0)), true);
  assert.equal(digestReady(policy, at(2026, 1, 5, 10, 0, 0), { holidays: ["2026-01-05"] }), false);
  assert.equal(digestReady(policy, at(2026, 1, 10, 10, 0, 0), { workdays: ["2026-01-10"] }), true);
  assert.equal(digestReady({ ...policy, digestAt: "10:30" }, at(2026, 1, 5, 10, 29, 59)), false);
  assert.equal(digestReady({ ...policy, digestAt: "10:30" }, at(2026, 1, 5, 10, 30, 0)), true);
  assert.equal(digestReady({ ...policy, quiet: { from: "09:00", to: "09:30" } }, at(2026, 1, 5, 9, 15)), false);
  assert.equal(digestReady({ ...policy, quiet: { from: "09:00", to: "09:30" } }, at(2026, 1, 5, 9, 30)), true);
});

test("risk classifies overdue, today and soon deadlines on calendar days", () => {
  const policy = resolvePolicy(undefined, undefined, "alice");
  const monday = at(2026, 1, 5, 10, 0);
  assert.equal(risk(null, monday, policy), null);
  assert.equal(risk("2026-02-30", monday, policy), null);
  assert.equal(risk("2026-01-04", monday, policy), "overdue");
  assert.equal(risk("2026-01-05", monday, policy), "today");
  assert.equal(risk("2026-01-06", monday, policy), "soon");
  assert.equal(risk("2026-01-08", monday, policy), "soon");
  assert.equal(risk("2026-01-09", monday, policy), null);
  assert.equal(risk("2026-01-06", monday, { ...policy, soonWorkdays: 0 }), null);
  assert.equal(risk("2026-01-05", monday, { ...policy, soonWorkdays: 0 }), "today");
  assert.equal(risk("2026-01-04", monday, { ...policy, soonWorkdays: 0 }), "overdue");
  // alertSoon=false default does not hide the classification.
  assert.equal(policy.alertSoon, false);
  assert.equal(risk("2026-01-06", monday, policy), "soon");
});

test("risk counts workdays across weekends, holidays and adjusted workdays", () => {
  const policy = resolvePolicy(undefined, undefined, "alice");
  const friday = at(2026, 1, 9, 10, 0);
  assert.equal(risk("2026-01-12", friday, policy), "soon");
  assert.equal(risk("2026-01-12", friday, { ...policy, soonWorkdays: 1 }), "soon");
  assert.equal(risk("2026-01-13", friday, { ...policy, soonWorkdays: 1 }), null);
  assert.equal(risk("2026-01-13", friday, { ...policy, soonWorkdays: 2 }), "soon");

  const holiday = { holidays: ["2026-01-12"] };
  assert.equal(risk("2026-01-13", friday, { ...policy, soonWorkdays: 1 }, holiday), "soon");
  assert.equal(risk("2026-01-13", friday, { ...policy, soonWorkdays: 1 }), null);

  const adjusted = { workdays: ["2026-01-10"] };
  assert.equal(risk("2026-01-12", friday, { ...policy, soonWorkdays: 1 }, adjusted), null);
  assert.equal(risk("2026-01-12", friday, { ...policy, soonWorkdays: 2 }, adjusted), "soon");
  assert.equal(risk("2026-01-10", friday, { ...policy, soonWorkdays: 1 }, adjusted), "soon");
});

test("risk uses calendar days when workdaysOnly is false", () => {
  const policy = { ...resolvePolicy(undefined, undefined, "alice"), workdaysOnly: false };
  const friday = at(2026, 1, 9, 10, 0);
  assert.equal(risk("2026-01-12", friday, { ...policy, soonWorkdays: 2 }), null);
  assert.equal(risk("2026-01-12", friday, { ...policy, soonWorkdays: 3 }), "soon");
  const holiday = { holidays: ["2026-01-12"], workdays: ["2026-01-10"] };
  assert.equal(risk("2026-01-12", friday, { ...policy, soonWorkdays: 3 }, holiday), "soon");
});

test("risk boundaries follow UTC+8 midnight", () => {
  const policy = resolvePolicy(undefined, undefined, "alice");
  assert.equal(risk("2026-01-04", Date.UTC(2026, 0, 4, 15, 59, 59, 999), policy), "today");
  assert.equal(risk("2026-01-05", Date.UTC(2026, 0, 4, 15, 59, 59, 999), policy), "soon");
  assert.equal(risk("2026-01-04", Date.UTC(2026, 0, 4, 16, 0, 0, 0), policy), "overdue");
  assert.equal(risk("2026-01-05", Date.UTC(2026, 0, 4, 16, 0, 0, 0), policy), "today");
});

test("risk handles far-future deadlines without a huge date loop", () => {
  const policy = resolvePolicy(undefined, undefined, "alice");
  const now = at(2026, 1, 5, 10, 0);
  const started = performance.now();
  assert.equal(risk("9999-12-31", now, policy), null);
  assert.equal(risk("9999-12-31", now, { ...policy, workdaysOnly: false }), null);
  assert.equal(risk("9999-12-31", now, { ...policy, workdaysOnly: true, soonWorkdays: 366 }), null);
  assert.ok(performance.now() - started < 1000);
});
