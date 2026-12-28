/** What a track file's card says: its way of three stations, and what the check found. */
import type { FileContent, FileStatus } from '$lib/shared/trackImport';

export const STATIONS = [
	{ label: 'Uploaded', icon: 'upload' },
	{ label: 'Checked', icon: 'fact_check' },
	{ label: 'Imported', icon: 'place' }
] as const;

/** The station a file is at, those before it being done. */
export interface Way {
	at: 0 | 1 | 2;
	state: 'done' | 'run' | 'next' | 'failed';
	/** Said under that station. */
	note: string;
}

const WAY: Record<Exclude<FileStatus, 'failed'>, Way> = {
	uploading: { at: 0, state: 'run', note: 'Uploading' },
	stored: { at: 1, state: 'run', note: 'Waiting' },
	checking: { at: 1, state: 'run', note: 'Being checked' },
	checked: { at: 2, state: 'next', note: 'Not yet' },
	go: { at: 2, state: 'run', note: 'Waiting' },
	loading: { at: 2, state: 'run', note: 'Being imported' },
	loaded: { at: 2, state: 'done', note: '' },
	remove: { at: 2, state: 'run', note: 'Waiting to be taken out' },
	removing: { at: 2, state: 'run', note: 'Being taken out' },
	removed: { at: 2, state: 'next', note: 'Taken out' }
};

/** A failure stops at the check unless the file has been through it. */
export function wayOf(status: FileStatus, content: FileContent): Way {
	if (status !== 'failed') return WAY[status];
	return { at: content.points === undefined ? 1 : 2, state: 'failed', note: 'Failed' };
}

/** The line leading into station `i`. */
export function lineInto(way: Way, i: number): { pipe: 'ok' | 'warn' | 'off'; flowing: boolean } {
	// the first station has no line into it: its light runs on the one that leaves it
	if (way.at === 0 && way.state === 'run' && i === 1) return { pipe: 'ok', flowing: true };
	if (i < way.at) return { pipe: 'ok', flowing: false };
	if (i > way.at || way.state === 'next') return { pipe: 'off', flowing: false };
	return { pipe: way.state === 'failed' ? 'warn' : 'ok', flowing: way.state === 'run' };
}

export const count = (n: number) => n.toLocaleString('en-GB');
export const km = (v: number) => `${v.toLocaleString('en-GB', { maximumFractionDigits: 1 })} km`;
export const size = (b: number) =>
	b < 1e6 ? `${Math.max(1, Math.round(b / 1000))} kB` : `${(b / 1e6).toFixed(1)} MB`;

const dayFmt = new Intl.DateTimeFormat('en-GB', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit'
});
export const when = (ms: number | null | undefined) => (ms == null ? '' : dayFmt.format(ms));

const REASONS: Record<string, string> = {
	noTime: 'without a time',
	place: 'without a valid place',
	zero: 'at 0, 0 (no GPS fix)',
	time: 'dated before 1990 or in the future',
	duplicate: 'there twice',
	sameTime: 'at the same instant as another'
};

export interface Fact {
	label: string;
	value: string;
}

/**
 * What the check found, in columns: what the file holds, when, and against the device.
 * Only rows that say something.
 */
export function facts(c: FileContent): Fact[][] {
	if (c.points === undefined) return [];
	const holds: Fact[] = [{ label: 'Points', value: count(c.points) }];
	const span: Fact[] = [];
	const device: Fact[] = [];
	if (c.points) {
		if (c.km !== undefined) holds.push({ label: 'Distance', value: km(c.km) });
		if (c.first != null) span.push({ label: 'From', value: when(c.first) });
		if (c.last != null) span.push({ label: 'To', value: when(c.last) });
	}
	if (c.tracks && c.tracks > 1) holds.push({ label: 'Tracks', value: count(c.tracks) });
	const skipped = Object.entries(c.skipped ?? {})
		.map(([why, n]) => `${count(n)} ${REASONS[why] ?? why}`)
		.join(', ');
	if (skipped) holds.push({ label: 'Skipped', value: skipped });
	if (c.added !== undefined) device.push({ label: 'New', value: count(c.added) });
	if (c.present) device.push({ label: 'Already there', value: count(c.present) });
	if (c.archived) {
		const value = `${count(c.archived)}: of that time only the archive is kept`;
		device.push({ label: 'Left out', value });
	}
	return [holds, span, device].filter((column) => column.length);
}
