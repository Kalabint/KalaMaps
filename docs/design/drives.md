---
title: Drives
parent: Design
---

# Where a drive begins and ends

One statement cuts for Drives, Pulse, Review and the routine tiles (`TRIP_CTE`, `storage/pulse.ts`), on read, from `km_pruned`. What is stored of finished days answers only for the code that made it (see "Kept"), so a change applies to all of history.

- **A silence of 15 min** ends a drive, for every device. The three figures of this page that are settings (this silence, the 200 m and the 5 min of a stand, `webservice.trip_gap_min`, `min_trip_m`, `stop_min`) stand here at their defaults; a change makes all drives anew, but the traffic statistics keep 15 min (`km_h3_jumps_set`).
- **Within a drive every fix is joined to the next** (`droveOn`, `shared/trips.ts`), a tunnel as a
  straight line: the drive picture, drive chart, Review map, passes and the way ahead. Wild fixes
  are the despiker's to remove. Against the odometer on simulated cars, a bound on the speed over
  the chord cut 4 of 14 drives through one motorway tunnel (a held position jumps at the far end) and no wild fix.
- **A tracker with ignition** also ends it where the ignition was off 60 s or more before it is on again. Shorter off stretches are restarts, stalls or a flickering line: at 45 s, 13 more drives of 1,205 came out in two.
- **Its silent stand counts as off:** 420 s or more between two kept rows at most 20 m apart. The pruner often keeps no row with the ignition off, so the pair is all there is.
- **Without ignition a stay ends it too** (`STAY_M`): a phone goes on reporting where it lies, so no silence says that it has arrived. It stays from the minute on whose next quarter of an hour scatters less than 40 m (root mean square, minute by minute) about its middle, with that minute among them. Before a silence 5 min of it are enough. A quarter of an hour at one place thus parts two drives whether the phone falls silent there or not; a shorter stop does not.
- **Start and end** are the first and last row that is neither a dwell bead nor has the ignition off below 3 km/h; next to a stay, the place of the stay. A tracker can report its ignition off while it drives on.
- **A drive goes somewhere:** 200 m from its start (`MIN_TRIP_EXTENT_M`).

## Kept

Of finished days, the drives (drive list, routine tiles, places map, Pulse) and what Pulse adds up are computed once and stored in `km_kept_days` (`storage/keptDays.ts`, read by `storage/keptTrips.ts`), one row per device, kind and part of a day: the first reader writes it, a restart keeps it. It may be emptied at any time. Review reads the same rows ([Review](review.html), "Reads").

- **A part is closed** once its end is 30 min old. No value in memory stands beside the table.
- **What a stored value answers for,** checked on every use, or it is made again and replaced:
  - the same rows: per part the row before it, the number of rows and the sum of their times' hashes, so an import, a deletion, a late backlog or a jump check that drops rows shows at the next load;
  - the same code and rules: a hash of the four statements, their constants and the three drive settings (and `FORMAT`, raised by hand when `keptTrips.ts` shapes a value differently);
  - no `pruner.reprune` or `backfill` job of its device and range that finished after its stamp was taken, or runs: that is what sees a rewrite keeping every time (an import taken out and another put in), also one run while no web service was up. Read in the same statement, so `km_jobs` rows must not be pruned.
- **The stamp** comes with the cuts, in one statement, from `km_pruned_fix_idx`; the stored values of all parts and kinds come in a second. No writer rewrites what a figure reads without a job: the figures read `km_pruned` only, a change to the spike flags of stored positions (`loader.recheck`) queues a `pruner.backfill`, and what the pruner rewrites in place (tiers, skip credit, notes) no drive or Pulse figure reads.
- **Its price,** on real data over 63 days: median 44 ms, worst device 259 ms (without the stamp 18 and 35 ms for the cuts alone). One statement per server and request, for all its devices.
- **Not from `km_device_hour_cells`:** it trails `km_pruned`, covers opted-in devices only, and a fix more in an hour and cell already logged leaves it as it was.
- **A deleted device** loses its rows with the deletion, and a read still running writes none.
- **Failures:** a store that cannot be read or written costs time, not the answer. Two readers of one part write the same; the one whose stamp is older never replaces the younger.
- **Head parts:** the part that starts a window begins where the caller says. One is stored per cut, so asking for other starts replaces it and the table does not grow with them.
- **Per server and device, never per user.** Rights are checked before; names of places are applied after. Drives are kept without their day, so two time zones share them.
- **Cut at silences:** a window is cut at the first run of each UTC day that follows 15 min of silence, so no drive crosses a cut, and a part read from the one row before it (the ignition as it was left) gives what the whole window gives; never from a row before the window, on whose day the first row would count. A block of fixed hours cannot: runs of 13 h without such a silence occur. A day without a cut joins its neighbour.
- **Only what ends at a cut is kept.** The part after the last cut is read on every request.
- **A day, not a month:** what is not held is read in one statement whatever its length, so a shorter block costs no statements, and the open part stays small (the last day 16 to 38 ms, the last 7 days up to 223 ms on real data).
- **A long read goes in pieces** of at most 90 days, two at a time, each stored as it arrives, so that none meets the statement limit and a retry reads only the rest. A busy device over several years: 24 s on first load in 41 statements, the longest 3.9 s; loaded again 0.8 s, nearly all of it the stamp. One statement for it took 43 s. All devices over a year: 12 to 17 s, then 0.9 s.
- **Two rows of one time** have no order among themselves, so a drive starting on such a pair can take either position (seen twice in 4859 drives, about 10 m apart).
- **Size:** about 0.8 kB a row on average; one car over five years has 1,925 rows of drives (1.0 MB of values). Six cars over five years with all four kinds of every day would be about 36 MB (extrapolated).
- **Pulse adds up:** rows, moving time, speed bands (sums, as whole microseconds), last fix (a maximum) and the series (metres per 5 min, a slot over a cut has two shares). They are kept per quarter hour, which every zone's day is a whole number of; a day's distance and drive count come from the kept drives, which count on the day they start. A part's first row still belongs to the day of the row before it.
- **Not added up:** cells explored (a set over all history, read from `km_device_hour_cells`) and the live tail.
- **What is not kept is read side by side:** drives, series and the rows' sums are three statements, so a first load takes as long as the slowest. The series cuts the drives a second time, only for parts it does not hold.
- **The list of all devices** keeps its own value (rows, last fix, each drive's start and metres) and reads nothing for a device whose parts hold no row.
- **After a restart,** one simulated car of five years, 2.6 M rows, web service on 1 CPU (medians of 5): places over all time 1.2 s against 10.6 s computed, a year of drive lists 0.6 against 3.5 s, routine tiles 0.4 against 1.0 s. The first reader of all pays about 0.3 s more on the long ones for the writes. A second load reads the table where memory would have answered: places 0.65 against 0.47 s.

## What counts as driven

Distance is that of the drives, everywhere Pulse shows it (`driveCte`): a day's km is the sum of the drives that start on it, and a day moves when it has one.

- **Not the chord across a silence.** Nothing tells a car carried or driven unrecorded from data that starts over elsewhere.
- **Not a run that gets nowhere.** It never leaves 200 m, so a walk that does is a drive already. What adds up inside is mostly jitter: one run had 45 km in under 4 min.
- **The live tail** has no drives yet: it leaves out silences and fixes under 3 km/h.

Measured over 180 days, all devices, real data, 909 device-days, a day "differing" by more than 2 % and 1 km from the sum of its drives:

| km of a day counted as      | total km | differing days     |
| --------------------------- | -------- | ------------------ |
| every chord                 | 97,185   | 227                |
| without silences            | 77,262   | 103                |
| the drives', by segment day | 76,852   | 28 (over midnight) |
| the drives', by start day   | 76,852   | 0                  |

- Of the 20,333 km that are no drive's, 19,818 are chords of 200 m or more across a silence (17,207 in 26 of over 100 km), 409 lie in runs that get nowhere (282 in runs with over 400 m of path) and the rest in shorter silences.
- **Lost with it:** real moves under 200 m, and any real travel inside a silence.
- **Cost.** The drives are cut in every statement that shows distance. Each reads its rows once (`parts`: a second read writes them out in between), and the all-devices list is read a device at a time on four connections. Real data, server medians of 7 alternating runs, before the rule / with it: the list over 31 devices 160 / 171 ms for 7 days and 1,020 / 927 ms for 31; one busy car's page (days, trips, series, speed bands together, 30 days) 823 / 714 ms. The list does about twice the work for it, spread over the connections. One statement for days, trips and series is no faster than the three (817 ms).
- **Four simulated devices** leave four connections nothing to even out: their list takes 133 / 198 ms for 7 days.
- **Trips are partitioned by device alone:** a statement is bound to one server, and the server in the key cost a second sort.

## Opening a drive

- **The same drive everywhere.** A tap on a track, a drive link and a spot's passes give the list's drive around the instant (`queryDriveAt`): the run between two silences is found first, and its drives are read as the list reads them. The run is opened only where the list has no drive (between two of them, or a drive of a single fix), or where `/extent` is asked for another `gap_s`. Opening the whole run instead, over 180 days, all devices, real data, a tap at the middle of 2,595 listed drives gave another window (by over 1 min) for 1,483, and one that held three drives or more for 448.
- **Distance, time and top speed are the list's,** not a sum over `[from, to]`: the list counts the chords of its stands' rows and leaves out speeds of poor accuracy. The drive card, replay, share page and picture take them for any window that is exactly a drive (`queryWindowDrive`). Of 646 drives, a plain sum was off by over 1 % and 100 m for 32, and its top speed by over 1 km/h for 45. Moving time and points are those of the window.
- **The quality is an extra** (`/quality`): the card and track do not wait for it. When it comes after them, the card counts the warnings in its header, so nothing moves.
- **Its corridor is read from 150 points at most** around each sampled fix. Against all points, 320 real drives, 19 devices: the same gap and jitter warnings, 28 corridor warnings for 27; the median offset moves by 2 cm in the median and 36 cm at p90.
- **Scatter is measured on the plane** at the fix's latitude: p90 moves by 5 cm at most, no warning changes.
- **`med` stays materialised** in the gaps statement: inlined it ran over 20 s on a 4 h drive of 14,000 fixes, 70 ms so.

## Alarms

A drive shows the alarms its tracker sent, under the tracker's own names: marks over the speed curve, a counted line above the chart and marks on the track. Nothing is computed from the speed and no list of names or thresholds exists. Successive fixes with one name are one alarm. Marks too near to tell apart are one with a count, as a drive can hold dozens. `?at=<ms>` carries one alarm's instant between the map and Drives.

## Measured

Truth: ignition on in the raw fixes (off stretches under 60 s joined), 90 days per device, six real car trackers and the four simulated people. A start or end is off beyond 1 min of the window between ignition and movement.

|                          | real, before | real, after | simulated, before | simulated, after |
| ------------------------ | ------------ | ----------- | ----------------- | ---------------- |
| true drives              | 1205         |             | 813               |                  |
| listed                   | 742          | 1072        | 614               | 762              |
| swallowed by a neighbour | 467          | 153         | 201               | 61               |
| cut in two               | 2            | 9           | 1                 | 8                |
| start off                | 76 of 735    | 35 of 1051  | 24 of 612         | 6 of 752         |
| end off                  | 117 of 735   | 27 of 1051  | 14 of 612         | 6 of 752         |

- **The pruner keeps the ignition changes** (first fix after a change that holds 60 s). Pruned again from the raw positions with that rule, 1,228 drives are listed for 1,205 true ones, none is swallowed, 10 are cut in two, the start is off in 16 of 1,203 and the end in 20.
- **The new cuts** are mostly long waits with the engine running, which the kept rows cannot tell from a stop.
- **Without ignition** (phones) these rules change nothing. What does is the stay, below.
- **Cost.** Reading the ignition and looking back for the last switch make the statements slower. Server time, one busy device over 31 days, median, real / simulated: trips 602 to 788 / 469 to 615 ms, days 706 to 895 / 543 to 747 ms. A device without ignition pays about 100 ms of it on the trips. The days of all devices over 7 days: 764 to 914 / 378 to 499 ms (the all-devices list reads another statement).

## The stay, measured

180 days, 11 phones: 821 drives become 911, 799 h become 680 h, 30,500 km become 30,355 km. 189 of them end earlier by more than 1 min (median 10, longest 145), 77 come out in two or more, 2 are gone (short walks about a place). The middle drive's average speed goes from 17.0 to 20.2 km/h.

Truth: trackers and simulated people whose ignition is hidden from the statement, against the drives the ignition tells, 180 days.

|                         | cars, without the stay | with | simulated, without | with |
| ----------------------- | ---------------------- | ---- | ------------------ | ---- |
| true drives             | 1657                   |      | 1600               |      |
| listed                  | 1114                   | 1153 | 1293               | 1308 |
| end late by over 5 min  | 46                     | 11   | 8                  | 2    |
| end early by over 5 min | 0                      | 13   | 0                  | 0    |
| cut in pieces           | 0                      | 7    | 0                  | 0    |

- **The early ends** are waits of a quarter of an hour with the engine running.
- **Judged on the minutes** (`pieces`), not on the fixes: windows over every fix took four to six times the statement's time. A start or end is therefore up to a minute off.
- **It looks at one run only,** never past a silence, so a day read in parts gives the drives of the whole.
- **A run that knows its ignition** in any row is left to it.
- **Cost.** Server time, medians of alternating runs, before / with: the busiest phone over 31 days, trips 506 / 575 ms, days 538 / 587 ms, series 493 / 540 ms; the busiest car 844 / 850, 861 / 880 and 793 / 790 ms; the all-devices list 817 / 868 ms for 7 days, 2,670 / 2,804 ms for 31.

## The figures, measured

90 days per device, drives over 500 m. Real: five car trackers, truth the speed of the car's own bus integrated over drives it covers to 97 % (against the odometers of the three that send one it reads 0.4 to 1.9 % low). The tracker's own `odometer` is summed from its positions and `totalDistance` from Traccar's: neither is a truth. Simulated: the four people, truth the planned length of each trip. No phone has a truth.

| distance, error  | n   | median | 90 % range      | sum over all |
| ---------------- | --- | ------ | --------------- | ------------ |
| real             | 538 | +0.8 % | -1.7 to +8.0 %  | +1.1 %       |
| real, under 2 km | 115 | +1.8 % | -2.0 to +18.9 % | +3.7 %       |
| real, over 50 km | 82  | +0.9 % | -0.5 to +2.9 %  | +1.1 %       |
| simulated        | 660 | +0.1 % | -0.9 to +3.7 %  | +0.1 %       |

- **Within what the positions allow** and left alone: on the two cars whose odometer is read on every drive the sum of all drives is 0.8 % and 0.0 % under it. A short drive's error is some 20 m.
- **Days and months** of simulated drives err by +0.2 and +0.1 % in the median; the real ones keep the bus speed's lean, so they add up.
- **Top speed** against the bus: median -3 to +2 km/h per car, 95th percentile 0 to +5.
- **Moving time** takes of the gap before a moving fix at most twice the time its chord needs at the fix's speed (`movingGap`); gaps of 2 s or less are taken whole. Drive card, per car, error against the bus, 9 in 10 drives within: 17.6, 15.5, 4.8, 8.1, 8.1 % before; 4.1, 7.7, 4.6, 3.0, 8.1 % with it. Simulated, against 1 Hz speeds: about 1 % both ways.
- **A window's own chords are not the drive's.** With ignition off no longer setting a moving row aside, the busiest flickering tracker's drives with window and list over 100 m apart went from 35 to 3 of 320, with the same drives and km.
