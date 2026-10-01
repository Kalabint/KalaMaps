/**
 * The query string, app wide: who owns which key, and the one writer.
 *
 * A page names the slices it reads on arrival and writes as it changes; a
 * slice only ever touches its own keys, so the camera cannot erase a trip and a
 * trip cannot erase the camera. Writes made in the same tick land as one history
 * entry. Reads come from the URL passed in ($page.url, for the server render)
 * or from window.location, which is what the last write left.
 */
import { browser } from '$app/environment';
import { replaceState } from '$app/navigation';

export const URL_KEYS = {
	/** Map camera, every map page. */
	camera: ['longitude', 'latitude', 'zoom', 'pitch', 'bearing'],
	/**
	 * One recorded trip, and the DEVICE SELECTION with it: route-analysis,
	 * trip-replay, fog of war and the statistics hub all read and write `device`
	 * here, and links between pages carry it (urlCarry.ts), so
	 * one selection is shared by every page that has a device subject. `from`/`to`
	 * are the trip window and are written only by the two pages that load one.
	 *
	 * `device` must NOT be cleared as a side effect of dropping a trip: doing so
	 * made a device chosen on one page vanish from the URL on the next, so
	 * arriving anywhere else lost the selection. A page that has no device writes
	 * neither key; the value is the deviceRefKey token everywhere.
	 */
	trip: ['device', 'from', 'to'],
	/** A page's date range, `start/end` as ISO times: route analysis, fog of war. */
	range: ['period'],
	/** Route-analysis's source: device or route. */
	analysis: ['src']
} as const;

export type UrlOwner = keyof typeof URL_KEYS;
type KeyOf<O extends UrlOwner> = (typeof URL_KEYS)[O][number];
export type UrlValues<O extends UrlOwner> = Record<KeyOf<O>, string | null>;

let pending: Record<string, string | null> = {};
let scheduled = false;

function apply(): void {
	scheduled = false;
	const u = new URL(window.location.href);
	for (const [k, v] of Object.entries(pending)) {
		if (v == null) u.searchParams.delete(k);
		else u.searchParams.set(k, v);
	}
	const next = u.pathname + (u.searchParams.size ? `?${u.searchParams}` : '') + u.hash;
	if (next === window.location.pathname + window.location.search + window.location.hash) {
		pending = {};
		return;
	}
	try {
		replaceState(next, {});
		pending = {};
	} catch {
		// The router is not up yet (a write from inside the first mount): retry.
		scheduled = true;
		setTimeout(apply, 50);
	}
}

/** `period` as written by the range slice; null when either end is not a date. */
export function parsePeriod(period: string | null): [Date, Date] | null {
	const [a, b] = (period ?? '').split('/').map((v) => new Date(v));
	return a && b && !isNaN(a.getTime()) && !isNaN(b.getTime()) ? [a, b] : null;
}

export function formatPeriod(start: Date, end: Date): string {
	return `${start.toISOString()}/${end.toISOString()}`;
}

export function urlSlice<O extends UrlOwner>(owner: O) {
	const keys = URL_KEYS[owner] as readonly KeyOf<O>[];
	return {
		read(url?: URL): UrlValues<O> {
			const q = url?.searchParams ?? (browser ? new URL(window.location.href).searchParams : null);
			const out = {} as UrlValues<O>;
			for (const k of keys) out[k] = q?.get(k) ?? null;
			return out;
		},
		/** Set (string) or remove (null/undefined) this slice's keys; other keys stay. */
		write(values: Partial<Record<KeyOf<O>, string | null | undefined>>): void {
			if (!browser) return;
			for (const k of keys) if (k in values) pending[k] = values[k] ?? null;
			if (!scheduled) {
				scheduled = true;
				queueMicrotask(apply);
			}
		}
	};
}
