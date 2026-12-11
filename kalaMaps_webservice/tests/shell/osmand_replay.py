#!/usr/bin/env python3
"""Replay the Utrecht example trace against the webservice OsmAnd receiver (/api/osmand).

Not a pytest test. Reads kalaMaps_webservice/tests/shell/utrecht_trace_80k.sql.gz
(tab-separated Traccar positions, 18 columns) and sends each row as one request.
Exits non-zero if any response is not 200.

  python3 osmand_replay.py --url http://host:27155/api/osmand --unique-id replay1 --limit 500
  python3 osmand_replay.py --mode json --batch 50 --shift-days 700 --concurrency 4

The device must exist and be enabled on the Devices page first (auto-registration
creates it disabled; every request is a 4xx until then).
"""

import argparse
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

KNOTS_PER_MS = 1.943844
DEFAULT_TRACE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "utrecht_trace_80k.sql.gz",
)


def read_trace(path, offset, limit):
    """Yield dicts of the columns the protocol needs. Columns: id, protocol, deviceid,
    servertime, devicetime, fixtime, valid, latitude, longitude, altitude, speed (knots),
    course, address, attributes (JSON), accuracy, network, geofenceids, geom."""
    n = 0
    with gzip.open(path, "rt", encoding="utf-8") as f:
        for line in f:
            cols = line.rstrip("\n").split("\t")
            if len(cols) < 18:
                continue  # COPY header/footer lines
            n += 1
            if n <= offset:
                continue
            if limit is not None and n > offset + limit:
                return
            try:
                attrs = json.loads(cols[13]) if cols[13] != "\\N" else {}
            except ValueError:
                attrs = {}
            yield {
                "fixtime": datetime.strptime(cols[5], "%Y-%m-%d %H:%M:%S.%f"),
                "lat": float(cols[7]),
                "lon": float(cols[8]),
                "altitude": float(cols[9]),
                "speed": float(cols[10]),
                "course": float(cols[11]),
                "accuracy": float(cols[14]) if cols[14] not in ("\\N", "null") else None,
                "attrs": attrs,
            }


def _iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def query_url(base, uid, p):
    q = {
        "id": uid,
        "timestamp": _iso(p["fixtime"]),
        "lat": p["lat"],
        "lon": p["lon"],
        "speed": p["speed"],  # knots, as the protocol wants
        "bearing": p["course"],
        "altitude": p["altitude"],
    }
    if p["accuracy"] is not None:
        q["accuracy"] = p["accuracy"]
    a = p["attrs"]
    if "batteryLevel" in a:
        q["batt"] = a["batteryLevel"]
    if "charge" in a:
        q["charge"] = str(bool(a["charge"])).lower()
    for k in ("motion", "odometer", "activity"):
        if k in a:
            q[k] = str(a[k]).lower() if isinstance(a[k], bool) else a[k]
    return base + ("&" if "?" in base else "?") + urllib.parse.urlencode(q)


def json_location(p):
    a = p["attrs"]
    coords = {
        "latitude": p["lat"],
        "longitude": p["lon"],
        "altitude": p["altitude"],
        "speed": p["speed"] / KNOTS_PER_MS,  # JSON speed is m/s
        "heading": p["course"],
    }
    if p["accuracy"] is not None:
        coords["accuracy"] = p["accuracy"]
    loc = {"timestamp": _iso(p["fixtime"]), "coords": coords}
    if "motion" in a:
        loc["is_moving"] = bool(a["motion"])
    if "odometer" in a:
        loc["odometer"] = a["odometer"]
    if "activity" in a:
        loc["activity"] = {"type": a["activity"]}
    bat = {}
    if "batteryLevel" in a:
        bat["level"] = a["batteryLevel"] / 100
    if "charge" in a:
        bat["is_charging"] = bool(a["charge"])
    if bat:
        loc["battery"] = bat
    return loc


def send(req):
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except OSError:
        return 0  # connection failure


def build_requests(args):
    shift = timedelta(days=args.shift_days)
    pts = read_trace(args.trace, args.offset, args.limit)
    for p in pts:
        p["fixtime"] += shift
        yield p


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("--url", default="http://localhost:27155/api/osmand")
    ap.add_argument("--unique-id", default="replay1")
    ap.add_argument("--mode", choices=["query", "json"], default="query")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--offset", type=int, default=0)
    ap.add_argument("--batch", type=int, default=1, help="json only: locations per request")
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--shift-days", type=float, default=0.0)
    ap.add_argument("--trace", default=DEFAULT_TRACE)
    args = ap.parse_args()

    pts = list(build_requests(args))
    reqs = []
    if args.mode == "query":
        reqs = [urllib.request.Request(query_url(args.url, args.unique_id, p)) for p in pts]
    else:
        step = max(1, args.batch)
        for i in range(0, len(pts), step):
            locs = [json_location(p) for p in pts[i : i + step]]
            body = {"device_id": args.unique_id, "location": locs if step > 1 else locs[0]}
            reqs.append(
                urllib.request.Request(
                    args.url,
                    data=json.dumps(body).encode(),
                    headers={"Content-Type": "application/json"},
                )
            )

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as ex:
        codes = Counter(ex.map(send, reqs))
    dt = max(time.time() - t0, 1e-9)
    print(f"points={len(pts)} requests={len(reqs)} elapsed={dt:.2f}s req/s={len(reqs) / dt:.1f}")
    for code, n in sorted(codes.items()):
        print(f"  {code or 'conn-error'}: {n}")
    return 0 if set(codes) <= {200} and reqs else 1


if __name__ == "__main__":
    sys.exit(main())
