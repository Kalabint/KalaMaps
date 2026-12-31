---
title: Sharing a position
parent: Design
---

# Sharing a position

A share link shows one device over one window to whoever holds it. It is made with the Share button (device card; on a drive the Link tab of the sheet, see [Drive picture](drive-picture.html)), on Settings → Share links (administrators; everyone else sees and ends their own links there), or by a phone through Traccar (`/api/share-tokens`).

## Who is answered what

The server cuts. A field, position or name that a link leaves out is in no answer, frame or page source. A link's socket carries the same frames for a signed-in viewer as for a stranger, and so do its page and track: no viewer's own rights widen or narrow a link. One thing differs on the page: a viewer whose session is valid gets `back: true` (no name, no id) on the viewer, the password form and the 404 page, for the button back to `/map`, and that answer is `private, no-store`. A guest's page has no key, markup or request of it.

| Request                           | Link                                                                | Answer                                                                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /tripshare/{token}`          | unknown, or over (expired, ended, revoked, maker without the right) | 404 "Trip-Share link not valid": one status, text, title and set of headers, so nobody learns whether a link ever existed                                                                                                                                             |
|                                   | has a password, not entered                                         | the password form only                                                                                                                                                                                                                                                |
|                                   | open                                                                | window, whether it is live and until when, zoom brackets; device name, place names: only when switched on; whether speed is on                                                                                                                                        |
| `POST /tripshare/{token}?/unlock` | has a password                                                      | the cookie, or 403/429                                                                                                                                                                                                                                                |
| `GET /tripshare/{token}/track`    | unknown or over / locked                                            | 404 / 403                                                                                                                                                                                                                                                             |
|                                   | over 300 requests a minute from one address                         | 429                                                                                                                                                                                                                                                                   |
|                                   | open                                                                | positions `ts, lat, lng, course, alt` inside the link's window, `speed` only when on; distance; top speed only when speed is on; the last known position only when switched on and the window has no fix; the way ahead and arrival only when on and the link is live |
| socket `/ws/traccar?token=`       | unknown, over, locked                                               | refused (401)                                                                                                                                                                                                                                                         |
|                                   | open                                                                | `{positions}` only, each `fixTime, latitude, longitude, course, altitude`, `speed` only when on, inside the window; no device, no id, no name, no event                                                                                                               |
|                                   | ends while open                                                     | closed with 1008 at once, nothing sent meanwhile; an end set, moved or removed while open (the link's own, or the maker's account expiry) counts from the next check, which every change starts                                                                       |
| `GET /api/shares`                 | session                                                             | the caller's own links, nobody else's                                                                                                                                                                                                                                 |
| `POST /api/shares`                | session, device granted to the caller                               | a new link; 403 for any other device                                                                                                                                                                                                                                  |
| `GET`, `PATCH /api/shares/{id}`   | session, maker or administrator, link still running                 | its switches, or the change to them; 404 otherwise                                                                                                                                                                                                                    |
| `DELETE /api/shares/{id}`         | session                                                             | ends the caller's own link (removes it when already over); 404 for anyone else's                                                                                                                                                                                      |
| Settings → Share links            | administrator                                                       | all links, with who made them                                                                                                                                                                                                                                         |

A running link can be changed: the switches, the destination and the password, by its maker, or by an administrator for anyone's (Edit in Settings → Share links, and the sheet of a link on the device card). Each switch is saved as it is set, and an open page follows: its socket is told (`{changed: true}`) and it reads the link anew, without counting a visit. Place names and the destination are the maker's: an administrator switches another's on only with the maker's places and can switch the destination off, never choose it. A link without a maker has no destination. Last known position can be switched only while the window has no fix.

Access keys reach none of these: they are read only, by the list in `api/catalog.ts`.

A link ends by its own rules only: expired, ended, revoked, its maker without the device. A connection that is disabled or removed does not darken the links of its devices: a link names its server, and its track is read from KalaMaps' tables. The socket then sends the last stored position the link may show, and positions arrive again once the connection is back.

The app's answers name a link by its path (`/tripshare/{token}`) unless `PUBLIC_SHARE_BASE` is set: the browser adds the address it uses, since the server takes itself for https.

## The maker's right

`km_share_tokens.created_by` is the account that made the link (NULL: a link from before, or made by a phone with its Traccar token). Such a link works only while that account is enabled, not expired, and holds the device (an administrator holds every device). This is part of the lookup every request does, so no path of taking a right away can miss it. Taking the device away (or administrator rights), disabling the account and a password reset also end that account's links for good (`revoked_at`), so that granting the device again does not bring an old link back. A lapsed expiry date only pauses them: a later date brings them back. Deleting the account deletes its links.

An open socket is told at once (`shareBus.ts`, in process) and checks again before it sends anything more; the periodic re-check (`KM_WS_RECHECK_S`) covers changes made past this process.

## What the switches mean

Stored as `km_share_tokens.shows`. NULL, on every link made otherwise, is: no name, speed, whole window, no way ahead.

- **Last known position**: see [Windows](#windows). A link without the entry shows none.
- **Device name**: in the page, and in the link's preview in a chat ("Van on KalaMaps", and that it is live), so a forwarded link says who. Switched off, or behind a password not entered, the preview names nobody.
- **Speed**: hides the figures, the colours and the gauge. A track with times still lets a reader work out how fast it went; only the figures are left out.
- **Place names** (on at first): the maker's own places where the track starts, ends or rests (`km_share_tokens.places_user_id`, see [Places](places.html)).
- **Nothing hides places in a share:** automatic hiding can be worked out from two shares, and a circle per user goes stale with a move.
- **Way ahead and arrival** (live only, off at first): the maker picks one of their places. The estimate is read from the device's own earlier drives that came past here in this direction and reached that place; the middle one gives the time and the line. No such drive, no estimate. The way counts from the newest position the server can have, which includes the connection's last minutes ahead of the database. A drive that was silent for long on the way, also right after the spot, is not counted. Where no position has come for longer than the rest takes, the rest counts from the present. The page says `arriving` within a minute of the time, never a time that has passed. Nothing is asked of an outside router. The destination is only ever a place the sheet has shown: a remembered place that is not among the account's leaves the switch off, no other steps in. It shows where the place is. The estimate is kept per car and place, so it says when and where the car was that it was computed for, and a link gets it only if it may show that position.

## Windows

- **From now** starts at the moment the link is made. Nothing with an earlier fix time comes through it, whenever it arrives, so a link does not tell where the device was before, and fixes recorded offline earlier stay out.
- **Last known position** (from now only, on at first): so that a parked car shows at once and says when it was last seen. One point with its time, taken when the link is made and kept with it, so a later upload does not move it. Not part of the track: no line, distance or slider. Gone once the window has a fix.
- **Live**: from now or from the start of the running drive; until one hour on, a time today, or until ended. The link ends with the window.
- **A drive**: the drive's window; the link lasts a week, a month or for ever.
- A drive shared just after it ends is not archived yet: the track endpoint fills a finished window's own end from the raw fixes. Place names come from the archive alone.
