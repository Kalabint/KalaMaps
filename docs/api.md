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

**Limits:** 120 requests a minute per key; 30 wrong keys a minute per client address. Past either: 429 with `Retry-After`. One MCP tool call counts as one request.

Use HTTPS outside your own network: over plain HTTP the key travels readable.

## HTTP

`GET /api/openapi.json` (session or key) lists every endpoint a key may call, with parameters and answers. Anything else answers 403.

```bash
export KALAMAPS_KEY=kmk_...
curl -H "Authorization: Bearer $KALAMAPS_KEY" http://<host>:27155/api/devices

curl -H "Authorization: Bearer $KALAMAPS_KEY" \
  "http://<host>:27155/api/drives?device=<serverId>:<id>&from=2026-03-01T00:00:00Z&to=2026-03-08T00:00:00Z"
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
| `activity`         | distance, moving time, drives per day, up to 31 days       |
| `drives`           | drives in a range: start, end, distance, top speed, places |
| `review`           | a month or a year: totals and the period before            |
| `time_at_places`   | time, stays, days and usual times per place                |
| `drive_track`      | path of up to 24 h, thinned to 200 points                  |
| `passes`           | which drives went past a place                             |
| `usual_speed`      | historical speed at a place, direction and hour (UTC)      |
| `travel_time_area` | area reachable within some minutes, farthest point per way |

A request with a browser `Origin` other than the server's own is refused.
