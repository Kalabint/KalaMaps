/**
 * Whether this device draws the fog with depth (fogVolume.ts) smoothly, told from the times of the
 * map's own pictures while it moves. A device that does not is remembered in this browser, until the
 * app's next version tries again.
 */
import { version } from '$app/environment';

/** The intervals between pictures that are judged. */
export const JUDGED = 40;
/** A median interval longer than this is under 45 pictures a second. */
const SLOW_MS = 1000 / 45;
const KEY = 'km_fog_slow';

/** Without localStorage nothing is remembered. */
export function rememberedSlow(): boolean {
	try {
		return localStorage.getItem(KEY) === version;
	} catch {
		return false;
	}
}

export function createPace() {
	const took: number[] = [];
	let last: number | null = null;
	return {
		/** Whether the verdict is still to come. */
		judging: () => took.length < JUDGED,
		/** A picture of the moving map. Once, after JUDGED intervals, whether the device keeps up; else null. */
		picture(now: number): boolean | null {
			const since = last === null ? null : now - last;
			last = now;
			if (since === null || took.length === JUDGED) return null;
			if (took.push(since) < JUDGED) return null;
			// The median: single hitches, a tile or the shader's first compile, do not count.
			const keeps = [...took].sort((a, b) => a - b)[JUDGED >> 1] <= SLOW_MS;
			if (!keeps) {
				try {
					localStorage.setItem(KEY, version);
				} catch {
					// no memory: the next load measures again
				}
			}
			return keeps;
		},
		/** The map stands: what passes until it moves again is no interval. */
		rest() {
			last = null;
		}
	};
}
