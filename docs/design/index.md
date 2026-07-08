---
title: Design
nav_order: 8
has_children: true
---

# Design documents

Living design records: decided principles, contracts between components,
and evaluations that ended in a decision. The [roadmap](../roadmap.html)
says what comes next; these say how and why.

- [Architecture & Pruner Plan](architecture-plan.html) — service split, DB layout, pruner algorithm, rollout
- [Service Contracts](contracts.html) — DB DDL, HTTP API, job kinds, per-device consent (NOTIFY designed but dropped — poll-only)
- [Pipeline Coordination](pipeline-coordination.html) — task model hierarchy, loading (catch-up cursor + keep-up), despike-in-loader, consumer watermarks
- [Pipeline Lifecycle](pipeline-lifecycle.html) — bootstrap → rolling buffer, processing hierarchy, reprocessing friction (authoritative end-to-end model)
- [Auth / Loader-Credential / Multi-Server](auth-loader-multiserver.html) — local-floor identity, OIDC + per-server creds in DB, the loader's read-only service token, `km_positions` composite multi-server keying
- [Loader & Control Plane (current)](loader-control-plane.html) — the redefined loader I/O, three-plane split + authz invariant, lean control-plane tables (jobs-as-log; `km_loader_state` kept with a derived backward edge; `km_workers` heartbeat liveness; poll-only, no NOTIFY)
