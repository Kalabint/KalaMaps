/**
 * Rewrites of km_pruned's past, as the pruner reports them in km_jobs:
 * pruner.reprune (a late upload burst: one device, an epoch range), pruner.rebuild
 * and pruner.backfill (whole devices). New rows of the present are not a change of
 * the past; the pruner writes them minutes after the fix (FINAL_AFTER_MS).
 * Caches of anything drawn from km_pruned subscribe and drop what a change touches.
 */
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { parseDeviceRefKey } from '$lib/deviceRef';

/** The pruner's normal lag, with room: history older than this is final. */
export const FINAL_AFTER_MS = 30 * 60_000;

export interface HistoryChange {
	/** When the rewrite finished, epoch ms. */
	at: number;
	/** null: every server. */
	serverId: string | null;
	/** null: every device of the server. */
	deviceIds: number[] | null;
	/** Rewritten range, epoch ms; null: unbounded. */
	from: number | null;
	to: number | null;
}

const POLL_MS = 15_000;
const listeners = new Set<(changes: HistoryChange[]) => Promise<void> | void>();
// Caches live in memory: nothing filled before this process can be stale.
let since = Date.now();
let polledAt = 0;
let polling: Promise<void> | null = null;

export function onHistoryChange(fn: (changes: HistoryChange[]) => Promise<void> | void): void {
	listeners.add(fn);
}

/** Resolves once the job list has been read within the last POLL_MS. */
export function historyChecked(): Promise<void> {
	if (Date.now() - polledAt < POLL_MS) return Promise.resolve();
	polling ??= poll().finally(() => (polling = null));
	return polling;
}

async function poll(): Promise<void> {
	const r = await kmQuery<{ params: Record<string, unknown>; at: number }>(
		`SELECT params, extract(epoch FROM finished_at) * 1000 AS at FROM km_jobs
		 WHERE kind IN ('pruner.reprune', 'pruner.rebuild', 'pruner.backfill') AND status = 'done'
		   AND finished_at > to_timestamp($1 / 1000.0)
		 ORDER BY finished_at`,
		[since]
	);
	const epochMs = (v: unknown) => (typeof v === 'number' ? v * 1000 : null);
	const changes = r.rows.map(
		({ params: p, at }): HistoryChange => ({
			at: Number(at),
			serverId: typeof p.server_id === 'string' ? p.server_id : null,
			deviceIds: Array.isArray(p.device_ids)
				? p.device_ids.map(Number)
				: p.device_id != null
					? [Number(p.device_id)]
					: null,
			from: epochMs(p.from),
			to: epochMs(p.to)
		})
	);
	if (changes.length) {
		await Promise.all([...listeners].map((fn) => fn(changes)));
		since = changes[changes.length - 1].at;
	}
	polledAt = Date.now();
}

/** Did the change rewrite part of [from, to] for one of the devices (deviceRefKey) after `filledAt`? */
export function touches(
	c: HistoryChange,
	devices: string[],
	from: number,
	to: number,
	filledAt: number
): boolean {
	if (c.at < filledAt) return false;
	if (c.from != null && c.to != null && (c.to < from || c.from > to)) return false;
	return devices.some((d) => {
		const r = parseDeviceRefKey(d);
		return (
			!!r &&
			(c.serverId == null || c.serverId === r.serverId) &&
			(c.deviceIds == null || c.deviceIds.includes(r.deviceId))
		);
	});
}
