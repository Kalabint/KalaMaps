---
title: Identity & Access
parent: Design
nav_order: 4
---

# Identity & access

> Single user-group deployment, NOT multi-tenant.

How KalaMaps owns its users, why Traccar became optional, and where
multi-user isolation is enforced.

## Why

KalaMaps owns identity; Traccar is one login provider, and the daily identity source when
configured, but never required: authentication through Traccar alone would make it a hard
runtime dependency, against principle 5 of the
[architecture plan](architecture-plan.html).

Traccar's `/api/users` as the user store was rejected: it deepens coupling
and cannot serve local users.

## The model

All identity data lives in `kalamaps_db` (see the
[architecture plan](architecture-plan.html) for the single-DB decision):

| Table                | Holds                                                                                                                                                                                      | Traccar counterpart |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| `km_users`           | accounts: local (scrypt hash) and OIDC-provisioned (`oidc_issuer`+`oidc_sub`); `is_admin`, `disabled`, `expires_at`                                                                        | `tc_users`          |
| `km_sessions`        | sha256-hashed 256-bit tokens, fixed 7-day lifetime                                                                                                                                         | Traccar sessions    |
| `km_api_keys`        | access keys for programs: sha256 of 256 random bits, last 4 characters, expiry                                                                                                             | (user token)        |
| `km_devices`         | device registry: from Traccar unique id, last fix time and details (device poller, Sync, OIDC login); phones and import devices; KalaMaps-owned coverage, consent and changed details      | `tc_devices`        |
| `km_device_access`   | user↔device grants                                                                                                                                                                        | `tc_user_device`    |
| `km_deleted_devices` | deleted-device markers: `(server_id, device_id)` the sync skips, with `unique_id`, `deleted_at`, `deleted_by`, `purged_at` (NULL while the loader's purge of the device's rows is pending) | (none)              |
| `km_deleted_users`   | deleted-account markers: `(oidc_issuer, oidc_sub)` the automatic round skips, with `deleted_at`, `deleted_by`                                                                              | (none)              |
| `km_audit`           | append-only log of auth + admin actions, actor denormalised                                                                                                                                | `LogAction`         |

**Device details** (name, category, model, phone, contact, note) are KalaMaps'
own, so every reader reads one place: the name a column, the rest keys of
`km_devices.attributes`, so that a further detail needs no column. Traccar only
prefills them: a field changed here is named in `attributes.edited` and the sync leaves it alone until it is given
back. They describe the device and are the same for all its users: whoever may see
the device reads them, admins change them ([Data flow](../dataflow.html#device-details-kept-here)).

**Login paths.** Local: username/password form action on `/`. OIDC: the
callback provisions `km_users` by `(issuer, sub)`, imports the user's own
Traccar device list into `km_devices` + `km_device_access` and their prefs
(see Synced from Traccar), then **discards** the Traccar access token (used only for those imports). No user's
Traccar token is persisted. Every non-public request without an access key validates the session cookie against
the DB; Traccar can be down or absent.

**Cookie name.** A browser keeps cookies by host name, not by port, so the login sets
`km_session_<port>` (the port of the address the browser used, `X-Forwarded-Host` only
from a trusted proxy; plain `km_session` without one) and KalaMaps on two ports do not
replace each other's cookie. Reading takes every `km_session[_<digits>]` cookie, at
most ten, this port's first, as a proxy can hand page and socket different hosts: a
cookie of another KalaMaps at the same host is only a string unknown to this database.
Logout ends every session those cookies hold here and leaves the other cookies. The
live socket of an ended session closes at its next re-check (`KM_WS_RECHECK_S`, 60 s);
a page that already says "session expired" closes it at once.

**Shared account** (`KM_SHARED_ACCOUNT`). One account, many people, as on the public
demo: what one sets must not change what the others see, so its preferences are kept per
browser (`sharedPrefs.ts`) and the account's are not written.

**Throttling.** `security/rateLimiter.ts`, in memory (single process;
a restart forgets, which only forgives). Failed password checks (login form and the
own-password change) count per client address, 20 per 15 minutes, IPv6 keyed by its
/64; the login form also counts per username with rising back-off (none for 4
failures, then 15 s doubling to 15 min, forgotten after an hour without a failure),
never a hard lock. Unknown usernames are counted the same, so 429 versus 400 does
not reveal accounts. An attempt is counted as a failure in the same synchronous
step as its check, before any await (`beginPasswordAttempt`), so a parallel burst
cannot pass the check together and a blocked request never reaches the scrypt
queue; a correct password takes its count back and clears the username's back-off
(`passwordAttemptOk`). A blocked attempt answers 429 before any DB lookup or scrypt
and is not itself counted. The username key is the exact name (accounts are
case-sensitive) through a digest, so a look-alike account's good login cannot clear
it. The share-link unlock uses the same calls with a per-link subject. Back-off
state and the cheap `rate:` counters live in separate capped maps, so unauthenticated
setup/register traffic cannot evict a block. Setup and register count every attempt, 10 per hour per
address. The client address is the socket peer, or the forwarded one only from a
`KM_TRUSTED_PROXIES` peer (`security/requestIdentity.ts`, see
[Deployment](../deployment.md)).

**Password hashes.** scrypt N=2^17, r=8, p=1 (128 MiB per hash, `maxmem` 256 MiB, which
also refuses a stored row asking for more), at most 2 scrypt slots process-wide,
the timing dummy included. The parameters are stored per hash; a successful local
login rehashes an older hash (`needsRehash`, compare-and-set on the old hash, no
session change). While an account is still on an older, cheaper hash, a check against it runs the current-cost dummy alongside (not after) inside the same slot, so a
failed login takes as long as for an unknown username, holds as many slots, and does
not show which accounts exist.

**Bootstrap.** Empty `km_users` → the front page offers create-admin-account
(first user is admin; same rule applies to a first OIDC login). Optional env
seed: `KM_ADMIN_USERNAME`/`KM_ADMIN_PASSWORD`.

**Gates** (mirroring Traccar's `UserResource.add` branch structure, read from
their source):

- `webservice.registration_enabled`: self-registration of local accounts
  (Traccar's server `registration` flag; the `KM_REGISTRATION` env var counts while the
  setting is unset).
- `webservice.oidc_auto_enable`, default **off** = approval mode: new OIDC
  accounts arrive `disabled`, an admin enables them under Users. The whitelist is `km_users` itself, no parallel
  list. Returning logins never modify `disabled`, so admin decisions stick.

**Synced from Traccar** (every OIDC login and every connection Sync; Traccar
wins): name, email, device grants (added only, see
[grants](loader-control-plane.html#the-authorisation-invariant)), the home map view (`latitude`/`longitude`/
`zoom` into `prefs.mapDefault`; Traccar's 0,0 clears it, pages fall back to
the `webservice.map_*` settings) and `deviceSecondary` when KalaMaps can show
that field. An OIDC user's KalaMaps edit of a synced pref is overwritten at
their next login or Sync. Never synced: `is_admin` and `disabled`; an IdP must not
promote an account without a KalaMaps admin knowing. An account disabled or expired
in Traccar arrives disabled, also with auto-enable; Traccar's temporary accounts
(device share links) and the service token's own are not people and are not added.
Accounts deleted in Traccar stay here.
Local accounts sync nothing. They are the way in when OIDC is off, so a
person who uses both has two accounts.

**The automatic round** (device poller, after each connection's devices) only adds:

- A new account gets its grants and prefs once, at creation; a known one only its
  name and email. A full sync every round would give back a device an administrator
  has taken away and overwrite a start view just set. As no later round gives them,
  an account is added only once Traccar has told its devices; grants go to the
  devices that exist here.
- The round needs to know the service token's account, else it adds nobody:
  unattended, it must not make a person of that account. The token names it; the
  static service account token does not, and `/session?token=` is asked (Traccar
  answers no user to a Bearer header alone).
- A username `traccar-<id>` already taken leaves that person out, and Settings >
  Users says so. No second name is made up: after a changed issuer that would double
  every account.
- Not added: a person whose email is the "Traccar login" of a local account, and
  anything while there is no account, so that the first person still makes the
  administrator.
- A deleted account is marked (`km_deleted_users`), else it would be back a round
  later. Only this round respects the mark; a Sync or a sign-in through Traccar is
  deliberate, brings the account back and lifts it.

**Without an issuer** a connection's accounts are keyed by Traccar's own address
(origin of `api_url` + `/api/oidc`); `'traccar'` under the `.env` provider takes that
issuer, where its logins are keyed. They cannot sign in until the connection has an
issuer or an administrator sets a password. A first issuer, with the address
unchanged, takes the accounts and marks along; a changed issuer or address moves
nothing, as it may be another Traccar whose ids mean other people.

**Deleting a device** (admin, `DELETE /api/devices/[id]`). The dialog offers the
device's positions as a GPX download first (`GET /api/devices/[id]/export`), all
stored ones or the thinned ones ([Data flow](../dataflow.html)). It needs the `km_devices` row, so it exists only before the delete. The delete is two
phases. The webservice's one short transaction locks the registry row, cancels the
device's queued/running jobs (queued -> cancelled, running -> cancel_requested, the job
row stays), deletes its access grants, share tokens and stored drive days, deletes the `km_devices` row
(its imported files go with it) and
writes the `km_deleted_devices` marker (pair, `unique_id`, `deleted_at`, `deleted_by`,
`purged_at` NULL). The loader's `reconcile_deleted` then purges the device's
`km_positions` and `km_pruned` rows in capped batches, one commit per tick,
and stamps `purged_at` once both are empty, dropping the
loader and pruner cursors with them: one request could not delete tens of millions of
rows without holding row locks and the WAL for the length of the request. The h3 tables
are the ingestor's: the deleted `km_devices` row leaves the ingestor's desired set
(`h3_enabled AND NOT disabled`), so its `reconcile_dropped` takes the cursor, queues the
remake of the device-blind aggregates, and the hour rows go with it once its queue is
empty. The marker keeps the device out: the Traccar sync skips marked pairs and OsmAnd
auto-registration skips marked identifiers, so the device does not come back while
Traccar (or the phone) still has it; Traccar itself is never written to. An admin lifts a
marker (`DELETE /api/devices/deleted/[serverId]/[deviceId]`, listed by
`GET /api/devices/deleted`, which shows `purged_at`), but only once `purged_at` is
stamped: before that the answer is 409, the device is still being removed. After the
lift, the next sync re-imports the device as a new, disabled one.

## Access control

Authorisation is **rights-based, never path-based**, no admin URL namespace;
each endpoint enforces its requirement in code via `security/permissions.ts`
(`authorizeDevices` / `requireDeviceAccess` / `requireAdmin`, plain functions,
no service class). The isolation unit is the **device**;
`km_device_access` is the sole source of "who sees what". A grant, a block and every
filter built from them name the pair (server, number), never the number alone: the
same number on two servers is two devices.

| Path                         | Enforcement                                                                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MVT tiles, trip replay       | grant set intersected in SQL / explicit check                                                                                                                                                                       |
| device list, consent toggles | grant join / `requireDeviceAccess`                                                                                                                                                                                  |
| live WebSocket               | relay auths the browser by `km_session`, upstream via the SERVICE token of the login-provenance connection (else the sole enabled one), filters frames by `km_device_access` (admins unfiltered)                    |
| worker data APIs             | **the webservice is the only door**: worker ports stay docker-network-only; proxies enforce the session via `requireStatsAccess` (at least one device grant; admins always pass); consent is applied inside fuposta |
| settings / jobs / users CRUD | admin-only, audited                                                                                                                                                                                                 |
| own password                 | session user only, refused when `readonly` (non-admin) or no local password; audited                                                                                                                                |

An open live socket is checked again every `KM_WS_RECHECK_S` seconds (default
60), so it does not outlive what authorised it. A session that ended (logout,
expiry, user disabled or expired) or a share link that was revoked or has
expired closes the socket with code 1008, and the browser does not reconnect.
A changed device permission or share window takes effect on the open socket.
A share link also works only while whoever made it holds its device
([Sharing](sharing.html)); a change made in the app reaches its socket at once.
A connection that was disabled, re-pointed or given another service token
closes the socket with code 1012, and the browser reconnects into the new
state. A check that fails because the database is unreachable keeps the socket
and is repeated. Use never extends a session: its lifetime is fixed at 7 days from login (the cookie's Max-Age, and `expires_at` = `created_at` + 7 days). Disabling an account, or setting its expiry in the past, deletes the user's sessions (`updateUser`, the only disable path), so re-enabling does not revive an old cookie. An account that lapsed on its own also loses its sessions at its next edit (`updateUser` reads the previous expiry), so extending the expiry cannot revive them. `createSession` inserts only for an enabled, unexpired account that still holds the password hash the login verified (row locked `FOR SHARE`), so a login in flight cannot outlive a password change, reset or disable; the OIDC callback also refuses an expired account.

Per-device **processing consent** gates which devices feed the h3 statistics (opt-in; opt-out purges that device's share).
They are **aggregated across all opted-in devices**; reading them needs a device grant (see Open
points).

## Access keys

A program sends `Authorization: Bearer kmk_...`; the hooks then use the key and nothing else (`security/apiKeyAuth.ts`). Decisions and reasons:

- **Read only, by one list.** `api/catalog.ts` names each method and route id a key may call; the rest is 403. A route added later is closed until listed, and the API description comes from the same list. The role does not widen it: an administrator's key reads more devices, not more endpoints.
- **No scopes, no tokens of its own.** A key is its owner: the account and its grants are read on each request, so disabling, expiry and revoked grants need no second mechanism.
- **sha256, not scrypt.** The key is 256 random bits; there is nothing to guess.
- **Ends with the sessions** where an administrator ends them (disable, password reset, lapsed account): a key made by whoever had the account must not survive the reset. A person's own password change keeps keys, so programs keep running; the list is theirs to prune.
- **Making one needs a standing session**, rechecked under the account row lock; a key cannot manage keys.
- **No write means** in answers: a phone's `uniqueId` is its credential at `/api/osmand`, so keys get the device list without it, and without `phone`, `contact`, `note` (personal) and `edited`.
- **The MCP tools call the endpoints** with the caller's header, so scope and rules are in one place.
- **Reads of stored observations count apart**, 20 a minute and one open answer per key, and nothing caps rows or time: the data is the owner's to take whole, and the server has others to serve.

**One user, one page** (Settings > Users > a user), as for a device: account,
access and devices behind one Save, where Traccar writes permissions as they
are ticked. The devices are sent only when changed, under a `devices` marker:
a save without it never touches the grants.

## Traccar patterns: adopted and rejected

Adopted (verified against Traccar source, not docs): account expiration
(`Disableable.checkDisabled` semantics, checked at login and per session),
audit log (`LogAction` set), first-user-admin + registration gate
(`UserResource.add`), the user/device table split, rights-in-code instead of
privileged namespaces (no "admin" exists anywhere in Traccar's tree).

Rejected: Traccar's password hashing (PBKDF2-SHA1, 1000 iterations, KalaMaps
uses Node scrypt), password-reset-by-email, the manager tier
(`userLimit`/`ManagedUser`), TOTP 2FA. Prepared but unwired: the `service`
(worker accounts) flag on `km_users`.

**Own password** (Traccar's `User.readonly`, `PermissionsService.checkEdit`).
A person with a local password changes it under Preferences → Account
(`PUT /api/user/password`, current password required, minimum 8 characters).
On success every other session of the account ends; the one used stays, and
`password-change` is audited. The administrator's switch is "May change the
password" on the user's page (unticked = `km_users.readonly`; new accounts are
allowed). As in Traccar, `readonly` never binds an administrator. The rule is
read from the account's row on each request and repeated in the `UPDATE`, so
an administrator's change applies at once. An account without a local
password (Traccar/OIDC) has nothing to change here.

## Open points

- A user approved in approval mode must log in again, no notification.
- Fleet-wide statistics (h3 cells, flow and cell direction, route cells/stats/ETA,
  cell stats, fuposta, predict-path, reachability) need an account that holds
  at least one device grant; admins always pass
  (`requireStatsAccess`). The aggregates have no device dimension, so a grant
  is the whole entitlement, not a per-device filter.
  predict-path first reads earlier drives, and those only of the granted devices.
  The UI hides the tools that need it (the Route analysis and Live delta tools among them)
  by the same rule, `shared/statsAccess.ts`, so it does not trigger 403s; the server check stays the authority.
