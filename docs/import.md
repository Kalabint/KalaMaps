---
title: Import tracks
parent: Home
nav_order: 4
---

# Import tracks

Settings > Stored data > **Import tracks** (administrators) reads tracks from files: history from before KalaMaps, a stretch a tracker missed, or a watch or another app. The button in a device's row opens it with that device chosen.

1. **Choose the files** and say which device they belong to: a new one, or one you have. One choice covers all files and can be changed per file.
2. **Upload.** KalaMaps stores each file and checks it. The list of imported files, under the Import tracks button with the panel open or closed, then shows the points, the first and last time, the distance, how many are new and how many the device already has, and where the file and the device's own track are far apart.
3. **Import.** Nothing is added before this.

**Take out** removes what a file added; the file stays in the list and can be imported again. **Download** gives the original back.

A device that is off or keeps only a limited history takes no file, and one still being loaded from Traccar takes none until it has finished.

## Formats

| File                  | Where it comes from                                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPX 1.0 and 1.1       | Watches, sports apps (the "export GPX" of an activity), loggers                                                                                                                   |
| KalaMaps GPX          | Settings > Stored data > Delete offers it under **Export**, as **All positions** (GPS errors included, the import marks them again) or **Thinned**; `GET /api/devices/[id]/export`    |
| GeoJSON               | A `LineString` with `coordTimes`, or points with a `time` or `timestamp` property                                                                                                 |
| Google Timeline       | Android: Settings app > Location > Location services > Timeline > Export Timeline data. iPhone: Google Maps > your picture > Settings > Location & Privacy > Export Timeline data |
| Google `Records.json` | An older [Google Takeout](https://takeout.google.com) of the Location History                                                                                                     |

The content decides the format, not the file name. Unpack a `.zip` first. FIT, TCX and KML are not read. A file holds at most 5 million points and 1 GB (200 MB gzipped).

A file that is cut off or damaged is left out as a whole. An XML file with a DOCTYPE or entities of its own is refused, and so is a GPX that holds only a route without times.

## What else is kept

The other values of a point are stored with its position, and Route analysis draws them in its Drive view: heart rate, cadence, power, temperature.

- **GPX:** every number (and true or false) in the point's `<extensions>`, Garmin's and KalaMaps' own among them; KalaMaps' own files also bring texts back.
- **GeoJSON:** the per-point lists of a line, `coordinateProperties.*`, or `heartrates`, `cads`, `watts`, `temps`. Other properties are not read.
- Google's files: place, time, speed, course, height and accuracy only.

A file imported without them gets them when taken out and imported again.

## What is left out

Counted per file:

- points without a time
- points outside the world, or at 0, 0 (no GPS fix)
- points before 1990 or in the future
- a point that is there twice, or a second one in the same millisecond
- a point within one second of one the device already has
- a point from a time of which KalaMaps keeps only its thinned archive for that device

A time without a zone is read as UTC.

## Speed

Where a file has no speed (most GPX files, Google's path points), it is worked out from the points before and after, when those are at most an hour away, and the position is marked `speedDerived`.

## After the import

The tracks appear on the map as KalaMaps processes them. A new device is like any other: its history is "Everything", it can be exported and deleted, and statistics are off until switched on. Deleting a device also deletes its files.
