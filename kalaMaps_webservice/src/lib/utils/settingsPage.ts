import { invalidateAll } from '$app/navigation';

/**
 * Shared helpers for the settings pages (system, services/[svc], devices) —
 * each carried verbatim copies of these.
 */

/** Relative "Xs/Xm/Xh/Xd ago" for status timestamps; em-dash when unknown. */
export function ago(iso: string | null): string {
	if (!iso) return '—';
	return agoSeconds((Date.now() - new Date(iso).getTime()) / 1000);
}

/** An age in seconds as a number in the largest unit that keeps it readable. */
export function ageParts(age: number): [number, 's' | 'm' | 'h' | 'd'] {
	const s = Math.max(0, Math.round(age));
	if (s < 60) return [s, 's'];
	if (s < 3600) return [Math.round(s / 60), 'm'];
	if (s < 86400) return [Math.round(s / 3600), 'h'];
	return [Math.round(s / 86400), 'd'];
}

/** The same for an age in seconds. */
export function agoSeconds(age: number): string {
	const [n, unit] = ageParts(age);
	return `${n}${unit} ago`;
}

interface Override {
	key: string;
	value: unknown;
}
interface Schema {
	key: string;
	default: unknown;
}

/** km_settings resolution: override wins, else the registry default. */
export function makeSettingsResolvers(overrides: Override[], schema: Schema[]) {
	const overrideFor = (key: string) => overrides.find((o) => o.key === key);
	const effective = (key: string): unknown =>
		overrideFor(key)?.value ?? schema.find((s) => s.key === key)?.default;
	return { overrideFor, effective };
}

/**
 * JSON API call + invalidateAll on success. Pages keep a thin wrapper that
 * manages their local busy/errorMsg state from the returned result.
 */
export async function apiFetch(
	method: string,
	path: string,
	body?: unknown
): Promise<{ ok: boolean; message: string }> {
	const res = await fetch(path, {
		method,
		headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
		body: body !== undefined ? JSON.stringify(body) : undefined
	});
	const result = res.ok
		? { ok: true, message: '' }
		: {
				ok: false,
				message: await res
					.json()
					.then((e) => e?.message ?? e?.error ?? `${res.status} ${res.statusText}`)
					.catch(() => `${res.status} ${res.statusText}`)
			};
	await invalidateAll();
	return result;
}

export type WorkerDot = 'alive' | 'behind' | 'dead' | 'unknown';

/**
 * The sidebar dot of a worker. A dead heartbeat is red whatever the data says; the
 * ingestor's data-lag health then picks green, orange or grey (idle: nothing to ingest).
 * Without a health (loader, pruner, or an unreadable lag) the heartbeat alone decides.
 */
export function workerDotOf(w: {
	alive: boolean;
	health?: 'fresh' | 'behind' | 'idle';
}): WorkerDot {
	if (!w.alive) return 'dead';
	if (w.health === 'fresh') return 'alive';
	if (w.health === 'behind') return 'behind';
	if (w.health === 'idle') return 'unknown';
	return 'alive';
}

/** The rows of a settings page by heading, in the order the registry names them. */
export function settingGroups<T extends { group?: string }>(
	schema: readonly T[],
	general: string
): [string, T[]][] {
	const groups = new Map<string, T[]>([[general, []]]);
	for (const s of schema) {
		const heading = s.group ?? general;
		const rows = groups.get(heading);
		if (rows) rows.push(s);
		else groups.set(heading, [s]);
	}
	return [...groups];
}
