/**
 * Settings registry — the schema half of the km_settings contract.
 * Validation lives here (where the API lives); the actual default lives in
 * the consuming worker. Adding a setting = one entry here + one worker default.
 */
import { DEFAULT_QR_PARAMS, validateQrParams } from '$lib/shared/phoneQr';
import { DEFAULT_DRIVE_RULES } from '$lib/shared/trips';
import { DEFAULT_SPEED_MARKS, parseSpeedMarks, SPEED_MARKS_RULE } from '$lib/shared/speedMarks';

export interface SettingSchema {
	key: string;
	/** object: a JSON object, checked by its validator in VALIDATORS. */
	type: 'boolean' | 'number' | 'string' | 'enum' | 'object';
	default: unknown;
	enum?: string[];
	min?: number;
	max?: number;
	/** Shown beside a number. */
	unit?: string;
	/** The heading the settings pages put it under; without one, the page's general one. */
	group?: string;
	/** The plain name the settings pages show. */
	label: string;
	/** One plain line on what the setting does. */
	help: string;
	/** The technical description; shown with the "Show internal names" preference. */
	description: string;
	consumer: 'loader' | 'pruner' | 'fuposta' | 'webservice';
}

export const SETTINGS_REGISTRY: SettingSchema[] = [
	{
		key: 'webservice.registration_enabled',
		label: 'Self-registration',
		help: 'People create their own account on the login page. Such an account is never an administrator.',
		type: 'boolean',
		default: false,
		description:
			'Allow self-registration of non-admin accounts on the login page. Graduates KM_REGISTRATION; the env var remains as fallback until removed.',
		consumer: 'webservice'
	},
	{
		key: 'webservice.oidc_auto_enable',
		label: 'Enable Traccar logins at once',
		help: 'Off: someone logging in through Traccar for the first time waits until an administrator enables the account under Users.',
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
		label: 'Limit the input cache of “Everything” devices',
		help: 'Deletes positions older than the limit below from the input cache once they are pruned. Devices on “Last N days” are cut at N days regardless.',
		type: 'boolean',
		default: false,
		description:
			'Cap the raw km_positions buffer of devices set to All: each tick, reap rows older than loader.retention_days that are already archived in km_pruned. Window devices are trimmed by their window regardless of this switch. Off by default until the archive is proven to cover the slowest consumer.',
		consumer: 'loader'
	},
	{
		key: 'loader.retention_days',
		label: 'Input cache limit for “Everything” devices',
		help: 'Days of positions the input cache keeps for them while the limit above is on.',
		type: 'number',
		default: 365,
		min: 1,
		max: 3650,
		description:
			'Age of the raw buffer cap for devices set to All, in days — only acts while loader.retention_enabled is on. Falls back to LOADER_RETENTION_DAYS, then 365.',
		consumer: 'loader'
	},
	{
		key: 'webservice.map_center_lat',
		label: 'Default map centre, latitude',
		help: 'Where the map opens for everyone without a view of their own.',
		type: 'number',
		default: 47.37807458178747,
		min: -90,
		max: 90,
		description: 'Default map center latitude for all map views (URL/user state wins over it).',
		consumer: 'webservice'
	},
	{
		key: 'webservice.map_center_lon',
		label: 'Default map centre, longitude',
		help: 'Where the map opens for everyone without a view of their own.',
		type: 'number',
		default: 8.539618213015817,
		min: -180,
		max: 180,
		description: 'Default map center longitude for all map views (URL/user state wins over it).',
		consumer: 'webservice'
	},
	{
		key: 'webservice.map_zoom',
		label: 'Default map zoom',
		help: 'The zoom level the map opens at.',
		type: 'number',
		default: 10,
		min: 1,
		max: 20,
		description: 'Default map zoom for all map views.',
		consumer: 'webservice'
	},
	{
		key: 'webservice.speed_marks_kmh',
		label: 'Speed marks',
		help: 'Speeds in km/h drawn as lines across the speed charts, for everyone without a list of their own. Empty: no lines.',
		type: 'string',
		default: DEFAULT_SPEED_MARKS.join(', '),
		description: `${SPEED_MARKS_RULE}. Route analysis and the Drive view draw them; a user's speedMarks preference wins.`,
		consumer: 'webservice'
	},
	{
		key: 'webservice.trip_gap_min',
		label: 'Trip interruption',
		help: 'A silence this long ends a drive. Higher keeps a long tunnel or a short stop within one drive. Lower gives more, shorter drives. The traffic statistics keep 15 minutes.',
		type: 'number',
		default: DEFAULT_DRIVE_RULES.tripGapS / 60,
		min: 5,
		max: 120,
		unit: 'min',
		group: 'Drives',
		description: 'TRIP_GAP_S (shared/trips.ts). Drives are made anew from the stored positions.',
		consumer: 'webservice'
	},
	{
		key: 'webservice.min_trip_m',
		label: 'Minimum trip displacement',
		help: 'A drive has to get this far from its start. Higher leaves out short errands. Lower lets a phone drifting indoors show up as drives.',
		type: 'number',
		default: DEFAULT_DRIVE_RULES.minTripM,
		min: 50,
		max: 2000,
		unit: 'm',
		group: 'Drives',
		description: 'MIN_TRIP_EXTENT_M (shared/trips.ts); also how far a parked device may wander.',
		consumer: 'webservice'
	},
	{
		key: 'webservice.stop_min',
		label: 'Stationary detection period',
		help: 'Staying at one place this long is standing: the device card says parked and the live view stops. Higher does not take a red light or a jam for a stop. Lower notices stops sooner. At most the trip interruption.',
		type: 'number',
		default: DEFAULT_DRIVE_RULES.stopS / 60,
		min: 1,
		max: 30,
		unit: 'min',
		group: 'Drives',
		description: 'STOP_S (shared/trips.ts).',
		consumer: 'webservice'
	},
	{
		key: 'webservice.comments_enabled',
		label: 'Comments',
		help: 'Administrators get a button on every page to write a comment on a picture of it. The list is under Comments.',
		type: 'boolean',
		default: false,
		description:
			'Shows the comment button (also Alt+C) to administrators and opens /api/comments; comments are kept in km_comments. Off: nothing of it is loaded and the endpoints answer 404.',
		consumer: 'webservice'
	},
	{
		key: 'loader.coverage_window_days',
		label: 'N of “Last N days”',
		help: 'Days a device with History “Last N days” is loaded and kept in the input cache. Applies when a device is next set to it.',
		type: 'number',
		default: 180,
		min: 1,
		max: 3650,
		description:
			'Rolling window length for Window devices, in days: raw positions are kept for [now − window, now] plus a ~1-week trailing buffer past the edge; older rows are reaped once archived in km_pruned — always on, independent of loader.retention_enabled. Applied when a device is next set to Window; devices set to All ignore it.',
		consumer: 'loader'
	},
	{
		key: 'loader.tick_seconds',
		label: 'Check Traccar every',
		help: 'Seconds between two checks for new positions.',
		type: 'number',
		default: 60,
		min: 5,
		max: 3600,
		description:
			'Loader steady-state poll cadence, in seconds. Read per-tick by the worker. Falls back to LOADER_TICK_S, then 60.',
		consumer: 'loader'
	},
	{
		key: 'loader.jump_kmh',
		label: 'Jump speed discrepancy',
		help: "A step this much faster than the device's own speed is a jump; a jump aside and back is dropped. Lower drops more reflections, e.g. of a phone indoors. Higher keeps more, e.g. network positions on a train that report 0 km/h.",
		type: 'number',
		default: 50,
		min: 20,
		max: 300,
		unit: 'km/h',
		group: 'Position filter',
		description:
			'Despike jump_kmh. Positions checked from then on; the job “Check the stored positions again” applies it to stored ones.',
		consumer: 'loader'
	},
	{
		key: 'loader.slow_excursion_kmh',
		label: 'Slow excursion threshold',
		help: 'A way out from a resting place with a middle speed below this is drift unless it was really travelled. Higher drops more, e.g. a phone indoors reporting a few km/h, but also a slow stroll. Lower keeps more drift.',
		type: 'number',
		default: 2.778,
		min: 0.5,
		max: 15,
		unit: 'km/h',
		group: 'Position filter',
		description:
			'Despike jitter_gate_kmh; also the speed from which a position of poor accuracy counts as moving.',
		consumer: 'loader'
	},
	{
		key: 'loader.drift_reach_m',
		label: 'Drift reach',
		help: 'How far a resting device may wander when its speed says nothing; a way that ends farther out can count as a departure. Higher drops larger jumps, e.g. in an underground car park, and short drives reported without speed.',
		type: 'number',
		default: 400,
		min: 100,
		max: 5000,
		unit: 'm',
		group: 'Position filter',
		description: 'Despike drift_reach_m.',
		consumer: 'loader'
	},
	{
		key: 'loader.departure_edge_kmh',
		label: 'Departure-edge teleport threshold',
		help: 'Getting away from a resting place faster than this is taken as a false position, not a departure. Higher keeps more, e.g. the first position after a tunnel. Lower drops more, down to the quick start of a train.',
		type: 'number',
		default: 150,
		min: 60,
		max: 500,
		unit: 'km/h',
		group: 'Position filter',
		description: 'Despike edge_kmh.',
		consumer: 'loader'
	},
	{
		key: 'loader.speed_share_pct',
		label: 'Speed-supported movement share',
		help: "How much of a slow way the device's own speed has to account for to count as travelled. Higher drops more, e.g. a walk tracked by network positions at 0 km/h. Lower keeps more drift with stray speeds.",
		type: 'number',
		default: 25,
		min: 5,
		max: 90,
		unit: '%',
		group: 'Position filter',
		description: 'Despike carried_share, in per cent.',
		consumer: 'loader'
	},
	{
		key: 'pruner.enabled',
		label: 'Pruning',
		help: "Off: new positions stay in the input cache and do not reach the map's history.",
		type: 'boolean',
		default: true,
		description: 'Worker idles (heartbeats only) when false.',
		consumer: 'pruner'
	},
	{
		key: 'pruner.tick_seconds',
		label: 'Prune every',
		help: 'Seconds between two runs.',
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
		label: 'Statistics detail',
		help: 'Light: per hour of the day, all devices together. Heavy: per device and hour of the week.',
		type: 'enum',
		default: 'light',
		enum: ['heavy', 'light'],
		description:
			'H3 stats fidelity. light = device-blind, hour-of-day grain (cheap, fast, live, default). heavy = per-device, full time-of-week grain (enables the 168 time-of-week scrubber, the dashboard week-hour tier, and per-device drill-down). Read live; switching triggers a background rebuild from km_pruned (heavy→light is near-instant, light→heavy re-ingests). Falls back to INGESTOR_H3_MODE, then light.',
		consumer: 'fuposta'
	},
	{
		key: 'fuposta.opt_in_allowed',
		label: 'Users switch statistics themselves',
		help: "Off: only administrators switch a device's statistics on or off.",
		type: 'boolean',
		default: true,
		description:
			'May users move the h3 gate on their own devices, in either direction. Off = admin-only: users can neither opt in nor opt out (the ingestor is data-heavy and opting out purges). Admins are never bound by it.',
		consumer: 'fuposta'
	},
	{
		key: 'osmand.auto_register',
		label: 'Let unknown phones register',
		help: 'Off: phones are added by an administrator under Connections. On: an unknown phone id appears as a pending device under Devices until you enable it.',
		type: 'boolean',
		default: false,
		description:
			'OsmAnd receiver (/api/osmand): create a pending (disabled) device for an unknown unique id, capped by OSMAND_MAX_PENDING. Off = an unknown id is refused and no row is created. Read per unknown-id request, not cached.',
		consumer: 'webservice'
	},
	{
		key: 'osmand.qr_params',
		label: 'Phone setup QR',
		help: 'The Traccar Client settings a phone takes over when it scans its setup QR.',
		type: 'object',
		default: DEFAULT_QR_PARAMS,
		description:
			'Query parameters of the Traccar Client setup QR besides url and id (configuration_service.dart applyParameters): accuracy, distance, interval, angle, heartbeat, wakelock, stop_detection, buffer, prefer_platform_providers. Only buffer and prefer_platform_providers may be left out (the client keeps its own value); the other seven are required; unknown keys are refused.',
		consumer: 'webservice'
	}
];

/** Validators beyond the type; plain functions stay out of the registry, which is sent to pages as data. */
const VALIDATORS: Record<string, (value: unknown) => string | null> = {
	'osmand.qr_params': validateQrParams,
	'webservice.speed_marks_kmh': (v) =>
		parseSpeedMarks(v) === null ? `Expected: ${SPEED_MARKS_RULE}` : null
};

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
			return VALIDATORS[schema.key]?.(value) ?? null;
		case 'enum':
			if (typeof value !== 'string' || !schema.enum?.includes(value))
				return `Expected one of: ${schema.enum?.join(', ')}`;
			return null;
		case 'object': {
			const check = VALIDATORS[schema.key];
			if (!check) return `No validator for ${schema.key}`;
			return check(value);
		}
	}
}
