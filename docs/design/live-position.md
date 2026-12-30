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

**Rule** (`followEngine.ts`): run on from the newest fix at its speed, less
while braking, along the forecast's way or the heading.

| bound | why |
| --- | --- |
| one usual spacing of the feed, at most 5 s, then to rest | past it the guess has nothing to stand on |
| never further than the way in which the device could still stop (hard braking, after half a second) | a device that stops is not run far past |
| a correction never goes backwards; ahead, the icon slows or stands | no hop, no way back |
| a long way is run in about 2 s | no jump |

The second bound costs: at 70 km/h with updates every 5 s the icon reaches it
before the next update and waits.

**Measured** against a glide to the newest fix without running on (never a
guess, but up to one spacing behind) and against the delayed clock, over
recorded feeds of a phone in a train, a car and the demo taxis: running on put
the icon several times closer to the device's true place than either, in bends
as well, and ran past a stop by some metres, a few times by some tens, where the other
two hardly did.
