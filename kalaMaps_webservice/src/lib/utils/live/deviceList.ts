/**
 * Keeps open pages in step with the device list (deleted, renamed, switched or
 * withdrawn in another tab or window). The (protected) layout runs it: it asks
 * /api/devices when the tab shows again, when the live socket is back and on the
 * relay's hint, and reloads the layout data only when the list differs.
 */
import { get } from 'svelte/store';
import { deviceRefKey } from '$lib/deviceRef';
import { DEVICE_FIELDS } from '$lib/shared/deviceFields';
import { goneDevices, selectedDevices } from '$lib/stores/devices';
import {
	deviceListHint,
	followDevice,
	LiveData,
	websocket_connection_lost
} from '$lib/stores/shared';
import { clearPointRoute, pointRouteStats } from '$lib/stores/pointRoute';
import { dropTrail } from './dataProcessing';
import { resyncTRCWebSocket } from './traccar_ws';

interface Listed {
	serverId: string;
	id: number;
	name: string;
	disabled: boolean;
	category?: string;
	model?: string;
	phone?: string;
	contact?: string;
	note?: string;
	edited?: string[];
	hidden?: true;
}

const keyOf = (d: Listed) => deviceRefKey({ serverId: d.serverId, deviceId: d.id });

/** The gone keys after the list went from `before` to `after`; one listed again is not gone. */
export function goneAfter(
	gone: ReadonlySet<string>,
	before: Iterable<string>,
	after: ReadonlySet<string>
): Set<string> {
	const next = new Set(gone);
	for (const k of before) if (!after.has(k)) next.add(k);
	for (const k of after) next.delete(k);
	return next;
}

/** Whether a page would show anything else: devices, their details, switches. */
export function listChanged(held: readonly Listed[], read: readonly Listed[]): boolean {
	const all = (list: readonly Listed[]) =>
		JSON.stringify(
			list
				.map((d) => [
					keyOf(d),
					d.disabled,
					d.hidden,
					d.edited,
					...DEVICE_FIELDS.map((f) => d[f.key])
				])
				.sort()
		);
	return all(held) !== all(read);
}

/**
 * A picker's own rows against the layout's list: the gone ones left out, the
 * others under the name they have there.
 */
export function stillListed<T extends { key: string; name: string }>(
	rows: readonly T[],
	list: readonly Listed[] | undefined,
	gone: ReadonlySet<string>
): T[] {
	const names = new Map((list ?? []).map((d) => [keyOf(d), d.name]));
	return rows
		.filter((r) => !gone.has(r.key))
		.map((r) => ({ ...r, name: names.get(r.key) ?? r.name }));
}

let listed: Set<string> | null = null;

/**
 * Takes a list that was read. What it no longer holds leaves the selection, the
 * follow (and with it the card), the live positions, markers and trail, as does what
 * the user has `hidden`, also where it was never listed: the live feed carries it.
 */
export function takeList(list: readonly Listed[], hidden: readonly Listed[] = []): void {
	const after = new Set(list.map(keyOf));
	const gone = goneAfter(get(goneDevices), listed ?? [], after);
	for (const k of hidden.map(keyOf)) if (!after.has(k)) gone.add(k);
	// A device that joins has its place only in the socket's first frames. They
	// arrive after this call, so the gone keys below are in force by then.
	if (listed && [...after].some((k) => !listed!.has(k))) resyncTRCWebSocket();
	listed = after;
	const before = get(goneDevices);
	if (gone.size === before.size && [...gone].every((k) => before.has(k))) return;
	goneDevices.set(gone);
	selectedDevices.dropGone();
	const follow = get(followDevice);
	if (follow !== null && gone.has(follow)) followDevice.set(null);
	const without = <V>(rec: Record<string, V> = {}) =>
		Object.fromEntries(Object.entries(rec).filter(([k]) => !gone.has(k)));
	dropTrail(gone);
	LiveData.update((d) => ({ ...d, devices: without(d.devices), positions: without(d.positions) }));
}

/**
 * The user has hidden disabled devices: those of `list` leave the selection, the follow
 * and the open drive, so that no page keeps one it does not list.
 */
export function dropDisabled(list: readonly Listed[]): void {
	const off = new Set(list.filter((d) => d.disabled).map(keyOf));
	for (const r of get(selectedDevices))
		if (off.has(deviceRefKey(r))) selectedDevices.toggle(r, false);
	const follow = get(followDevice);
	if (follow !== null && off.has(follow)) followDevice.set(null);
	const drive = get(pointRouteStats);
	if (drive && off.has(deviceRefKey(drive))) clearPointRoute();
}

/** At most one run per `gapMs`; what is asked meanwhile, or while `busy`, runs once after. */
export function createAsker(run: () => void, busy: () => boolean, gapMs = 5000) {
	// The page's own load has just read the list.
	let last = Date.now();
	let timer: ReturnType<typeof setTimeout> | null = null;
	function ask(): void {
		if (timer !== null) return;
		const wait = busy() ? gapMs : last + gapMs - Date.now();
		if (wait > 0) {
			timer = setTimeout(() => {
				timer = null;
				ask();
			}, wait);
			return;
		}
		last = Date.now();
		run();
	}
	function stop(): void {
		if (timer !== null) clearTimeout(timer);
		timer = null;
	}
	return { ask, stop };
}

let asker: ReturnType<typeof createAsker> | null = null;

/** Asks for the list again, spaced like every other reason to. */
export const askDeviceList = (): void => asker?.ask();

/**
 * Wires the reasons to ask; returns the stop. `held`: the list the pages have.
 * `reload`: reads the layout data again. `busy`: a load or navigation is running,
 * which a reload would cut off.
 */
export function followDeviceList(opts: {
	held: () => readonly Listed[];
	reload: () => Promise<void>;
	busy: () => boolean;
}): () => void {
	async function read(): Promise<void> {
		try {
			const res = await fetch('/api/devices');
			if (!res.ok) return;
			if (listChanged(opts.held(), await res.json())) await opts.reload();
		} catch {
			// Offline: the next reason asks again.
		}
	}
	const mine = createAsker(() => void read(), opts.busy);
	asker = mine;
	const shown = () => {
		if (document.visibilityState === 'visible') mine.ask();
	};
	document.addEventListener('visibilitychange', shown);
	let lost = false;
	const stopSocket = websocket_connection_lost.subscribe((now) => {
		if (lost && !now) mine.ask();
		lost = now;
	});
	let hint = get(deviceListHint);
	const stopHint = deviceListHint.subscribe((n) => {
		if (n !== hint) mine.ask();
		hint = n;
	});
	return () => {
		document.removeEventListener('visibilitychange', shown);
		stopSocket();
		stopHint();
		mine.stop();
		if (asker === mine) asker = null;
		listed = null;
		goneDevices.set(new Set());
	};
}
