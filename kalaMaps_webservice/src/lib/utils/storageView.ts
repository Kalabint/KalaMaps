import { formatBytes, type SegmentKey, type StorageSummary } from '$lib/utils/storageUse';

export type StorageView = 'summary' | 'details';
export const STORAGE_VIEW_KEY = 'km_storage_view';

/** The stored choice; anything unknown or missing falls back to the Summary. */
export const parseStorageView = (raw: string | null): StorageView =>
	raw === 'details' ? 'details' : 'summary';

/** One table's live state, as /api/status/tables reports it. */
export interface LiveTable {
	name: string;
	rows: number | null;
	latestFixtime: string | null;
}

/** A row of the Summary table on Settings > System. */
export interface StorageRow {
	key: SegmentKey;
	label: string;
	/** The table behind a plain-named label, shown beside it; '' where the label is the table. */
	table: string;
	/** What the row's figures cover, where the label alone would overstate it; '' if nothing. */
	note: string;
	/** The status/tables entry the live columns read; null for rest, which has none. */
	liveName: string | null;
	/** That entry; null until status/tables answers, or when it lacks the table. */
	live: LiveTable | null;
	/** Size and share of the database tables; null without a storage read (and for non-admins). */
	bytes: number | null;
	pct: number | null;
}

/**
 * The Summary rows: km_positions, km_pruned, H3 and, for admins, rest. The live columns
 * (rows, latest fixtime) come from status/tables, which any user may read; size and share
 * come from /api/storage, which is admin-only, so a non-admin gets neither, no rest row,
 * and H3 under the one table its live columns describe. For an admin, H3's size sums
 * every core km_h3_* table while its live columns are km_h3_agg's, and the note says so.
 */
export function storageRows(
	tables: LiveTable[],
	summary: StorageSummary | null,
	isAdmin: boolean
): StorageRow[] {
	const s = isAdmin ? summary : null;
	const n = s?.h3Tables.length;
	const base: Omit<StorageRow, 'live' | 'bytes' | 'pct'>[] = [
		{
			key: 'positions',
			label: 'Input cache',
			table: 'km_positions',
			note: '',
			liveName: 'km_positions'
		},
		{
			key: 'pruned',
			label: 'Thinned positions',
			table: 'km_pruned',
			note: '',
			liveName: 'km_pruned'
		},
		isAdmin
			? {
					key: 'h3',
					label: 'H3',
					table: '',
					note: `${n ? `size of ${n} core km_h3_* tables; ` : ''}rows and fixtime of km_h3_agg`,
					liveName: 'km_h3_agg'
				}
			: { key: 'h3', label: 'km_h3_agg', table: '', note: '', liveName: 'km_h3_agg' }
	];
	if (isAdmin)
		base.push({
			key: 'rest',
			label: 'rest',
			table: '',
			note: s
				? `core ${formatBytes(s.restCoreBytes)} · other tables ${formatBytes(s.restOtherBytes)}`
				: '',
			liveName: null
		});
	return base.map((r) => {
		const seg = s?.segments.find((x) => x.key === r.key);
		return {
			...r,
			live: (r.liveName && tables.find((t) => t.name === r.liveName)) || null,
			bytes: seg ? seg.bytes : null,
			pct: seg ? seg.pct : null
		};
	});
}

/** A part of the share bar: its width in percent of the bar, unrounded. */
export interface BarPart {
	key: SegmentKey;
	label: string;
	bytes: number;
	pct: number;
	width: number;
}

/** The share bar's parts, in segment order; a part with no bytes draws nothing. */
export function barParts(summary: StorageSummary): BarPart[] {
	if (summary.totalBytes <= 0) return [];
	return summary.segments
		.filter((s) => s.bytes > 0)
		.map((s) => ({ ...s, width: (s.bytes / summary.totalBytes) * 100 }));
}
