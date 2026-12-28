"""The import's file reader: formats, units, derived speed, and files that are not to be
trusted. All coordinates are invented."""

import gzip
import io
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import track_parse  # noqa: E402

NOW = 2_000_000_000_000
T0 = 1_714_557_600_000  # 2024-05-01 10:00:00 UTC


def parse(data):
    return track_parse.parse(io.BytesIO(data.encode() if isinstance(data, str) else data), NOW)


def gpx(points, version="1.1"):
    body = "".join(points)
    return f'<?xml version="1.0"?><gpx version="{version}"><trk><trkseg>{body}</trkseg></trk></gpx>'


def pt(second, lat, lon=8.0, extra=""):
    return (
        f'<trkpt lat="{lat}" lon="{lon}"><time>2024-05-01T10:00:{second:02d}Z</time>{extra}</trkpt>'
    )


def test_gpx_units_zones_and_tracks():
    track = parse(
        gpx(
            [
                pt(0, 47, extra="<extensions><gpxtpx:speed>2</gpxtpx:speed></extensions>"),
                pt(10, 47.001, extra='<speed unit="km/h">36</speed><course>90</course>'),
                '<trkpt lat="47.002" lon="8"><time>2024-05-01T12:00:20+02:00</time></trkpt>',
            ]
        )
    )
    assert (track.format, track.tracks, len(track)) == ("GPX 1.1", 1, 3)
    a, b, c = track.fixes(0, 3)
    assert a[0] == T0 and c[0] == T0 + 20_000
    assert a[3] == pytest.approx(2 * 1.943844)
    assert b[3] == pytest.approx(36 / 1.852) and b[4] == 90
    # no speed of its own: from the line to the neighbours, and marked
    assert c[3] > 0 and c[7] is True and b[7] is False


def test_left_out_points_are_counted():
    track = parse(
        gpx(
            [
                pt(0, 47),
                pt(0, 47),
                pt(0, 48),
                '<trkpt lat="47" lon="8"/>',
                pt(1, 0, 0),
                pt(2, 91),
                '<trkpt lat="47" lon="8"><time>1980-01-01T00:00:00Z</time></trkpt>',
            ]
        )
    )
    assert len(track) == 1
    assert dict(track.skipped) == {
        "duplicate": 1,
        "sameTime": 1,
        "noTime": 1,
        "zero": 1,
        "place": 1,
        "time": 1,
    }


@pytest.mark.parametrize(
    "data, message",
    [
        ('<!DOCTYPE gpx [<!ENTITY a "aaaa">]><gpx/>', "DOCTYPE"),
        ('<gpx version="1.1"><trk>', "cut off"),
        ("<kml></kml>", "Not a GPX"),
        ("", "empty"),
        ("hello", "Not a GPX"),
        ('{"locations":[{"timestamp":', "cut off"),
        ('{"nothing": 1}', "Not a GPX"),
        ("[" * 100_000, "cut off"),
        ("a,b\n1,2\n", "Not a GPX"),
        ("fixtime,lat,lon,speed_kmh,course,altitude_m,accuracy_m\n2024-05-01 10:00:00,47", "cut"),
    ],
)
def test_refused_files(data, message):
    with pytest.raises(track_parse.TrackFileError, match=message):
        parse(data)


def test_a_cut_gzip_is_a_damaged_file():
    packed = gzip.compress(gpx([pt(i, 47) for i in range(30)]).encode())
    with pytest.raises(track_parse.TrackFileError):
        track_parse.parse(
            io.BufferedReader(gzip.GzipFile(fileobj=io.BytesIO(packed[: len(packed) // 2]))), NOW
        )


def test_encodings():
    text = gpx([pt(0, 47, extra="<name>é</name>")])
    assert len(parse(text.encode("utf-16"))) == 1
    latin = text.replace('version="1.0"?', 'version="1.0" encoding="windows-1252"?')
    assert len(parse(latin.encode("cp1252"))) == 1


def test_kalamaps_csv():
    track = parse(
        "fixtime,lat,lon,speed_kmh,course,altitude_m,accuracy_m\n2024-05-01 10:00:00,47,8,36,,412,5\n"
    )
    [fix] = track.fixes(0, 1)
    assert fix[:3] == (T0, 47.0, 8.0) and fix[3] == pytest.approx(36 / 1.852)
    assert fix[4:7] == (None, 412.0, 5.0) and track.tracks is None


@pytest.mark.parametrize(
    "data, fmt",
    [
        (
            '{"locations":[{"timestamp":"2024-05-01T10:00:00Z","latitudeE7":470000000,'
            '"longitudeE7":80000000}]}',
            "Google Records",
        ),
        (
            '[{"startTime":"2024-05-01T09:58:00Z","timelinePath":'
            '[{"point":"geo:47,8","durationMinutesOffsetFromStartTime":"2"}]}]',
            "Google Timeline",
        ),
        (
            '{"semanticSegments":[],"rawSignals":[{"position":{"LatLng":"47°, 8°",'
            '"timestamp":"2024-05-01T10:00:00Z"}}],"other":{"a":[1,2]}}',
            "Google Timeline",
        ),
        (
            '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point",'
            '"coordinates":[8,47]},"properties":{"time":"2024-05-01T10:00:00Z"}}]}',
            "GeoJSON",
        ),
        (
            '{"type":"Feature","geometry":{"type":"LineString","coordinates":[[8,47]]},'
            '"properties":{"coordTimes":["2024-05-01T10:00:00Z"]}}',
            "GeoJSON",
        ),
    ],
)
def test_json_formats(data, fmt):
    track = parse(data)
    assert track.format == fmt
    assert [f[:3] for f in track.fixes(0, 9)] == [(T0, 47.0, 8.0)]


def test_a_long_json_array_is_read_item_by_item():
    item = '{"timestampMs":"%d","latitudeE7":470000000,"longitudeE7":80000000}'
    data = '{"locations":[' + ",".join(item % (T0 + i * 1000) for i in range(20_000)) + "]}"
    assert len(parse(data)) == 20_000


def test_a_drive_saved_as_gpx_comes_back():
    """The file the webservice's export writes: its own test holds the writer to it."""
    path = os.path.join(
        os.path.dirname(__file__), "../../kalaMaps_webservice/tests/lib/server/drive.gpx"
    )
    with open(path, "rb") as f:
        track = parse(f.read())
    t = 1_785_758_400_000  # 2026-08-03 12:00:00 UTC
    # ms, lat, lon, speed (knots), course, altitude, accuracy
    want = [
        (t, 47.37, 8.54, 5, 90, 412.5, 3),
        (t + 1289, 47.3712345, 8.5412345, 27.5, 271.5, -3.25, 3),
        (t + 2500, 47.37, 8.54, None, None, None, None),
        (t + 3000, 47.37, 8.54, 0, 0, 0, 3),
        # with other values in the file, one of them stored as `speed`
        (t + 4000, 47.37, 8.54, 5, 90, 412.5, 3),
    ]
    got = track.fixes(0, 9)
    assert len(got) == len(want) and not track.skipped
    for fix, (ms, lat, lon, speed, course, altitude, accuracy) in zip(got, want):
        assert fix[:3] == (ms, lat, lon)
        assert fix[4:7] == (course, altitude, accuracy)
        if speed is None:
            # the import works out its own, and says so
            assert fix[7] is True
        else:
            assert fix[3] == pytest.approx(speed, abs=2e-4) and fix[7] is False
