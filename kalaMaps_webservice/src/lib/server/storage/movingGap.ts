/**
 * The moving part of the gap before a moving fix: at most twice the chord's time
 * at its speed, which setting off from a stand takes; else the pruner's gap over
 * a stand counts as driven. Gaps up to 2 s are taken whole and the chord is on
 * the plane, for cost. Only under a FILTER on MOVING_KMH: `kmh` must be above 0.
 */
const PLANE = `111195 * sqrt((ST_Y(geom) - ST_Y(prev_geom)) ^ 2
	 + ((ST_X(geom) - ST_X(prev_geom)) * cosd(ST_Y(geom))) ^ 2)`;

export const movingGap = (kmh: string, chord = PLANE) =>
	`CASE WHEN fixtime - prev_ft > interval '2 s' THEN
	   LEAST(fixtime - prev_ft, make_interval(secs => ${chord} * 7.2 / ${kmh}))
	 ELSE fixtime - prev_ft END`;
