/** The browser side of "Parked since": when to ask /api/devices/[id]/parked. */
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
		/** `moving`: with no place, it is under way; else nothing is known. */
		private show: (p: Parked | null, moving: boolean) => void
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
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const { parked, moving } = (await res.json()) as { parked: Parked | null; moving?: boolean };
			if (abort.signal.aborted) return;
			// The stored positions trail the live one: a car just gone is not there.
			const gone = !!parked && !!this.at && apart(this.at, parked.lat, parked.lon);
			this.answer = gone ? null : parked;
			const under = gone || !!moving;
			// Under way by the stored positions: ask again, it may be at rest by then.
			if (under) this.due ??= Date.now() + (STOP_S + STORE_LAG_S) * 1000;
			this.show(this.answer, under);
		} catch {
			if (!abort.signal.aborted && !this.answer) this.show(null, false);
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
				this.show(null, true);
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
