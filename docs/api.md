---
title: API and MCP
nav_order: 11
---

# Programmatic access

Programs and AI assistants read KalaMaps with an **access key**: Settings → Access keys.

## Keys

- A key reads what its owner may see, checked on every request. It cannot write. Statistics per H3 cell are made from all devices, not only the owner's.
- Send it as `Authorization: Bearer kmk_...`. It is not read from the URL, and works under `/api/` only; with it the session cookie is ignored.
- Shown once, when made. A lost key is deleted and replaced.
- Stops working when deleted or expired, and while its account is disabled or expired. An administrator who resets the password or disables the account deletes its keys. Changing your own password keeps them: delete a key you no longer trust.
- At most 20 per account.
- A phone's identifier (`uniqueId`) is left out of the device list for keys: it is what the phone posts positions with.

**Limits:** 120 requests a minute per key; 30 wrong keys a minute per client address. Past either: 429 with `Retry-After`. One MCP tool call counts as one request. [Stored observations](#stored-observations) count apart.

Use HTTPS outside your own network: over plain HTTP the key travels readable.

## HTTP

`GET /api/openapi.json` (session or key) lists every endpoint a key may call, with parameters and answers. Anything else answers 403.

```bash
export KALAMAPS_KEY=kmk_...
curl -H "Authorization: Bearer $KALAMAPS_KEY" http://<host>:27155/api/devices

curl -H "Authorization: Bearer $KALAMAPS_KEY" \
  "http://<host>:27155/api/drives?device=<serverId>:<id>&from=2026-03-01T00:00:00Z&to=2026-03-08T00:00:00Z"
```

## Stored observations

`GET /api/observations?device=<serverId>:<id>` answers with everything stored for one device, as stored: NDJSON, one record a line, oldest first. No cap on rows or time.

| Param           | Meaning                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `from`, `to`    | ISO 8601 with offset (send `+` as `%2B`), both included, to the microsecond. Omitted: the whole history |
| `table`         | `raw` (`km_positions`) or `pruned` (`km_pruned`, the archive) alone                                     |
| `reconstructed` | `1`: also the archive's value notes                                                                     |
| `every`         | Sampling, only when given: every n-th observation                                                       |
| `limit`         | One page of this many observations, any number. Omitted: all, streamed                                  |
| `after`         | The cursor of the page before; keep the other parameters                                                |

The answer is gzipped for a client that asks: `curl --compressed -H "Authorization: Bearer $KALAMAPS_KEY" "http://<host>:27155/api/observations?device=<serverId>:<id>"`.

**Records.** `record` says which kind a line is.

- `position`: `server_id`, `deviceid`, `id` (texts: with the first two it names the observation), `stored_in`, `fixtime` (UTC, microseconds), `lon`, `lat`, `altitude`, `accuracy`, `course`, `speed_kn` (knots), `attributes`. From `km_positions` also `gps_error` and `ingested_at`; from the archive also `d_log2`, `t_log2`, `skipped_points`.
- `reconstructed`, only with `reconstructed=1`, after the position that holds them (`host_id`, `host_fixtime`): an extreme the pruner noted of fixes it did not keep, `fixtime`, `key`, `extreme` (`min`, `max`, `min_and_max`, `code`), `value`, `ignition`; a `speed` here is km/h. It is no position. Where the raw row of that fix is still there, the value is in it as well.
- `end`, the last line: `more`, with `after` when true, and `observations`, the count of this answer. With `every` also `sampled`: the method and the count before sampling.

Gotchas:

- An answer without an `end` line was broken off.
- `null` is a value not measured. `gps_error` `true` marks a fix judged a GPS error, `null` one not judged yet; nothing is left out for it. The field is absent where only the archive has the row.
- Nothing is rounded, joined or filled in: two rows at one time are two lines, a fix at 0/0 is one.
- One observation is one line also where both tables hold it (`stored_in`). Should the two copies differ, each has its line.
- `attributes` is the stored JSON text; a long integer in it keeps its digits only in a reader that keeps them. Text that is no JSON comes as `attributes_text`.

**For a key:** 20 requests a minute for this address and the MCP tools `positions` and `drive_track` together, apart from the 120, and one open answer at a time. Both answer 429 with `Retry-After`.

A whole drive (`from`, `to`) or, without them, the whole history:

```python
import json, os, urllib.parse, urllib.request

def observations(device, **params):
    url = "http://<host>:27155/api/observations?" + urllib.parse.urlencode({"device": device, **params})
    key = {"Authorization": "Bearer " + os.environ["KALAMAPS_KEY"]}
    with urllib.request.urlopen(urllib.request.Request(url, headers=key)) as answer:
        for line in answer:
            record = json.loads(line)
            if record["record"] == "end":
                return
            yield record
    raise RuntimeError("the answer was broken off")

drive = list(observations("<serverId>:<id>", **{"from": "2026-03-01T08:00:00Z", "to": "2026-03-01T09:00:00Z"}))
for record in observations("<serverId>:<id>"):
    pass
```

## MCP

A Model Context Protocol server over streamable HTTP at `/api/mcp`: stateless, JSON answers, tools only, all read only. It speaks protocol `2026-07-28` and the handshake of `2025-11-25` / `2025-06-18`.

Claude Code:

```bash
claude mcp add --transport http kalamaps http://<host>:27155/api/mcp \
  --header "Authorization: Bearer $KALAMAPS_KEY"
```

Other clients that take a remote server with headers:

```json
{
  "mcpServers": {
    "kalamaps": {
      "type": "http",
      "url": "http://<host>:27155/api/mcp",
      "headers": { "Authorization": "Bearer kmk_..." }
    }
  }
}
```

| Tool               | Answers                                                    |
| ------------------ | ---------------------------------------------------------- |
| `list_devices`     | names, ids, when last heard                                |
| `last_position`    | newest fix of a device, its age, the named place it is in  |
| `activity`         | distance, moving time, drives per day                      |
| `drives`           | drives in a range: start, end, distance, top speed, places |
| `review`           | a range of days: totals and the range before               |
| `time_at_places`   | time, stays, days and usual times per place                |
| `positions`        | stored observations, a page a call                         |
| `drive_track`      | those of one drive                                         |
| `passes`           | which drives went past a place                             |
| `usual_speed`      | historical speed at a place, direction and hour (UTC)      |
| `travel_time_area` | area reachable within some minutes, farthest point per way |

A request with a browser `Origin` other than the server's own is refused.
