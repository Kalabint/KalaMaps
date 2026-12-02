/**
 * Plain words for the worker status of Settings → System and Services. The workers
 * report a free-form `detail` object (km_workers.detail, plus the statistics data-lag
 * the webservice adds in status.ts); the keys a person can use get a label and a
 * readable value, the rest stay technical and show only with internal names.
 */

/** Liveness of a worker's heartbeat. */
export function runState(alive: boolean): 'running' | 'stopped' {
	return alive ? 'running' : 'stopped';
}

/** The statistics worker's data state. */
export const DATA_STATE: Record<'fresh' | 'behind' | 'stale', string> = {
	fresh: 'up to date',
	behind: 'behind',
	stale: 'out of date'
};

/** A setting's value in words: booleans as on/off, anything else as it is. */
export function plainValue(v: unknown): string {
	if (typeof v === 'boolean') return v ? 'on' : 'off';
	if (v === null || v === undefined || v === '') return 'none';
	return String(v);
}

function seconds(v: unknown): string {
	const n = Number(v);
	return v === null || v === undefined || isNaN(n) ? plainValue(v) : `${Math.round(n)} s`;
}

function count(v: unknown): string {
	return v === 0 || v === null || v === undefined ? 'none' : String(v);
}

function job(v: unknown): string {
	return v === null || v === undefined || v === '' ? 'none' : `#${v}`;
}

function dateTime(v: unknown): string {
	const t = typeof v === 'string' ? Date.parse(v) : NaN;
	return isNaN(t)
		? 'none'
		: new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Detail keys with a plain label; keys not listed here are technical. */
const PLAIN: Record<string, { label: string; value: (v: unknown) => string }> = {
	tick_s: { label: 'Interval', value: seconds },
	sources: { label: 'Connections', value: count },
	current_job: { label: 'Current job', value: job },
	enabled: { label: 'Track processing', value: plainValue },
	h3_mode: { label: 'Statistics detail', value: plainValue },
	h3_enabled_devices: { label: 'Devices taking part', value: count },
	latest_h3: { label: 'Statistics up to', value: dateTime }
};

export interface DetailRow {
	key: string;
	/** Plain label; null for a technical key, shown raw with internal names only. */
	label: string | null;
	value: string;
}

/** The rows of a worker card, in the order the worker reports them. */
export function detailRows(detail: Record<string, unknown> | null | undefined): DetailRow[] {
	return Object.entries(detail ?? {}).map(([key, v]) => {
		const p = PLAIN[key];
		if (p) return { key, label: p.label, value: p.value(v) };
		return {
			key,
			label: null,
			value: v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)
		};
	});
}
