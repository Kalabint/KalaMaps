---
title: Path prediction
parent: Design
nav_order: 11
---

# Forward path prediction (`/predict-path`)

What the on-map "future path" line is. Two ways to answer, asked in this order:

1. **The driven way**: which earlier drives of the caller's devices came past here in this
   direction, and where did they go on? The answer is one of those tracks, with the share of the
   drives still on it at each point.
2. **The statistics**: a walk forward along the flow field in `km_h3_agg`, where nobody drove here
   before, or reading the drives takes over a second.

The statistics score each next cell by itself; nothing in them says that a car ever went from this
cell to that one, so at a side road or a hairpin the walk jumps to the busy road beside it. A real
track is always on the road.

- `kalaMaps_webservice/src/lib/server/storage/passes.ts` (`queryPassTracks`): the earlier drives.
- `kalaMaps_webservice/src/lib/server/drivenWay.ts`: the way read off them. Pure.
- `kalaMaps_webservice/src/lib/utils/future_path.js`: holds the answer in the page.
- `future_position_stats/path_integrator.py` (the walk, pure), `flow_field.py` (the `km_h3_agg` read
  layer, res-12 flow in res-8 tiles, cached in-process), `bp_predict_path.py` (HTTP shape).

## Measured

3,401 moments of driving (10 km/h and more, one every 90 s or so) of 9 devices, on every other day
of 36, 120 s ahead, from what was known before that drive began. The constants were chosen on the
days between. "Leaves" is more than 30 m beside the road that was then driven, before the place the
car had reached; "right" is neither leaving it nor giving up before.

|                                                             | driven, else statistics | statistics alone     |
| ----------------------------------------------------------- | ----------------------- | -------------------- |
| moments with an answer                                      | 91.6 % driven           | 96.4 %               |
| leaves the road by 30 / 60 / 120 s                          | 9.0 / 13.6 / 20.9 %     | 14.9 / 23.8 / 36.3 % |
| right to 60 / 120 s                                         | 82.2 / 74.4 %           | 71.2 / 57.7 %        |
| across the road at 60 s, median / p90                       | 4 / 84 m                | 7 / 207 m            |
| across the road at 120 s, median / p90                      | 5 / 341 m               | 10 / 607 m           |
| right to 120 s, first 500 m after a main road (n = 119)     | 62.2 %                  | 43.7 %               |
| right to 120 s, over 120 deg of turn within 150 m (n = 689) | 55.3 %                  | 12.8 %               |
| right to 120 s, a parallel road within 100 m (n = 704)      | 76.7 %                  | 45.5 %               |
| right to 120 s, none of the three (n = 2,150)               | 78.5 %                  | 71.4 %               |

The statistics hold the test drives themselves, which flatters them where few drove. The walk
rebuilt from `km_pruned` without the test drive (1,800 of the moments; bins of 30 deg, the cell's
mean pace) is right to 120 s in 53.7 % against 57.7 % as served; the driven way, with that walk where
it has no answer, in 71.4 % of the same moments. On roads nobody had driven
(117 moments of the tuning half) it is right in 2 %; as served it scores 52 % there, which is the
test drive or a later one. The statistics were asked for the hour of asking, not for that of the
drive, which can have cost them some accuracy.

The pace is about equal: where both are on the road, the place at 60 s is off by 65 m against 75 m
(median; p90 297 against 282 m), at 120 s by 135 m against 155 m (p90 604 against 606 m).

The high shares are honest, the low ones say too little: at 120 s ways given 95 % came true in 95 %,
85 % in 87 %, 75 % in 85 %, 66 % in 65 %, but 25 % in 49 %. The main way or one of the others is
right to 120 s in 87 % of the driven answers, the main way alone in 79 %. These figures are of drives
ending at a stand of 5 minutes only; what ["Where a way ends"](#where-a-way-ends) changes in them is
measured there.

## The driven way

**Matching.** The passes of `/api/passes`, by the same SQL: on the segment between two fixes, not on
the fixes, within 25 m and 45 deg of the car's direction. That comes from the car's own last 20 to
60 m, since some trackers report course 0 for "none".

**The way the car came decides between two roads side by side.** A drive must have shared the car's
last 300 m; when fewer than two did, any drive counts. Longer stretches (1 and 3 km) were measured
and add nothing.

**Only a trip is a way.** A track counts only if it gets `MIN_TRIP_EXTENT_M` away from the spot,
before or after (the rule for a trip in `trips.ts`), since a phone lying near the road gives a
zigzag. Measured on 1,500 moments of 24 days, both rules on the same tracks: on the 1,429 moments of
a real trip, right to 120 s in 76.5 % against 76.7 % without the rule (0 gained, 3 lost); for the 71
moments of a device that stays within 200 m, a zigzag was among the ways shown in 11 answers instead
of 48.

**One real track, never a mean.** Every drive is resampled to 25 m steps and followed beside a
candidate; it has parted when it is over 20 m away for two steps. The answer is the track the others
stayed on longest (the largest sum of its shares), which is the largest expected distance on the
right road. Up to two others with a share of 10 % follow by the same rule.

**Shares survive lost tracks.** A drive whose data stop while it is on the way leaves the count
instead of counting as gone (Kaplan-Meier). One that ended (below) does count, and its share with
it. Half a drive of unknown opinion is added, so that one drive alone says 67 %.

**A drive of the same car, and one at the same hour, count ten times.** On the tuning half
(2,275 answers, 80 drives) the share of forecasts that leave the road by 120 s falls by 0.7 points
with the first alone, 1.0 with the second and 1.5 with both; 80 drives instead of 40 give another
0.4. A half-life on the age of a drive changed nothing beyond chance.

**One drive is enough.** Against the walk without the test drive, on the tuning half, right to
120 s: 53 % against 37 % with one drive, 58 against 42 with two, 59 against 41 with four or five.

**No mix.** The driven way gives up before the horizon in under 1 % of the moments, so there is
nothing for the statistics to add beyond its end.

**Pace** is the drives' own paces, step by step, averaged without the fastest and slowest three
tenths, times how the car compares with them now; that ratio fades over 20 s.

### Where a way ends

A drive on the way ends at the first of:

- **A stand** of `stop_min` (5 min) within 150 m.
- **The turn:** it comes back within 20 m of its own way, the other way, for 75 m or more. Whoever
  drives in and out again had a goal there, however short the stay. The last 75 m up to the car are
  compared as well, so a turn just ahead is seen. A hairpin's legs and a loop round a block part
  sooner.

The manoeuvring about such an end (within 50 m) is cut off: without it the line can end in a zigzag,
and the figures below differ by no more than 3 lines. **The line stops** once more than half of the drives, by weight, have
stopped on it.

No mark is drawn at the end: where the line stops at a named end, the car stopped within 60 m of it in
52 %, against 71 % said, and no better from 80 % said on. `ends` stays a hint in the answer.

**The drives list's rule is not used** (ignition off for 60 s, [Drives](drives.html)). Cutting the
tracks read by it, with all else alike (a turn of 100 m), left 211 wrong lines in the measure below
against 205, and reading the ignition took the statement from 29 / 122 ms to 59 / 214 ms (median /
p95).

Measured on the 3,348 moments of driving of the report half (18 days, 10 devices; constants chosen on
2,397 moments of the other days), 120 s ahead. The car "stopped" where its ignition was off for 60 s,
where it stood for 5 minutes without one, or where it turned back for 100 m. "Runs on" is a line more
than 60 m past that place; "stops short" a line ending before the horizon with the car going 60 m
further.

|                                    | stand of 5 min only | as above      |
| ---------------------------------- | ------------------- | ------------- |
| moments with a driven answer       | 3,042               | 3,040         |
| runs on past the stop (409 stops)  | 254                 | 158           |
| stops short of where the car drove | 12                  | 46            |
| both                               | 266                 | 204           |
| ends within 60 m of the stop       | 60                  | 159           |
| right to 60 / 120 s                | 83.7 / 75.7 %       | 83.9 / 75.5 % |
| leaves the road by 60 / 120 s      | 16.1 / 23.6 %       | 15.1 / 22.5 % |

With the turns left out of what counts as stopped, both together are 253 and 203. Without the half
that stops the line they are 250, without the turn 217. A turn of 75 or 100 m did alike on the half
for choosing, one of 50 m worse.

The statement is unchanged; the walk through the tracks takes 3 / 32 ms against 2 / 24.

The statistics walk has no drive to follow back out, and knows no end either: it goes on as long as
some traffic ahead agrees with its heading.

**What bounds the read.** Candidates come from the 64 m tier (`km_pruned_geom_d6_i`: place, device
and time in one index), the newest 400 visits and 80 drives, 720 fixes each. The last 400 days are
read first and the whole archive only when they hold fewer than 10 drives: same accuracy, and the
busiest spots would otherwise sort years of fixes. The read stops when the client goes away.

Milliseconds to the answer, median / p95, both ways asked in turn on a busy machine (load 50);
"again" is the same question repeated, with the tiles of the statistics cached:

|                         | driven    | statistics  |
| ----------------------- | --------- | ----------- |
| 300 moments, first      | 82 / 248  | 225 / 911   |
| 300 moments, again      | 72 / 253  | 109 / 948   |
| 12 busiest spots, first | 220 / 359 | 160 / 1,058 |
| 12 busiest spots, again | 202 / 309 | 134 / 1,110 |

Of the driven answer 6 / 65 ms are the walk through the tracks, in the webservice's own process.

**Holding the answer.** The page cuts off what is behind the car and asks again when the car is
35 m beside the way, half of its time is used up, or a fork is three steps behind; never sooner
than 50 m after the last question. Over 40 whole drives of the report half (682 km, archive fixes)
that is 1.8 questions per km against 15.3 for one every 50 m, and the car was more than 35 m off the line
shown at 0.5 % of the fixes. Drives of the last trip gap (15 min) are left out: the running one, and
any car beside it, have no "after" yet.

**The way at hand and the line drawn differ.** While /map shows the route strip (1 km ahead), 2 km
of way are held: the page asks for 3 km (`reach`), and again once less than 2 km are left (a way
that ends before that, once half of it is behind). `reach` is in metres because a stand, a platform
or a red light, uses up seconds and no road. The way near the car is chosen over the horizon
alone, so asking for more turns nothing. A later answer that runs within 30 m of the held one keeps
the held geometry and only adds to the far end: another of the earlier drives lies a few metres
off, and the line would shift with every question. The map draws 90 s of what is held, about the
middle of what a 120 s answer asked at half time left on screen.

Over 30 min of recorded drives at 54 km/h and 30 min at 110 km/h, the strip's data ended before the
strip did at 36 and 2.4 % of the fixes without `reach`, at 6.0 and 0.9 % with it (most of the rest:
the known way ends). Questions per minute 1.8 and 1.6 without, 1.8 and 1.8 with; a driven answer
took 83 / 119 and 94 / 158 ms without (median / p95, statement and walk), 79 / 111 and 106 / 166
with.

A standing car gets no forecast. Under 3 km/h with the ignition off it goes at once, and a new
start of the engine begins anew. A device that reports no ignition is asked nothing until it moves;
with the ignition on the forecast stays through a red light. It also goes once a device not parked
that way has stayed within 200 m for 5 minutes, and comes back beyond those 200 m
(`MIN_TRIP_EXTENT_M` and `STOP_S` in `trips.ts`).

**Drawing.** The way is fainter where fewer drives went, other ways are thin and dashed, the
statistics are dashed as a whole, so that a guess looks like one.

## The statistics: the walk

This section and all that follow are about the walk.

Per step, advance a fixed `STEP_M` (~25 m, about one res-12 cell) and let time fall out as
`dt = dist / speed`; accumulate `dt` until the horizon. The direction is chosen by scoring a fan
of candidate bearings around the current heading: for each candidate `b`, look at the cell a step
along `b` lands in and score how well that cell's flow points along `b`.

Each candidate cell is read as **modes** -- one per populated direction bin, never summed -- and
every mode is scored separately:

```
al    = (sum_cos*cos(b) + sum_sin*sin(b)) / weight      # direction agreement, -1..1
vc    = exp(-((mode_speed - v) / (SIG_V * max(v,15)))^2) # speed match against current speed
score = al * log1p(n) * cos(turn)^TURN_P * vc
```

Take the **argmax** over (bearing, mode). Heading is then low-passed toward the winner, so the fan centre carries
momentum through cells where the field is ambiguous while the step itself goes where it scored.
Speed starts from the device's actual speed (the client sends it) and relaxes over `TAU_S` toward a
target pace. With `PACE = "pct"` (the default) the target is the speed at the same percentile, among
the cell's speed deciles, as the device's speed in its start cell; `"cell"` targets the cell's mean.

If the strict pass finds nothing and earlier passes lost their positions here (a tunnel), the walk
goes straight to where they came out, at their median speed. Otherwise one relaxed pass widens the
fan and drops the sample floor.
If that also finds nothing the walk stops, and the response says so (`complete: false`).

## Why these shapes and not others

**Fixed distance per step, not fixed time.** res-12 cells are ~19–22 m across; a 10 s step at
50 km/h is 139 m. Stepping in time reads the field once per ~7 cells and cuts every curve between
them. This is the single biggest term in the error.

**Alignment, not volume.** Steering toward the neighbour with the highest `n` snaps a side-street
prediction onto the arterial beside it. Volume still breaks ties but is log-compressed.

**Alignment normalised by weight.** `km_h3_agg` weights `sum_cos`/`sum_sin` by `t` = dwell
seconds. A parking cell reaches `t` of order 1e6 s, so an un-normalised alignment sum there dwarfs
any road and the fan steers into the car park. Dividing by the weight turns the term into
direction _agreement_ in [-1,1], which cannot be inflated by standing time.

**argmax, never a weighted mean of the fan.** At a fork the fan is bimodal; its mean points into
the gore between the branches.

**Modes are kept separate, and speed is the second discriminator.** Summing every direction bin in
the window re-creates the same blend one level down: measured in one region, 68 res-12 cells hold
two modes 60-150 deg apart whose mean speeds differ by >=35 km/h -- e.g. an 83 km/h road and an
11 km/h side street 79 deg away, where the summed vector points at neither and carries a speed
neither drives. That is what let a fast path turn 90 deg into a slow street. Scoring modes apart
and matching pace fixes it, and momentum then comes out of the data. A lateral-acceleration cap
(forbid turns sharper than v^2/a allows) was measured as the alternative and made every metric
worse -- it arrives at the junction still at speed and gives up rather than braking (give-ups
13% -> 50%). Mode separation improved both regions instead: total p50 189->184 and 177->168,
cross-track 13.8->12.6 and 54.4->48.2.

**`km_h3_agg`, not `km_h3_stats`, even in heavy mode.** Steering wants the flow of _all_ traffic
through a cell, which is what the device-blind aggregate holds. `km_h3_stats` is split per
(server, device), so steering off it would ask "where has _this_ device been" and the prediction
would refuse to follow a road the device has not personally driven.

**Steering is hour-blind, pace is not.** Road geometry does not change by hour; congestion does.
One tile query returns an all-hours directional vector (dense, for steering) and an hour-windowed
speed (time-aware, for pace).

**A res-11 fallback tier was measured and rejected.** It cut the give-up rate but doubled the
off-field rate and worsened p90 error: a res-11 flow vector averages 7 res-12 cells and steers a
side street onto its neighbour, the highway-snap that alignment exists to prevent.

## Speed: when the aggregate can be trusted

`sum_speed / t` is dwell-weighted, and `t` includes standing time, so it is only a travel speed
where the cell is not dominated by dwell. Measured against true moving speed from `km_positions`,
binned by `t/n` (dwell seconds per fix, n=3425 cells):

| `t/n`      | <1 s | 1–2 s | 2–4 s | 4–8 s | 8–20 s | ≥20 s |
| ---------- | ---- | ----- | ----- | ----- | ------ | ----- |
| agg ÷ true | 0.99 | 0.86  | 0.62  | 0.55  | 0.44   | 0.35  |

Above `MAX_S_PER_FIX = 2.0` the field reports no mean pace (a mode's speed match is then neutral,
and pace `"cell"` holds the current speed; the deciles of `"pct"` have no such gate), rather
than being told a road is a car park. The same bias affects the `t_digest` percentiles, which are
weighted the same way, so a higher percentile is not a fix for it.

## Read cost

A tile is one range of the primary key of `km_h3_agg`, all hours read and the hour window summed
apart in the statement: on 40 tiles with their ring 872 ms, against 1,095 ms through the hour
index. Tiles are cached process-wide for 15 min; a steering field minutes stale is
indistinguishable from fresh. The client asks the statistics every 50 m of movement along the same
road, so one device driving costs one load, not one per question.

Empty tiles are cached too; without that, a probe off the road network re-queries on every step.

Every gunicorn worker holds its own tile and decile caches, and a tile holds from none to thousands
of rows. Both are therefore bounded by rows, not entries (`TILE_ROWS`, `CELL_ROWS` in
`flow_field.py`, above one 20 min drive's need), and a load drops expired entries and then the oldest.
Recycling workers after N requests is not used: it hides an unbounded cache and empties a useful one.
