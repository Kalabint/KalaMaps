/**
 * Plain words for values on the settings pages, and the part of a worker's
 * free-form `detail` (km_workers.detail) that the pipeline panel does not
 * already show in words.
 */

/** A setting's value in words: booleans as on/off, anything else as it is. */
export function plainValue(v: unknown): string {
	if (typeof v === 'boolean') return v ? 'on' : 'off';
	if (v === null || v === undefined || v === '') return 'none';
	return String(v);
}

/** Detail keys the pipeline panel shows as rows of a station. */
const SHOWN = new Set([
	'tick_s',
	'sources',
	'current_job',
	'enabled',
	'h3_mode',
	'h3_enabled_devices',
	'latest_h3',
	'busy',
	'slots',
	'oldest_s',
	'stall_s'
]);

export interface DetailRow {
	key: string;
	value: string;
}

/** The technical rest of a worker's detail, shown raw with internal names only. */
export function technicalRows(detail: Record<string, unknown> | null | undefined): DetailRow[] {
	return Object.entries(detail ?? {})
		.filter(([key]) => !SHOWN.has(key))
		.map(([key, v]) => ({
			key,
			value: v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)
		}));
}
