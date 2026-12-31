---
title: Live position
parent: Design
---

# The live icon shows now

**Decision.** The icon of a live device stands where the device is at this
moment. A received position does not lie ahead of it, bar the frames a
correction takes. Camera, marker, trail end, forecast start and route strip
take the one sample.

**Do not bring back** a clock that trails the feed far enough to interpolate
between two known fixes, for the sake of smoothness. It glides, and leaves the
received positions ahead of the icon by what the feed needs: whoever follows a
device to meet it believes it is not there yet. The same was decided before
for the marker alone (the marker stands on the newest fix).

**Condition.** At a steady speed the speed on screen stays within a quarter of
the driven one, at every speed and every feed spacing up to 5 s. It is not
traded for a shorter overrun at stops: an icon that stands before each update
and is then thrown forward reads as lag, however close it is on average.

**Rule** (`followEngine.ts`): the icon moves along a line, the received fixes up
to the newest and from there the forecast's way, or the heading. It runs on
along it from the newest fix at its speed.

| what shortens or slows the run-on | why |
| --- | --- |
| the braking the last fixes show | a device that stops is not run far past |
| forecast stretches driven much slower than here, by a fifth at most | earlier drives brake there, this one may not |
| an even slowing to rest once the next update is overdue by a little (usual spacing, on a way the longest recent silence, at most 5 s) | past it the guess has nothing to stand on |
| a correction of at most a fifth of the speed, never backwards | no surge, no hop, no way back |
| a long way is run in about 2 s, along the line | no jump, no cut across the fields |

**A feed in bursts** can record every second and be silent for 4 to 5 s. Where
the newest fix lies on a forecast's way, the run-on is laid out for the longest
of the last 32 silences between arrivals (under 15 s, at most 5 s) instead of
the usual spacing, or the icon stands in every one and rushes after it. Only on
a way: straight on for longer would carry it past a missed corner over the
houses. Measured, standing while driving fell from 14 to 7-8 % of the time in a
town recording and from 4 to 0 % on a motorway; even feeds are unchanged.

**Across the line is its own quantity.** A critically damped spring pulls the
icon onto the line; it shares no budget with the pace. A fifth of the speed,
which is right along the road, left the icon metres beside a long bend for as
long as the bend lasted, and over the houses after a missed corner. The spring
is as stiff as the offset is clear: against what the line is unsure of (the
scatter of a fix, and a twentieth of the way run past the newest one) a large
error is gone within a second, a small one is followed slowly, or each noisy
course 100 m ahead would swing the icon. The line under the icon is read rounded
over 8 m to each side, so that a vertex out of place is no swing either.

**The line under the icon does not swing.** A forecast that leaves the held way
behind the icon, or an answer without a way, is not taken while the newest fix
still fits the held one: two exits taking turns leave the icon where it is until
a fix decides. Without a way the run-on turns as the last fixes turn and
straightens out within some seconds; a turn as sharp as a corner is not carried on.

**After a hidden page or a lost socket** the newest fix is there first and the
ones between come from `/api/live-bridge`, which the map's trail asks anyway.
They go to the engines too (`fill`), and an icon that would have to cross a
stretch of 10 s and 100 m that nothing is known of waits up to 1.5 s for them,
then runs the driven way. Where they never come, or the way is over 2 km (it
rushes past unreadably), it glides straight as before. A hole with nothing
asked for (a tunnel) is crossed without waiting. The way not yet run is kept up
to 5 minutes.

Measured against one shared budget, over recorded drives and feeds: the median
distance across the line falls on most feeds, a car's to a third or less, and
the time more than 4 m off from minutes to seconds where a forecast is there.
Sideways reversals of 1 m are fewer than with the shared budget on most feeds,
more on some with a scattered forecast or none, where the line itself is
uncertain; calming those further (softer spring, averaged course) cost distance
across.

**A second record already at the next place** (some trackers write one 10 ms
after the regular one) holds one record interval later, not one update later:
until then the run-on is short of it by the time left.

**Overdue counts from the last arrival, not from the fix.** A fix's age holds
its delivery delay too; measured against it, a feed delivering a second late
slowed down in every interval and fell further behind than a correction could
make up.

On the first fix the spacing is not known yet: a fresh one runs on for 5 s, so
that the icon starts where it should be; an old one (a stored place) stands.

The costs: an abrupt stop with updates every 5 s is overrun by several seconds
of driving, and after a change of speed the icon takes seconds to close the
last metres, with the newest fix ahead of it until then.

A limit on the run-on by the way in which the device could still stop was
tried: under 40 km/h at 2 s it cut the run short of one spacing, and the icon
pulsed with every update.

**Measured** against a glide to the newest fix without running on and against
the delayed clock, over recorded feeds of a phone in a train, a car and the
demo taxis: running on puts the icon several times closer to the device's true
place than either.
