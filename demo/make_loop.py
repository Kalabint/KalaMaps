"""Makes people/taxi.csv.gz, the loop the two taxis drive: one simulated day of a taxi with
its waits cut short, so that something always moves, and without its jumps. Prints the loop's length and the
second taxi's shift, which demo_people.py and the web service hold as constants.

    python demo/make_loop.py <the day, in the format of people/>

The day is 24 h that end where they begin, its first row coming again 86400 s after itself.
"""

import gzip
import math
import sys

from demo_people import DATA, TAXI_LOOP, metres, read_rows

DAY_MS = 86_400_000
IDLE_MS = 20_000  # a stand with the engine running
# From ignition off to on again: above the 60 s at which a drive ends (storage/pulse.ts,
# RESTART_S), so the drives stay drives.
OFF_MS = 75_000
STILL_KMH = 3  # storage/pulse.ts, MOVING_KMH
SPOT_M = 20  # a stand that creeps further is a new one
# Two fixes further apart than this are a way with no reception, not a stand: kept.
GAP_M = 30
# A jump: a way this much longer, in two fixes this close in time, than the reported speed
# covers. Fixes further apart are a way with no reception, which the map drives at an even
# pace.
JUMP_M = 30
JUMP_MS = 2000
BACK_MS = 60_000  # a first fix gone astray is back where it started within this
SPREAD_MS = 5000  # to each side of a jump on the way, over which it is evened out
WAIT_S = 45  # no shift that leaves both taxis standing longer


def speed(row):
    return float(row[3]["speed_kmh"] or 0) / 3.6  # m/s


def before(rows, i):
    """The last row at least half a second before row i: two of one moment are one fix."""
    a = i - 1
    while a > 0 and rows[i][0] - rows[a][0] < 500:
        a -= 1
    return a


def jump(rows, i):
    """Metres of the way to row i that no reported speed covers, 0 where it is no jump."""
    a = before(rows, i)
    ms = rows[i][0] - rows[a][0]
    if ms > JUMP_MS:
        return 0
    way = metres(rows[a][1:3], rows[i][1:3])
    over = way - max(map(speed, rows[a : i + 1])) * ms / 1000
    return over if over > JUMP_M else 0


def ahead(rows, i):
    """Whether the car at row i leaves it the way its course points: a fix that drifts
    back to where the car is moves against it."""
    for after in rows[i + 1 :]:
        north = after[1] - rows[i][1]
        east = (after[2] - rows[i][2]) * math.cos(math.radians(rows[i][1]))
        if north or east:
            turn = math.degrees(math.atan2(east, north)) - float(rows[i][3]["course"] or 0)
            return math.cos(math.radians(turn)) > 0
    return False


def astray(rows):
    """The rows with a first fix after a start put back. It is told from a real first move
    by the way back: the car stands, its fix leaves in one step that no speed covers, and
    within BACK_MS the track is at the spot again and only then drives off, the way its
    course points. A car that did drive off does not come back to it. Until then the rows
    hold the spot."""
    rows = list(rows)
    for i in range(1, len(rows)):
        spot = rows[i - 1]
        if speed(spot) * 3.6 > STILL_KMH or not jump(rows, i):
            continue
        for k in range(i + 1, len(rows)):
            if rows[k][0] - rows[i][0] > BACK_MS:
                break
            near = metres(spot[1:3], rows[k][1:3]) <= SPOT_M
            if near and speed(rows[k]) * 3.6 > STILL_KMH and ahead(rows, k):
                for n in range(i, k):
                    row = {**rows[n][3], "speed_kmh": "0", "course": spot[3]["course"]}
                    rows[n] = (rows[n][0], spot[1], spot[2], row)
                break
    return rows


def held(rows):
    """The rows without those that held a place the car had left: where a fix jumps on from
    a place held, the car was under way for as long as the jump takes at its speed, so the
    rows of that time go and leave a way with no reception. The first row at the place
    stays: there the car was."""
    keep = [True] * len(rows)
    for i in range(1, len(rows)):
        if not jump(rows, i):
            continue
        a = i - 1
        while a > 0 and rows[a - 1][1:3] == rows[i - 1][1:3]:
            a -= 1
        moved = [rows[i], rows[max(a - 1, 0)], rows[a]]
        pace = max(map(speed, moved))
        if a == i - 1 or not pace:
            continue
        left = rows[i][0] - metres(rows[a][1:3], rows[i][1:3]) / pace * 1000
        for n in range(a + 1, i):
            if rows[n][0] > left:
                keep[n] = False
    return [r for r, k in zip(rows, keep) if k]


def even(rows):
    """The rows with a jump on the way spread over the seconds around it: the same way,
    each row as far along it as its speed has taken it."""
    rows = list(rows)
    for i in range(1, len(rows)):
        if not jump(rows, i):
            continue
        a, b = i - 1, i
        while a > 0 and rows[i][0] - rows[a][0] < SPREAD_MS:
            a -= 1
        while b < len(rows) - 1 and rows[b][0] - rows[i][0] < SPREAD_MS:
            b += 1
        way, driven = [0], [0]
        for one, two in zip(rows[a:b], rows[a + 1 : b + 1]):
            way.append(way[-1] + metres(one[1:3], two[1:3]))
            mean = (speed(one) + speed(two)) / 2
            driven.append(driven[-1] + mean * (two[0] - one[0]) / 1000)
        if not driven[-1]:
            continue
        line = [r[1:3] for r in rows[a : b + 1]]
        for n, far in enumerate(driven[1:-1], a + 1):
            far *= way[-1] / driven[-1]
            j = next(j for j in range(1, len(way)) if way[j] >= far)
            part = (far - way[j - 1]) / (way[j] - way[j - 1]) if way[j] > way[j - 1] else 0
            lat, lon = (p + (q - p) * part for p, q in zip(line[j - 1], line[j]))
            rows[n] = (rows[n][0], lat, lon, rows[n][3])
    return rows


def still(row):
    return float(row[3]["speed_kmh"] or 0) <= STILL_KMH


def off(row):
    return row[3]["ignition"] == "0"


def cuts(rows):
    """(from, to) of the time to take out, ms; rows[-1] is the first row a day on."""
    i, last = 0, len(rows) - 1
    while i < last:
        here, j = rows[i], i + 1
        if off(here):
            while j < last and off(rows[j]):
                j += 1
            if rows[j][0] - here[0] > OFF_MS:
                yield here[0] + OFF_MS, rows[j][0]
        elif still(here):
            while (
                j < last
                and not off(rows[j])
                and still(rows[j])
                and metres(here[1:3], rows[j][1:3]) <= SPOT_M
            ):
                j += 1
            # to the first row after the stand, unless that one comes out of a way
            end = j if metres(rows[j - 1][1:3], rows[j][1:3]) <= GAP_M else j - 1
            if rows[end][0] - here[0] > IDLE_MS:
                yield here[0] + IDLE_MS, rows[end][0]
        i = j


def loop(rows):
    """(rows, length in ms) of the day with its waits cut: the rows' times count from 0,
    where the engine first starts."""
    start = next(i for i, r in enumerate(rows) if not off(r))
    turned = rows[start:] + [(ms + DAY_MS, *rest) for ms, *rest in rows[: start + 1]]
    zero = turned[0][0]
    out, gone, taken, at = [], list(cuts(turned)), 0, -10
    for ms, lat, lon, row in turned:
        while gone and ms >= gone[0][1]:
            begin, end = gone.pop(0)
            taken += end - begin
        if gone and ms >= gone[0][0]:
            continue
        at = max(ms - zero - taken, at + 10)  # fixes of one time need an id each
        out.append((at, lat, lon, row))
    return out[:-1], out[-1][0]


def write(path, rows):
    before = (0, 0, 0)
    with open(path, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0, filename="") as z:
        z.write((",".join(rows[0][3]) + "\n").encode())
        for ms, lat, lon, row in rows:
            now = ms, round(lat * 1e5), round(lon * 1e5)
            moved = [now[1] - before[1], now[2] - before[2]]
            values = {**row, "s": f"{(ms - before[0]) / 1000:.10g}"}
            values["lat"], values["lon"] = map(str, moved)
            z.write((",".join(values.values()) + "\n").encode())
            before = now


def standing(rows, length):
    """The seconds of the loop in which the car stands, as the bits of a number."""
    bits = bytearray(b"0" * (length // 1000))
    for (ms, *row), (after, *_) in zip(rows, [*rows[1:], (length,)]):
        if still((ms, *row)):
            first, end = -(-ms // 1000), min(-(-after // 1000), len(bits))
            bits[first:end] = b"1" * max(0, end - first)
    return int(bytes(bits[::-1]), 2)


def longest(bits, n):
    """The longest run of set bits in a ring of n."""
    ring, run = bits | bits << n, 0
    while ring and run < n:
        ring &= ring >> 1
        run += 1
    return run


def best_shift(rows, length):
    """(shift, seconds both stand, the longest of those waits, seconds one stands) for the
    second taxi: the least time in which both stand, without a wait over WAIT_S."""
    n = length // 1000
    bits, whole = standing(rows, length), (1 << n) - 1

    def both(s):
        return bits & (bits << s | bits >> (n - s)) & whole

    by_time = sorted(range(1, n), key=lambda s: both(s).bit_count())
    shift = next((s for s in by_time if longest(both(s), n) <= WAIT_S), by_time[0])
    return shift, both(shift).bit_count(), longest(both(shift), n), bits.bit_count()


def main(source):
    rows, length = loop(even(held(astray(list(read_rows(source))))))
    write(DATA / f"{TAXI_LOOP}.csv.gz", rows)
    shift, both, wait, one = best_shift(rows, length)
    n = length // 1000
    print(f"{len(rows)} fixes, LOOP_MS = {length}, shift_s = {shift}")
    print(f"one stands {100 * one / n:.1f} %, both {100 * both / n:.1f} %, never over {wait} s")


if __name__ == "__main__":
    main(sys.argv[1])
