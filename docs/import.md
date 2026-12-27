---
title: Import tracks
parent: Home
nav_order: 4
---

# Import tracks

Settings > Devices > **Import tracks** (administrators) reads tracks from files: history from before KalaMaps, or from a watch or another app. Choose or drop one or several files. Before anything is stored the page shows, per file, the format, the points, the first and last time, the distance and what is skipped. The tracks become **a new device**; an existing one is never added to.

## Formats

| File | Where it comes from |
| --- | --- |
| GPX 1.0 and 1.1 | Watches, sports apps (the "export GPX" of an activity), loggers |
| KalaMaps CSV or GPX | Settings > Devices > Delete offers both downloads; `GET /api/devices/[id]/export` |
| GeoJSON | A `LineString` with `coordTimes`, or points with a `time` or `timestamp` property |
| Google Timeline | Android: Settings app > Location > Location services > Timeline > Export Timeline data. iPhone: Google Maps > your picture > Settings > Location & Privacy > Export Timeline data |
| Google `Records.json` | An older [Google Takeout](https://takeout.google.com) of the Location History |

The content decides the format, not the file name. Unpack a `.zip` first. FIT, TCX and KML are not read.

A file that is cut off or damaged is left out as a whole. An XML file with a DOCTYPE or entities of its own is refused, and so is a GPX that holds only a route without times.

## What is skipped

Counted per file in the preview:

- points without a time
- points outside the world, or at 0, 0 (no GPS fix)
- points before 1990 or in the future
- a point that is there twice, or a second one in the same millisecond

A time without a zone is read as UTC.

## Speed

Where a file has no speed (most GPX files, Google's path points), it is worked out from the points before and after, when those are at most an hour away, and the position is marked `speedDerived`.

## After the import

The new device is like any other: its history is "Everything", it can be exported and deleted, and statistics are off until switched on. The tracks appear on the map as KalaMaps processes them; the Devices list shows the progress.

If an import stops in the middle (the page closed, the connection lost), choose the same files again: it goes on in the same device. Or delete that device and start over.
