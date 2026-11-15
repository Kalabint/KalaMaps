import { isValid } from 'date-fns';

const HOUR_MS = 3_600_000;

/**
 * A range ending within the last hour is a rolling "up to now" window. Its end goes
 * up to the next full hour and its start down to a full hour, so the tile and heat
 * block URLs stay the same for an hour and the browser cache (max-age 1 h) serves
 * them across reloads. Fixes newer than that hour show once it turns. An exact
 * range, ending earlier, is returned as given.
 */
export function cacheableRange(tStart: Date, tEnd: Date): [Date, Date] {
	if (!isValid(tStart) || !isValid(tEnd) || Date.now() - tEnd.getTime() >= HOUR_MS)
		return [tStart, tEnd];
	return [
		new Date(Math.floor(tStart.getTime() / HOUR_MS) * HOUR_MS),
		new Date(Math.ceil(tEnd.getTime() / HOUR_MS) * HOUR_MS)
	];
}
