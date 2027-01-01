/**
 * Whether this device draws the fog with depth (fogVolume.ts) smoothly, told from the times of the
 * map's own pictures while it moves. A device that does not is remembered in this browser for a day:
 * one in battery saving or a hot one gets another try.
 */

/** The intervals between pictures that are judged together. */
export const JUDGED = 40;
/** So many slow ones in a row make a slow device: a page's first, as everything loads, is its worst. */
export const WINDOWS = 3;
/** A median interval longer than this is under 45 pictures a second. */
const SLOW_MS = 1000 / 45;
const REMEMBERED_MS = 24 * 60 * 60 * 1000;
const KEY = 'km_fog_slow_at';

/** Without localStorage nothing is remembered. */
export function rememberedSlow(): boolean {
	try {
		return Date.now() - Number(localStorage.getItem(KEY)) < REMEMBERED_MS;
	} catch {
		return false;
	}
}

export function createPace() {
	let took: number[] = [];
	const slow: number[] = [];
	let last: number | null = null;
	let judged = false;
	return {
		/** Whether the verdict is still to come. */
		judging: () => !judged,
		/** A picture of the moving map. Says once whether the device keeps up; else null. */
		picture(now: number): boolean | null {
			const since = last === null ? null : now - last;
			last = now;
			if (since === null || judged) return null;
			if (took.push(since) < JUDGED) return null;
			// The median: single hitches, a tile or the shader's first compile, do not count.
			const median = took.sort((a, b) => a - b)[JUDGED >> 1];
			took = [];
			const keeps = median <= SLOW_MS;
			if (!keeps && slow.push(median) < WINDOWS) return null;
			judged = true;
			if (!keeps) {
				console.info(
					`fog: flat from now on, median ms between pictures ${slow.map((ms) => ms.toFixed(1)).join(', ')}`
				);
				try {
					localStorage.setItem(KEY, String(Date.now()));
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
