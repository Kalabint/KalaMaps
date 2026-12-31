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
import type { Writable } from 'svelte/store';
import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';
import type { TrafficShow } from '$lib/stores/h3HeatmapStore';
import type { PointRouteStats } from '$lib/stores/pointRoute';

export const URL_KEYS = {
	/** Map camera, every map page. */
	camera: ['longitude', 'latitude', 'zoom', 'pitch', 'bearing'],
	/**
	 * One recorded trip, and the DEVICE SELECTION with it: route-analysis,
	 * trip-replay, drives and the insights hub all read and write
	 * `device` here, and links between pages carry it (urlCarry.ts), so one
	 * selection is shared by every page that has a device subject. `from`/`to`
	 * are the trip window. Three pages write it: route-analysis and trip-replay
	 * for the trip they loaded, drives for the row that is open. /map reads it
	 * (a drive link, tripHref) and clears it when that drive's card is closed.
	 * The two are written and cleared as a pair.
	 *
	 * `device` must NOT be cleared as a side effect of dropping a trip: doing so
	 * made a device chosen on one page vanish from the URL on the next, so
	 * arriving anywhere else lost the selection. A page that has no device writes
	 * neither key; the value is the deviceRefKey token everywhere.
	 */
	trip: ['device', 'from', 'to'],
	/** An instant of the drive (epoch ms) a link points at: an alarm's mark; read once. */
	moment: ['at'],
	/** A page's date range, `start/end` as ISO times: route analysis; /map reads it. */
	range: ['period'],
	/** Route-analysis's source: device or route. */
	analysis: ['src'],
	/** What is switched on over /map: its Layers panel's names, read and written by layerSet. */
	layers: ['layers'],
	/** What the Traffic map draws: `flow`, absent for the cells; only while it is on (trafficUrl). */
	traffic: ['traffic']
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

/** `path?device=&from=&to=`: one trip as the trip slice names it (the pages and /api/drives/*). */
export function tripHref(
	path: string,
	trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>
): string {
	const q = new URLSearchParams({
		device: deviceRefKey(trip),
		from: new Date(trip.from).toISOString(),
		to: new Date(trip.to).toISOString()
	});
	return `${path}?${q}`;
}

/**
 * `path` for the device `ref`: its selected drive while one is (the pages that
 * take a drive), else the device alone, which they follow live.
 */
export function deviceHref(
	path: string,
	ref: string,
	drive: Parameters<typeof tripHref>[1] | null
): string {
	return drive && deviceRefKey(drive) === ref
		? tripHref(path, drive)
		: `${path}?${new URLSearchParams({ device: ref })}`;
}

/**
 * The trip slice of a URL, checked. `device` only when `devices` (the viewer's
 * authorised list) holds it: a logged-in URL is a hint, and selecting a foreign
 * id would leave a page naming a device this user cannot see. `window` only with
 * that device and from < to. `at` is the window's midpoint, which is how a page
 * finds its own trip in a window from another (route-analysis and /map resolve
 * the trip around it, drives opens the row holding it): the three pages cut
 * trips differently, so the windows never line up exactly.
 */
export function linkedTrip(
	url: URL | undefined,
	devices: readonly { serverId: string; id: number }[]
): { device: DeviceRef; window: { from: number; to: number; at: number } | null } | null {
	const { device: key, from, to } = urlSlice('trip').read(url);
	const device = key ? parseDeviceRefKey(key) : null;
	if (!device || !devices.some((d) => d.serverId === device.serverId && d.id === device.deviceId))
		return null;
	const t0 = Date.parse(from ?? '');
	const t1 = Date.parse(to ?? '');
	return {
		device,
		window: t1 > t0 ? { from: t0, to: t1, at: (t0 + t1) / 2 } : null
	};
}

/**
 * The device a live page follows on arrival: the URL's (linkedTrip), as its
 * deviceRefKey, when the live map knows it: it is on the live Traccar upstream,
 * or a position of it from any server is in the feed (`livePositions`,
 * LiveData.positions). Anything else names nobody here.
 *
 * This is a check of where the device comes from, written so that a device id
 * of another server is not taken for the live server's device with that id. It
 * says nothing about how old the last fix is: a device that has been silent for
 * weeks passes it.
 */
export function linkedFollow(
	url: URL | undefined,
	devices: readonly { serverId: string; id: number }[],
	liveServerId: string | null,
	livePositions: Readonly<Record<string, unknown>> = {}
): string | null {
	const device = linkedTrip(url, devices)?.device;
	if (!device) return null;
	const key = deviceRefKey(device);
	return device.serverId === liveServerId || key in livePositions ? key : null;
}

/** The row holding `at`, a linked window's midpoint (linkedTrip). */
export function rowAt<R extends { startedAt: number; endedAt: number }>(
	rows: readonly R[],
	at: number
): R | undefined {
	return rows.find((r) => r.startedAt <= at && at <= r.endedAt);
}

/**
 * The `layers` key as a set of names, comma separated and sorted. A name not
 * in `known` is dropped on read, so a tool that is gone leaves no trace. While
 * the set is `fallback` (the page's default) the key is absent, which is why
 * nothing on is written as an empty `layers=` when the default is not empty.
 */
export function layerSet(known: readonly string[], fallback: readonly string[]) {
	const slice = urlSlice('layers');
	return {
		read(url?: URL): Set<string> {
			const v = slice.read(url).layers;
			return new Set(v === null ? fallback : v.split(',').filter((n) => known.includes(n)));
		},
		write(on: ReadonlySet<string>): void {
			const isFallback = on.size === fallback.length && fallback.every((n) => on.has(n));
			slice.write({ layers: isFallback ? null : [...on].sort().join(',') });
		}
	};
}

/** A tool's own key in the URL, held only while the tool is on (MapWorkspace). */
export interface ToolUrl {
	/** On at arrival: the URL says how, set before the tool mounts, and held from then on. */
	arrive(): void;
	/** Switched on (the key follows the tool) or off (the key goes). */
	hold(on: boolean): void;
	/** The page goes: nothing is written any more, the URL may be the next page's. */
	leave(): void;
}

/**
 * The `traffic` key over `show`, which keeps its value while the Traffic map is
 * off. Browser only: on the server the store is shared between requests.
 */
export function trafficUrl(show: Writable<TrafficShow>): ToolUrl {
	const slice = urlSlice('traffic');
	let stop: (() => void) | null = null;
	const leave = () => {
		stop?.();
		stop = null;
	};
	const hold = (on: boolean) => {
		if (!browser) return;
		if (!on) {
			leave();
			slice.write({ traffic: null });
		} else stop ??= show.subscribe((v) => slice.write({ traffic: v === 'flow' ? v : null }));
	};
	return {
		arrive() {
			if (!browser) return;
			show.set(slice.read().traffic === 'flow' ? 'flow' : 'cells');
			hold(true);
		},
		hold,
		leave
	};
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
