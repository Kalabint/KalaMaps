---
title: Sharing a position
parent: Design
---

# Sharing a position

A share link shows one device over one window to whoever holds it. It is made with the Share button (device card, a drive's links), on Settings → Share links (administrators), or by a phone through Traccar (`/api/share-tokens`).

## Who is answered what

The server cuts. A field, position or name that a link leaves out is in no answer, frame or page source. A link's socket carries the same frames for a signed-in viewer as for a stranger, and so do its page and track: no viewer's own rights widen or narrow a link.

| Request | Link | Answer |
| --- | --- | --- |
| `GET /tripshare/{token}` | unknown token | 404, the same for every such token |
| | over (expired, ended, maker without the right) | 410, "This link is over", nothing of the link |
| | has a password, not entered | the password form only |
| | open | window, whether it is live and until when, zoom brackets; device name, place names: only when switched on; whether speed and the hidden start are on |
| `POST /tripshare/{token}?/unlock` | has a password | the cookie, or 403/429 |
| `GET /tripshare/{token}/track` | unknown / over / locked | 404 / 410 / 403 |
| | open | positions `ts, lat, lng, course, alt` inside the visible window (below), `speed` only when on; distance, top speed only when on; the way ahead and arrival only when on and the link is live |
| socket `/ws/traccar?token=` | unknown, over, locked | refused (401) |
| | open | `{positions}` only, each `fixTime, latitude, longitude, course, altitude`, `speed` only when on, inside the visible window; no device, no id, no name, no event |
| | ends while open | closed with 1008 at once, nothing sent meanwhile; an end set, moved or removed while open (the link's own, or the maker's account expiry) counts from the next check, which every change starts |
| `GET /api/shares` | session | the caller's own links, nobody else's |
| `POST /api/shares` | session, device granted to the caller | a new link; 403 for any other device; 422 for a finished drive that would show nothing |
| `DELETE /api/shares/{id}` | session | ends the caller's own link (removes it when already over); 404 for anyone else's |
| Settings → Share links | administrator | all links, with who made them |

Access keys reach none of these: they are read only, by the list in `api/catalog.ts`.

The app's answers name a link by its path (`/tripshare/{token}`) unless `PUBLIC_SHARE_BASE` is set: the browser adds the address it uses, since the server takes itself for https.

## The maker's right

`km_share_tokens.created_by` is the account that made the link (NULL: a link from before, or made by a phone with its Traccar token). Such a link works only while that account is enabled, not expired, and holds the device (an administrator holds every device). This is part of the lookup every request does, so no path of taking a right away can miss it. Taking the device away (or administrator rights), disabling the account and a password reset also end that account's links for good (`revoked_at`), so that granting the device again does not bring an old link back. A lapsed expiry date only pauses them: a later date brings them back.

An open socket is told at once (`shareBus.ts`, in process) and checks again before it sends anything more; the periodic re-check (`KM_WS_RECHECK_S`) covers changes made past this process.

## What the switches mean

Stored as `km_share_tokens.shows`. NULL, on every link made otherwise, is: no name, speed, whole window, no way ahead.

- **Device name**: in the page only, never in the link preview, which says nothing about who.
- **Speed**: hides the figures, the colours and the gauge. A track with times still lets a reader work out how fast it went; only the figures are left out.
- **Place names**: the maker's own places where the track starts, ends or rests (`km_share_tokens.places_user_id`, see [Places](places.html)). With the ends hidden, a place whose middle lies in an area or that holds a spot is left out too.
- **Start and end** off: a hidden end hides an **area**, and nothing in an area is ever sent, whenever it was recorded. Geometry only: no way, speed or accuracy decides that the device has left. Track, socket, distance and top speed (a step with a fix in an area adds nothing), way ahead and place names all apply it. The window is the fixes outside all areas; the guest sees the marker stay at the last one, with its age, and a straight line across what is left out. A live link has no end yet, so it hides the start only. The drive picture keeps its own rule (`picture/track.ts`).
  - **Area of a spot**: the circle round the middle of the 200 m grid square that holds it (rows by latitude, columns by the width at the row's middle), radius half the diagonal plus 150 m. The spot is at least 150 m inside, and who reconstructs the circle learns the square.
  - **Spots**: the last fix before the window and the first in it, and for a finished window the last in it and the first after it; each as recorded and once more without spikes and fixes rougher than 150 m. More areas do no harm, a missing one does.
  - **Waking receiver**, the same at both ends (a live link has a start only): when the fix beyond the end is missing, or lies in none of the areas of the end's own fixes and is more than two minutes away in time, every fix within two minutes of the end's outermost fix is a spot and nothing of those minutes is shown. A fix beyond within two minutes shows the receiver was awake, so a link made on the road does not lose its first minutes.
  - **Times**: the page of a link with hidden ends gets the visible window, never the stored one, whose instants are the departure and the arrival: from the last shown position, the time to the arrival told how far on the spot is. A live link that shows nothing yet gets the present.
  - Why not a circle round the spot, cut by way: (A) the track broke off on its edge, so two trips gave its centre; (B) a bad or rough first fix, with the last one elsewhere, left the home open; (C) way is counted only with a speed, so a tracker without one showed nothing.
  - **Limits**: the grid is fixed, since a random offset per link could be averaged out over several; a spot at the border of squares may fall into either, which narrows it to near that border. A receiver wrong for longer than the two minutes is not covered, nor one that is wrong and still sends within two minutes beyond the end, nor one whose first fix repeats the last one before the window (a cached position) after it was moved while off. The database's box test (totals, window, place names) does not reach across the date line. A link made on the road hides its own start, not a home the car returns to. The link's own end date is sent, which tells when it was made.
  - A finished window with nothing outside its areas, or one position only, gets no link (422).
- **Way ahead and arrival** (live only, off at first): the maker picks one of their places. The estimate is read from the device's own earlier drives that came past here in this direction and reached that place; the middle one gives the time and the line. No such drive, no estimate. Nothing is asked of an outside router. It shows where the place is. The estimate is kept per car and place, so it says when and where the car was that it was computed for, and a link gets it only if it may show that position. The part of its line near a hidden start is left out. To a place in a hidden area there is no way ahead at all: the arrival time would tell how far beyond the line it is.

## Windows

- **From now** starts at the position the device has at that moment, at its own fix time however old, so a parked car shows at once and says when it was last seen. With the start hidden it starts at the present and shows nothing until the device has left its area.
- **Live**: from now or from the start of the running drive; until one hour on, a time today, or until ended. The link ends with the window.
- **A drive**: the drive's window; the link lasts a week, a month or for ever.
- A drive shared just after it ends is not archived yet: the track endpoint fills a finished window's own end from the raw fixes. Place names come from the archive alone.
