---
title: Track import
parent: Design
nav_order: 13
---

# Track import

Settings > Devices > Import tracks; the user's side is in [Import tracks](../import.md). Code is the authority; this records the decisions.

- **One import is one new device** (`km_devices.source='import'`, coverage "all", statistics off), on the OsmAnd `server_id` with ids from the phones' allocation. Never into an existing device: the pruner walks forward and `km_pruned` is the archive, so older rows under an existing device would need a refill that deletes. The endpoints write that device's row and its `km_positions`, nothing else.
- **The browser reads the files.** A worker streams them (own XML scanner, as workers have no `DOMParser`; own JSON splitter for the large arrays) and sends fixes only, in batches of `IMPORT_BATCH` to stay under `BODY_SIZE_LIMIT`. All files are merged in time order before the upload, so the despiked frontier and the pruner only meet later rows. No new package.
- **The insert is the OsmAnd one** (`insertFixes`): id = fix time in ms, `ON CONFLICT DO NOTHING`, so a repeated batch adds nothing and two fixes in one millisecond collapse. No live push.
- **`unique_id` is the import's state**: `import:<key>` while open, `imported:<key>` once finished; `key` hashes the merged times and places. Create with the key of an open import returns that device, which is how an interrupted one goes on. A finished or switched-off device takes no batch. The value is not shown as an identifier, and the OsmAnd route refuses import devices.
- **A missing speed is derived, not left NULL.** Despike and the pruner read NULL as 0: despike P1 then takes a moving fix for a jump, and the pruner for a stand. Speed = straight line between the neighbouring fixes within an hour, so a single jump out and back still reads as standing and is flagged; marked `speedDerived`. With no neighbour that near it stays NULL.
- **Not a live device.** The initial live frame gives it status `unknown`, not online or offline; it is in no phone list.
- **Pipeline:** an ordinary push unit ([OsmAnd ingest](osmand-ingest.md)). The pruner's first run covers the newest day; its archive check prunes what is older.
- **Map link:** `/map?device=&period=` shows that device alone over the imported span, older than the map's default year.
