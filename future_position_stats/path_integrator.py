"""Forward path integrator for /predict-path.

Pure geometry + a field accessor: no DB, no Flask, so it can be run offline against a CSV field
(see analytics/path-prediction/) and against km_h3_agg here with identical behaviour.

WHAT IT REPLACES, AND WHY. The previous integrator took one straight geodesic hop of
mean_speed * 10 s per step. At 50 km/h that hop is 139 m across a grid whose res-12 cells are
~19 m, so it read the flow field once per ~7 cells and cut every curve in between; where a cell
held two roads, the circular-mean heading pointed between them. Measured against held-out trips
(train < cutoff, test after) in two independent regions, at a 60 s horizon:

                      total err p50   cross-track p50   off-field   gave up
  old integrator         283 m            102 m            66 %       31 %
  this integrator        191 m             16 m             6 %       13 %

Cross-track is the "did it stay on the right road" term and is where the change pays.

TWO CHANGES DO THAT WORK:

1. Step a fixed STEP_M (~one cell) and let time fall out as dt = dist / speed, instead of
   stepping a fixed 10 s of time. The field is then re-read every cell.

2. Steer by FLOW ALIGNMENT. For each candidate bearing b in a fan around the current heading,
   look at the cell a step along b lands in and score how well that cell's flow vector points
   along b:  aligned = sum_cos*cos(b) + sum_sin*sin(b). Take the argmax.

   Alignment rather than n: picking the busiest neighbour is what snapped a side-street
   prediction onto the arterial beside it. Volume still breaks ties but log1p compresses it, so
   a 10x busier road gets a modest bonus rather than a decisive one.

   argmax rather than a weighted mean of the fan: at a fork the fan is bimodal and its mean
   points into the gore between the branches, which is the failure being fixed.

Heading is low-passed toward the winner (ALPHA) so the walk keeps momentum through cells where
the field is ambiguous; speed relaxes toward the cell's historical speed over TAU_S rather than
snapping to it, and starts from the device's ACTUAL speed.

Parameters below were swept on held-out data in two regions; step size, direction window and
turn bias were the three that mattered. A res-11 fallback tier was measured and rejected: it cut
the give-up rate but doubled off-field rate and worsened p90 error, i.e. it brought back the
highway-snap the alignment score exists to prevent.
"""

import math

# Swept parameters, read down the comment column; see the module docstring.
# fmt: off
STEP_M = 25.0      # advance per step; ~one res-12 cell, so every step samples new ground
FAN_DEG = 60.0     # candidate bearings either side of the current heading
FAN_STEP = 10.0
WIDE_DEG = 90.0    # relax pass: wider fan when the strict pass finds nothing
TURN_P = 1.0       # exponent on cos(turn); higher = stronger straight-ahead bias
ALPHA = 0.45       # heading low-pass toward the chosen bearing
TAU_S = 8.0        # speed relaxation time constant, seconds
MIN_N = 3          # a candidate cell thinner than this is not evidence of a road
HW = 60.0          # half-width of the direction window on a field lookup, degrees
V_FLOOR = 5.0      # km/h; below this dt explodes and the walk stalls
SIG_V = 0.6        # speed-match width as a fraction of current speed (swept: 0.6 improved both regions)
MAX_STEPS = 400    # hard bound so a pathological field cannot spin the request
# fmt: on

EARTH_R = 6_371_000.0


def advance(lat, lon, brg, dist_m):
    lr, br = math.radians(lat), math.radians(brg)
    d = dist_m / EARTH_R
    nlat = math.asin(math.sin(lr) * math.cos(d) + math.cos(lr) * math.sin(d) * math.cos(br))
    nlon = math.radians(lon) + math.atan2(
        math.sin(br) * math.sin(d) * math.cos(lr), math.cos(d) - math.sin(lr) * math.sin(nlat)
    )
    return math.degrees(nlat), math.degrees(nlon)


def _blend(a, b, w):
    """Move bearing a a fraction w toward b the short way round."""
    return (a + w * (((b - a + 540) % 360) - 180)) % 360


def _frange(a, b, step):
    x = a
    while x <= b + 1e-9:
        yield x
        x += step


def integrate(field, lat, lon, heading, kmh, horizon_s):
    """Walk the flow field forward. Returns [(t_s, lat, lon, kmh, heading), ...] from t=0.

    field must provide:
      flowvec(lat, lon, bearing, half_width) -> (sum_cos, sum_sin, n, weight)
      speed(lat, lon, bearing, half_width)   -> km/h, or None when the cell has no usable pace
                                                (the walk then keeps its current speed)
    """
    out = [(0.0, lat, lon, kmh, heading)]
    h = heading
    v = max(kmh, V_FLOOR)
    t = 0.0
    narrow = list(_frange(-FAN_DEG, FAN_DEG, FAN_STEP))
    wide = list(_frange(-WIDE_DEG, WIDE_DEG, FAN_STEP))

    def search(fan, hw, min_n):
        best = None
        for d in fan:
            # step along the candidate bearing itself, so the cell scored is the cell entered
            b = (h + d) % 360
            tla, tlo = advance(lat, lon, b, STEP_M)
            turn = max(0.0, math.cos(math.radians(d))) ** TURN_P
            br = math.radians(b)
            # Score each MODE of the entered cell separately. Summing every direction bin in the
            # window merges distinct populations: measured in one region, 68 res-12 cells hold two
            # modes 60-150 deg apart whose mean speeds differ by >=35 km/h -- e.g. an 83 km/h road
            # and an 11 km/h side street 79 deg away, where the sum points at neither and carries a
            # speed neither drives. That blend is what turned a fast path 90 deg into a slow street.
            for m in field.modes(tla, tlo, b, hw):
                if m["n"] < min_n or m["weight"] <= 0:
                    continue
                # al = direction AGREEMENT in [-1,1]. Normalising by the weight (t) is what makes
                # this safe against km_h3_agg's dwell weighting: a car park accumulates t of order
                # 1e6 s, so an un-normalised sum there dwarfs any road.
                al = (m["sum_cos"] * math.cos(br) + m["sum_sin"] * math.sin(br)) / m["weight"]
                if al <= 0:
                    continue
                # Speed match: a mode whose pace is far from the current speed is not a plausible
                # continuation, so momentum comes out of the DATA rather than from a bolted-on
                # lateral-acceleration cap (which was measured and made every metric worse).
                vc = (
                    1.0
                    if m["mean_kmh"] is None
                    else math.exp(-(((m["mean_kmh"] - v) / (SIG_V * max(v, 15.0))) ** 2))
                )
                score = al * math.log1p(m["n"]) * turn * vc
                if best is None or score > best[0]:
                    best = (score, b, tla, tlo)
        return best

    steps = 0
    while t < horizon_s and steps < MAX_STEPS:
        steps += 1
        best = search(narrow, HW, MIN_N)
        if best is None:
            # Relax the gates rather than stopping at the first miss: giving up costs the whole
            # remaining horizon, so a weaker answer beats none. Strict pass first so the wider
            # window is only consulted where the strict one has nothing.
            best = search(wide, min(90.0, HW * 1.5), 1)
        if best is None:
            break

        _, b, lat, lon = best
        h = _blend(h, b, ALPHA)  # momentum: damps the fan centre, not the step taken
        dt = STEP_M / max(v, V_FLOOR) * 3.6
        vt = field.speed(lat, lon, b, HW)
        if vt and vt > 0:
            v = max(V_FLOOR, v + (vt - v) * (1.0 - math.exp(-dt / TAU_S)))
        t += dt
        out.append((t, lat, lon, v, h))
    return out
