---
title: Auth / Loader-Credential / Multi-Server
parent: Design
nav_order: 5
---

# Auth / Loader-Credential / Multi-Server-Keying decisions

> **Status:** mostly BUILT — WS relay decoupled (step 10, km_session + service token), loader reads km_connections, multi-server keying committed. Isolation steps 9 (OIDC env→DB) / 11 (compose) / 4 (seed-on-empty) still PENDING.

Consolidated decision record with reasoning and conclusions. Scope: identity &
access, OIDC + per-server credential storage, the loader's Traccar credential,
and `km_positions` multi-server keying. Everything is dev-stage and freely
mutable — no shipped/frozen code or data constrains these choices.

Where a position was corrected mid-discussion, the correction is recorded on
purpose: it documents which forks are closed and why, so they are not reopened
later.

Status legend: **DECIDED** · **OPEN** (needs a call) · **DEFERRED**.

Companion docs: [identity & access](identity-and-access.html),
[service contracts](contracts.html).

> **Two separate calls, don't conflate them:**
>
> - **§2 config storage is COMMITTED, resolved into one `km_connections` table**
>   (see **C6**, which supersedes C1–C2). Driver is the runtime-admin bootstrap
>   UX (start → create local admin → log in → configure the Traccar/OIDC
>   connection in the UI, no `.env`), **not** multi-server. DONE (2026-07): the
>   loader reads its Traccar creds from `km_connections` (api_url + service_token
>   per enabled row), not `.env`.
> - **§4 multi-server *keying* is now COMMITTED (reversed).** One
>   Traccar today, but `server_id` is added to all four position/identity tables
>   now — `km_positions`/`km_pruned` (greenfield) and `km_devices`/
>   `km_device_access` (built, bundled with their rework). Done **fully**: real
>   composite PKs, `deviceid` unified to `bigint`, and every `PARTITION BY
>   deviceid`/`WHERE deviceid`/upsert key rewritten in the same pass — a
>   `server_id` column outside the key is the worst outcome. `server_id` = a text
>   slug from `km_connections`. Rationale is *not* "multi-server is real" — it is
>   "the auth tables are being reworked anyway, so it is not a standalone
>   migration." Details + the full build disposition:
>   [loader & control plane](loader-control-plane.html).

## 1. Authentication & identity

### A1 — Local user management is the floor; OIDC is optional SSO · DECIDED

**Reasoning.** The original design authenticated exclusively through Traccar
(per-request token re-validation against the OIDC userinfo endpoint), making
Traccar a hard runtime identity dependency — against the decoupling direction
(only the loader talks to Traccar). The loader-token work deepened the
decoupling: once data access rides a service token, OIDC no longer touches the
data plane and its role collapses to "log users in." A design that proxied
Traccar's `/api/users` as the store was considered and rejected — it deepens
coupling and cannot serve local users.

**Conclusion.** KalaMaps owns identity in `km_users`. OIDC is one optional
login button; local login is the always-present floor. This also dissolves a
bootstrap chicken-and-egg: if OIDC config lives in the DB (see C1) and OIDC
were primary, the first admin could not log in to configure it.

### A2 — Bootstrap always yields a local admin · DECIDED

**Reasoning.** A guaranteed-present floor credential must exist independent of
any external IdP.

**Conclusion.** Env seed (`KM_ADMIN_USERNAME`/`KM_ADMIN_PASSWORD`) or first-run
create-admin form; first user is admin; same rule for a first OIDC login.

### A3 — OIDC approval mode, default off · DECIDED

**Reasoning.** Mirrors Traccar's registration gate. Default-off means new OIDC
identities cannot self-grant access; the admin remains the gate.

**Conclusion.** `webservice.oidc_auto_enable` off → new OIDC accounts arrive
`disabled`, admin enables them. The whitelist is `km_users` itself — no
parallel list.

### A4 — "Disable local admin → OIDC-only" path · DECIDED (skip)

**Reasoning.** Initially flagged as highest-risk/lowest-value: combining
DB-stored OIDC config with killing the local floor concentrates all lockout
risk on the env break-glass at the exact moment the DB-stored OIDC config is
the thing that broke. The threat model then downgraded it (DB/CLI ownership =
recovery is a single `UPDATE`), but the feature's value was always marginal —
policy purity, not function.

**Conclusion.** Do not build it. The local admin floor is permanent; there is
no OIDC-only graduation path, no graduation gate, and no break-glass as a
feature (recovery remains inherent in DB/CLI ownership). Simplifies the auth
surface.

### A5 — Admin-lockout guard: leave as-is · DECIDED (Tier 0)

**What exists.** `users/+page.server.ts:59` is an identity check — "you cannot
demote or disable yourself." It guards the acting admin's own click, nothing
more. Independent of A4 (which is about OIDC-only graduation, not running out
of usable admin accounts).

**Reachable lockouts it misses.** (1) **Self-expiry** — the check inspects
`is_admin`/`disabled` but not `expires_at`; a sole admin can set their own
expiry to the past. (2) **Delete-sole-admin** — the guard is on update; delete
is a separate action. (3) **Mutual cross-edit** — A disables B (allowed, B≠A)
→ A sole admin; combined with (1) or (2), reaches zero.

**Reasoning for the call.** All three holes are recoverable by a ~30 s SQL
`UPDATE`, and operating this system already requires DB knowledge — so a guard
adds code to prevent a state the operator can trivially undo and is equipped to
undo. The invariant (Tier 2) was the alternative; it is not worth the surface
here.

**Conclusion.** Leave the narrow check as-is. Recorded fallback if ever wanted:
Tier 2 — assert "≥1 enabled, non-expired admin remains" before any
disable/demote/expire/delete (one count query, retires the narrow check).

## 2. OIDC + multi-server credential storage

### C1 — OIDC provider config moves `.env` → DB · DECIDED

**Reasoning.** The initial position was KISS-env: OIDC config changes almost
never, and DB storage adds secret-at-rest, cache-invalidation, and a lockout
surface. That position was wrong — it assumed a single static IdP. The real
requirement is N Traccar instances added at runtime via the UI, which is
inherently dynamic config a fixed `.env` schema cannot express. Decisive
precedent: another connector stores its credentials in the host store
precedent: other connectors store their credentials in the host store
provider creds in its DB for the same reason.

**Conclusion.** Env-simplicity was never the simpler option — it was the one
that cannot express the requirement. OIDC config → DB.

### C2 — Two credential families → two tables, no FK in v1 · DECIDED

**Reasoning.** The C1 concession surfaced two families of different cardinality
and lifecycle: per-instance Traccar service tokens (N rows) and the OIDC-RP
config (1 today, plural-capable). Overloading one row forces nullable columns
for whichever role a given row is not playing. An earlier "single-row
`km_oidc_config`" suggestion was wrong on the same single-instance assumption.
A data source is not necessarily the IdP, so the two are independent.

**Conclusion.** `km_servers` (N) + `km_oidc_providers` (issuer-keyed,
plural-capable), no FK. Add a nullable `km_oidc_providers.server_id` later only
if an "enroll this server as both" UX demands it.

```
km_servers              -- N rows; loader source list + per-server credential
  server_id      PK     -- stable by policy (see K3)
  name
  api_url               -- Traccar REST base
  service_token         -- write-only via API, encrypted at rest (C3)
  enabled
  created_at

km_oidc_providers       -- keyed by issuer; plural-capable, holds 1 in practice
  issuer         PK
  client_id
  client_secret         -- write-only via API, encrypted at rest (C3)
  redirect_uri
  internal_base         -- container-to-container rewrite base
  enabled
```

### C3 — Secret-at-rest: plaintext for now · DECIDED

**Reasoning.** AES-256-GCM (single `KM_SECRET_KEY` in `.env`, shared with the
loader) would stop a DB dump/replica/backup from being credential disclosure
for every server token + the OIDC secret at once, at ~30 LOC. On a single
self-owned instance that property is not worth the moving part yet.

**Conclusion.** Store the two secret columns plaintext jsonb/text for now.
AES-256-GCM is the recorded upgrade path if the deployment surface ever widens.
"Write-only via API" (GET never returns the secret) still holds regardless of
encryption.

### C4 — Bust the discovery cache on config write · DECIDED

**Reasoning.** `getOidcDiscovery()` memoises into a module-level variable —
harmless while env-driven, but DB-editable config means a UI edit silently
needs a process restart unless the write path invalidates the cache.

**Conclusion.** Bake cache-invalidation into the OIDC-config write path.
Greenfield → a design note, not a retrofit.

### C5 — Login path reads OIDC config from the DB · DECIDED

**Reasoning.** `oidcConfig` is consumed directly in the `auth/callback` and
`auth/oidc` handlers. First framed as "a refactor of the auth callback, scope
carefully." Corrected by greenfield: there is no shipped callback to refactor —
it is the first build.

**Conclusion.** Read provider config from the DB (cached) from line one.

### C6 — RESOLVED: one `km_connections` table, roles-by-column (supersedes C1–C2) · DECIDED

The C1–C5 arc above split the world by "credential family" (Traccar token vs
OIDC-RP config) → two tables. That was the wrong axis, for two
reasons:

1. **The right axis is internal vs external.** `km_settings` already holds
   *internal* state (toggles KalaMaps owns). The new tables are all *external
   dependencies* — systems KalaMaps talks to. Same shape: name, URL,
   credential, enabled, encrypted-at-rest, write-only-via-API, one admin CRUD.
2. **Data-source and IdP are independent *roles*, not independent tables.** The
   premise "a data source is not necessarily the IdP" is true — an IdP can be
   Authentik, which is never a data source. But Traccar plays *both* roles, and
   co-location is the common case. Two tables make the common case
   two-rows-plus-a-link (the awkward one); one table with each role's columns
   nullable makes both co-location (Traccar) and separation (Authentik) a single
   row. The "nullable columns" objection from C2 is the whole price, and it is
   tiny.

**Conclusion.** One external-systems table — `km_connections` (the name
`km_servers` undersells it once Authentik, which you never pull data from, can be
a row):

```
km_connections            -- external systems; each row plays one or both roles
  id            PK         -- text slug, stable by policy (the data-plane key if multi lands)
  name
  -- data-source role (Traccar REST) — NULL if the row is not a data source:
  api_url
  internal_base            -- container-to-container host for backend calls
  service_token            -- loader's read-only service-user token (L2)
  -- idp role (OIDC) — NULL if the row is not an IdP:
  oidc_issuer
  oidc_client_id
  oidc_client_secret
  oidc_enabled             -- gates the OIDC login button
  enabled                  -- gates loader fetch for the data-source role
  created_at
```

- **Traccar** = one row, both halves populated. **Authentik** = one row, OIDC
  half only. Capability = which half is filled — no role-flag/discriminator
  machinery.
- Per-subsystem filters: loader uses
  `WHERE service_token IS NOT NULL AND enabled`; OIDC login uses
  `WHERE oidc_client_id IS NOT NULL AND oidc_enabled`. `km_users.oidc_issuer` →
  the IdP key; `km_positions.server_id` (only if multi lands) → the data-source
  key (`id`).

**What this changes vs the C1–C5 text:**

- **C1 stands but on the right justification:** OIDC config → DB is driven by the
  **runtime-admin bootstrap UX** (no `.env` edit / redeploy), *not* multi-server.
- **C2 superseded:** two tables → one. `km_servers` + `km_oidc_providers` →
  `km_connections`.
- **C3 unchanged:** both secret columns (`service_token`, `oidc_client_secret`)
  plaintext for now, AES-256-GCM the recorded upgrade.
- **C4 / C5 stand:** login reads connection config from the DB (cached);
  cache-bust on write.
- **Loader (DONE 2026-07):** reads `api_url` + `service_token` from
  `km_connections`, not `LOADER_TRACCAR_*` env, and idles until an `enabled`
  data-source row exists — the enabled row *is* the gate (`loader.enabled`
  retired). (Webservice OIDC-from-env fallback is the last env-config remnant,
  isolation step 9.)

**Bootstrap order** (works because local admin is the floor, A1): start → empty
`km_users` → create-admin → local login → add the Traccar connection (one form:
read-only service token *and* OIDC client id/secret for the same Traccar) → the
loader fetches *and* the OIDC button lights up.

**Scope guard.** Build the single general table + the one-Traccar row now. Do
**not** build multi-IdP *selection* UI (provider picker, per-provider routing)
until a second IdP (Authentik) is actually real — same YAGNI rule as
multi-server keying (§4).

## 3. Loader Traccar credential

### L1 — Per-server service-account Bearer token, not OIDC-minted · DECIDED

**Reasoning.** OIDC-minted tokens inherit the session clamp (short-lived);
password-login service-user tokens have no expiration cap. A 24/7 headless
loader needs a durable credential. Verified: the `SessionResource` clamp only
bites when the session itself has a TTL (the OIDC path).

**Conclusion.** The loader credential is a password-login service-account
token, not derived from OIDC.

### L2 — Read-only service user, not admin (user 1) · DECIDED

**Reasoning.** The first idea was the user-1 admin token. That is
a least-privilege violation — a leaked loader token would be full Traccar
admin, when the loader only reads `/api/devices` and `/api/positions`.

**Conclusion.** Dedicated read-only service user (Traccar `readonly` flag).

### L3 — Long / uncapped TTL is acceptable · DECIDED

**Reasoning.** Initially pushed 1–2 a rotation "for hygiene." Corrected: each
rotation forces the continuous loader to wait minutes-to-hours to catch its
cursor back up — a self-inflicted outage plus backlog drain. On a test instance
with a read-only principal there is no offsetting blast-radius, so rotation is
pure downside; the hygiene argument does not apply.

**Conclusion.** Long/uncapped TTL acceptable. Revocation
(`POST /api/session/token/revoke`, RevokedToken table) is the kill switch, not
expiry.

### L4 — Authenticate via the `Authorization: Bearer` header · DECIDED

**Reasoning.** Verified: Bearer → HTTP 200 (returned the device list); the
`?token=` query path → 401, because that route is a web session-login, not API
auth. Bearer is the loader's path regardless.

**Conclusion.** Loader uses `Authorization: Bearer <token>`.

### L5 — Revoke the admin test token · TODO

**Reasoning.** The kept year-9999 token is a user-1 admin test
credential (re-tested HTTP 200), not the loader's credential, and is a standing
liability while it lives on disk.

**Conclusion.** Revoke it once the read-only service user exists; the loader
carries the read-only token only.

> Verified 2026-06-15 against a Traccar instance on `:27889`. Token payload is
> Verified against a running Traccar instance. Token payload is
> `{i,u,e}` is the tail. Expiration param needs `ISO_ZONED_DATE_TIME`
> (`9999-12-31T23:59:59Z`), not RFC1123. Default (no param) = now + 7 d.

## 4. `km_positions` / multi-server keying

### K1–K3 — Composite natural key; no surrogate, no translation layer · DECIDED

**Problem.** Traccar's `deviceid` and position `id` are both per-instance
sequences, so neither is globally unique across N servers. Row identity must
incorporate the server. The only real axis is where the multi-server fact
lives — threaded through every table, or absorbed behind a surrogate id.

**Reasoning arc.**

- A surrogate `km_device_id` was first recommended "unambiguously" — but that
  verdict rested on preserving a built permission plane (int grants, int scope
  header, int tile query). Corrected: no code has shipped, so there is no
  plane to preserve; decide on merit.
- On merit, the surrogate's three arguments were re-examined and two collapsed:
  (a) "Traccar reuses device ids" — false within an instance (the id is a
  monotonic auto-increment; reuse appears only on a sequence-reset restore, and
  a surrogate would silently merge a reused id anyway unless paired with reuse
  detection — a lever, not a fix). (b) "narrow single int downstream" —
  trivial; a composite grant is simply more columns, handled natively. (c)
  identity insulation across a `server_id`/`device_id` change — the only
  survivor, and valuable only if those keys actually change.
- For a single-owner project that change is rare-to-never. The translation
  layer is therefore a cost the surrogate creates, not a need that exists
  independently. Composite is fewer concepts, zero translation, and downstream
  `device_id` is the Traccar id (direct debugging against each instance).

**Conclusion.** Composite natural key. Keep `server_id` stable by policy
(user-assigned slug, or "never delete-and-re-add a server") as the cheaper
safeguard than a surrogate everywhere — that single policy dissolves the one
condition (history surviving a `server_id` change or a cross-instance device
migration) that would otherwise have favoured a surrogate.

```
km_devices       PK (server_id, device_id)
km_positions     PK (server_id, device_id, id)   -- id = raw Traccar position id;
                                                  --   ON CONFLICT DO NOTHING (idempotent)
km_loader_state  PK (server_id, device_id)
km_pruner_state  PK (server_id, device_id)
km_pruned        PK (server_id, device_id, id)
km_device_access    grants carry (server_id, device_id)
```

`X-Allowed-Devices` scope carries `(server_id, device_id)` pairs; the MVT
`WHERE` matches pairs.

**Adjacent flag (RESOLVED, isolation step 10).** The live-WebSocket
relay no longer forwards a per-user Traccar token. It authenticates the browser
by `km_session`, resolves the upstream from the login-provenance `km_connections`
row (the user's `oidc_issuer`), connects with that row's SERVICE token, and
filters frames km-side by `km_device_access` — inherently one session = one
server (the multi-server key spans only the archive, not the live socket).

## 5. Documentation write-up — not yet executed

All blocking decisions are closed; the diffs are determined but unwritten:

- **contracts.md** — config-classes table split (OIDC-RP + per-server creds →
  DB); open-point-4 (loader Traccar token) → resolved; `km_positions` DDL →
  composite `(server_id, device_id, id)` + `server_id` through the state tables.
- **identity-and-access.md** — OIDC config location `.env` → DB; the two-table
  multi-server model; A4/A5 graduation + break-glass note; open points updated.

## 6. Open decisions

None — all decisions are closed.

Resolved: C3 plaintext for now · A4 skip the disable-local-admin
path · A5 leave the narrow lockout check as-is (Tier 0) · D-JOBS leave
`km_jobs` unbounded.

## 7. Data-plane points — now resolved

### D-PO — No pruner opt-out · DECIDED (likely permanent)

**Reasoning.** The pruner is the map; a per-device opt-out would delete from
the precious `km_pruned` archive, with no foreseen legitimate case.

**Conclusion.** No pruner opt-out — settled, not merely deferred.

### D-CONV — No unit/time conversion; verbatim end to end · DECIDED

**Reasoning.** This was open point 1 in `contracts.md`: the loader contract
stated "convert at the door: knots → km/h" while `km_pruned` is documented as a
1:1 verbatim copy holding knots — a direct self-contradiction in the doc.

**Conclusion.** No value conversion anywhere. The loader stores `speed` in
knots and `fixtime` in the source type, exactly as Traccar serves them; the
verbatim chain `km_positions → km_pruned → consumers` is preserved (the map
colour scale stays calibrated to raw values). The "knots → km/h" line in the
loader contract is struck. `geom` derived from lat/lon at ingest is not a value
conversion (it adds a column, it does not rewrite a source value). NOTE: geom
is built at the **pruner** copy, not at the loader door — the loader stores
lon/lat verbatim and computes nothing (2026-07 geom-drop).

### D-RET — `km_positions` retention = 1 year · DECIDED

**Conclusion.** Rolling buffer holds 1 year (1 a) per device. Constraint
stands: the buffer must always cover the slowest consumer — a lagging consumer
extends retention, it never drops unconsumed rows.

### D-JOBS — `km_jobs` table retention: unbounded · DECIDED

**Terminology** (the word collides with the `km_pruner` service): this is
row-cleanup of the job-history table, unrelated to the data-plane pruner.

**Reasoning.** Growth is slow — continuous loader/pruner ticks do not write job
rows (tick stats go to the worker heartbeat); only real jobs (backfill,
rebuild, manual, scheduled) land there. A bound is not worth a moving part yet.

**Conclusion.** Leave `km_jobs` unbounded (append-only, no cleanup schedule). A
`delete done/failed older than N days` `km_schedules` entry is the recorded
option if volumes later warrant a bound.
