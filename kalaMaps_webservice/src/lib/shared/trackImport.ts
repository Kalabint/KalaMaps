/**
 * What the track import's browser side and server side agree on. A batch is a list of
 * compact rows, so a few thousand fixes stay well under adapter-node's body limit.
 */

/** [epoch ms, lat, lon, speed in knots, course, altitude, accuracy, 1 = speed derived] */
export type ImportRow = [
	number,
	number,
	number,
	number | null,
	number | null,
	number | null,
	number | null,
	0 | 1
];

/** Fixes per request: about 300 KB at most, under the 512 KB BODY_SIZE_LIMIT default. */
export const IMPORT_BATCH = 4000;

/** 1 January 1990: nothing recorded a GPS track for the public before it. */
export const IMPORT_MIN_MS = Date.UTC(1990, 0, 1);
/** A day of slack for a clock running ahead. */
export const IMPORT_FUTURE_MS = 86_400_000;

export const IMPORT_KEY = /^[0-9a-f]{16}$/;

/**
 * km_devices.unique_id of an imported device. It names the files the device came from and
 * says whether batches are still taken: 'import:' while open, 'imported:' once finished.
 */
export const openImportId = (key: string): string => `import:${key}`;
export const doneImportId = (key: string): string => `imported:${key}`;
/** True for those values: they are bookkeeping, not an identifier to show. */
export const isImportId = (uniqueId: string): boolean =>
	/^import(ed)?:[0-9a-f]{16}$/.test(uniqueId);

export type SkipReason = 'noTime' | 'place' | 'zero' | 'time' | 'duplicate' | 'sameTime';

/** Why a fix is left out, or null when it is stored. */
export function rejectFix(ms: number, lat: number, lon: number, now: number): SkipReason | null {
	if (!Number.isFinite(ms)) return 'noTime';
	if (ms < IMPORT_MIN_MS || ms > now + IMPORT_FUTURE_MS) return 'time';
	if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) return 'place';
	if (lat === 0 && lon === 0) return 'zero';
	return null;
}
