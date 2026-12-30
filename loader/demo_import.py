"""The demo data of an empty KalaMaps (webservice lib/server/demo.ts): what the loader does
for its four simulated people and two taxis.

The webservice adds their devices (the people with source 'import', the taxis as phones,
for they go on sending) and a 'loader.demo' job. The job writes
the ready archive (demo/demo_archive.py) into km_pruned, the newest first; nothing is
parsed or pruned. km_positions gets each device's newest fix alone, for the live layer.
"""

import io
import json
import logging
import sys
from datetime import datetime, timezone
from itertools import groupby, zip_longest
from operator import itemgetter
from pathlib import Path

log = logging.getLogger("loader.demo")

KIND = "loader.demo"
PLACE_RADIUS_M = 300  # the webservice's default (utils/places.ts)
NEVER_IDLE = 1e11  # an epoch far ahead of any clock
# In the image beside this file, in a checkout beside the loader's folder.
_DIRS = (Path(__file__).with_name("demo"), Path(__file__).resolve().parents[1] / "demo")


def _demo():
    """demo/demo_people.py and demo_archive.py; imported when first needed, so a loader
    without them still runs."""
    for d in _DIRS:
        if (d / "demo_archive.py").exists() and str(d) not in sys.path:
            sys.path.append(str(d))
    import demo_archive
    import demo_people

    return demo_people, demo_archive


def claim(km):
    """(job id, params, who asked) of a waiting job, now running; None without one."""
    with km.cursor() as cur:
        cur.execute("SELECT to_regclass('km_jobs') IS NOT NULL")
        if not cur.fetchone()[0]:
            km.commit()
            return None
        cur.execute(
            """UPDATE km_jobs SET status = 'running', worker = 'loader', started_at = now()
               WHERE id = (SELECT id FROM km_jobs WHERE status = 'queued' AND kind = %s
                            ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
               RETURNING id, params, requested_by""",
            (KIND,),
        )
        row = cur.fetchone()
    km.commit()
    return row


def run_waiting(km, stop, beat):
    """Runs a waiting job to its end. `stop` ends it between two weeks and leaves it
    running: the next start takes it up again (loader.reclaim_orphans)."""
    job = claim(km)
    if job is None:
        return
    job_id = job[0]
    try:
        ended = load(km, *job, stop, beat)
    except Exception as e:  # noqa: BLE001, a bad job must not end the loader
        km.rollback()
        log.error(f"demo data (job {job_id}): {e!r}")
        ended = "failed", {"error": repr(e)}
    if ended:
        with km.cursor() as cur:
            cur.execute(
                "UPDATE km_jobs SET status = %s, result = %s::jsonb, finished_at = now() "
                "WHERE id = %s",
                (ended[0], json.dumps(ended[1]), job_id),
            )
        km.commit()


def _devices(cur, server_id, ids):
    """{key: device} of the demo devices still there, locked until the commit: a removal
    waits for the rows written beside it, so that none stay behind."""
    taxis = [f"demo:{taxi.key}" for taxi in _demo()[0].TAXIS]
    cur.execute(
        "SELECT substr(unique_id, 6), device_id FROM km_devices WHERE server_id = %s "
        "AND device_id = ANY(%s) AND (source = 'import' AND unique_id LIKE 'demo:%%' "
        "OR source = 'osmand' AND unique_id = ANY(%s)) FOR SHARE",
        (server_id, ids, taxis),
    )
    return dict(cur.fetchall())


def _steps(people, archive, now):
    """What each commit writes, newest first: the people's newest week, the rounds of the
    taxis' loop (both together), the people's older weeks. A step is a list of (key, columns, rows, span,
    sign, weight): span is what the rows are written in place of, weight what they count
    for in the percentage."""
    epoch = archive.clock(archive.monday_of(now))
    for week, blocks in groupby(archive.read(), key=itemgetter(1)):
        step, loop = [], None
        span = [epoch(w * archive.WEEK_MS) for w in (week, week + 1)]
        for key, _week, columns in blocks:
            if key == people.TAXI_LOOP:
                loop = columns  # in the file with the newest week
            else:
                rows = archive.laid(columns, epoch, now)
                step.append((key, columns, rows, span, -1, len(columns["t"])))
        yield step
        if loop is None:
            continue
        rounds = [archive.laid_loops(loop, now, taxi.shift_s) for taxi in people.TAXIS]
        for of_round in zip_longest(*rounds, fillvalue=[]):
            # ids and claims as of fixes that were sent
            step = [
                (taxi.key, loop, rows, (rows[0][1], rows[-1][1] + 1), 1, len(rows))
                for taxi, rows in zip(people.TAXIS, of_round)
                if rows
            ]
            if step:
                yield step


def _weight(people, archive, devices):
    """The weights of all steps for these devices: the people's rows as the file holds them,
    the taxis' loop as often as each of them gets it."""
    taxis = sum(taxi.key in devices for taxi in people.TAXIS)
    rounds = archive.TAXI_DAYS * 86_400_000 / people.LOOP_MS
    return sum(
        rows * taxis * rounds if key == people.TAXI_LOOP else rows * (key in devices)
        for key, _week, rows in archive.sizes()
    )


def load(km, job_id, params, user_id, stop, beat):
    """(status, result) of the job, or None when stopped."""
    people, archive = _demo()
    server_id, ids, now = params["server_id"], params["demo_devices"], params["now"]
    with km.cursor() as cur:
        total = _weight(people, archive, _devices(cur, server_id, ids))
    km.commit()
    written = done = 0
    for step in _steps(people, archive, now):
        if stop():
            return None
        with km.cursor() as cur:
            devices = _devices(cur, server_id, ids)
            if not devices:
                km.commit()
                return "cancelled", {"kept": written}
            for key, columns, rows, span, sign, weight in step:
                if key in devices:
                    written += _write(cur, server_id, devices[key], columns, rows, span, sign)
                    done += weight
            cur.execute(
                "UPDATE km_jobs SET progress = %s::jsonb WHERE id = %s",
                (json.dumps({"pct": min(100, round(100 * done / max(total, 1)))}), job_id),
            )
        km.commit()
        beat()
    with km.cursor() as cur:
        devices = _devices(cur, server_id, ids)
        for device in devices.values():
            _complete(cur, server_id, device)
        if user_id is not None:
            for person in people.PEOPLE:
                if person.key in devices:
                    _add_places(cur, people, person, user_id)
    km.commit()
    return ("done", {"kept": written}) if devices else ("cancelled", {"kept": written})


def _naive(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).replace(tzinfo=None)


def _write(cur, server_id, device, columns, rows, span, sign):
    """One block's rows into km_pruned, in place of what a stopped run left of its span."""
    cur.execute(
        "DELETE FROM km_pruned WHERE server_id = %s AND deviceid = %s "
        "AND fixtime >= %s AND fixtime < %s",
        (server_id, device, *map(_naive, span)),
    )
    out = io.StringIO()
    n = _copy_lines(out, server_id, device, columns, rows, sign)
    out.seek(0)
    cur.copy_expert(
        "COPY km_pruned (server_id, id, deviceid, fixtime, geom, speed, course, altitude, "
        "accuracy, attributes, d_log2, t_log2, skipped_points, skipped_idsum, att_compressed"
        ") FROM STDIN",
        out,
    )
    return n


def _copy_lines(out, server_id, device, columns, rows, sign):
    """(row number, epoch ms) of a block as lines of COPY's text format; their number.
    An id is `sign` times the epoch millisecond: -1 as a file's fix has it, 1 as a sent one."""

    def text(v):
        return v.replace("\\", "\\\\") if v else "\\N"

    c = columns
    n = 0
    for i, ms in rows:
        claimed = c["claimed"][i]
        line = [
            server_id,
            str(sign * ms),
            str(device),
            _naive(ms).isoformat(" "),
            f"SRID=4326;POINT({c['lon'][i] / 1e5:.5f} {c['lat'][i] / 1e5:.5f})",
            c["speed"][i] or "\\N",
            c["course"][i] or "\\N",
            c["altitude"][i] or "\\N",
            c["accuracy"][i] or "\\N",
            text(c["attributes"][i]),
            c["d_log2"][i],
            c["t_log2"][i] or "\\N",
            claimed or "\\N",
            str(sign * (int(claimed or 0) * ms + int(c["idsum"][i]))) if c["idsum"][i] else "\\N",
            text(c["notes"][i]),
        ]
        out.write("\t".join(line) + "\n")
        n += 1
    return n


def _complete(cur, server_id, device):
    """What the pipeline would have said of a device whose history is all in: its newest
    fix, the pruner's front, and its speed statistics on. They walk forward only, so they
    start after the oldest week.

    The newest fix is in km_positions too: the live marker and the device list's readings
    come from there."""
    cur.execute(
        "INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed, course, "
        "altitude, accuracy, attributes, is_spike) "
        "SELECT server_id, id, deviceid, fixtime, ST_X(geom), ST_Y(geom), speed, course, "
        "altitude, accuracy, attributes, false FROM km_pruned "
        "WHERE server_id = %s AND deviceid = %s ORDER BY fixtime DESC, id DESC LIMIT 1 "
        "ON CONFLICT (server_id, deviceid, id) DO NOTHING",
        (server_id, device),
    )
    cur.execute(
        "SELECT max(fixtime) FROM km_pruned WHERE server_id = %s AND deviceid = %s",
        (server_id, device),
    )
    newest = cur.fetchone()[0]
    if newest is None:
        return
    cur.execute(
        "UPDATE km_devices SET last_fixtime = %s AT TIME ZONE 'UTC', h3_enabled = true "
        "WHERE server_id = %s AND device_id = %s",
        (newest, server_id, device),
    )
    # No band may start on that row: it would have one row to prune, keep nothing of it and
    # delete its bead (pruner.py prune_band). The front lies past the row, and the idle clock
    # of commit_ceiling is set never to run out, so the ceiling of the ticks and of a backfill
    # stays short of it until newer rows arrive.
    past = newest.replace(tzinfo=timezone.utc).timestamp() + 1
    # Where newer rows do arrive (the taxis), the pruner goes on from the front. Seen lies
    # past the front, or it would take the front for a stream's finished tail and redo the
    # 300 s before it from raw rows that are not there, dropping their beads.
    state = {"last_fixtime": past, "despiked_seen": past + 1, "despiked_seen_at": NEVER_IDLE}
    cur.execute(
        "INSERT INTO km_pruner_state (server_id, deviceid, state) VALUES (%s, %s, %s::jsonb) "
        "ON CONFLICT (server_id, deviceid) DO UPDATE SET state = EXCLUDED.state",
        (server_id, device, json.dumps(state)),
    )


def _add_places(cur, people, person, user_id):
    """Home and Work, where the user has no place yet."""
    for kind, name, (lat, lon) in people.spots(person):
        cur.execute("SELECT lat, lon FROM km_user_places WHERE user_id = %s", (user_id,))
        if any(people.metres((lat, lon), there) < 150 for there in cur.fetchall()):
            continue
        cur.execute(
            "INSERT INTO km_user_places (user_id, name, icon, lat, lon, radius_m) "
            "VALUES (%s, %s, %s, %s, %s, %s)",
            (user_id, name, kind.lower(), lat, lon, PLACE_RADIUS_M),
        )


def forget(cur, server_id, device):
    """After a deleted device's positions are gone: a demo device leaves no marker, and its
    places and jobs go with it."""
    cur.execute(
        "DELETE FROM km_deleted_devices WHERE server_id = %s AND device_id = %s "
        "AND unique_id LIKE 'demo:%%' RETURNING substr(unique_id, 6)",
        (server_id, device),
    )
    row = cur.fetchone()
    if row is None:
        return
    cur.execute(
        "DELETE FROM km_jobs WHERE params->>'server_id' = %s "
        "AND (params->>'device_id' = %s OR params->'demo_devices' @> to_jsonb(%s::bigint))",
        (server_id, str(device), device),
    )
    people, _archive = _demo()
    for person in people.PEOPLE:
        if person.key != row[0]:
            continue
        for _kind, _name, spot in people.spots(person):
            cur.execute("DELETE FROM km_user_places WHERE lat = %s AND lon = %s", spot)
