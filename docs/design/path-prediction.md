---
title: Path prediction
parent: Design
nav_order: 11
---

# Forward path prediction (`/predict-path`)

What the on-map "future path" line is: a walk forward along the historical flow field held in
`km_h3_agg`. Three modules, split so the algorithm can be run offline against the same data:

- `future_position_stats/path_integrator.py`: the walk. Pure geometry plus a field accessor;
  no DB, no Flask.
- `future_position_stats/flow_field.py`: the `km_h3_agg` read layer: res-12 directional flow
  loaded in res-8 tiles, cached in-process.
- `future_position_stats/bp_predict_path.py`: HTTP shape only.

The numbers behind every choice are given below.

## The walk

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

If the strict pass finds nothing, one relaxed pass widens the fan and drops the sample floor.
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
direction *agreement* in [-1,1], which cannot be inflated by standing time.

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

**`km_h3_agg`, not `km_h3_stats`, even in heavy mode.** Steering wants the flow of *all* traffic
through a cell, which is what the device-blind aggregate holds. `km_h3_stats` is split per
(server, device), so steering off it would ask "where has *this* device been" and the prediction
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

| `t/n` | <1 s | 1–2 s | 2–4 s | 4–8 s | 8–20 s | ≥20 s |
| --- | --- | --- | --- | --- | --- | --- |
| agg ÷ true | 0.99 | 0.86 | 0.62 | 0.55 | 0.44 | 0.35 |

Above `MAX_S_PER_FIX = 2.0` the field reports no pace and the walk holds its current speed, rather
than being told a road is a car park. The same bias affects the `t_digest` percentiles, which are
weighted the same way, so a higher percentile is not a fix for it.

## Read cost

`km_h3_agg` is not clustered by cell, so an all-hours res-8 tile load scatters its heap reads:
~190 ms warm for a 7-tile disk, against ~32 ms for a 3-hour window. Tiles are therefore cached
process-wide with a generous TTL; a steering field minutes stale is indistinguishable from fresh.
The client re-polls every 50 m of device movement along the same road, so one device driving costs
one load, not one per poll. Measured end-to-end: ~640 ms on the first request into a new area,
6–10 ms once its tiles are cached.

Empty tiles are cached too; without that, a probe off the road network re-queries on every step.

## Not chosen

**OSRM forward-projection.** Snapping tracks to the road graph was already tested and rejected,
and a road graph carries no time-of-day or behaviour signal, which is the
only thing this data has that a router does not.

**An LLM over H3-token sequences.** Ruled out. This does not cover non-LLM sequence models over
cells, such as a cell transition table (see Open).

## Open

Branch probabilities. The output is still one deterministic path; at a fork the honest answer is a
weighted tree. This was previously scoped as needing a new transition aggregate, which was wrong:
`modes()` already returns the candidate set, so the branches are the top-k modes at a cell where
two score comparably, weighted by score share. No new table is required to emit them; a
transition table would only upgrade the weights from relative plausibility to measured frequency.
Emitting them needs a response-shape change (`paths[]` with weights) and PathLayer opacity keyed
to weight.
