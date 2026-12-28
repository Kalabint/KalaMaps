/**
 * The part of the gap before a moving fix that was moving: all of it, unless the
 * chord is too short for that. Setting off from a stand at a steady pull covers
 * it at half the fix's speed, so twice the chord's time at that speed bounds it.
 * Without the bound the pruner's gap over a stand counts as driven. A gap of 2 s
 * or less is taken whole, which spares the chord of nearly every row. `kmh` must
 * be above 0, so only under a FILTER on MOVING_KMH.
 */
export const movingGap = (kmh: string) =>
	`CASE WHEN fixtime - prev_ft > interval '2 s' THEN LEAST(fixtime - prev_ft,
	   make_interval(secs => ST_DistanceSphere(geom, prev_geom) * 7.2 / ${kmh}))
	 ELSE fixtime - prev_ft END`;
