---
title: Messages
parent: Design
---

# Messages about devices

A user makes a rule for a device they may see: it arrives at or leaves one of their places, it has not reported for N hours, its battery is below N %. An administrator sets up where messages go (webhook or ntfy topic) under Connections; users pick a target by name. Code: `server/messages/` (`detect.ts` is the whole of "when") and its tables in [Service Contracts](contracts.html#message-tables).

## Where the rules are evaluated

In the web service, following `km_positions` behind a cursor stored per device.

- **It is the one place every position passes.** The loader writes Traccar's positions there, the web service writes the phones'; the loader despikes both.
- **The live feeds are no basis.** The Traccar socket exists only while somebody watches, and the in-process push bus forgets what it carried when the process ends.
- **The loader sees the positions too, but not the rules' one hard question.** "Which place" is `placeAt` in TypeScript, and a second copy in Python would drift.
- **Once, also after a restart:** cursor, state and events are written in one transaction. **Once with two instances:** that transaction holds the device's row (`FOR UPDATE SKIP LOCKED`), a sender claims an event's row before it sends, and `(rule, time of the event)` is unique.
- **Cost follows what is new.** Only devices with a rule are read, from their cursor on; a tick finds them with one index probe each.
- A device's rules see only what comes after its cursor. A fix that arrives later with an older time (Traccar late recovery, a phone sending out of order) is not read again: a missed message, never a second one.

## When a rule fires

A wrong message is worse than a late one.

- **Despiked rows.** A jump that comes back must not read as "left". The price is time: a phone's fix is judged about 5 minutes after it was made, so an arrival is said about 10 minutes after the stop. A departure waits longer: the despiker holds an excursion open until the device returns or has been seen away for 15 minutes, and a device that falls silent first would keep it open for a day, so a row still unjudged after 15 minutes in the database counts. A departure is said 5 to 20 minutes after it. That is a phone that sends to KalaMaps itself; for a Traccar device the loader holds an open excursion for one tick only ([loader](loader-control-plane.html#despike-in-the-loader-in-place)), so its departure is said a tick or two after it, and a drift that stays out for minutes can read as one.
- **Arrived** is the parked rule (`storage/parked.ts`, `standsSince`) applied fix by fix: within 200 m for 5 minutes, and the spot belongs to the place by `placeAt`. Driving past is no arrival.
- **A sleeping tracker** sends nothing once it stands. A fix at rest followed by 15 minutes of nothing (the silence that ends a drive) counts, read by the clock only while the loader and, for a Traccar device, Traccar answer, and not in the first 15 minutes of the web service, while phones still hold fixes. Such an arrival is said 15 minutes after the stop.
- **Left** is two fixes outside the radius by more than their own accuracy and more than 200 m from where the device rested. A device stopped at the edge neither leaves nor arrives again however its position wanders.
- **Coarse fixes** (accuracy over 200 m) move nothing; an arrival also needs one no coarser than the place's radius.
- **Silent**: after the hours asked, and never sooner than 1.25 times the device's own usual longest silence, the fourth longest gap of the last four weeks. A car that stands all weekend is not reported on Saturday. Under a week of positions: no message, and the list says so.
- **Battery**: once when the level falls below; again only after it has been 5 points above.
- **Nothing before the rule.** What happened before a rule was made, switched on, given back its right or its place moved is state, not news. That also silences backfill and history loads; imported rows (negative ids) are not read at all.
- **Age:** nothing older than 6 hours is sent; the list says "noticed too late". An arrival of this morning is history, and a phone that comes back after a day must not replay it. A phone that was offline for an hour gets its message, with the time it happened.
- **Kept 30 days:** events hold positions, so older ones are deleted once a day; a rule's newest and its newest sent one stay for the list.

## Sending

- The time of the event is always in the message. The place's name, a link to the drive and the coordinates are switches of the rule's maker, all off at first: a target may be a third party's server.
- Every event has an id that stays the same on each attempt. A failed attempt is repeated after 1, 5, 15, 60 and 240 minutes, then marked failed in the list. After no answer at all, the other events waiting on that target wait with it, without an attempt of their own, so that a dead target costs one timeout; the age limit holds for every attempt. A process that dies between sending and noting it sends once more, with the same id.
- A right taken away, a disabled user or device, a deleted place: asked before evaluating and again before every attempt.
- Only administrators enter addresses, since the server posts to them. Redirects are not followed. A stored token is not carried over to an address on another host.
- While a rule watches a Traccar device, its server's device list is read every minute instead of every ten: the loader fetches only up to what that list says.

Left out: e-mail, web push (needs https), quiet hours, speed limits.
