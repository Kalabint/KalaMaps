/**
 * The browser side of "Parked since": when to ask /api/devices/[id]/parked, and
 * the link that leads to the place.
 */
import { parseDeviceRefKey } from '$lib/deviceRef';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import { haversineM } from '$lib/utils/flybyCorridor';

export interface Parked {
	/** Epoch ms of the arrival. */
	since: number;
	lat: number;
	lon: number;
}

/** The loader's tick and despiking: how far the stored positions trail the live ones. */
const STORE_LAG_S = 90;

interface Point {
	latitude: number;
	longitude: number;
}

const apart = (a: Point, lat: number, lon: number) =>
	haversineM(a.longitude, a.latitude, lon, lat) > MIN_TRIP_EXTENT_M;

/**
 * One device while its card is open. The answer is asked for as the card opens
 * and once each time the device has stayed STOP_S around a place; a position
 * away from the answered place withdraws it.
 */
export class ParkedWatch {
	private answer: Parked | null = null;
	/** Where the device was when last seen to move off; `due` counts from there. */
	private anchor: Point | null = null;
	private at: Point | null = null;
	/** When to ask next, epoch ms; null once asked. */
	private due: number | null = null;
	private abort = new AbortController();

	constructor(
		private key: string,
		private show: (p: Parked | null) => void
	) {}

	async ask(): Promise<void> {
		const ref = parseDeviceRefKey(this.key);
		if (!ref) return;
		this.abort.abort();
		const abort = (this.abort = new AbortController());
		try {
			const res = await fetch(
				`/api/devices/${ref.deviceId}/parked?server=${encodeURIComponent(ref.serverId)}`,
				{ signal: abort.signal }
			);
			if (!res.ok) return;
			const { parked } = (await res.json()) as { parked: Parked | null };
			if (abort.signal.aborted) return;
			// The stored positions trail the live one: a car just gone is not there.
			this.answer = parked && this.at && apart(this.at, parked.lat, parked.lon) ? null : parked;
			this.show(this.answer);
		} catch {
			// No answer, no row.
		}
	}

	/** The live position (or none) at `now`; call on every change and clock tick. */
	see(position: Partial<Point> | undefined, now: number): void {
		const { latitude, longitude } = position ?? {};
		if (latitude != null && longitude != null) {
			const at = (this.at = { latitude, longitude });
			const moved = this.anchor !== null && apart(this.anchor, latitude, longitude);
			if (this.answer && apart(at, this.answer.lat, this.answer.lon)) {
				this.answer = null;
				this.show(null);
			}
			if (this.anchor === null || moved) {
				this.anchor = at;
				this.due = now + (STOP_S + STORE_LAG_S) * 1000;
			}
		}
		if (this.due !== null && now >= this.due) {
			this.due = null;
			if (!this.answer) void this.ask();
		}
	}

	stop(): void {
		this.abort.abort();
	}
}

/**
 * The walking way to a place in the phone's own map app: geo: on Android, Apple
 * Maps on Apple devices, openstreetmap.org directions elsewhere.
 */
export function wayThereHref(userAgent: string, lat: number, lon: number): string {
	const to = `${lat.toFixed(6)},${lon.toFixed(6)}`;
	if (/Android/i.test(userAgent)) return `geo:${to}?q=${to}`;
	if (/iPhone|iPad|iPod|Macintosh/i.test(userAgent))
		return `https://maps.apple.com/?daddr=${to}&dirflg=w`;
	return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=${encodeURIComponent(`;${to}`)}`;
}
