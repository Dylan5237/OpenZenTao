# oztcorelab — isolated ZenTao 22.6 lab

Dedicated, reproducible lab for OpenZenTao Core development. It only uses the
`oztcorelab` Docker project prefix and only writes generated state/secrets to
`.local/lab/` (untracked, mode 600 on POSIX filesystems).

## Requirements

- Node.js 24 (uses built-in `fetch`, no npm dependencies)
- Docker Engine / Docker Desktop with Compose
- Local images already present (no pulling is configured):
  - `hub.zentao.net/app/zentao:22.6`
  - `mariadb:10.6.20`
- Extension source directory `ops/zentao/custom` must exist (owned/provided by
  the controller; the lab never writes into it).

## Commands

Run from `openzentao-core/`:

```bash
node ops/lab/lab.mjs up          # fresh containers + native ZenTao installer
node ops/lab/lab.mjs seed        # synthetic accounts/data via native APIs + runtime.json
node ops/lab/lab.mjs verify      # native login/visibility/privilege checks
node ops/lab/lab.mjs status      # non-secret state/resources
node ops/lab/lab.mjs destroy --yes   # remove only oztcorelab resources + local metadata
```

- `up` is idempotent only for the exact recorded instance (state file + matching
  container IDs). Any unexpected existing `oztcorelab*` container, volume, or
  network is rejected instead of reused. `destroy --yes` is required; no broad
  Docker prunes are used.
- `seed` refuses partial/inconsistent state. After a successful seed, running
  it again is a no-op while `.local/lab/runtime.json` exists.
- `verify` uses personal native API tokens only (no admin login). It writes
  `.local/lab/verify-result.json` without tokens/passwords.

## Files

- `compose.yaml` — project `oztcorelab`, containers `oztcorelab-zentao` /
  `oztcorelab-db`, named volumes `oztcorelab-db-data` / `oztcorelab-zentao-data`,
  network `oztcorelab-net`.
- `lab.mjs` — Node 24 driver (`up`, `seed`, `verify`, `status`, `destroy`).
- `zentao-entrypoint.sh`, `db-entrypoint.sh`, `drop-default-route.pl` — mounted
  into the containers to remove the default IPv4 route at startup.
- `.local/lab/` (generated):
  - `db.env`, `zentao.env` — random DB credentials for compose `env_file`
  - `credentials.json` — random admin/alice/bob/outsider passwords
  - `state.json` — instance ID, port, container IDs, image IDs/digests, IDs
  - `runtime.json` — private runtime contract for the controller:
    `{ baseUrl, accounts: { alice: { token }, bob: { token }, outsider: { token } }, ids: { ... }, lab: { ... } }`
  - `verify-result.json` — non-secret verification evidence

## Network / isolation

Only ZenTao HTTP is published, on a random host port bound to `127.0.0.1`
(`127.0.0.1::80`). MariaDB has no published port. Secrets are only read from
`.local/lab/*.env` and are never printed or written into source/command args.

This Docker Desktop host does not publish ports on `internal: true` networks
and its default Docker address pools are exhausted. The lab therefore uses:
- a dedicated documentation-range bridge subnet `192.0.2.0/24` for fresh labs (ensure it is unused),
- IP masquerading disabled on `oztcorelab-net`,
- `NET_ADMIN` + startup entrypoints that delete each container's default IPv4
  route (ZenTao image has no `ip`/`route`; a tiny Perl rtnetlink script does it;
  MariaDB uses its bundled `ip`).

Result: only the SQL subnet route remains; outbound internet is blocked (verified
by failed egress and absence of a default route in both containers), while
ZenTao's host-published 127.0.0.1 port still reaches Apache through Docker's
proxy. This is deliberately limited to the dedicated `oztcorelab` network;
no other Docker resource is modified.

## Reproducible installation

`up` performs a fresh native install against the bundled installer using a new
random DB name/user/password:
1. `GET install.php?m=install&f=index`
2. `POST step2` (MySQL `db`, UTF-8/utf8mb4, database `zentao`, prefix `zt_`)
3. `GET showTableProgress` + repeated `POST ajaxCreateTable`
4. `GET step3` (writes `/data/zentao/config/my.php` on the named volume) +
   `POST step3`
5. `POST step4` mode `ALM`
6. `POST step5` creates admin with a random password from `.local/lab`
7. `GET step6` removes the installer files

## Extension mount

The controller-owned extension source is mounted **read-only**:

- Host source: `ops/zentao/custom`
- Container real path: `/apps/zentao/extension/custom`

`compose.yaml` maps `../zentao/custom:/apps/zentao/extension/custom:ro`.
The lab scripts do not create modules/routes there and do not occupy an
`oztcore` route in that extension directory. ZenTao's custom extension lookup
uses `/apps/zentao/extension/custom/<module>/ext/{control,model,view,lang,config,zen,tao}/`.
The mount is read-only, so files must be provided from the host directory; the
running container sees changes made there.

## Synthetic seed coverage

Admin identity is used only during local initialization (native web session and
API) to create the lab fixtures; runtime tokens for services are the personal
native API tokens for `alice`, `bob`, and optional `outsider`.

Created through native ZenTao endpoints:
- Accounts: `alice`, `bob`, `outsider` (non-admin).
  - `alice` is in synthetic group `OzT Alpha Synthetic Role` (copied from the
    built-in dev group privileges, plus `story.create/edit/change/assignTo/review`
    and `requirement.create/edit/change/assignTo/review`). She can create/edit
    native stories/requirements; her `my.work`, `task.*`, `execution.*`,
    `product.*`, `story.view`, `company.browse` privileges are preserved.
  - `bob` (and `outsider`) stay in the narrower built-in dev group: no story
    create/edit/change/assignTo; task.create/edit remains available.
- Products: shared open product + alice-private whitelist product.
- Product plan, project, execution (product link with branch `0`, team members
  alice + bob, end date `2031-12-31`).
- Stories created by alice: active story linked to the execution, unlinked
  active story, and active `type=requirement` user requirement. A closed story
  is also present. Only the active dev story is linked to the execution.
- Task linked to the story; bug linked to product/project/execution/story/plan;
  build; release (via native release endpoint; no v1 POST route).
- Handover fixtures: one project design linked to the active story, bidirectional
  `linkedto`/`linkedfrom` relation between the active and unlinked stories, and
  a completed story review record (reviewer alice, result `pass`).

## Native API notes / limits found during validation

- ZenTao 22.6 API v1 user creation requires `passwordPlain`, which the v1
  `/users` entry does not forward; account creation therefore uses the native
  admin web form session during `seed` only.
- API v1 story creation requires `reviewer` to be present as an array (use `[]`);
  otherwise PHP 8.1 `array_filter(null)` breaks the response. Active stories
  also require the local review rule `needReview=0` for `story`/`requirement`
  (set through the native custom settings endpoint during `seed`).
- API v1 execution creation must use `/api.php/v1/executions?project=:id` with
  `project` in the body; the `/projects/:id/executions` route does not bind the
  project parameter in this version.
- Requirement detail requires `?type=requirement` on `/api.php/v1/stories/:id`.
- Execution product/branch links and design/relation/review fixtures are verified
  via read-only `zt_projectproduct` / `zt_design` / `zt_relation` /
  `zt_storyreview` queries inside `oztcorelab-zentao` because v1 detail responses
  do not expose all of those fields.

## Current instance (dynamic)

Authoritative live values are in `.local/lab/runtime.json` (never printed).
Non-sensitive IDs from the current running instance are recorded in
`.local/lab/verify-result.json`; `status` shows the active `127.0.0.1` port and
matching resources.

## Destroy

```bash
node ops/lab/lab.mjs destroy --yes
```

Removes only the exact `oztcorelab` compose project, its two named volumes, its
network, and generated `.local/lab` metadata/secrets. It refuses unexpected
prefix-matching resources and never runs global prune commands.
