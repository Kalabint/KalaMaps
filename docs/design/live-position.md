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

**Rule** (`followEngine.ts`): run on from the newest fix at its speed, along
the forecast's way or the heading.

| what shortens or slows the run-on | why |
| --- | --- |
| the braking the last fixes show | a device that stops is not run far past |
| forecast stretches driven much slower than here | earlier drives brake there |
| an even slowing to rest, from a little past the usual spacing (at most 5 s) on | past it the guess has nothing to stand on |
| a correction of at most a fifth of the speed, never backwards | no surge, no hop, no way back |
| a long way is run in about 2 s | no jump |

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
