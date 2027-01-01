---
title: Track direction
parent: Design
---

# Which way a track was driven

Every drawn single drive carries small chevrons pointing the way driven, and a
round mark at its start and a square one at its end. The point cloud and marked
bundles of many drives carry none: there the lines of many directions overlap.
The live trail behind a moving device (and Route analysis' own copy of it) has
chevrons and no end marks; a shared drive still under way has the start mark
only.

- Spaced about 90 px on the screen, computed per whole zoom step
  (`utils/trackChevrons.ts`), so a pan computes nothing and nothing crawls.
- A line refined by viewport patches is measured along its unrefined skeleton,
  so arriving detail moves no chevron outside the stretch it refines.
- The heading is read over a stretch; standing scatter gets none; where a road
  doubles back or is driven twice, chevrons stay 30 px apart, so one direction
  wins at a given place.
- The live trail goes through the fixes its shape and its colours need, bends rounded
  (`utils/drivenShape.ts`): thinned by a fixed step, a turn showed as a few straight
  pieces.
- The live trail is cut at its old end in larger pieces, not with every fix:
  chevrons are counted from where a line starts, so a cut moves them.
- A very long drive doubles the spacing instead of exceeding 20,000.
- They lie on the map (they turn with it), are white in a dark rim to read on
  any speed colour and on a bright or dark ground, and are never pickable: a tap
  belongs to the line.
