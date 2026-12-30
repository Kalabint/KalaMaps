---
title: Route ETA
parent: Design
---

# Which cells price a route

`/route-eta` (`future_position_stats/bp_route_eta.py`) adds up, along the route, metres divided by the historical speed of the cell they lie in.

- **No segment is priced by its first vertex.** A router puts its vertices at bends and junctions; the vertex's own cell often holds the waiting there, and priced the whole road after it. A segment is cut into pieces of 100 m at most, each priced by the cell in its middle.
- **100 m, not every cell.** Against 10, 25, 50 and 200 m the median size of the error moves within 11.0 to 13.0 % (real) and 8.0 to 9.2 % (simulated), with no order to it; the time grows with the cells read.
- **The reads:** which cells have rows at all, their direction bins, one primary-key probe per cell for the three tiers, then the holes earlier passes jumped (`jumped_runs`, priced at their median speed before any filling). A join of the cell list to `km_h3_agg` per tier is planned as a scan of the table once a route has thousands of cells.
- **Bins of one cell stand for its res-7 parent** (`dir_bins.pairs`): `km_dir_bins` is geometry at about 0.1 ms a cell. Near an edge of H3's icosahedron, or within 0.1 deg of a bearing where the pick changes, the cell's own are read. Same picks as per cell on 1.4 million route pieces and 466,020 random bearings.
- **The floor of 10 fixes per cell stays.** A floor of 1 looks far better on drives the statistics hold, and is no better with the drive's own share taken out: it was the drive pricing itself.
- **Without `osrm_duration_s`** a route with hardly any history is priced at the mean of the few cells that have some, often parking: the figure can be several times too long. The map always sends it.

## Measured

Drives already driven, their kept fixes thinned to 5 m as the route, priced at the hour they started; error = predicted time against driven time, no OSRM fallback. Up to 40 drives per device of the last 90 days. Time: the endpoint's function with its database reads, best of 5.

|                          | real, before | real, after  | simulated, before | simulated, after |
| ------------------------ | ------------ | ------------ | ----------------- | ---------------- |
| drives priced            | 214          | 212          | 158               | 157              |
| median error             | +4.7 %       | -0.7 %       | +5.7 %            | -3.5 %           |
| 5 to 95 %                | -40 to +94 % | -47 to +48 % | -35 to +62 %      | -37 to +14 %     |
| median size of the error | 16.0 %       | 11.6 %       | 15.6 %            | 8.0 %            |
| time, all routes         | 16.0 s       | 6.3 s        | 2.1 s             | 2.1 s            |
| time, median route       | 25 ms        | 10 ms        | 8 ms              | 7 ms             |

- **Short routes can take up to 12 ms longer** than before, where they are cut into more cells than they have vertices.
- **The statistics hold the drive itself.** On every third drive with its own share taken out, the median size of the error is 16.6 % before and 10.3 % after (real), 13.4 % and 7.3 % (simulated).
- **Still wrong:** drives with long waits come out short, more than before (those averaging under 30 km/h by 18 and 17 % in the median): the waiting priced at junction vertices made up for some of it. Routes with hardly any history come out long.
