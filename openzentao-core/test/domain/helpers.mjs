export const ALL_ACTIONS = [
  "task.create", "task.reschedule", "task.relink", "task.assign",
  "story.create", "story.edit", "story.assign", "story.handoff",
];

export const ALL_KINDS = ["product", "member", "execution", "story", "task", "plan", "bug", "build", "release"];

export function row(kind, id, productId, extra = {}) {
  return {
    kind,
    id,
    productId,
    title: `${kind}-${id}`,
    status: "active",
    gaps: [],
    allowed: [],
    revision: String(extra.revision ?? 1),
    ...extra,
  };
}

export function makeCtx({
  rows,
  grants,
  unavailable = [],
  gaps = [],
  account = "alice",
  purpose = "personal",
  revision = "ctx-rev-1",
  visibility = "team",
}) {
  return {
    principal: {
      account,
      sessionId: "sess-secret",
      nativeToken: "tok-secret",
      expiresAt: 1893456000000,
      grants,
      purpose,
    },
    snapshot: {
      account,
      revision,
      visibility,
      nativeProducts:[...new Set(rows.map(row=>row.productId))],
      rows,
      gaps: [...gaps],
      unavailable: [...unavailable],
    },
  };
}

export function grant(productId, reads, actions = [], extra = {}) {
  return { productId, reads: [...reads], actions: [...actions], ...extra };
}

export function standardGrant(productId = 1, extra = {}) {
  return grant(productId, ALL_KINDS, ALL_ACTIONS, extra);
}
