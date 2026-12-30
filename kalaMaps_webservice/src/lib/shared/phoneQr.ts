/**
 * The Traccar Client settings a setup QR carries besides the server URL and the id: exactly
 * the keys the default app (upstream traccar/traccar-client, lib/configuration_service.dart
 * applyParameters) reads, and nothing else. The client applies every key present and keeps
 * its own value for a key left out; a stored value must carry all but buffer and
 * prefer_platform_providers. Stored as the km_settings
 * value osmand.qr_params; validated here for the settings API and the form alike.
 */

export const ACCURACIES = ['highest', 'high', 'medium', 'low'] as const;
export type Accuracy = (typeof ACCURACIES)[number];

export interface QrParams {
	accuracy?: Accuracy;
	distance?: number;
	interval?: number;
	angle?: number;
	heartbeat?: number;
	wakelock?: boolean;
	stop_detection?: boolean;
	buffer?: boolean;
	prefer_platform_providers?: boolean;
}
export type QrParamKey = keyof QrParams;

/** The client parses these as ints. Ranges are ours; heartbeat is 0 (off) or at least 60 s, the client's minimum. */
export const QR_INTS = {
	distance: { label: 'Distance', unit: 'm', min: 0, max: 100_000 },
	interval: { label: 'Interval', unit: 's', min: 0, max: 86_400 },
	angle: { label: 'Angle', unit: '°', min: 0, max: 360 },
	heartbeat: { label: 'Stationary heartbeat', unit: 's', min: 0, max: 86_400 }
} as const;
export type QrIntKey = keyof typeof QR_INTS;

/** The client's own labels (app_en.arb). */
export const QR_BOOLS = {
	wakelock: 'Wake lock',
	stop_detection: 'Stop detection',
	buffer: 'Offline buffering',
	prefer_platform_providers: 'Use system location'
} as const;
export type QrBoolKey = keyof typeof QR_BOOLS;

/** The QR's query order after the id. */
export const QR_KEYS: QrParamKey[] = [
	'accuracy',
	'distance',
	'interval',
	'angle',
	'heartbeat',
	'wakelock',
	'stop_detection',
	'buffer',
	'prefer_platform_providers'
];

/**
 * What the KalaMaps QR carried before it became configurable. The default app's own
 * first-run values differ: accuracy medium, interval 300 s, distance 75 m, buffer on,
 * stop detection on.
 */
export const DEFAULT_QR_PARAMS: QrParams = {
	accuracy: 'highest',
	distance: 1,
	interval: 1,
	angle: 15,
	heartbeat: 3000,
	wakelock: true,
	stop_detection: false
};

/** A stored value must carry these; only buffer and prefer_platform_providers may be left out (the client keeps its own). */
const QR_REQUIRED: QrParamKey[] = [
	'accuracy',
	'distance',
	'interval',
	'angle',
	'heartbeat',
	'wakelock',
	'stop_detection'
];

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** An error message for a value that is not valid QrParams, or null. Unknown keys are refused. */
export function validateQrParams(value: unknown): string | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		return 'Expected an object';
	for (const [k, v] of Object.entries(value)) {
		if (k === 'accuracy') {
			if (!(ACCURACIES as readonly unknown[]).includes(v))
				return `accuracy must be one of: ${ACCURACIES.join(', ')}`;
		} else if (has(QR_INTS, k)) {
			const r = QR_INTS[k as QrIntKey];
			if (typeof v !== 'number' || !Number.isInteger(v) || v < r.min || v > r.max)
				return `${k} must be a whole number from ${r.min} to ${r.max}`;
			if (k === 'heartbeat' && v > 0 && v < 60) return 'heartbeat must be 0 (off) or at least 60';
		} else if (has(QR_BOOLS, k)) {
			if (typeof v !== 'boolean') return `${k} must be true or false`;
		} else return `Unknown QR parameter: ${k}`;
	}
	for (const k of QR_REQUIRED) if (!has(value, k)) return `${k} is required`;
	return null;
}

/** The query after the id: the keys present, in QR_KEYS order, as the client parses them. */
export function qrQuery(params: QrParams): string {
	return QR_KEYS.filter((k) => params[k] !== undefined && params[k] !== null)
		.map((k) => `${k}=${encodeURIComponent(String(params[k]))}`)
		.join('&');
}
