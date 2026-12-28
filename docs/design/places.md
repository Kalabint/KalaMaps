---
title: Places
parent: Design
---

# Places with names

A user names a spot ("Home", "Work") and the app says it where it would otherwise say "place 1" or only a time.

- **A place belongs to its namer.** Every read and write of `km_user_places` is bound to one user id; an administrator sees nobody else's. An access key reads its owner's.
- **One rule for "which place"** (`utils/places.ts`, `placeAt`): the nearest place among those whose own radius holds the point. The browser applies it to its list and the drives' end points; the MCP tools apply the same function. Nothing is stored on a drive, so a renamed or moved place applies to all of history.
- **Named where met, and on one page:** drive detail and drive card, Pulse's places map, a long press or right click on `/map`, the card of a standing device, and `/statistics/places`, which holds the list.
- **Table `km_user_places`**, not `km_places`: an installation may hold a `km_places` of its own analysis, and `CREATE TABLE IF NOT EXISTS` would leave ours out without a word. The migration renames only a `km_places` that has `user_id`.
- **Sharing is the namer's switch**, on at first: per share link (`km_share_tokens.places_user_id` = whose names) and in the drive picture (kept on the device).
- **A share link names only where its track stops:** places holding the track's first or last point or a rest of 5 minutes. A home the track drives past, or one far from it, is not sent to the viewer. A live link's last point counts only when the car is still there (newest fix within 200 m, not at driving speed, 5 minutes on): otherwise it names every place a moving car passes. See [Sharing](sharing.html).
- **The picture matches own names on the drive's ends.** Ends without an own place take the map's name.
- **Map labels** are one MapLibre symbol layer under deck's layers, from zoom 12, on unless the Layers panel says otherwise.

Time and stays per place: [Review](review.html). Left out: address lookup from outside the map's tiles.

## The places page

`/statistics/places`. Code: `shared/foundPlaces.ts` (spots, figures, home and work), `utils/placeSuggest.ts` and `utils/placeNaming.ts` (names), `server/storage/placeStays.ts`, `components/stats/PlacesOverview.svelte` (map).

- **Pulse's places map follows the same rule** ([Pulse widgets](pulse-widgets.html), "Places map"): these spots, names, Home and Work and the dismissed ones, over a year of one device's stays; its circles go by drives, not by the 1 % list, which would drop the places often driven to for a short while. With all devices the page clusters them together, so a spot shared by devices can sit a few metres apart there, and Home or Work carry a device's name only there.
- **Nothing is named without a tap.** Names go into share links and pictures. "Save all N places" first asks for the names still missing, one place after another, takes every suggestion of the list, not of the fold, and one tap removes those again.
- **A stay is Review's** (`staysOf` over the kept drives, the running one counted to the newest position only, see [Review](review.html): nights and working hours end there too, so a device silent for years earns no Home), those of 5 minutes and more and the running one: a tracker with ignition cuts a drive at a traffic light. One request per device, so that the list fills while long histories are read and one that fails can be tried again alone. The answers reach the page at most once a second, the last one at once: each hand-over computes all places again. No stay table: the drives of finished days are stored ([Drives](drives.html), "Kept"), and a first read of a year takes seconds to tens of seconds with many devices.
- **A spot is what lies within 75 m of its densest point**, not the 300 m of Review: the ends of one spot's stays scatter within some 60 m and few lie between 60 and 150 m, while 300 m joins a station and the flat beside it. Review shows a user's own places by their own radius, so names taken here separate them there too; its unnamed spots stay at 300 m.
- **Centre and radius** are the median of the ends and the farthest of them plus 15 m, within 50 to 300 m. A smaller radius would leave ends behind as a second spot beside the named one.
- **A found, unnamed spot can be dismissed** (one tap, with Undo), for every period and device. Stored as a circle of at least 75 m round its middle (stays of other periods end up to some 60 m off it) in `km_dismissed_places`, apart from `km_user_places`: share links, the MCP tools, the map labels and the picture read that one and must never meet a dismissed spot. `findPlaces` keeps it, marked: it still holds Home or Work, so neither word moves to another spot, and its time still counts in the device's total, so nothing rises from the fold. The way back is naming the spot (long press or right click on `/map`): a named place takes its stays first.
- **Home and work are asked per device**, each with its own stays: over all devices together only one of several people got a word. **Home** is the spot with most nights (a stay over 03:00, at least 3). **Work** is the spot with most hours on working days (4 h or more between 07:00 and 18:00, Monday to Friday) on at least 3 weeks, and fewer nights than half those days: who is home all day fills working hours too. Night shifts are not found. A word is offered only where that device passes the list's 1 % rule, so it is never on a spot in the fold. A device that already sleeps (works) at a place of that icon is offered no other. A spot that is one device's home and another's work is Home. With more than one home (or work) among all devices the word carries the name of the device with most nights (hours) there ("Home · Van"). The device filter does not change the words.
- **Names, in order:** the points of interest within 40 to 80 m (by radius), nearest first; the street and house number; the locality. A spot slept at (3 nights) gets the street first: a home is not named after the business next door. Tiles are asked only for rows that have been on screen. No tiles: no suggestion, and the row can still be named by hand.
- **Map:** the camera frames the places the 1 % rule lists, not the farthest visit. A circle is no larger than the room the larger ones leave it, down to 3 px. The fold's places are drawn only while it is open.
- **The list is the places holding 1 % of one device's time at all its stays** (in the chosen period; with all devices, of any one), plus those already named; the rest is one fold ("N more places"), each row with its own tick. Against each device's own total, a rarely driven one keeps its places. Time alone keeps shops and halts out, so no kinds are read from the map. A share of the summed time (95 %) listed over a hundred places for a service van. Lost to the fold: a friend visited a few times a year.
- **1000 places at most**, and as many dismissed. `placeAt` and the share link's statement compare the latitude before they measure.
