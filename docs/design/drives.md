---
title: Drives
parent: Design
---

# Where a drive begins and ends

One statement cuts for Drives, Pulse, Review and the routine tiles (`TRIP_CTE`, `storage/pulse.ts`), on read, from `km_pruned`. Nothing is stored, so a change applies to all of history.

- **A silence of 15 min** ends a drive, for every device.
- **A tracker with ignition** also ends it where the ignition was off 60 s or more before it is on again. Shorter off stretches are restarts, stalls or a flickering line: at 45 s, 13 more drives of 1,205 came out in two.
- **Its silent stand counts as off:** 420 s or more between two kept rows at most 20 m apart. The pruner often keeps no row with the ignition off, so the pair is all there is.
- **Start and end** are the first and last row that is neither a dwell bead nor has the ignition off.
- **A drive goes somewhere:** 200 m from its start (`MIN_TRIP_EXTENT_M`).

The point-and-trip walk (`/extent`, `gap_s`) knows silences only.

## Measured

Truth: ignition on in the raw fixes (off stretches under 60 s joined), 90 days per device, six real car trackers and the four simulated people. A start or end is off beyond 1 min of the window between ignition and movement.

| | real, before | real, after | simulated, before | simulated, after |
|---|---|---|---|---|
| true drives | 1205 | | 813 | |
| listed | 742 | 1072 | 614 | 762 |
| swallowed by a neighbour | 467 | 153 | 201 | 61 |
| cut in two | 2 | 9 | 1 | 8 |
| start off | 76 of 735 | 35 of 1051 | 24 of 612 | 6 of 752 |
| end off | 117 of 735 | 27 of 1051 | 14 of 612 | 6 of 752 |

- **The rest of the swallowed drives** are stops under 7 min of which `km_pruned` keeps no row with the ignition off. Keeping the rows where the ignition changes is the pruner's part, and would reach only what it prunes from then on.
- **The new cuts** are mostly long waits with the engine running, which the kept rows cannot tell from a stop.
- **Without ignition** (phones) nothing changes and nothing is measured: there is no truth for them.
