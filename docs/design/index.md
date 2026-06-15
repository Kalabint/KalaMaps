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
- [Pipeline Coordination](pipeline-coordination.html) — task model hierarchy, seeding (two-edge cursor), despike-in-loader, consumer watermarks
- [Pipeline Lifecycle](pipeline-lifecycle.html) — bootstrap → rolling buffer, processing hierarchy, reprocessing friction (authoritative end-to-end model)
