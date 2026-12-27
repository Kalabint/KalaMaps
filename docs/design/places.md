---
title: Places
parent: Design
---

# Places with names

A user names a spot ("Home", "Work") and the app says it where it would otherwise say "place 1" or only a time.

- **A place belongs to its namer.** Every read and write of `km_places` is bound to one user id; an administrator sees nobody else's. An access key reads its owner's.
- **One rule for "which place"** (`utils/places.ts`, `placeAt`): the nearest place among those whose own radius holds the point. The browser applies it to its list and the drives' end points; the MCP tools apply the same function. Nothing is stored on a drive, so a renamed or moved place applies to all of history.
- **Named where met, no page of its own:** drive detail and drive card (start, end), Pulse's places map, a long press or right click on `/map`, the card of a standing device. Preferences holds the list.
- **Sharing is the namer's switch**, off at first: per share link (`km_share_tokens.places_user_id` = whose names) and in the drive picture (kept on the device).
- **A share link names only where its track stops:** places holding the track's first or last point or a rest of 5 minutes. A home the track drives past, or one far from it, is not sent to the viewer. A live link's last point counts only when the car is still there (newest fix within 200 m, not at driving speed, 5 minutes on): otherwise it names every place a moving car passes. A stop in a hidden area names nothing, nor is a place named whose middle lies in one; with hidden ends the points where the track is cut are no stops: the car drives past them (see [Sharing](sharing.html)).
- **The picture matches own names on the whole drive's ends**, also with "Hide start and end": the name carries no position. Ends without an own place take the map's name.
- **Map labels** are one MapLibre symbol layer under deck's layers, from zoom 12, on unless the Layers panel says otherwise.

Arrival and departure messages for a place: [Messages](messages.html).

Time and stays per place: [Review](review.html). Left out: address lookup from outside.
