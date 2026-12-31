---
title: Auth / Loader-Credential / Multi-Server
parent: Design
nav_order: 5
---

# Auth / Loader-Credential / Multi-Server-Keying decisions

Why identity, connection storage, the loader's Traccar credential and the server key are
as they are. As built: [identity & access](identity-and-access.html),
[loader & control plane](loader-control-plane.html).

## Authentication

**Local accounts are the floor, OIDC is optional.** Authentication through Traccar alone
makes it a hard runtime identity dependency; a proxy of Traccar's `/api/users` deepens the
coupling and cannot serve local users. OIDC config stored in the database also rules out an
OIDC-only design: the first admin could not log in to configure it.

**There is no "disable local login, OIDC only" mode.** It would put all lockout risk on the
stored OIDC config, the thing most likely to be what broke. Its value is policy purity.

**The admin-lockout guard stays narrow.** The Users page refuses to demote, disable or
delete your own account. It does not catch a sole admin setting their own expiry into the
past, or that combined with one admin disabling another. Both are undone by one SQL
`UPDATE`, which whoever operates this can do. If ever wanted: assert that at least one
enabled, unexpired admin remains before a disable, demotion, expiry or deletion.

## One `km_connections` table

One row per external system, roles by nullable column: the data-source role (`api_url`,
`service_token`) and the identity-provider role (`oidc_*`, `oidc_enabled`); `internal_base`
serves both. Traccar fills both, an IdP such as Authentik only the second. No role flag.

- **The split is internal against external**, not by credential family: `km_settings` holds
  what KalaMaps owns, this table the systems it talks to. Two tables (data sources, IdPs)
  would make the common case, Traccar in both roles, two linked rows.
- **In the database, not `.env`,** so that connections can be set up in the UI at run time.
  For OIDC the `.env` values still apply while no row has OIDC enabled.
- The loader uses rows with `api_url`, `service_token` and `enabled`; OIDC login the first
  row with `oidc_enabled`, an issuer and a client id. There is no provider picker until a
  second IdP is real.
- **Secrets are stored in plain text** and never returned by the API. Encryption (AES-256-GCM
  with one key in `.env`, shared with the loader) would keep a database dump from disclosing
  them; not worth the moving part on one self-hosted instance.
- **A write to a connection clears the OIDC discovery cache,** else an edit would need a
  restart.

## Loader Traccar credential

- **A Traccar administrator's token**, made on Traccar's token page: an administrator sees
  every device and can list users, which Sync and the automatic user round need. It is full Traccar admin, so treat the
  database and its dumps accordingly.
- **Not minted through OIDC:** such a token is as short-lived as the OIDC session, and the
  loader runs around the clock.
- **The expiry is chosen when the token is made** (Traccar's default is one week); the
  connection runs until then. Revoking it in Traccar is the kill switch.
- REST calls send `Authorization: Bearer`; the live WebSocket passes `?token=`.

## Multi-server keying

Traccar's `deviceid` and position `id` are per-instance sequences, so row identity includes
the server. **Composite natural key, no surrogate:** a surrogate device id would only
protect history across a change of `server_id` or a move of a device between instances,
which for one owner is rare to never, and would cost a translation layer everywhere. The
cheaper safeguard: keep `server_id` stable (do not delete and add a server again). A
`server_id` column outside the keys would be the worst outcome: it looks ready and mixes
servers silently.

```
km_devices        PK (server_id, device_id)
km_positions      PK (server_id, deviceid, id)    -- id = raw Traccar position id
km_loader_state   PK (server_id, deviceid)
km_pruner_state   PK (server_id, deviceid)
km_pruned         PK (server_id, deviceid, id)
km_device_access  grants carry (server_id, device_id)
```

Authorised scope and the MVT `WHERE` match `(server_id, device_id)` pairs. The multi-server
key spans the archive; a session's live socket follows one Traccar server
([identity & access](identity-and-access.html#access-control)).
