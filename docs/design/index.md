---
title: Design
nav_order: 8
has_children: true
---

# Design documents

Living design records: decided principles, contracts between components,
and evaluations that ended in a decision. The [roadmap](../roadmap.html)
says what comes next; these say how and why.

- [Architecture & Pruner Plan](architecture-plan.html): the decided principles (service split, one DB, regenerable vs precious), pruner algorithm overview
- [Service Contracts](contracts.html): control-plane semantics (settings/jobs/workers, claim protocol), pruner contract, d_log2/t_log2, HTTP face (job kinds, consent, no-OpenAPI decision)
- [Pipeline Lifecycle](pipeline-lifecycle.html): bootstrap → rolling buffer, processing hierarchy, reprocessing friction (authoritative end-to-end model)
- [Loader & Control Plane (current)](loader-control-plane.html): loader I/O, three-plane split + authz invariant, the control-plane table roster, cursor design, decision appendix (fixtime-master ordering, reports/summary probe, latency floor)
- [Auth / Loader-Credential / Multi-Server](auth-loader-multiserver.html): decision record: OIDC + per-server creds in DB, the loader's service token, composite multi-server keying
- [Identity & Access](identity-and-access.html): as-built identity model, login gates, where device access is enforced
- [H3 light / heavy mode](h3-light-heavy-mode.html): mode semantics and switch algorithm, count-vs-dwell (n/t) weighting
- [Track LOD viewport patches](track-lod-viewport-patches.html): trip-replay/tripshare refinement: bbox+zoom fetch unit, bounded patch cache over the coarse skeleton, why the time-window scheme couldn't serve corridors
- [Reachability flood benchmark](reachability-flood-bench.html): `/api/reachability` before/after — the batched-pop Dijkstra defect, the `km_h3_agg_by_dir` index shape, and why coarse-first / fast-skeleton-first search was rejected
- [OsmAnd ingest](osmand-ingest.html): phones/trackers into `km_positions` without Traccar; Traccar-parity protocol, id = epoch ms, 200 only after commit, auto-registration as disabled and capped; receiver in the webservice, housekeeping in the loader
- [Track import](track-import.html): the webservice stores the files, the loader checks and loads them into any device that keeps everything, one file can be taken out again
- [Pulse widgets](pulse-widgets.html): the Pulse Device tab as per-user widgets: one file and definition per widget, the registry, the column layout (list order kept, a computed split that stays put), drag and drop and widths, the `pulseWidgets` layout pref and its resolution, `needs` and query gating
- [LOD tier ladder](lod-tier-ladder.html): `km_tiers` keyed by `log2(distance_m)`, one tier per zoom, what inserting a tier costs, why a tier row must hold rows
- [Route ETA](route-eta.html): which cells price a route, and the measured error on drives already driven
- [Path prediction](path-prediction.html): `/predict-path` reads the way ahead off earlier drives through the spot, with a share for each way, and walks the `km_h3_agg` flow field only where nobody drove: the measured comparison, matching, shares, limits of the read; the walk's fixed-distance steps, mode scoring, dwell-speed gate, tile cache
- [Path prediction](path-prediction.html): `/predict-path` as a walk over the `km_h3_agg` flow field: fixed-distance steps, mode scoring, the dwell-speed gate, tile cache
- [Drives](drives.html): where one drive ends and the next begins, and the measured error against ignition
- [Places](places.html): the user's named places: whose they are, the one rule for which place a point is in, what sharing shows
- [Messages](messages.html): arrives, leaves, silent, battery: where the rules are evaluated and why, when they fire, what is sent
- [Sharing a position](sharing.html): who may make a share link, who is answered what, what the switches leave out
- [Drive picture](drive-picture.html): the shareable picture of one drive: drawn in the browser, what it carries, where the line breaks
- [Review](review.html): a month or a year of one device: which figures, what the period before must cover, month-wise reads, counted ways, what its picture hides
- [Traffic flow](traffic-flow.html): the Traffic map's moving streams: what counts as traffic, the walk over the direction modes, particles drawn without per-frame work
- [Track direction](track-direction.html): the chevrons and end marks of a drawn drive: spacing, stability under pans and patches, where there are none
- [Map look](map-look.html): the dark base map made from the one style, what follows the mode, the casings and the tools' darkening on it

Retired designs (dev sim, trip-replay worker, pipeline-coordination drafts,
data-and-viz) live in git history; their surviving decisions were folded into
the docs above.
