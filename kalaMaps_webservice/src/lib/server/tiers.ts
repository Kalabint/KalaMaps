import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { TIER_SEED } from '$lib/server/storage/kalamapsDb';

export interface Tier {
	log2M: number;
	distanceM: number;
	timeMin: number;
	minZoom: number;
}

export async function listTiers(): Promise<Tier[]> {
	const r = await kmQuery(
		'SELECT log2_m, distance_m, time_min, min_zoom FROM km_tiers ORDER BY log2_m DESC'
	);
	return r.rows.map((row) => ({
		log2M: row.log2_m,
		distanceM: parseFloat(row.distance_m),
		timeMin: parseFloat(row.time_min),
		minZoom: row.min_zoom
	}));
}

export function defaultTiers(): Tier[] {
	return TIER_SEED.map(([log2m, d, t, z]) => ({
		log2M: log2m,
		distanceM: d,
		timeMin: t,
		minZoom: z
	}));
}

/** Validates the full pyramid. Returns an error message or null. */
export function validateTiers(tiers: Tier[]): string | null {
	if (tiers.length === 0) return 'At least one tier is required';
	const lods = new Set<number>();
	const zooms = new Set<number>();
	for (const t of tiers) {
		if (!Number.isInteger(t.log2M) || t.log2M < 0) return 'log2_m must be a non-negative integer';
		if (!Number.isInteger(t.minZoom) || t.minZoom < 0 || t.minZoom > 24)
			return 'min_zoom must be 0–24';
		if (!(t.distanceM > 0) || !(t.timeMin > 0)) return 'distance and time must be positive';
		if (lods.has(t.log2M)) return `Duplicate tier ${t.log2M}`;
		if (zooms.has(t.minZoom)) return `Duplicate min_zoom ${t.minZoom}`;
		lods.add(t.log2M);
		zooms.add(t.minZoom);
	}
	// Coarser tiers (lower min_zoom) must not have smaller distance/time than finer ones
	const byZoom = [...tiers].sort((a, b) => a.minZoom - b.minZoom);
	for (let i = 1; i < byZoom.length; i++) {
		if (byZoom[i].distanceM > byZoom[i - 1].distanceM)
			return `distance must be non-increasing as min_zoom rises (z${byZoom[i].minZoom})`;
		if (byZoom[i].timeMin > byZoom[i - 1].timeMin)
			return `time must be non-increasing as min_zoom rises (z${byZoom[i].minZoom})`;
	}
	return null;
}

/** Replace-all write (keeps the pyramid consistent — no per-row PATCH). */
export async function replaceTiers(tiers: Tier[]): Promise<void> {
	await kmQuery('DELETE FROM km_tiers');
	for (const t of tiers) {
		await kmQuery(
			'INSERT INTO km_tiers (log2_m, distance_m, time_min, min_zoom) VALUES ($1,$2,$3,$4)',
			[t.log2M, t.distanceM, t.timeMin, t.minZoom]
		);
	}
}
