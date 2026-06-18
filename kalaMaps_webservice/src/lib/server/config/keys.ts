/**
 * Settings registry — the schema half of the km_settings contract.
 * Validation lives here (where the API lives); the actual default lives in
 * the consuming worker. Adding a setting = one entry here + one worker default.
 */
export interface SettingSchema {
	key: string;
	type: 'boolean' | 'number' | 'string' | 'enum';
	default: unknown;
	enum?: string[];
	min?: number;
	max?: number;
	description: string;
	consumer: 'loader' | 'pruner' | 'fuposta' | 'mobista' | 'webservice';
}

export const SETTINGS_REGISTRY: SettingSchema[] = [
	{
		key: 'webservice.registration_enabled',
		type: 'boolean',
		default: false,
		description:
			'Allow self-registration of non-admin accounts on the login page. Graduates KM_REGISTRATION; the env var remains as fallback until removed.',
		consumer: 'webservice'
	},
	{
		key: 'webservice.oidc_auto_enable',
		type: 'boolean',
		default: false,
		description:
			'Auto-enable new OIDC accounts. When false (approval mode), first-time OIDC users are created disabled and an admin must enable them under Users.',
		consumer: 'webservice'
	},
	{
		key: 'loader.enabled',
		type: 'boolean',
		default: false,
		description:
			'The Traccar client fetches into km_positions when true. Default false: needs an admin-scope Traccar service token (LOADER_TRACCAR_TOKEN) provisioned first, else it idles (heartbeats only).',
		consumer: 'loader'
	},
	{
		key: 'loader.retention_enabled',
		type: 'boolean',
		default: false,
		description:
			'Drop km_positions rows older than the 1-year rolling buffer each tick. Default false until the full-history/re-enable flows are stable and the buffer is proven to cover the slowest consumer (contract open point 3).',
		consumer: 'loader'
	},
	{
		key: 'pruner.enabled',
		type: 'boolean',
		default: true,
		description: 'Worker idles (heartbeats only) when false.',
		consumer: 'pruner'
	},
	{
		key: 'fuposta.min_speed_kmh',
		type: 'number',
		default: 2.0,
		min: 0,
		max: 100,
		description:
			'Minimum speed for a row to enter h3 ingestion. Applies to rows ingested after the change; no retro-effect on existing cells.',
		consumer: 'fuposta'
	},
	{
		key: 'fuposta.opt_in_allowed',
		type: 'boolean',
		default: true,
		description: 'May users opt devices into h3 ingestion at all (data-heavy).',
		consumer: 'fuposta'
	},
	{
		key: 'mobista.geocoding_enabled',
		type: 'boolean',
		default: true,
		description: 'Toggles the reverse-geocoder pass (pass3a). Skipped when false.',
		consumer: 'mobista'
	},
	{
		key: 'mobista.h3_enabled',
		type: 'boolean',
		default: true,
		description: 'Toggles the h3 aggregation pass (pass3b); mirrors the CLI --no-h3.',
		consumer: 'mobista'
	},
	{
		key: 'mobista.opt_in_allowed',
		type: 'boolean',
		default: true,
		description: 'May users opt devices into mobility analytics.',
		consumer: 'mobista'
	}
];

export function getSettingSchema(key: string): SettingSchema | undefined {
	return SETTINGS_REGISTRY.find((s) => s.key === key);
}

/** Returns an error message, or null when the value is valid for the schema. */
export function validateSettingValue(schema: SettingSchema, value: unknown): string | null {
	switch (schema.type) {
		case 'boolean':
			if (typeof value !== 'boolean') return 'Expected a boolean';
			return null;
		case 'number':
			if (typeof value !== 'number' || !isFinite(value)) return 'Expected a number';
			if (schema.min !== undefined && value < schema.min) return `Minimum is ${schema.min}`;
			if (schema.max !== undefined && value > schema.max) return `Maximum is ${schema.max}`;
			return null;
		case 'string':
			if (typeof value !== 'string') return 'Expected a string';
			return null;
		case 'enum':
			if (typeof value !== 'string' || !schema.enum?.includes(value))
				return `Expected one of: ${schema.enum?.join(', ')}`;
			return null;
	}
}
