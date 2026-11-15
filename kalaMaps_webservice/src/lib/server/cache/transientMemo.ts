/**
 * Shares one computation between the requests that need it at about the same
 * time, and keeps its result a short while: a view's heat blocks arrive together
 * and many need the same read. Unlike blobCache nothing outlives IDLE_MS unused,
 * so no invalidation is needed beyond that age. A computation every waiting
 * request has left is cancelled (its signal aborts).
 */
const IDLE_MS = 60_000;

interface Entry<T> {
	promise: Promise<T>;
	ctrl: AbortController;
	/** Requests waiting for it. */
	waiters: number;
	done: boolean;
	bytes: number;
	usedAt: number;
}

export function transientMemo<T>(opts: { mb: number; bytesOf: (v: T) => number }) {
	const budget = opts.mb * 1048576;
	const entries = new Map<string, Entry<T>>();
	let bytes = 0;

	function drop(key: string, e: Entry<T>): void {
		if (entries.get(key) !== e) return;
		entries.delete(key);
		bytes -= e.bytes;
	}

	/** Drops the entries idle for IDLE_MS, then the least recently used over the budget. */
	function prune(): void {
		const old = Date.now() - IDLE_MS;
		for (const [k, e] of entries) if (e.done && e.usedAt < old) drop(k, e);
		if (bytes <= budget) return;
		for (const [k, e] of [...entries].sort((a, b) => a[1].usedAt - b[1].usedAt)) {
			if (bytes <= budget) break;
			if (e.done) drop(k, e);
		}
	}
	setInterval(prune, IDLE_MS).unref();

	function wait(e: Entry<T>, signal?: AbortSignal): Promise<T> {
		e.usedAt = Date.now();
		if (!signal) return e.promise;
		if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
		e.waiters++;
		return new Promise((resolve, reject) => {
			let left = false;
			const leave = () => {
				if (left) return false;
				left = true;
				e.waiters--;
				signal.removeEventListener('abort', onAbort);
				return true;
			};
			const onAbort = () => {
				if (!leave()) return;
				if (e.waiters <= 0 && !e.done) e.ctrl.abort();
				reject(new DOMException('Aborted', 'AbortError'));
			};
			signal.addEventListener('abort', onAbort, { once: true });
			e.promise.then(
				(v) => leave() && resolve(v),
				(err) => leave() && reject(err)
			);
		});
	}

	/** The value under key: kept, under way, or made now by make(signal). */
	return function get(
		key: string,
		make: (signal: AbortSignal) => Promise<T>,
		signal?: AbortSignal
	): Promise<T> {
		const kept = entries.get(key);
		if (kept) return wait(kept, signal);
		const ctrl = new AbortController();
		const e: Entry<T> = {
			promise: make(ctrl.signal),
			ctrl,
			waiters: 0,
			done: false,
			bytes: 0,
			usedAt: Date.now()
		};
		entries.set(key, e);
		e.promise.then(
			(v) => {
				if (entries.get(key) !== e) return;
				e.done = true;
				e.bytes = opts.bytesOf(v);
				bytes += e.bytes;
				prune();
			},
			() => drop(key, e)
		);
		return wait(e, signal);
	};
}
