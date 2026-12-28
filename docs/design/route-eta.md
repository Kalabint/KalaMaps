---
title: Route ETA
parent: Design
---

# Which cells price a route

`/route-eta` (`future_position_stats/bp_route_eta.py`) adds up, along the route, metres divided by the historical speed of the cell they lie in.

- **Every cell a segment crosses is read** (pieces of 10 m at most). A router puts its vertices at bends and junctions; the vertex's own cell often holds the waiting there, and priced the whole road after it.
- **One index probe per cell** sums the three tiers. A join of the cell list to `km_h3_agg` per tier is planned as a scan of the table once a route has thousands of cells.
- **The floor of 10 fixes per cell stays.** A floor of 1 looks far better on drives the statistics hold, and is no better with the drive's own share taken out: it was the drive pricing itself.
- **Without `osrm_duration_s`** a route with hardly any history is priced at the mean of the few cells that have some, often parking: the figure can be several times too long. The map always sends it.

## Measured

Drives already driven, their kept fixes thinned to 5 m as the route, priced at the hour they started; error = predicted time against driven time, no OSRM fallback. Up to 40 drives per device of the last 90 days.

| | real, before | real, after | simulated, before | simulated, after |
|---|---|---|---|---|
| drives priced | 214 | 215 | 158 | 158 |
| median error | +4.7 % | +0.7 % | +5.7 % | -3.6 % |
| 5 to 95 % | -40 to +94 % | -43 to +54 % | -35 to +62 % | -37 to +21 % |
| median size of the error | 16.0 % | 11.9 % | 15.6 % | 8.6 % |

- **The statistics hold the drive itself.** On every third drive with its own share taken out, the median size of the error is 16.6 % before and 12.8 % after (real), 13.4 % and 6.1 % (simulated); with it left in, 18.0 and 12.3, 14.0 and 6.6. At the floor of 10 the drive flatters itself little.
- **Still wrong:** drives with long waits come out short (those averaging under 30 km/h by 14 % in the median); routes with hardly any history come out long.
