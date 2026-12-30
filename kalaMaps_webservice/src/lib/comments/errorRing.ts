/**
 * The last console errors and warnings, uncaught errors and failed requests of
 * this page load, for the comment that reports them. Installed only while
 * comments are on (Comments.svelte).
 */
import { LOG_MAX, LOG_TEXT_MAX, scrub, type LogEntry } from '$lib/shared/comments';

const ring: LogEntry[] = [];

export const ringEntries = (): LogEntry[] => ring.slice();

function note(kind: LogEntry['kind'], text: string): void {
	ring.push({ at: new Date().toISOString(), kind, text: scrub(text).slice(0, LOG_TEXT_MAX) });
	if (ring.length > LOG_MAX) ring.shift();
}

/** One console argument or thrown value as text. */
function say(value: unknown): string {
	if (value instanceof Error) return value.stack?.slice(0, 300) || String(value);
	if (typeof value !== 'object' || value === null) return String(value);
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

/** Starts listening on `win`; the returned function puts everything back. */
export function installRing(win: Window & typeof globalThis): () => void {
	const console = win.console;
	const { error, warn } = console;
	const fetch = win.fetch;
	let on = true;

	const logError = (...args: unknown[]) => {
		if (on) note('error', args.map(say).join(' '));
		error.apply(console, args);
	};
	const logWarn = (...args: unknown[]) => {
		if (on) note('warn', args.map(say).join(' '));
		warn.apply(console, args);
	};
	const watched: typeof fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
		try {
			const res = await fetch.call(win, input, init);
			if (on && res.status >= 400) note('request', `${method} ${url} ${res.status}`);
			return res;
		} catch (e) {
			// A request the page gave up itself is no fault.
			if (on && (e as Error)?.name !== 'AbortError') note('request', `${method} ${url} ${say(e)}`);
			throw e;
		}
	};
	const thrown = (e: ErrorEvent) => note('error', say(e.error ?? e.message));
	const rejected = (e: PromiseRejectionEvent) => note('error', `Unhandled: ${say(e.reason)}`);

	console.error = logError;
	console.warn = logWarn;
	win.fetch = watched;
	win.addEventListener('error', thrown);
	win.addEventListener('unhandledrejection', rejected);

	return () => {
		on = false;
		// Someone who wrapped these after us keeps theirs, which still calls through.
		if (console.error === logError) console.error = error;
		if (console.warn === logWarn) console.warn = warn;
		if (win.fetch === watched) win.fetch = fetch;
		win.removeEventListener('error', thrown);
		win.removeEventListener('unhandledrejection', rejected);
		ring.length = 0;
	};
}
