/**
 * The drive rules of the settings, read into shared/trips.ts. Every request asks
 * (hooks.server.ts); the database is read at most every TTL_MS, and at once after
 * a change through the API.
 */
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { getSettingSchema, validateSettingValue } from '$lib/server/config/keys';
import { driveRules, setDriveRules, type DriveRules } from '$lib/shared/trips';
import { logger } from '$lib/logger';

const TTL_MS = 10_000;
const KEYS = ['webservice.trip_gap_min', 'webservice.min_trip_m', 'webservice.stop_min'];

let until = 0;
let reading: Promise<void> | null = null;

async function read(): Promise<void> {
	try {
		const r = await kmQuery<{ key: string; value: unknown }>(
			'SELECT key, value FROM km_settings WHERE key = ANY($1)',
			[KEYS]
		);
		const stored = new Map(r.rows.map((row) => [row.key, row.value]));
		const [gapMin, minTripM, stopMin] = KEYS.map((key) => {
			const schema = getSettingSchema(key)!;
			const value = stored.get(key);
			// A value written past the API that the rules cannot take counts as unset.
			const ok = value !== undefined && validateSettingValue(schema, value) === null;
			return (ok ? value : schema.default) as number;
		});
		setDriveRules({ tripGapS: gapMin * 60, minTripM, stopS: stopMin * 60 });
	} catch (e) {
		logger.warn('drive rules: not read', { error: String(e) });
	}
	until = Date.now() + TTL_MS;
}

/** The rules in force; `fresh` after a setting was written. */
export async function loadDriveRules(fresh = false): Promise<DriveRules> {
	if (fresh) {
		// A read under way may hold the values from before the write.
		await reading;
		until = 0;
	}
	if (Date.now() >= until) await (reading ??= read().finally(() => (reading = null)));
	return driveRules();
}
