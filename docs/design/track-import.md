---
title: Track import
parent: Design
nav_order: 13
---

# Track import

Settings > Devices > Import tracks; the user's side is in [Import tracks](../import.md). Code is the authority; this records the decisions.

- **The webservice stores files, the loader reads them.** One row per file and device in `km_file_import`: the file as gzipped `bytea`, its metadata, what the loader found in it, and its status. The webservice checks size and kind and writes no position. Unique on (device, sha256), so the same file again is a no-op. The blob stays, so a file can be taken out, put in again and downloaded. The browser compresses and sends pieces under `BODY_SIZE_LIMIT`; they wait in `km_file_import_pieces`. Lists never read the blob.
- **One parser, `loader/track_parse.py`**, streaming, no new package. A second reader in the browser would differ from the first.
- **One process of its own** (`loader.import_tick`), one file at a time, claimed with `SKIP LOCKED`: a large or broken file cannot stall or end live loading. A worker that goes quiet is ended and the file fails; one that dies with the loader is taken up again, three times at most.
- **Check, then load.** The first pass writes nothing and counts new, already there and left out, and measures the seams; the user says go.
- **Into any device that keeps everything**: Traccar, phone or import, or a new one (`km_devices.source='import'`). Refused: a device that is off, one that keeps a window (rows older than it would be deleted), and a Traccar device still being loaded (there is nothing to compare with yet).
- **A fix within 1 s of one the device has is left out.** So is a fix older than the device's oldest input row where the archive reaches further back: nothing is left to compare it with.
- **The id of an imported row is minus its fix time in ms.** The despike frontier is the highest id resolved, so an id from a sequence in a high range would leave every later Traccar id below it, never despiked. Negative ids never reach it and meet no id of Traccar or OsmAnd; the archive check compares counts and id sums per bead, which negative ids serve as well. The loader's cursor and frontier queries count positive ids only, so older imported rows start no fetch.
- **`attributes.import = "f<file id>"`** names the file a row came from, in `km_positions` and `km_pruned`. Taking out deletes the raw rows of that mark.
- **The pruner is asked at once** (`pruner.reprune` with `import`): `verify_archive` reaches rows older than its recent window once a day, and its repair keeps the beads that bound a gap, so it never drops a taken-out one. `reprune_span` runs the same repair between the device's own beads around the span. It refuses where a bead has lost its raw row, an import's too (a history window reaps them), unless that file is being or has been taken out; the loader refuses the take out before it deletes.
- **What else a point says goes into its attributes,** one name per value: Traccar's where it has one (`heartRate`, `temp1`), else a plain one (`cadence`). A file's `power` is `watts`: Traccar's `power` is the supply voltage. A GPX of KalaMaps' own (`creator="KalaMaps"`) is taken name for name, so what goes out comes in again. A file holds at most 128 names and 40 million cells (names x points).
- **A missing speed is derived, not left NULL**: despike and the pruner read NULL as 0, a moving fix then looks like a jump or a stand. Straight line between the neighbouring fixes within an hour, marked `speedDerived`.
- **A Traccar device's newest fix stays Traccar's**: an import does not touch its `last_fixtime`.
- **Not a live device.** An import device gets status `unknown` in the live frame and is in no phone list; the OsmAnd route refuses it.
- **Deleting a device drops its files** (foreign key).
- **Demo data** ([endpoint](../dataflow.md#demo-data)) is an import: rows of kind `demo` without a file, which the loader's worker makes from `demo/people` (the same files as the demo stack, whole, so no second copy) and loads at once. A new device has nothing to check against. Instead of a re-prune it queues `pruner.backfill` with `statistics`: the statistics walk forward only, so the pruner switches them on after the archive is complete. A demo device is one with source `import` and an identifier `demo:<key>`; deleting it leaves no marker.
- **Map link:** `/map?device=&period=` shows that device alone over the imported span.
