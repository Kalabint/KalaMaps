/**
 * The one keeper of values drawn from closed history, in memory: Review's months,
 * answers and tracks, and the drives of finished days (storage/keptTrips.ts).
 * A value belongs to a server's device, never to a user: who may ask is checked
 * before. The rules are in docs/design/drives.md, "Kept".
 */
import { FINAL_AFTER_MS, historyChecked, onHistoryChange, touches } from './historyChanges';

/** A value without a stamp is read again after this: a deletion or a late backlog, no job reports. */
const KEEP_MS = 60 * 60_000;
/** A stamped value is checked on every use: only a rewrite that keeps every time gets past. */
const KEEP_STAMPED_MS = 24 * KEEP_MS;
/** Estimated memory of all kept values; the longest unused go first. */
export const KEEP_BYTES = 64 * 1024 * 1024;
/** What an entry costs beside its value. */
const ENTRY_BYTES = 600;

interface Kept {
	value: Promise<unknown>;
	at: number;
	device: string;
	from: number;
	to: number;
	bytes: number;
	stamp?: string;
}
const kept = new Map<string, Kept>();
let total = 0;
/** Reads of history that is still open, shared while they run. */
const reading = new Map<string, Promise<unknown>>();

function drop(key: string): void {
	total -= kept.get(key)?.bytes ?? 0;
	kept.delete(key);
}

function trim(): void {
	for (const key of kept.keys()) {
		if (total <= KEEP_BYTES) break;
		drop(key);
	}
}

onHistoryChange((changes) => {
	for (const [k, e] of kept)
		if (changes.some((c) => touches(c, [e.device], e.from, e.to, e.at))) drop(k);
});

/** Is `key` held, young enough and of this stamp? Ask after historyChecked(). */
export function isKept(key: string, stamp?: string): boolean {
	const hit = kept.get(key);
	const life = stamp === undefined ? KEEP_MS : KEEP_STAMPED_MS;
	return !!hit && hit.stamp === stamp && Date.now() - hit.at < life;
}

export interface KeepOptions<T> {
	/** The value's estimated memory. */
	bytes: (value: T) => number;
	/**
	 * What the rows under the value look like, taken before it is made. Another
	 * stamp at a later use and the value is made again.
	 */
	stamp?: string;
	/**
	 * The history a value turned out to rest on beyond [from, to]; null: on
	 * history still open, so it is not kept.
	 */
	drawnFrom?: (value: T) => [number, number] | null;
}

/**
 * `make`'s value, kept while [from, to] is closed history that nothing has
 * rewritten. An open one is only shared by those who ask while it is read.
 */
export async function keep<T>(
	key: string,
	device: string,
	from: number,
	to: number,
	make: () => Promise<T>,
	{ bytes, stamp, drawnFrom }: KeepOptions<T>
): Promise<T> {
	if (to + FINAL_AFTER_MS > Date.now()) {
		let value = reading.get(key) as Promise<T> | undefined;
		if (!value) {
			value = make().finally(() => reading.delete(key));
			reading.set(key, value);
		}
		return value;
	}
	await historyChecked();
	const hit = kept.get(key);
	if (hit && isKept(key, stamp)) {
		kept.delete(key);
		kept.set(key, hit);
		return hit.value as Promise<T>;
	}
	const value = make();
	const entry = { value, at: Date.now(), device, from, to, bytes: ENTRY_BYTES, stamp };
	drop(key);
	kept.set(key, entry);
	total += entry.bytes;
	value.then(
		(v) => {
			if (kept.get(key) !== entry) return;
			if (drawnFrom) {
				const span = drawnFrom(v);
				if (!span || span[1] + FINAL_AFTER_MS > Date.now()) return drop(key);
				entry.from = Math.min(entry.from, span[0]);
				entry.to = Math.max(entry.to, span[1]);
			}
			const size = bytes(v);
			entry.bytes += size;
			total += size;
			trim();
		},
		() => {
			if (kept.get(key) === entry) drop(key);
		}
	);
	return value;
}

/** For tests. */
export const forgetKept = () => {
	kept.clear();
	reading.clear();
	total = 0;
};
