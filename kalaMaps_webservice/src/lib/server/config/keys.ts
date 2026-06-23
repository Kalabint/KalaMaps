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
		// No loader.enabled: the loader's gate is whether an enabled km_connections
		// data-source row (api_url + service_token) exists — configured in the
		// server-manager UI, not a settings toggle.
		key: 'loader.retention_enabled',
		type: 'boolean',
		default: false,
		description:
			'Drop km_positions rows older than the 1-year rolling buffer each tick. Default false until the full-history/re-enable flows are stable and the buffer is proven to cover the slowest consumer (contract open point 3).',
		consumer: 'loader'
	},
	{
		key: 'loader.coverage_window_days',
		type: 'number',
		default: 180,
		min: 1,
		max: 3650,
		description:
			'Rolling Window coverage length, in days. A now-window device loads [now - window, now]; the loader owns this boundary and reaps older rows (consumption-gated) — km_positions consumers do not filter by it (pipeline-coordination.md). Applied when a device is next set to Window.',
		consumer: 'loader'
	},
	{
		key: 'loader.tick_seconds',
		type: 'number',
		default: 60,
		min: 5,
		max: 3600,
		description:
			'Loader steady-state poll cadence, in seconds. Read per-tick by the worker. Falls back to LOADER_TICK_S, then 60.',
		consumer: 'loader'
	},
	{
		key: 'loader.retention_days',
		type: 'number',
		default: 365,
		min: 1,
		max: 3650,
		description:
			'Rolling-buffer depth for the now-all retention cap: when loader.retention_enabled is true, raw km_positions older than this (already archived in km_pruned) are reaped. Falls back to LOADER_RETENTION_DAYS, then 365.',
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
		key: 'pruner.tick_seconds',
		type: 'number',
		default: 60,
		min: 5,
		max: 3600,
		description:
			'Pruner worker loop cadence, in seconds. Read per-tick by the worker. Falls back to PRUNER_TICK_S, then 60.',
		consumer: 'pruner'
	},
	{
		key: 'fuposta.h3_mode',
		type: 'enum',
		default: 'light',
		enum: ['heavy', 'light'],
		description:
			'H3 stats fidelity. light = device-blind, hour-of-day grain (cheap, fast, live, default). heavy = per-device, full time-of-week grain (enables the 168 time-of-week scrubber, the dashboard week-hour tier, and per-device drill-down). Read live; switching triggers a background rebuild from km_positions (heavy→light is near-instant, light→heavy re-ingests). Falls back to INGESTOR_H3_MODE, then light.',
		consumer: 'fuposta'
	},
	{
		key: 'fuposta.min_speed_kmh',
		type: 'number',
		default: 2.0,
		min: 0,
		max: 100,
		description:
			'Minimum speed (km/h) for a row to enter h3 ingestion. Pinned at fuposta startup — an edit takes effect only after a fuposta restart (applying it live would aggregate rows into the same cells under two different thresholds). No retro-effect on existing cells.',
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
		key: 'fuposta.refresh_seconds',
		type: 'number',
		default: 43200,
		min: 60,
		max: 604800,
		description:
			'Cadence for refreshing the h3-stats materialized views, in seconds (default 12h). Each refresh is a full recompute, so lower values cost more I/O. Falls back to INGESTOR_REFRESH_S, then 43200.',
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
