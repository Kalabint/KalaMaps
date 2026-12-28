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

## What counts as driven

Distance is that of the drives, everywhere Pulse shows it (`driveCte`): a day's km is the sum of the drives that start on it, and a day moves when it has one.

- **Not the chord across a silence.** Nothing tells a car carried or driven unrecorded from data that starts over elsewhere.
- **Not a run that gets nowhere.** It never leaves 200 m, so a walk that does is a drive already. What adds up inside is mostly jitter: one run had 45 km in under 4 min.
- **The live tail** has no drives yet: it leaves out silences and fixes under 3 km/h.

Measured over 180 days, all devices, real data, 909 device-days, a day "differing" by more than 2 % and 1 km from the sum of its drives:

| km of a day counted as | total km | differing days |
|---|---|---|
| every chord | 97,185 | 227 |
| without silences | 77,262 | 103 |
| the drives', by segment day | 76,852 | 28 (over midnight) |
| the drives', by start day | 76,852 | 0 |

- Of the 20,333 km that are no drive's, 19,818 are chords of 200 m or more across a silence (17,207 in 26 of over 100 km), 409 lie in runs that get nowhere (282 in runs with over 400 m of path) and the rest in shorter silences.
- **Lost with it:** real moves under 200 m, and any real travel inside a silence.
- **Cost.** The drives are cut in every statement that shows distance. Each reads its rows once (`parts`: a second read writes them out in between), and the all-devices list is read a device at a time on four connections. Real data, server medians of 7 alternating runs, before the rule / with it: the list over 31 devices 160 / 171 ms for 7 days and 1,020 / 927 ms for 31; one busy car's page (days, trips, series, speed bands together, 30 days) 823 / 714 ms. The list does about twice the work for it, spread over the connections. One statement for days, trips and series is no faster than the three (817 ms).
- **Four simulated devices** leave four connections nothing to even out: their list takes 133 / 198 ms for 7 days.
- **Trips are partitioned by device alone:** a statement is bound to one server, and the server in the key cost a second sort.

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

- **The pruner keeps the ignition changes** (first fix after a change that holds 60 s). Pruned again from the raw positions with that rule, 1,228 drives are listed for 1,205 true ones, none is swallowed, 10 are cut in two, the start is off in 16 of 1,203 and the end in 20. It reaches only what is pruned from then on; in what is stored, 153 stay swallowed.
- **The new cuts** are mostly long waits with the engine running, which the kept rows cannot tell from a stop.
- **Without ignition** (phones) nothing changes and nothing is measured: there is no truth for them.
- **Cost.** Reading the ignition and looking back for the last switch make the statements slower. Server time, one busy device over 31 days, median, real / simulated: trips 602 to 788 / 469 to 615 ms, days 706 to 895 / 543 to 747 ms. A device without ignition pays about 100 ms of it on the trips. The days of all devices over 7 days: 764 to 914 / 378 to 499 ms (the all-devices list reads another statement).
