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
- [Service Contracts](contracts.html) — DB DDL, HTTP API, LISTEN/NOTIFY, job kinds, per-device consent
- [Pipeline Coordination](pipeline-coordination.html) — task model hierarchy, loading (single forward sweep), despike-in-loader, consumer watermarks
- [Pipeline Lifecycle](pipeline-lifecycle.html) — bootstrap → rolling buffer, processing hierarchy, reprocessing friction (authoritative end-to-end model)
- [Auth / Loader-Credential / Multi-Server](auth-loader-multiserver.html) — local-floor identity, OIDC + per-server creds in DB, the loader's read-only service token, `km_positions` composite multi-server keying
- [Loader & Control Plane (current)](loader-control-plane.html) — the redefined loader I/O, three-plane split + authz invariant, lean control-plane tables (jobs-as-log, no `km_loader_state`/`km_workers`/NOTIFY), in-process `/health` liveness
