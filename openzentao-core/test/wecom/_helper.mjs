import { randomUUID } from "node:crypto";
import { Store } from "../../dist/core/store.js";
import { Authority, secret, signPreview } from "../../dist/core/trust.js";
import { Synthetic, seed } from "../../dist/api/synthetic.js";
import { issue } from "../../dist/demo.js";
import { Application } from "../../dist/services/application.js";
import { Wecom, SimulatedTransport, demoSettings } from "../../dist/wecom/index.js";

export { randomUUID, seed, demoSettings, SimulatedTransport };

export class ScriptedTransport {
  constructor(handler) {
    this.name = "scripted";
    this.handler = handler;
    this.calls = [];
  }
  async send(message) {
    this.calls.push(message);
    return this.handler(message, this.calls.length);
  }
}

export function createWorld(options = {}) {
  const state = { now: options.now ?? Date.UTC(2026, 11, 16, 2, 0, 0) };
  const time = () => state.now;
  const store = new Store(":memory:");
  const expiresAt = state.now + 30 * 86400000;
  const alice = issue("alice", secret(), [1, 2], expiresAt);
  const bob = issue("bob", secret(), [1], expiresAt);
  const credentials = { alice, bob };
  const users = [alice.user, bob.user];
  for (const account of ["alice", "bob"]) {
    const c = credentials[account];
    const products = [...new Set(c.user.grants.map((g) => g.productId))];
    for (const purpose of ["recipient", "collector"]) {
      if (purpose === "collector" && account !== "alice") continue;
      const service = issue(account, c.user.nativeToken, products, c.user.expiresAt).user;
      users.push({
        ...service,
        purpose,
        grants: service.grants.map((g) => ({ ...g, actions: [] })),
      });
    }
  }
  const config = { users };
  const gateway = new Synthetic(store, users, options.rows ? structuredClone(options.rows) : seed());
  const auth = new Authority(() => config, gateway, time);

  let settingsObject;
  let getSettings;
  if (typeof options.settings === "function") {
    getSettings = options.settings;
  } else {
    settingsObject = options.settings ?? demoSettings();
    getSettings = () => settingsObject;
  }
  const transport = options.transport ?? new SimulatedTransport();
  const wecom = new Wecom(store, auth, getSettings, transport);
  const app = new Application(store, auth, wecom);

  const call = async (name, input, account = "alice") =>
    (await app.invoke(name, input, credentials[account].token)).body;
  const invoke = async (name, input, account = "alice") =>
    app.invoke(name, input, credentials[account].token);

  const confirm = async (changes, account = "alice", key = randomUUID()) => {
    const preview = await call("preview_operation", { changes, idempotencyKey: key }, account);
    if (!preview.ok) throw new Error("preview failed: " + JSON.stringify(preview));
    const confirmed = await call(
      "confirm_operation",
      { opId: preview.opId, previewAck: true, proof: signPreview(preview.data, credentials[account].privateKey) },
      account,
    );
    if (!confirmed.ok || confirmed.data.status !== "confirmed") {
      throw new Error("confirm failed: " + JSON.stringify(confirmed));
    }
    return confirmed;
  };

  return {
    state,
    settingsObject,
    now: time,
    advance(ms) { state.now += ms; },
    setNow(ms) { state.now = ms; },
    store,
    config,
    auth,
    gateway,
    wecom,
    app,
    transport,
    getSettings,
    users,
    tokens: { alice: alice.token, bob: bob.token },
    sign: (challenge, account) => signPreview(challenge, credentials[account].privateKey),
    call,
    invoke,
    confirm,
    reschedule: (taskId, deadline, account = "alice") =>
      confirm([{ kind: "task.reschedule", taskId, deadline }], account),
    handoff: (storyId, featureId, assignedTo, account = "alice") =>
      confirm([{ kind: "story.handoff", storyId, featureId, assignedTo }], account),
    close() { app.close(); },
  };
}
