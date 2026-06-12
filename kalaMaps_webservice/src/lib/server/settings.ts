import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { SETTINGS_REGISTRY, getSettingSchema, validateSettingValue } from '$lib/server/config/keys';

export interface SettingOverride {
	key: string;
	value: unknown;
	updatedAt: string;
	updatedBy: number | null;
}

export async function listSettings(prefix?: string): Promise<SettingOverride[]> {
	const r = prefix
		? await kmQuery('SELECT * FROM km_settings WHERE key LIKE $1 ORDER BY key', [prefix + '%'])
		: await kmQuery('SELECT * FROM km_settings ORDER BY key');
	return r.rows.map((row) => ({
		key: row.key,
		value: row.value,
		updatedAt: row.updated_at.toISOString(),
		updatedBy: row.updated_by === null ? null : parseInt(row.updated_by)
	}));
}

/** Effective value: override if present, else registry default. */
export async function getEffectiveSetting(key: string): Promise<unknown> {
	const schema = getSettingSchema(key);
	if (!schema) throw new Error(`Unknown setting key: ${key}`);
	const r = await kmQuery('SELECT value FROM km_settings WHERE key = $1', [key]);
	return r.rowCount === 0 ? schema.default : r.rows[0].value;
}

/** Returns an error message, or null on success. */
export async function setSetting(
	key: string,
	value: unknown,
	userId: number
): Promise<string | null> {
	const schema = getSettingSchema(key);
	if (!schema) return `Unknown setting key: ${key}`;
	const invalid = validateSettingValue(schema, value);
	if (invalid) return invalid;
	await kmQuery(
		`INSERT INTO km_settings (key, value, updated_by) VALUES ($1, $2, $3)
		 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
		[key, JSON.stringify(value), userId]
	);
	return null;
}

export async function deleteSetting(key: string): Promise<void> {
	await kmQuery('DELETE FROM km_settings WHERE key = $1', [key]);
}

export { SETTINGS_REGISTRY };

/** The stored override only — undefined when the key is unset. */
export async function getSettingOverride(key: string): Promise<unknown | undefined> {
	const r = await kmQuery('SELECT value FROM km_settings WHERE key = $1', [key]);
	return r.rowCount === 0 ? undefined : r.rows[0].value;
}
