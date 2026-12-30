"""Track files the webservice stored (km_file_import) -> km_positions.

One row per file. The loader claims one at a time and works it in a process of its own, so
a large or broken file cannot stall or end live loading. Statuses:

    stored  -> checking -> checked      the dry run: what is in the file and what it would add
    go      -> loading  -> loaded       write, despike, ask the pruner to archive
    remove  -> removing -> removed      take the file's rows out again
    any of the working ones -> failed   (error says why)

An imported row has the id -fix time in ms. Traccar's ids are positive and the loader's
despike frontier is the highest positive one, so no import moves it and no id of either side
meets one of the other. Its attributes name the file, {"import": "f<file id>"}, beside what
else the file says of the point.
"""

import gzip
import io
import json
import logging
import time
from datetime import datetime, timedelta, timezone

import psycopg2
import psycopg2.extras
import track_parse

log = logging.getLogger("loader.import")

BATCH = 4000
SAME_FIX_MS = 1000  # a fix this close in time to one the device has is the same fix
# A seam this long and this fast is not a journey: counted, the user decides.
SEAM_M = 500
SEAM_KMH = 250
LOADING_MS = 3600_000  # how far the loader may trail a live device before it counts as loading
MAX_ATTEMPTS = 3  # a file that ends the worker this often stays failed

IMPORTED = '%"import"%'
WAITING = {"stored": "checking", "go": "loading", "remove": "removing"}


class Refused(Exception):
    """Why the file cannot go on, in the words the list shows."""


# A bead (alias b) that is all that is left of its fix: no input row, and not one that was
# taken out on purpose (pruner.py TAKEN_OUT, the same rule).
ARCHIVE_ONLY = """(NOT EXISTS (SELECT 1 FROM km_positions p WHERE p.server_id = b.server_id
                      AND p.deviceid = b.deviceid AND p.id = b.id)
    AND NOT (coalesce(b.attributes, '') LIKE '%%"import"%%' AND NOT EXISTS (
        SELECT 1 FROM km_file_import f
         WHERE f.id = substring(b.attributes FROM '"import":"f([0-9]+)"')::bigint
           AND f.status NOT IN ('remove', 'removing', 'removed'))))"""


def mark(file_id):
    return f'%"import":"f{file_id}"%'


def _naive(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).replace(tzinfo=None)


def _epoch(naive):
    return naive.replace(tzinfo=timezone.utc).timestamp()


# ── the claim (loader's main process) ───────────────────────────────────────


def _exists(km):
    with km.cursor() as cur:
        cur.execute("SELECT to_regclass('km_file_import') IS NOT NULL")
        found = cur.fetchone()[0]
    km.commit()
    return found


def recover(km):
    """At start: nothing is being worked on, so a working status is a file whose worker
    ended with the last process. Back to waiting, unless it has ended it too often."""
    if not _exists(km):
        return
    with km.cursor() as cur:
        for waiting, working in WAITING.items():
            cur.execute(
                """UPDATE km_file_import SET
                     status = CASE WHEN attempts < %s THEN %s ELSE 'failed' END,
                     error = CASE WHEN attempts < %s THEN NULL
                                  ELSE 'The loader stopped while working on this file.' END,
                     updated_at = now()
                   WHERE status = %s""",
                (MAX_ATTEMPTS, waiting, MAX_ATTEMPTS, working),
            )
    km.commit()


def claim(km):
    """The next waiting file's id, now marked as worked on; None when there is none."""
    if not _exists(km):
        return None
    with km.cursor() as cur:
        cur.execute(
            """UPDATE km_file_import SET
                 status = CASE status WHEN 'stored' THEN 'checking'
                                      WHEN 'go' THEN 'loading' ELSE 'removing' END,
                 attempts = attempts + 1, error = NULL, progress = 0, started_at = now(),
                 finished_at = NULL, updated_at = now()
               WHERE id = (SELECT id FROM km_file_import
                            WHERE status IN ('stored', 'go', 'remove')
                            ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id"""
        )
        row = cur.fetchone()
    km.commit()
    return row and row[0]


def waiting(km):
    """Whether a file waits for claim()."""
    if not _exists(km):
        return False
    with km.cursor() as cur:
        cur.execute(
            "SELECT EXISTS (SELECT 1 FROM km_file_import WHERE status = ANY(%s))", (list(WAITING),)
        )
        found = cur.fetchone()[0]
    km.commit()
    return found


def fail(km, file_id, error):
    km.rollback()
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_file_import SET status='failed', error=%s, finished_at=now(), "
            "updated_at=now() WHERE id=%s",
            (error, file_id),
        )
    km.commit()


def _finish(km, file_id, status, result):
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_file_import SET status=%s, content = content || %s::jsonb, attempts=0, "
            "error=NULL, finished_at=now(), updated_at=now() WHERE id=%s",
            (status, json.dumps(result), file_id),
        )
    km.commit()


def _beat(km, file_id, progress):
    with km.cursor() as cur:
        cur.execute(
            "UPDATE km_file_import SET progress = %s, updated_at=now() WHERE id=%s",
            (progress, file_id),
        )
    km.commit()


# ── the device as a target ──────────────────────────────────────────────────


def target(km, server_id, device):
    """The device's km_devices.source. Raises Refused where rows would be lost or compared
    with only part of the device's positions."""
    with km.cursor() as cur:
        cur.execute(
            """SELECT d.source, d.disabled, d.coverage_window,
                      extract(epoch FROM d.last_fixtime) * 1000,
                      extract(epoch FROM coalesce(s.backfill_at, s.despiked_fixtime)) * 1000
                 FROM km_devices d
                 LEFT JOIN km_loader_state s
                   ON s.server_id = d.server_id AND s.deviceid = d.device_id
                WHERE d.server_id = %s AND d.device_id = %s""",
            (server_id, device),
        )
        row = cur.fetchone()
    km.commit()
    if row is None:
        raise Refused("This device no longer exists.")
    source, disabled, window, newest, loaded = row
    if disabled:  # nothing is loaded for it, so there may be only part to compare with
        raise Refused("This device is off. Set its history to Everything first.")
    if window is not None:
        raise Refused(
            f"This device keeps the last {window.days} days only, so older positions would be "
            "deleted. Set its history to Everything first."
        )
    if (
        source == "traccar"
        and newest is not None
        and (loaded is None or float(loaded) < float(newest) - LOADING_MS)
    ):
        raise Refused(
            "KalaMaps is still loading this device from Traccar. Try again when it has finished."
        )
    return source


def archived_before(km, server_id, device, file_id):
    """Fixtimes older than this (epoch ms) have only their archive left, or None: the input
    rows there are gone, so nothing can be compared or re-pruned. The file's own beads do
    not count: loading it brings their rows back."""
    with km.cursor() as cur:
        cur.execute("SELECT to_regclass('km_pruned') IS NOT NULL")
        if not cur.fetchone()[0]:
            km.commit()
            return None
        cur.execute(
            f"""SELECT extract(epoch FROM coalesce(r.m,
                        (SELECT max(fixtime) + interval '1 ms' FROM km_pruned
                          WHERE server_id = %(s)s AND deviceid = %(d)s))) * 1000
                 FROM (SELECT (SELECT fixtime FROM km_positions
                                WHERE server_id = %(s)s AND deviceid = %(d)s
                                  AND coalesce(attributes, '') NOT LIKE %(i)s
                                ORDER BY fixtime LIMIT 1) AS m) r
                WHERE EXISTS (SELECT 1 FROM km_pruned b
                               WHERE b.server_id = %(s)s AND b.deviceid = %(d)s
                                 AND (r.m IS NULL OR b.fixtime < r.m)
                                 AND coalesce(b.attributes, '') NOT LIKE %(m)s
                                 AND {ARCHIVE_ONLY})""",
            {"s": server_id, "d": device, "i": IMPORTED, "m": mark(file_id)},
        )
        row = cur.fetchone()
    km.commit()
    return None if row is None or row[0] is None else float(row[0])


def _neighbours(km, server_id, device, file_id, fixes):
    """For each fix the device's fix at or before its time and the first one after it, as
    (ms, lat, lon) or None, and whether the device has this very fix marked as a GPS error:
    a KalaMaps export holds those, and a second copy of one would pass the despiker. Not
    this file's own rows: a check after an unfinished load sees what the first one saw."""
    side = """LEFT JOIN LATERAL (SELECT extract(epoch FROM fixtime) * 1000 AS ms, lat, lon
                FROM km_positions WHERE server_id = %(s)s AND deviceid = %(d)s
                 AND fixtime {cmp} v.t AND is_spike IS NOT TRUE
                 AND coalesce(attributes, '') NOT LIKE %(m)s
                ORDER BY fixtime {order} LIMIT 1)"""
    with km.cursor() as cur:
        cur.execute(
            "SELECT b.ms, b.lat, b.lon, a.ms, a.lat, a.lon, "
            "EXISTS (SELECT 1 FROM km_positions WHERE server_id = %(s)s AND deviceid = %(d)s "
            "AND fixtime >= v.t - %(w)s AND fixtime <= v.t + %(w)s AND is_spike "
            "AND lat = v.lat AND lon = v.lon AND coalesce(attributes, '') NOT LIKE %(m)s) "
            "FROM unnest(%(t)s::timestamp[], %(lat)s::float8[], %(lon)s::float8[]) "
            "WITH ORDINALITY v(t, lat, lon, i) "
            + side.format(cmp="<=", order="DESC")
            + " b ON true "
            + side.format(cmp=">", order="ASC")
            + " a ON true ORDER BY v.i",
            {
                "s": server_id,
                "d": device,
                "m": mark(file_id),
                "w": timedelta(milliseconds=SAME_FIX_MS),
                "t": [_naive(f[0]) for f in fixes],
                "lat": [f[1] for f in fixes],
                "lon": [f[2] for f in fixes],
            },
        )
        rows = cur.fetchall()
    km.commit()
    near = lambda ms, lat, lon: None if ms is None else (float(ms), lat, lon)  # noqa: E731
    return [(near(*r[:3]), near(*r[3:6]), r[6]) for r in rows]


def compare(km, server_id, device, file_id, track, counted=True):
    """Sorts the track into fixes the device has, fixes of a time only its archive covers and
    new ones, and measures the seams: a new fix against the device's fix right before or
    after it, with no other new fix in between. Returns the figures and a byte per fix, 1
    for a new one. The progress stays 0 unless `counted`: a load shows the points written."""
    out = {"added": 0, "present": 0, "archived": 0, "farthest": None, "fastest": None, "jumps": 0}
    floor = archived_before(km, server_id, device, file_id)
    prev = None  # the last new fix, whose seam to a later device fix waits for the next one
    new = bytearray(len(track))

    def seam(fix, n):
        meters = track_parse.metres(fix[1], fix[2], n[1], n[2])
        seconds = abs(fix[0] - n[0]) / 1000
        s = {"ms": fix[0], "meters": meters, "seconds": seconds, "kmh": meters / seconds * 3.6}
        if not out["farthest"] or meters > out["farthest"]["meters"]:
            out["farthest"] = s
        if not out["fastest"] or s["kmh"] > out["fastest"]["kmh"]:
            out["fastest"] = s
        out["jumps"] += meters > SEAM_M and s["kmh"] > SEAM_KMH

    for start in range(0, len(track), BATCH):
        fixes = track.fixes(start, start + BATCH)
        near = _neighbours(km, server_id, device, file_id, fixes)
        for i, (fix, (before, after, marked)) in enumerate(zip(fixes, near), start):
            if marked or any(n and abs(n[0] - fix[0]) <= SAME_FIX_MS for n in (before, after)):
                out["present"] += 1
            elif floor is not None and fix[0] < floor:
                out["archived"] += 1
            else:
                new[i] = 1
                out["added"] += 1
                if prev and prev[1] and prev[1][0] < fix[0]:
                    seam(prev[0], prev[1])
                if before and (prev is None or before[0] > prev[0][0]):
                    seam(fix, before)
                prev = (fix, after)
        _beat(km, file_id, start + len(fixes) if counted else 0)
    if prev and prev[1]:
        seam(prev[0], prev[1])
    return out, new


# ── load and take out ───────────────────────────────────────────────────────


def _insert(km, server_id, device, file_id, fixes):
    rows = [
        (
            server_id,
            -ms,
            device,
            _naive(ms),
            lon,
            lat,
            speed,
            course,
            altitude,
            accuracy,
            json.dumps(
                {
                    "import": f"f{file_id}",
                    **extras,
                    **({"speedDerived": True} if derived else {}),
                },
                separators=(",", ":"),
            ),
        )
        for ms, lat, lon, speed, course, altitude, accuracy, derived, extras in fixes
    ]
    with km.cursor() as cur:
        psycopg2.extras.execute_values(
            cur,
            """INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed,
                 course, altitude, accuracy, attributes)
               VALUES %s ON CONFLICT (server_id, deviceid, id) DO NOTHING""",
            rows,
            page_size=1000,
        )
    km.commit()


def queue_reprune(cur, server_id, device, file_id, lo, hi):
    """Ask the pruner to re-prune [lo, hi] (epoch s) at once: its own check reaches rows
    older than the newest window only once a day, and never drops a taken-out bead."""
    cur.execute(
        "INSERT INTO km_jobs (kind, params) VALUES ('pruner.reprune', %s::jsonb)",
        (
            json.dumps(
                {
                    "server_id": server_id,
                    "device_id": device,
                    "from": lo,
                    "to": hi,
                    "import": f"f{file_id}",
                }
            ),
        ),
    )


def _load(km, server_id, device, file_id, source, track):
    import loader  # the despike and frontier the loader's own late rows go through

    # the span is known before the first row goes in: a load that dies midway can be taken out
    if len(track):
        first, last = _naive(track.fixes(0, 1)[0][0]), _naive(track.summary()["last"])
        with km.cursor() as cur:
            cur.execute(
                "UPDATE km_file_import SET first_fix=%s, last_fix=%s WHERE id=%s",
                (first, last, file_id),
            )
            # what an unfinished load left: this one compares and writes as the first did
            _delete(cur, server_id, device, file_id, first, last)
        km.commit()

    # all compared before the first write: a lookup never walks back over this file's rows
    out, new = compare(km, server_id, device, file_id, track, counted=False)
    written = 0
    for start in range(0, len(track), BATCH):
        fixes = track.fixes(start, start + BATCH)
        fresh = [fix for fix, is_new in zip(fixes, new[start : start + BATCH]) if is_new]
        if fresh:
            _insert(km, server_id, device, file_id, fresh)
            written += len(fresh)
        _beat(km, file_id, written)

    if out["added"]:
        span = [track.fixes(i, i + 1)[0][0] for i in (new.find(1), new.rfind(1))]
        lo, hi = _naive(span[0]), _naive(span[1])
        loader._despike_pending_blocks(
            km,
            server_id,
            device,
            lo.replace(tzinfo=timezone.utc),
            (hi + timedelta(seconds=1)).replace(tzinfo=timezone.utc),
        )
        loader.update_despiked_frontier(km, server_id, device)
        # a Traccar device's newest fix is Traccar's to say: it is the catch-up target
        if source != "traccar":
            loader.touch_last_fixtime(km, server_id, device)
        with km.cursor() as cur:
            queue_reprune(cur, server_id, device, file_id, span[0] / 1000, span[1] / 1000)
        km.commit()
    return out


def _delete(cur, server_id, device, file_id, first, last):
    cur.execute(
        "DELETE FROM km_positions WHERE server_id=%s AND deviceid=%s "
        "AND fixtime >= %s AND fixtime <= %s AND attributes LIKE %s",
        (server_id, device, first, last, mark(file_id)),
    )
    return cur.rowcount


def _remove(km, server_id, device, file_id, first, last):
    """Delete the file's rows and queue the re-prune that drops what the archive holds of
    them (pruner.py reprune_span). Refused when input rows of the span are gone."""
    if first is None:
        return 0
    with km.cursor() as cur:
        cur.execute("SELECT to_regclass('km_pruned') IS NOT NULL")
        if cur.fetchone()[0]:
            # pruner.py _span_reaped, asked before anything is deleted
            cur.execute(
                f"""WITH lo AS (SELECT fixtime FROM km_pruned WHERE server_id = %(s)s
                                AND deviceid = %(d)s AND fixtime < %(a)s
                                ORDER BY fixtime DESC LIMIT 1),
                        hi AS (SELECT fixtime FROM km_pruned WHERE server_id = %(s)s
                                AND deviceid = %(d)s AND fixtime > %(b)s
                                ORDER BY fixtime LIMIT 1)
                   SELECT EXISTS (SELECT 1 FROM km_pruned b
                     WHERE b.server_id = %(s)s AND b.deviceid = %(d)s
                       AND b.fixtime >= coalesce((SELECT fixtime FROM lo), '-infinity')
                       AND b.fixtime <= coalesce((SELECT fixtime FROM hi), 'infinity')
                       AND {ARCHIVE_ONLY})""",
                {
                    "s": server_id,
                    "d": device,
                    "a": first,
                    "b": last,
                },
            )
            if cur.fetchone()[0]:
                raise Refused(
                    "Only the archive holds the positions of this time now, "
                    "so the file cannot be taken out."
                )
        removed = _delete(cur, server_id, device, file_id, first, last)
        queue_reprune(cur, server_id, device, file_id, _epoch(first), _epoch(last))
    return removed  # committed with the status


def process(km, file_id, now_ms=None):
    """Work one claimed file to its next resting status."""
    with km.cursor() as cur:
        cur.execute(
            "SELECT status, server_id, deviceid, first_fix, last_fix "
            "FROM km_file_import WHERE id = %s",
            (file_id,),
        )
        row = cur.fetchone()
    km.commit()
    if row is None:
        return
    status, server_id, device, first, last = row
    try:
        source = target(km, server_id, device)
        if status == "removing":
            removed = _remove(km, server_id, device, file_id, first, last)
            _finish(km, file_id, "removed", {"removed": removed})
            return
        with km.cursor() as cur:
            cur.execute("SELECT file FROM km_file_import WHERE id = %s", (file_id,))
            blob = bytes(cur.fetchone()[0])
        km.commit()
        stream = io.BufferedReader(gzip.GzipFile(fileobj=io.BytesIO(blob)))
        track = track_parse.parse(stream, now_ms or time.time() * 1000)
        if status == "checking":
            found, _ = compare(km, server_id, device, file_id, track)
            _finish(km, file_id, "checked", {**track.summary(), **found})
        elif status == "loading":
            found = _load(km, server_id, device, file_id, source, track)
            _finish(km, file_id, "loaded", {**track.summary(), **found})
    except (Refused, track_parse.TrackFileError) as e:
        fail(km, file_id, str(e))
    except MemoryError:
        fail(km, file_id, "The file is too large to read.")
    except psycopg2.Error:
        raise
    except Exception as e:  # noqa: BLE001, a bad file must end as a status, not a loop
        log.error(f"file {file_id}: {e!r}")
        fail(km, file_id, "The file could not be read.")


def work(file_id):
    """Pool worker: one file on its own connection."""
    import loader

    km = loader.connect()
    try:
        loader.use_despike_config(loader.snapshot_settings(km)["despike"])
        process(km, file_id)
    except Exception as e:  # noqa: BLE001
        log.error(f"file {file_id}: {e!r}")
        fail(km, file_id, "The import failed. The loader's log says why.")
    finally:
        km.close()
