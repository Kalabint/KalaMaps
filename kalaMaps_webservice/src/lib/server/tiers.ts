import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { TIER_SEED } from '$lib/server/storage/kalamapsDb';

export interface Tier {
	lodLevel: number;
	distanceM: number;
	timeMin: number;
	minZoom: number;
}

export async function listTiers(): Promise<Tier[]> {
	const r = await kmQuery(
		'SELECT lod_level, distance_m, time_min, min_zoom FROM km_tiers ORDER BY lod_level'
	);
	return r.rows.map((row) => ({
		lodLevel: row.lod_level,
		distanceM: parseFloat(row.distance_m),
		timeMin: parseFloat(row.time_min),
		minZoom: row.min_zoom
	}));
}

export function defaultTiers(): Tier[] {
	return TIER_SEED.map(([lod, d, t, z]) => ({
		lodLevel: lod,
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
		if (!Number.isInteger(t.lodLevel) || t.lodLevel < 0)
			return 'lod must be a non-negative integer';
		if (!Number.isInteger(t.minZoom) || t.minZoom < 0 || t.minZoom > 24)
			return 'min_zoom must be 0–24';
		if (!(t.distanceM > 0) || !(t.timeMin > 0)) return 'distance and time must be positive';
		if (lods.has(t.lodLevel)) return `Duplicate lod ${t.lodLevel}`;
		if (zooms.has(t.minZoom)) return `Duplicate min_zoom ${t.minZoom}`;
		lods.add(t.lodLevel);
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
			'INSERT INTO km_tiers (lod_level, distance_m, time_min, min_zoom) VALUES ($1,$2,$3,$4)',
			[t.lodLevel, t.distanceM, t.timeMin, t.minZoom]
		);
	}
}
