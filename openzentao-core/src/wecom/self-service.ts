import {isQuiet,resolvePolicy} from "./schedule.js";
import { blockingNoticeGaps } from "./notice-gaps.js";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.js";
import { BztError, denied, expired } from "../core/errors.js";
import type { Gateway, Grant, Identity, Snapshot } from "../core/model.js";
import type { Store } from "../core/store.js";
import { Authority, changed, digest, type User } from "../core/trust.js";
import { fixedWorkbenchUrl, parseAllowlist } from "./app-transport.js";
import { createAppDriver } from "./driver.js";
import { Wecom } from "./index.js";
import { nativeWebOrigin } from "./production.js";
import { eventKindSchema, selfServiceSettingsSchema, type EventKind, type RecipientSettings, type Settings } from "./settings.js";

type NoticePurpose = "recipient" | "collector";

export type SelfServiceProjection = {
  /** Use the named employee's independent notification authorization and live native ACL. */
  read(account: string, purpose: NoticePurpose, products?: readonly number[]): Promise<Snapshot>;
  check(account: string, purpose: NoticePurpose): Promise<Identity>;
};

export type SelfServiceWecomOptions = {
  store: Store;
  config: () => Config;
  settings: () => unknown;
  projection: SelfServiceProjection;
  /** Reject a personal session that expired, logged out or changed while OAuth was in flight. */
  assertCurrent: (user: User) => void;
  now: () => number;
  nativeOrigin: string;
  callbackUrl: string;
  secret: () => string;
  request?: typeof fetch;
  personalAuthority?: Authority;
};

const emptyInput = z.strictObject({});
const verificationInput = z.strictObject({
  state: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.string().min(1).max(512),
});
const subscriptionInput = z.strictObject({
  productIds: z.array(z.int().positive()).min(1).max(1000),
  events: z.array(eventKindSchema).min(1).max(10),
}).refine(({ productIds, events }) => new Set(productIds).size === productIds.length && new Set(events).size === events.length);
type Subscription = z.infer<typeof subscriptionInput>;
type AccessPolicy = NonNullable<Config["access"]>;
type Binding = {
  account: string; external_id: string; app_key: string; trusted: number; verified_at: number;
  generation: string; subscription: string | null;
};
type Challenge = { state: string; expiresAt: number; session: string; verifying: boolean };
type NoticePolicy = {
  access: AccessPolicy;
  settings: Settings;
  trusted: ReadonlyMap<string, RecipientSettings>;
  owners: ReadonlyMap<string, string>;
};

const PERSONAL_EVENTS: readonly EventKind[] = [
  "task_digest", "task_today", "task_due", "task_overdue", "task_assigned", "task_rescheduled",
];
const AUTHORIZATION_URL = "https://login.work.weixin.qq.com/wwlogin/sso/login";
const STATE_TTL_MS = 5 * 60_000;
const invalidState = () => new BztError("WECOM_STATE_INVALID", "验证已失效，请重新发起本人企微验证", 409);
const mappingConflict = () => new BztError("WECOM_BINDING_CONFLICT", "企微身份与现有绑定或可信映射冲突", 403);
const memberId = (value: string) => value.toLowerCase();

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BztError("INVALID_INPUT", "企微设置参数无效", 400);
  return result.data;
}

function employeeGrants(access: AccessPolicy, account: string, products: readonly number[]): Grant[] {
  if (access.revoked.includes(account)) return [];
  const inScope = (productId: number) => products.includes(productId) &&
    (!access.productIds || access.productIds.includes(productId));
  if (access.members) {
    return (access.members.find(m => m.account === account)?.grants ?? []).filter(g => inScope(g.productId))
      .map(g => ({ ...g, reads: g.reads.filter(read => access.reads.includes(read)), actions: [] }));
  }
  if (access.accounts !== "native-employees" && !access.accounts.includes(account)) return [];
  return products.filter(inScope).map(productId => ({ productId, reads: access.reads, actions: [] }));
}

function allowedEvents(trusted: RecipientSettings | undefined, now: number, settings: Settings, productId: number): EventKind[] {
  if (trusted?.feedback?.minimalOnly) return [];
  const events = [...PERSONAL_EVENTS];
  if (!trusted) return [];
  if (trusted.manages?.length) events.push("manager_rescheduled");
  if (trusted.feedback && trusted.feedback.validUntil > now) events.push("bug_accepted");
  const policy = resolvePolicy(settings.schedule, undefined, trusted.account, productId);
  return events.filter(event => {
    if (!trusted.events.includes(event)) return false;
    switch (event) {
      case "task_due": return !!policy?.alertSoon && policy.soonWorkdays > 0;
      case "task_today": return !!policy?.alertToday;
      case "task_overdue": return !!policy?.alertOverdue;
      case "task_assigned": return !!policy?.alertAssigned;
      case "task_digest": return !!policy;
      case "bug_accepted": return !!settings.feedbackProducts?.some(p => trusted.productIds?.includes(p.productId));
      default: return true;
    }
  });
}

// Directory product lists govern delegated and feedback scopes. Personal tasks
// follow the employee's live grants and explicit subscription instead.
function inNoticeScope(trusted: RecipientSettings | undefined, productId: number, event: EventKind) {
  return !!trusted && (PERSONAL_EVENTS.includes(event) || !!trusted.productIds?.includes(productId));
}

function canRead(grants: readonly Grant[], productId: number, event: EventKind): boolean {
  return grants.some(g => g.productId === productId && g.reads.includes(event === "bug_accepted" ? "bug" : "task"));
}

/** Open in the exclusive Core process. Schedule channel.tick() independently of personal sessions. */
export function openSelfServiceWecom(options: SelfServiceWecomOptions) {
  const { store, now, projection } = options;
  const initial = options.config();
  const settings = selfServiceSettingsSchema.parse(options.settings());
  if (initial.mode !== "production" || initial.channel !== "wecom" || !initial.access || !initial.nativeUrl ||
      initial.selfNotice || initial.teamNotice ||
      !settings.app || settings.channel === "simulated" || settings.limits.quota.max === "unlimited") changed();
  const app = settings.app;
  const appConfig = digest(app);
  const appKey = digest([initial.nativeUrl, initial.access.origin, app.corpId, app.agentId]);
  const callbackUrl = fixedWorkbenchUrl(options.callbackUrl);
  const nativeOrigin = nativeWebOrigin(options.nativeOrigin);
  const challenges = new Map<string, Challenge>();

  store.db.exec(`CREATE TABLE IF NOT EXISTS wecom_employee_subscriptions (
    account TEXT PRIMARY KEY, external_id TEXT COLLATE NOCASE NOT NULL UNIQUE, app_key TEXT NOT NULL,
    trusted INTEGER NOT NULL, verified_at INTEGER NOT NULL, generation TEXT NOT NULL, subscription TEXT
  )`);
  store.db.exec("CREATE TABLE IF NOT EXISTS wecom_welcome (id TEXT PRIMARY KEY, at INTEGER, status TEXT, receipt TEXT)");
  const lookup = store.db.prepare("SELECT * FROM wecom_employee_subscriptions WHERE account=?");
  const binding = (account: string) => lookup.get(account) as Binding | undefined;

  function accessPolicy() {
    const config = options.config();
    if (config.mode !== "production" || config.channel !== "wecom" || config.selfNotice || config.teamNotice ||
        config.nativeUrl !== initial.nativeUrl ||
        !config.access || config.access.origin !== initial.access?.origin) changed();
    return config.access;
  }

  function policy(): NoticePolicy {
    const access = accessPolicy();
    const live = selfServiceSettingsSchema.parse(options.settings());
    if (live.channel === "simulated" || (live.app && digest(live.app) !== appConfig) ||
        live.limits.quota.max === "unlimited") changed();
    const mappings = parseAllowlist(live.recipients.map(r => ({ account: r.account, recipient: r.externalId })));
    return {
      access, settings: { ...live, app },
      trusted: new Map(live.recipients.map(r => [r.account, r])),
      owners: new Map([...mappings].map(([account, id]) => [memberId(id), account])),
    };
  }

  function assertSession(user: User) {
    if (user.purpose !== "personal" || user.expiresAt <= now()) expired();
    options.assertCurrent(user);
  }

  function assertPerson(user: User, snapshot: Snapshot) {
    assertSession(user);
    if (snapshot.account !== user.account || !snapshot.revision || !snapshot.visibility) changed();
    const access = accessPolicy();
    if (access.revoked.includes(user.account) || (access.members ? !access.members.some(m => m.account === user.account) :
      access.accounts !== "native-employees" && !access.accounts.includes(user.account))) denied();
  }

  function mappingAllows(live: NoticePolicy, account: string, id: string) {
    const trusted = live.trusted.get(account);
    const owner = live.owners.get(memberId(id));
    return !!trusted && !trusted.feedback?.minimalOnly && memberId(trusted.externalId) === memberId(id) &&
      (!owner || owner === account);
  }

  function validBinding(live: NoticePolicy, row: Binding | undefined): row is Binding {
    return !!row && row.app_key === appKey && (!row.trusted || live.trusted.has(row.account)) &&
      mappingAllows(live, row.account, row.external_id);
  }

  function effectiveSubscription(live: NoticePolicy, row: Binding) {
    if (!row.subscription || !validBinding(live, row)) return null;
    const selection = subscriptionInput.parse(JSON.parse(row.subscription));
    const trusted = live.trusted.get(row.account);
    const grants = employeeGrants(live.access, row.account, selection.productIds);
    const events = selection.events.filter(event => selection.productIds.some(id => allowedEvents(trusted, now(), live.settings, id).includes(event)));
    const productIds = selection.productIds.filter(productId =>
      events.every(event => inNoticeScope(trusted, productId, event) && canRead(grants, productId, event)) &&
      (!events.includes("bug_accepted") || live.settings.feedbackProducts?.some(p => p.productId === productId)));
    if (!productIds.length || !events.length) return null;
    const cfg: RecipientSettings = { ...trusted, account: row.account, externalId: row.external_id, events, productIds };
    const user: User = {
      account: row.account, nativeToken: "", tokenHash: digest([appKey, row.generation]),
      expiresAt: Number.MAX_SAFE_INTEGER, publicKey: "", purpose: "recipient", epoch: 1,
      grants: grants.filter(g => productIds.includes(g.productId)),
    };
    return { cfg, user };
  }

  function active(live: NoticePolicy) {
    if (live.settings.channel !== "wecom") return [];
    return (store.db.prepare("SELECT * FROM wecom_employee_subscriptions WHERE subscription IS NOT NULL ORDER BY account").all() as Binding[])
      .flatMap(row => effectiveSubscription(live, row) ?? []);
  }

  function liveSettings(): Settings {
    const live = policy();
    const activeRecipients = active(live).map(r => r.cfg);
    // Keep trusted aliases in the ambiguity check even when their owners are unsubscribed.
    const enabled = new Set(activeRecipients.map(r => r.account));
    const inactive = live.settings.recipients.filter(r => r.feedback && !enabled.has(r.account))
      .map(r => ({ ...r, events: [] }));
    return selfServiceSettingsSchema.parse({ ...live.settings, recipients: [...activeRecipients, ...inactive] });
  }

  const gateway: Gateway & { base: string } = {
    mode: "production", base: initial.nativeUrl, verified: [],
    read: p => projection.read(p.account, "recipient", p.grants.filter(g=>g.reads.includes("task")).map(g=>g.productId)),
    check: p => projection.check(p.account, "recipient"),
    write: async () => denied(),
  };
  const auth = new Authority(() => ({ users: active(policy()).map(r => r.user) }), gateway, now);
  const driver = createAppDriver({ ...app, secret: options.secret, request: options.request, now, allowlist: () => {
    const live = liveSettings();
    if (live.channel !== "wecom" || live.limits.quota.max === 0) changed();
    return live.recipients.filter(r => r.events.length).map(r => ({ account: r.account, recipient: r.externalId }));
  } });
  const channel = new Wecom(store, auth, liveSettings, driver, nativeOrigin, {
    selfService: true, personalAuthority: options.personalAuthority,
  });

  function enabledPolicy() {
    const live = policy();
    if (live.settings.channel !== "wecom" || live.settings.limits.quota.max === 0) throw new BztError("CHANNEL_DISABLED", "未启用企微渠道", 409);
    return live;
  }

  function status(user: User, snapshot: Snapshot, body: unknown) {
    parse(emptyInput, body);
    assertPerson(user, snapshot);
    const live = policy();
    const row = binding(user.account);
    const bound = validBinding(live, row);
    const subscription = bound ? effectiveSubscription(live, row) : null;
    const trusted = live.trusted.get(user.account);
    const currentGrants = employeeGrants(live.access, user.account, snapshot.nativeProducts);
    const channelEnabled = live.settings.channel === "wecom" && live.settings.limits.quota.max !== 0;
    const availableEvents = eventKindSchema.options.filter(event =>
      channelEnabled &&
      !snapshot.unavailable.includes(event === "bug_accepted" ? "bug" : "task") &&
      !blockingNoticeGaps([event],snapshot.gaps).length &&
      snapshot.nativeProducts.some(id => allowedEvents(trusted, now(), live.settings, id).includes(event) && inNoticeScope(trusted,id,event) &&
        canRead(user.grants,id,event) && canRead(currentGrants,id,event) &&
        (event !== "bug_accepted" || live.settings.feedbackProducts?.some(p => p.productId===id))));
    const availableProductIds = [...new Set(user.grants.map(g => g.productId))].filter(id =>
      snapshot.nativeProducts.includes(id) &&
      availableEvents.some(event => allowedEvents(trusted, now(), live.settings, id).includes(event) && inNoticeScope(trusted, id, event) && canRead(user.grants, id, event) &&
        canRead(currentGrants, id, event) && (event !== "bug_accepted" || live.settings.feedbackProducts?.some(p => p.productId===id))));
    return {
      bound, verifiedAt: bound ? row.verified_at : null, subscribed: !!subscription,
      channelEnabled,
      productIds: subscription?.cfg.productIds ?? [], events: subscription?.cfg.events ?? [], availableProductIds, availableEvents,
    };
  }

  function beginBinding(user: User, snapshot: Snapshot, body: unknown) {
    parse(emptyInput, body);
    assertPerson(user, snapshot);
    const live = enabledPolicy();
    if (!live.trusted.has(user.account)) throw mappingConflict();
    if (live.trusted.get(user.account)?.feedback?.minimalOnly) denied();
    for (const [account, pending] of challenges) if (pending.expiresAt <= now()) challenges.delete(account);
    if (!challenges.has(user.account) && challenges.size >= 1000) {
      throw new BztError("WECOM_VERIFY_UNAVAILABLE", "企微验证请求较多，请稍后重试", 503);
    }
    const state = randomBytes(32).toString("hex");
    const expiresAt = Math.min(now() + STATE_TTL_MS, user.expiresAt);
    challenges.set(user.account, { state, expiresAt, session: user.tokenHash, verifying: false });
    const params = new URLSearchParams({
      login_type: "CorpApp", appid: app.corpId, agentid: String(app.agentId), redirect_uri: callbackUrl, state,
    });
    return { authorizationUrl: AUTHORIZATION_URL + "?" + params, expiresAt };
  }

  async function completeBinding(user: User, snapshot: Snapshot, body: unknown) {
    const { code, state } = parse(verificationInput, body);
    assertPerson(user, snapshot);
    const pending = challenges.get(user.account);
    if (!pending || pending.verifying || pending.state !== state || pending.session !== user.tokenHash || pending.expiresAt <= now()) {
      throw invalidState();
    }
    pending.verifying = true;
    const assertPending = () => {
      assertPerson(user, snapshot);
      if (challenges.get(user.account) !== pending || pending.expiresAt <= now()) throw invalidState();
      return enabledPolicy();
    };
    try {
      const id = await driver.verifyMember(code, assertPending);
      const live = assertPending();
      const trusted = live.trusted.get(user.account);
      if (!mappingAllows(live, user.account, id)) throw mappingConflict();
      const externalId = trusted?.externalId ?? id;
      store.transaction(() => {
        const owner = store.db.prepare("SELECT account FROM wecom_employee_subscriptions WHERE external_id=?").get(externalId);
        const current = binding(user.account);
        if ((owner && owner.account !== user.account) ||
            (current?.app_key === appKey && memberId(current.external_id) !== memberId(externalId) && !trusted)) {
          throw mappingConflict();
        }
        if (validBinding(live, current) && memberId(current.external_id) === memberId(externalId)) {
          store.db.prepare("UPDATE wecom_employee_subscriptions SET verified_at=?, trusted=? WHERE account=?")
            .run(now(), Number(!!trusted), user.account);
          return;
        }
        store.db.prepare(`INSERT INTO wecom_employee_subscriptions VALUES (?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(account) DO UPDATE SET external_id=excluded.external_id, app_key=excluded.app_key,
          trusted=excluded.trusted, verified_at=excluded.verified_at, generation=excluded.generation, subscription=NULL`)
          .run(user.account, externalId, appKey, Number(!!trusted), now(), randomBytes(16).toString("hex"));
      });
      return status(user, snapshot, {});
    } finally {
      if (challenges.get(user.account) === pending) challenges.delete(user.account);
    }
  }

  function subscribe(user: User, snapshot: Snapshot, body: unknown) {
    const requested = parse(subscriptionInput, body);
    assertPerson(user, snapshot);
    const live = enabledPolicy();
    const row = binding(user.account);
    if (!validBinding(live, row)) throw new BztError("WECOM_MEMBER_UNVERIFIED", "请先完成本人企微验证", 403);
    const trusted = live.trusted.get(user.account);
    const grants = employeeGrants(live.access, user.account, requested.productIds);

    if (blockingNoticeGaps(requested.events,snapshot.gaps).length || requested.events.some(event =>
        snapshot.unavailable.includes(event === "bug_accepted" ? "bug" : "task")) ||
        requested.productIds.some(productId => !snapshot.nativeProducts.includes(productId) ||
          requested.events.some(event => !allowedEvents(trusted,now(),live.settings,productId).includes(event) || !inNoticeScope(trusted, productId, event) || !canRead(user.grants, productId, event) || !canRead(grants, productId, event)) ||
          (requested.events.includes("bug_accepted") && !live.settings.feedbackProducts?.some(p => p.productId === productId)))) {
      denied();
    }
    const subscription = JSON.stringify({ productIds: requested.productIds.sort((a, b) => a - b), events: requested.events.sort() });
    if (row.subscription !== subscription) {
      store.db.prepare("UPDATE wecom_employee_subscriptions SET subscription=?, generation=? WHERE account=?")
        .run(subscription, randomBytes(16).toString("hex"), user.account);
    }
    return status(user, snapshot, {});
  }

  function stop(user: User, snapshot: Snapshot | undefined, body: unknown) {
    parse(emptyInput, body);
    if (snapshot === undefined) assertSession(user);
    else assertPerson(user, snapshot);
    challenges.delete(user.account);
    store.db.prepare("UPDATE wecom_employee_subscriptions SET subscription=NULL WHERE account=?").run(user.account);
    return { stopped: true };
  }

  function claimWelcome(user:User){
    const row=binding(user.account);
    if(!row?.subscription)return;
    const id=digest([appKey,user.account]);
    if(!store.db.prepare("INSERT OR IGNORE INTO wecom_welcome VALUES(?,?,?,NULL)").run(id,now(),"unknown").changes)return;
    return async()=>{
      let status="unknown",receipt:string|null=null;
      try{
        const selection=subscriptionInput.parse(JSON.parse(row.subscription!));
        const result=await driver.welcome(user.account,row.external_id,selection.productIds.length,selection.events.length,()=>{
          assertSession(user);
          const live=enabledPolicy(),current=binding(user.account);
          if(!current || current.generation!==row.generation || current.subscription!==row.subscription)return false;
          const active=effectiveSubscription(live,current);
          if(!active || active.cfg.productIds?.length!==selection.productIds.length || active.cfg.events.length!==selection.events.length)return false;
          const time=now();
          const policy=resolvePolicy(live.settings.schedule,undefined,user.account);
          if(!policy || isQuiet(active.cfg.quiet??policy.quiet,time))return false;
          return channel.reserveWelcome(id,live.settings,time);
        });
        status=result.status;
        receipt=result.receiptId??null;
      }catch{/* Never retry an uncertain POST or roll back consent. */}
      store.db.prepare("UPDATE wecom_welcome SET status=?,receipt=? WHERE id=?").run(status,receipt,id);
      return status;
    };
  }
  return { service: { claimWelcome, status, beginBinding, completeBinding, subscribe, stop }, channel };
}
