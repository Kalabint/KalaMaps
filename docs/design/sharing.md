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
| `POST /api/shares` | session, device granted to the caller | a new link; 403 for any other device |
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
- **Place names**: the maker's own places where the track starts, ends or rests (`km_share_tokens.places_user_id`, see [Places](places.html)). With the ends hidden, a place holding a hidden end is left out too.
- **Start and end** off: the drive picture's rule (`picture/track.ts`), 300 m of way, a fifth of a short drive. A fix counts as outside only once it is also 150 m from the end as the crow flies, so that a standing tracker's scatter cannot add up to a way out. A live link has no end yet, so it hides the start only: nothing at all is shown until the device is away from it.
- **Around a hidden end** nothing within half the cut (150 m) is sent, whenever it was recorded: one bad position, a drift or the way back would otherwise show the spot. Track, socket, distance and top speed (a step with a fix in there adds nothing), way ahead and place names all apply it. The guest sees the marker stay at the last visible position, with its age, and a straight line across what is left out.
  - An end is the first fix of the window and the last one before it, and for a finished window also the last fix and the first one after it: the device stands there before and after, so a bad first or last fix must not stand in for the spot.
  - A fix whose own accuracy figure exceeds that distance is neither an end nor a way out; no figure, or 0, counts.
- **Way ahead and arrival** (live only, off at first): the maker picks one of their places. The estimate is read from the device's own earlier drives that came past here in this direction and reached that place; the middle one gives the time and the line. No such drive, no estimate. Nothing is asked of an outside router. It shows where the place is. The estimate is kept per car and place, so it says when and where the car was that it was computed for, and a link gets it only if it may show that position. The part of its line near a hidden start is left out, also when the place is there: the line then stops short of it.

## Windows

- **From now** starts at the position the device has at that moment, at its own fix time however old, so a parked car shows at once and says when it was last seen. With the start hidden it starts at the present and shows nothing until the device has left the spot.
- **Live**: from now or from the start of the running drive; until one hour on, a time today, or until ended. The link ends with the window.
- **A drive**: the drive's window; the link lasts a week, a month or for ever.
- A drive shared just after it ends is not archived yet: the track endpoint fills a finished window's own end from the raw fixes. Place names come from the archive alone.
