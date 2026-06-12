---
title: Identity & Access
parent: Design
nav_order: 4
---

# Identity & access

How KalaMaps owns its users, why Traccar became optional, and where
multi-user isolation is enforced. Built on
`feat/user-management`.

## Why

KalaMaps authenticated exclusively through Traccar: every request
re-validated a Traccar bearer token against the OIDC userinfo endpoint, and
device authorisation called Traccar's `/api/devices` per request. That made
Traccar a hard runtime dependency for identity — against the decoupling
direction now codified in the [architecture plan](architecture-plan.html)
(principle 5: only the loader talks to Traccar).

Decision: **full independence from Traccar, optional OIDC
login**. KalaMaps owns identity; Traccar is one login provider among
(potentially) others, and the daily identity source when configured —
but never required.

An earlier design proxied Traccar's `/api/users` as the user store. It was
discarded the same day: it deepens coupling and cannot serve local users.

## The model

All identity data lives in `kalamaps_db` (see the
[architecture plan](architecture-plan.html) for the single-DB decision):

| Table              | Holds                                                                                                                     | Traccar counterpart |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `km_users`         | accounts: local (scrypt hash) and OIDC-provisioned (`oidc_issuer`+`oidc_sub`); `is_admin`, `disabled`, `expires_at`       | `tc_users`          |
| `km_sessions`      | sha256-hashed 256-bit tokens, 7-day sliding expiry                                                                        | Traccar sessions    |
| `km_devices`       | device registry: `tc_devices` mirror (name, disabled — refreshed on OIDC login) + KalaMaps-owned processing-consent flags | `tc_devices`        |
| `km_device_access` | user↔device grants                                                                                                        | `tc_user_device`    |
| `km_audit`         | append-only log of auth + admin actions, actor denormalised                                                               | `LogAction`         |

**Login paths.** Local: username/password form action on `/`. OIDC: the
callback provisions `km_users` by `(issuer, sub)`, imports the user's own
Traccar device list into `km_devices` + `km_device_access`, and keeps the
Traccar access token as a **data-plane cookie only** (WebSocket relay, map
defaults) — it grants no identity. Every request validates the `km_session`
cookie against the DB; Traccar can be down or absent.

**Bootstrap.** Empty `km_users` → the front page offers create-admin-account
(first user is admin; same rule applies to a first OIDC login). Optional env
seed: `KM_ADMIN_USERNAME`/`KM_ADMIN_PASSWORD`.

**Gates** (mirroring Traccar's `UserResource.add` branch structure, read from
their source):

- `webservice.registration_enabled` — self-registration of local accounts
  (Traccar's server `registration` flag; `KM_REGISTRATION` env is the
  fallback until removed).
- `webservice.oidc_auto_enable` — default **off** = approval mode: new OIDC
  accounts arrive `disabled`, an admin enables them under Users (pending
  count badges the sidebar). The whitelist is `km_users` itself — no parallel
  list. Returning logins never modify `disabled`, so admin decisions stick.

## Access control

Authorisation is **rights-based, never path-based** — no admin URL namespace;
each endpoint enforces its requirement in code (`security/permissions.ts`,
the single PermissionsService). The isolation unit is the **device**;
`km_device_access` is the sole source of "who sees what".

| Path                                     | Enforcement                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| MVT tiles, trip replay                   | grant set intersected in SQL / explicit check                                                                                              |
| device list, consent toggles             | grant join / `requireDeviceAccess`                                                                                                         |
| live WebSocket                           | relay forwards the user's own Traccar token — Traccar scopes the stream                                                                    |
| worker data APIs                         | **the webservice is the only door**: worker ports stay docker-network-only; proxies inject the session-derived scope (`X-Allowed-Devices`) |
| settings / jobs / schedules / users CRUD | admin-only, audited                                                                                                                        |

Per-device **processing consent** gates which devices feed the h3 and
analytics pipelines (opt-in; opt-out purges that device's derived rows).
Known, deliberate exception: the h3 heatmap is **communal at read time** —
stored per device (purgeable) but aggregated across all opted-in devices for
every viewer. Consent gates contribution, not reads.

## Traccar patterns: adopted and rejected

Adopted (verified against Traccar source, not docs): account expiration
(`Disableable.checkDisabled` semantics — checked at login and per session),
audit log (`LogAction` set), first-user-admin + registration gate
(`UserResource.add`), the user/device table split, rights-in-code instead of
privileged namespaces (no "admin" exists anywhere in Traccar's tree).

Rejected: Traccar's password hashing (PBKDF2-SHA1, 1000 iterations — KalaMaps
uses Node scrypt), password-reset-by-email, the manager tier
(`userLimit`/`ManagedUser`), TOTP 2FA. Prepared but unwired: `readonly` and
`service` (worker accounts) flags on `km_users`.

## Open points

- A user approved in approval mode must log in again — no notification.
- A side-branch data API is still host-published without the scope proxy — the
  one open violation of "webservice is the only door" (see the
  [service contracts](contracts.html), fix assigned to the
  mobista compose).
- Read-side scoping for the h3 heatmap is a product decision, not built.
- Deploying this branch invalidates all pre-existing sessions (the Traccar
  token no longer grants identity).
