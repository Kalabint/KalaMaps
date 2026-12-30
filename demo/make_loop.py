"""Makes people/taxi.csv.gz, the loop the two taxis drive: one simulated day of a taxi with
its waits cut short, so that something always moves. Prints the loop's length and the
second taxi's shift, which demo_people.py and the web service hold as constants.

    python demo/make_loop.py <the day, in the format of people/>

The day is 24 h that end where they begin, its first row coming again 86400 s after itself.
"""

import gzip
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
    """(shift, seconds both stand, the longest of those waits) for the second taxi."""
    n = length // 1000
    bits, whole = standing(rows, length), (1 << n) - 1

    def both(s):
        return bits & (bits << s | bits >> (n - s)) & whole

    shift = min(range(1, n), key=lambda s: both(s).bit_count())
    return shift, both(shift).bit_count(), longest(both(shift), n), bits.bit_count()


def main(source):
    rows, length = loop(list(read_rows(source)))
    write(DATA / f"{TAXI_LOOP}.csv.gz", rows)
    shift, both, wait, one = best_shift(rows, length)
    n = length // 1000
    print(f"{len(rows)} fixes, LOOP_MS = {length}, shift_s = {shift}")
    print(f"one stands {100 * one / n:.1f} %, both {100 * both / n:.1f} %, never over {wait} s")


if __name__ == "__main__":
    main(sys.argv[1])
