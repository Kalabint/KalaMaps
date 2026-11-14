/**
 * A memory cache of bytes derived from km_pruned. Light by design: heatmaps are
 * looked at rarely, so nothing is stored on disk and an entry nobody has used for
 * IDLE_MS is let go; the byte budget caps the rest (least recently used first).
 * An entry is scoped to devices (deviceRefKey) and a time range; a pruner rewrite
 * touching both after the entry was filled drops it (historyChanges.ts).
 */
import { historyChecked, onHistoryChange, touches } from './historyChanges';

export interface Scope {
	devices: string[];
	/** Epoch ms, inclusive. */
	from: number;
	to: number;
}

interface Entry {
	body: Buffer;
	scope: Scope;
	filledAt: number;
	usedAt: number;
}

const IDLE_MS = 3 * 3_600_000;
/**
 * An entry older than this is refilled even if used: fixes that arrive late
 * rewrite km_pruned's past without a job row, which historyChanges cannot see.
 */
const MAX_AGE_MS = 6 * 3_600_000;

export function blobCache(opts: { mb: number }) {
	const budget = opts.mb * 1024 * 1024;
	const entries = new Map<string, Entry>();
	let bytes = 0;
	const stats = { hits: 0, fills: 0, dropped: 0 };

	function drop(key: string, e: Entry): void {
		entries.delete(key);
		bytes -= e.body.byteLength;
	}

	onHistoryChange((changes) => {
		for (const [k, e] of entries) {
			if (changes.some((c) => touches(c, e.scope.devices, e.scope.from, e.scope.to, e.filledAt))) {
				drop(k, e);
				stats.dropped++;
			}
		}
	});

	// Least recently used first in the Map's order: the idle ones are at its head.
	setInterval(() => {
		const old = Date.now() - IDLE_MS;
		for (const [k, e] of entries) {
			if (e.usedAt > old) break;
			drop(k, e);
		}
	}, 10 * 60_000).unref();

	return {
		/** The bytes under `key`, if kept (and still valid: see historyChanges). */
		async peek(key: string): Promise<Buffer | undefined> {
			await historyChecked().catch(() => {});
			const e = entries.get(key);
			if (!e) return undefined;
			if (Date.now() - e.filledAt > MAX_AGE_MS) {
				drop(key, e);
				return undefined;
			}
			entries.delete(key);
			entries.set(key, { ...e, usedAt: Date.now() });
			stats.hits++;
			return e.body;
		},

		put(key: string, scope: Scope, body: Buffer, filledAt: number): void {
			const old = entries.get(key);
			if (old) drop(key, old);
			entries.set(key, { body, scope, filledAt, usedAt: Date.now() });
			bytes += body.byteLength;
			stats.fills++;
			for (const [k, e] of entries) {
				if (bytes <= budget) break;
				drop(k, e);
			}
		},

		stats() {
			return { ...stats, entries: entries.size, mb: +(bytes / 1048576).toFixed(1) };
		}
	};
}
