import test from "node:test";
import assert from "node:assert/strict";
import { reminders } from "../../dist/wecom/reminders.js";

const ALL_EVENTS = [
  "task_today",
  "task_overdue",
  "task_due",
  "task_assigned",
  "task_digest",
];

function cfg(over = {}) {
  return {
    account: "alice",
    externalId: "alice.simulated",
    events: [...ALL_EVENTS],
    productIds: [1],
    ...over,
  };
}

let nextId = 1;
function task(over = {}) {
  const id = over.id ?? nextId++;
  return {
    kind: "task",
    id,
    productId: 1,
    title: `task-${id}`,
    status: "doing",
    gaps: [],
    allowed: [],
    revision: "r1",
    assignedTo: "alice",
    openedBy: "bob",
    executionId: 1,
    storyId: null,
    parentId: null,
    type: "code",
    deadline: null,
    estimate: null,
    ...over,
  };
}

function at(y, m, d, h, mi = 0) {
  return Date.UTC(y, m - 1, d, h - 8, mi);
}

test("filters by explicit productIds and actual responsible accounts", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [
    task({ id: 1, deadline: "2026-12-16" }),
    task({ id: 2, deadline: "2026-12-16", status: "closed" }),
    task({ id: 3, deadline: "2026-12-16", assignedTo: "bob", openedBy: "alice" }),
    task({ id: 4, deadline: "2026-12-16", productId: 2 }),
    task({
      id: 5,
      deadline: "2026-12-16",
      mode: "multi",
      assignedTo: "bob",
      team: [
        { account: "alice", status: "doing", order: 0 },
        { account: "bob", status: "wait", order: 1 },
        { account: "carol", status: "done", order: 2 },
      ],
    }),
    task({
      id: 6,
      deadline: "2026-12-16",
      mode: "linear",
      assignedTo: "alice",
      team: [{ account: "alice", status: "done", order: 0 }],
    }),
    task({ id: 7, deadline: "2026-12-16", mode: "strange", assignedTo: "alice" }),
    task({ id: 8, deadline: null }),
  ];

  const result = reminders(tasks, cfg(), now);
  assert.deepEqual(result.units.map((u) => u.id), [1, 5, 8]);
  assert.equal(result.units[2].deadline, null);
  assert.equal(result.units[2].risk, null);
  assert.equal(result.units[2].alert, false);
  assert.deepEqual(result.gaps, []);

  const all = reminders(tasks, cfg({ productIds: undefined, events: [] }), now);
  assert.deepEqual(all.units.map((u) => u.id), [1, 4, 5, 8]);
});

test("dedupes parents and leaf children, includeParents requires responsibility", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [
    task({ id: 10, isParent: true }),
    task({ id: 11, parentId: 10 }),
    task({ id: 12, isParent: true, assignedTo: "bob" }),
    task({ id: 13, parentId: 12 }),
    task({ id: 11, parentId: 10 }),
  ];

  const defaults = reminders(tasks, cfg(), now);
  assert.deepEqual(defaults.units.map((u) => u.id), [11, 13]);

  const withParents = reminders(
    tasks,
    cfg(),
    now,
    { overrides: [{ scope: { kind: "product", productId: 1 }, policy: { includeParents: true } }] },
  );
  assert.deepEqual(withParents.units.map((u) => u.id), [10, 11, 13]);
});

test("classifies risk in UTC+8 and maps alert switches and subscriptions", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [
    task({ id: 1, deadline: "2026-12-15" }),
    task({ id: 2, deadline: "2026-12-16" }),
    task({ id: 3, deadline: "2026-12-17" }),
    task({ id: 4, deadline: "2026-12-22" }),
    task({ id: 5, deadline: null }),
  ];

  const base = reminders(tasks, cfg(), now);
  assert.deepEqual(
    base.units.map((u) => [u.id, u.risk, u.alert, u.assigned, u.repeatOverdue, u.quiet]),
    [
      [1, "overdue", true, true, false, { from: "20:00", to: "08:30" }],
      [2, "today", true, true, false, { from: "20:00", to: "08:30" }],
      [3, "soon", false, true, false, { from: "20:00", to: "08:30" }],
      [4, null, false, true, false, { from: "20:00", to: "08:30" }],
      [5, null, false, true, false, { from: "20:00", to: "08:30" }],
    ],
  );

  const configured = reminders(
    tasks,
    cfg({ quiet: { from: "12:00", to: "13:00" } }),
    now,
    {
      overrides: [
        {
          scope: { kind: "product", productId: 1 },
          policy: {
            alertSoon: true,
            alertAssigned: false,
            repeatOverdue: true,
            quiet: { from: "21:00", to: "07:00" },
          },
        },
      ],
    },
  );
  assert.equal(configured.units[2].alert, true);
  assert.equal(configured.units[0].assigned, false);
  assert.equal(configured.units[0].repeatOverdue, true);
  assert.deepEqual(configured.units[0].quiet, { from: "12:00", to: "13:00" });

  const unsubscribed = reminders(tasks, cfg({ events: ["task_assigned"] }), now);
  assert.equal(unsubscribed.units[0].alert, false);
  assert.equal(unsubscribed.units[1].alert, false);
  assert.equal(unsubscribed.units[0].assigned, true);

  const noAssign = reminders(tasks, cfg({ events: ["task_today"] }), now);
  assert.equal(noAssign.units[1].alert, true);
  assert.equal(noAssign.units[0].assigned, false);

  // 2026-12-15T16:30Z is 2026-12-16 00:30 in UTC+8.
  const boundary = reminders([task({ id: 20, deadline: "2026-12-16" })], cfg(), Date.UTC(2026, 11, 15, 16, 30));
  assert.equal(boundary.units[0].risk, "today");
});

test("soon uses workday calendar with custom holidays and workdays", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [
    task({ id: 1, deadline: "2026-12-18" }),
    task({ id: 2, deadline: "2026-12-21" }),
  ];
  const schedule = {
    defaults: { soonWorkdays: 1 },
    holidays: ["2026-12-17"],
    workdays: ["2026-12-19"],
  };
  // 12-17 holiday removed; 12-19 Saturday added; 12-18 -> 1 workday, 12-21 -> 3 workdays.
  const result = reminders(tasks, cfg(), now, schedule);
  assert.equal(result.units[0].risk, "soon");
  assert.equal(result.units[1].risk, null);

  const fri = at(2026, 12, 18, 10, 0);
  const fromFri = reminders(
    [task({ id: 3, deadline: "2026-12-21" })],
    cfg(),
    fri,
    { defaults: { soonWorkdays: 1 }, workdays: ["2026-12-19"] },
  );
  // 12-19 custom workday + 12-21 Monday = 2 workdays.
  assert.equal(fromFri.units[0].risk, null);

  const fromFri2 = reminders(
    [task({ id: 4, deadline: "2026-12-21" })],
    cfg(),
    fri,
    { defaults: { soonWorkdays: 2 }, workdays: ["2026-12-19"] },
  );
  assert.equal(fromFri2.units[0].risk, "soon");
});

test("quiet still yields units and digest can be recomputed after quiet ends", () => {
  const schedule = {
    overrides: [
      {
        scope: { kind: "product", productId: 1 },
        policy: { digestAt: "09:00", quiet: { from: "09:00", to: "10:00" } },
      },
    ],
  };
  const tasks = [task({ id: 1, deadline: "2026-12-16" })];

  const during = reminders(tasks, cfg(), at(2026, 12, 16, 9, 30), schedule);
  assert.equal(during.units.length, 1);
  assert.equal(during.units[0].alert, true);
  assert.deepEqual(during.units[0].quiet, { from: "09:00", to: "10:00" });
  assert.equal(during.digest, null);
  assert.deepEqual(during.gaps, []);

  const after = reminders(tasks, cfg(), at(2026, 12, 16, 10, 5), schedule);
  assert.notEqual(after.digest, null);
  assert.equal(after.digest.day, "2026-12-16");
  assert.equal(after.digest.today, 1);
});

test("digest aggregates across products with stable sorted items and readiness", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [
    task({ id: 5, productId: 2, deadline: "2026-12-16" }),
    task({ id: 3, productId: 1, deadline: "2026-12-25" }),
    task({ id: 2, productId: 1, deadline: "2026-12-16" }),
    task({ id: 1, productId: 1, deadline: "2026-12-15" }),
    task({ id: 4, productId: 2, deadline: "2026-12-17" }),
    task({ id: 6, productId: 2, deadline: null }),
  ];

  const result = reminders(tasks, cfg({ productIds: [1, 2] }), now);
  assert.deepEqual(result.units.map((u) => u.id), [5, 3, 2, 1, 4, 6]);
  assert.notEqual(result.digest, null);
  assert.equal(result.digest.day, "2026-12-16");
  assert.equal(result.digest.overdue, 1);
  assert.equal(result.digest.today, 2);
  assert.equal(result.digest.soon, 1);
  assert.deepEqual(
    result.digest.items.map((i) => [i.id, i.productId, i.deadline, i.risk]),
    [
      [1, 1, "2026-12-15", "overdue"],
      [2, 1, "2026-12-16", "today"],
      [5, 2, "2026-12-16", "today"],
      [4, 2, "2026-12-17", "soon"],
    ],
  );
  assert.deepEqual(result.digest.quiet, { from: "20:00", to: "08:30" });
  assert.deepEqual(result.gaps, []);

  // Before digestAt: not ready.
  assert.equal(reminders(tasks, cfg({ productIds: [1, 2] }), at(2026, 12, 16, 8, 59)).digest, null);

  // Weekend skipped by default, allowed by explicit workday or workdaysOnly false.
  const weekend = [task({ id: 7, deadline: "2026-12-21" })];
  assert.equal(reminders(weekend, cfg(), at(2026, 12, 19, 10, 0)).digest, null);
  assert.notEqual(
    reminders(weekend, cfg(), at(2026, 12, 19, 10, 0), { workdays: ["2026-12-19"] }).digest,
    null,
  );
  assert.notEqual(
    reminders(weekend, cfg(), at(2026, 12, 19, 10, 0), {
      defaults: { workdaysOnly: false },
    }).digest,
    null,
  );

  // Holiday weekday skipped.
  assert.equal(
    reminders(weekend, cfg(), at(2026, 12, 21, 10, 0), { holidays: ["2026-12-21"] }).digest,
    null,
  );

  // Not subscribed: no digest.
  assert.equal(reminders(tasks, cfg({ productIds: [1, 2], events: ["task_today"] }), now).digest, null);
});

test("empty digest requires explicit sendEmpty and works with no tasks", () => {
  const now = at(2026, 12, 16, 9, 30);
  const future = [task({ id: 1, deadline: "2026-12-25" })];

  assert.equal(reminders(future, cfg(), now).digest, null);
  const empty = reminders(future, cfg(), now, { defaults: { sendEmpty: true } });
  assert.deepEqual(empty.digest, {
    day: "2026-12-16",
    overdue: 0,
    today: 0,
    soon: 0,
    items: [],
    quiet: { from: "20:00", to: "08:30" },
  });

  const noTasks = reminders([], cfg(), now, { defaults: { sendEmpty: true } });
  assert.equal(noTasks.digest.items.length, 0);
  assert.equal(noTasks.digest.day, "2026-12-16");
  assert.equal(noTasks.digest.overdue, 0);

  const noTasksOff = reminders([], cfg(), now);
  assert.equal(noTasksOff.digest, null);
});

test("single-product policy override applies without conflicting with defaults", () => {
  const now = at(2026, 12, 16, 8, 30);
  const tasks = [task({ id: 1, deadline: "2026-12-16" })];
  const schedule = {
    overrides: [
      { scope: { kind: "product", productId: 1 }, policy: { digestAt: "08:00" } },
    ],
  };
  const result = reminders(tasks, cfg(), now, schedule);
  assert.deepEqual(result.gaps, []);
  assert.notEqual(result.digest, null);
  assert.equal(result.digest.today, 1);
});

test("conflicting digest policy pauses digest with POLICY_CONFLICT", () => {
  const now = at(2026, 12, 16, 11, 0);
  const tasks = [
    task({ id: 1, productId: 1, deadline: "2026-12-16" }),
    task({ id: 2, productId: 2, deadline: "2026-12-16" }),
  ];
  const both = cfg({ productIds: [1, 2] });

  const timeConflict = reminders(tasks, both, now, {
    overrides: [
      { scope: { kind: "product", productId: 1 }, policy: { digestAt: "08:00" } },
      { scope: { kind: "product", productId: 2 }, policy: { digestAt: "10:00" } },
    ],
  });
  assert.equal(timeConflict.digest, null);
  assert.ok(timeConflict.gaps.includes("POLICY_CONFLICT"));
  assert.equal(timeConflict.units.length, 2);

  const workdayConflict = reminders(tasks, both, now, {
    overrides: [
      { scope: { kind: "product", productId: 1 }, policy: { workdaysOnly: false } },
      { scope: { kind: "product", productId: 2 }, policy: { workdaysOnly: true } },
    ],
  });
  assert.equal(workdayConflict.digest, null);
  assert.ok(workdayConflict.gaps.includes("POLICY_CONFLICT"));

  const quietConflict = reminders(tasks, both, now, {
    overrides: [
      { scope: { kind: "product", productId: 1 }, policy: { quiet: { from: "12:00", to: "13:00" } } },
      { scope: { kind: "product", productId: 2 }, policy: { quiet: { from: "13:00", to: "14:00" } } },
    ],
  });
  assert.equal(quietConflict.digest, null);
  assert.ok(quietConflict.gaps.includes("POLICY_CONFLICT"));

  const sendEmptyConflict = reminders(tasks, both, now, {
    overrides: [
      { scope: { kind: "product", productId: 1 }, policy: { sendEmpty: true } },
      { scope: { kind: "product", productId: 2 }, policy: { sendEmpty: false } },
    ],
  });
  assert.equal(sendEmptyConflict.digest, null);
  assert.ok(sendEmptyConflict.gaps.includes("POLICY_CONFLICT"));

  // Explicit personal quiet overrides policy quiet and resolves that conflict.
  const overridden = reminders(
    tasks,
    cfg({ productIds: [1, 2], quiet: { from: "12:00", to: "13:00" } }),
    now,
    {
      overrides: [
        { scope: { kind: "product", productId: 1 }, policy: { quiet: { from: "12:00", to: "13:00" } } },
        { scope: { kind: "product", productId: 2 }, policy: { quiet: { from: "13:00", to: "14:00" } } },
      ],
    },
  );
  assert.deepEqual(overridden.gaps, []);
  assert.notEqual(overridden.digest, null);
  assert.deepEqual(overridden.digest.quiet, { from: "12:00", to: "13:00" });
  assert.deepEqual(overridden.units[0].quiet, { from: "12:00", to: "13:00" });

  // During that personal quiet window the digest is paused, and it recomputes later.
  assert.equal(
    reminders(
      tasks,
      cfg({ productIds: [1, 2], quiet: { from: "12:00", to: "13:00" } }),
      at(2026, 12, 16, 12, 30),
      {
        overrides: [
          { scope: { kind: "product", productId: 1 }, policy: { quiet: { from: "12:00", to: "13:00" } } },
          { scope: { kind: "product", productId: 2 }, policy: { quiet: { from: "13:00", to: "14:00" } } },
        ],
      },
    ).digest,
    null,
  );
  const later = reminders(
    tasks,
    cfg({ productIds: [1, 2], quiet: { from: "12:00", to: "13:00" } }),
    at(2026, 12, 16, 13, 5),
    {
      overrides: [
        { scope: { kind: "product", productId: 1 }, policy: { quiet: { from: "12:00", to: "13:00" } } },
        { scope: { kind: "product", productId: 2 }, policy: { quiet: { from: "13:00", to: "14:00" } } },
      ],
    },
  );
  assert.notEqual(later.digest, null);
  assert.equal(later.digest.day, "2026-12-16");
});

test("task resolvePolicy conflict skips that task and reports POLICY_CONFLICT", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [
    task({ id: 1, productId: 1, deadline: "2026-12-16" }),
    task({ id: 2, productId: 2, deadline: "2026-12-17" }),
  ];
  const schedule = {
    overrides: [
      {
        scope: { kind: "product", productId: 1 },
        policy: { alertToday: false },
      },
      {
        scope: { kind: "people", accounts: ["alice"] },
        policy: { alertToday: true },
      },
    ],
  };
  const result = reminders(tasks, cfg({ productIds: [1] }), now, schedule);
  assert.deepEqual(result.units, []);
  assert.equal(result.digest, null);
  assert.deepEqual(result.gaps, ["POLICY_CONFLICT"]);

  // Product 2 has only the people-scoped override, so it resolves cleanly.
  const other = reminders(tasks, cfg({ productIds: [2] }), now, schedule);
  assert.deepEqual(other.units.map((u) => u.id), [2]);
  assert.deepEqual(other.gaps, []);
  assert.notEqual(other.digest, null);
});

test("account-level policy conflict with no tasks pauses empty digest", () => {
  const now = at(2026, 12, 16, 9, 30);
  const schedule = {
    defaults: { sendEmpty: true },
    overrides: [
      { scope: { kind: "people", accounts: ["alice"] }, policy: { digestAt: "08:00" } },
      {
        scope: { kind: "team", name: "t", accounts: ["alice"] },
        policy: { digestAt: "10:00" },
      },
    ],
  };
  const result = reminders([], cfg(), now, schedule);
  assert.equal(result.digest, null);
  assert.deepEqual(result.gaps, ["POLICY_CONFLICT"]);
});

test("handles over a thousand visible tasks", () => {
  const now = at(2026, 12, 16, 9, 30);
  const tasks = [];
  for (let id = 1; id <= 1200; id += 1) {
    tasks.push(
      task({
        id,
        productId: id % 2 === 0 ? 2 : 1,
        assignedTo: id % 3 === 0 ? "bob" : "alice",
        deadline: id % 4 === 0 ? null : "2026-12-16",
      }),
    );
  }
  const result = reminders(tasks, cfg({ productIds: [1, 2] }), now);
  assert.equal(result.units.length, 800);
  assert.equal(result.digest.today, 600);
  assert.equal(result.digest.items.length, 600);
});
