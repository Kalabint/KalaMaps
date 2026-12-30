/**
 * Device status text shared by the sidebar rows and the device card: Traccar's
 * relative age and its online/offline rule.
 */
import type { DeviceDetail } from '$lib/types';
import { PUSH_ONLINE_MS } from '$lib/shared/pushRelay';

const SECOND_MS = 1_000;

/**
 * Relative age, Traccar's shape: "2 minutes ago", "3 days ago". Built on
 * Intl.RelativeTimeFormat with the locale PINNED -- the browser default renders a
 * different string per machine, and this column has to read the same for everyone
 * looking at the same fleet.
 *
 * Unit is chosen here rather than by Intl: it has no notion of "pick the sensible
 * one", so the ladder below is the same succession dayjs's fromNow walks (seconds
 * to minutes at a minute, to hours at an hour, to days at a day, then months and
 * years). Coarse on purpose -- past a few minutes nobody reads the seconds, and a
 * value that changes every second is a value the eye cannot rest on.
 */
const RELATIVE = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
const LADDER: [Intl.RelativeTimeFormatUnit, number][] = [
	['second', 60],
	['minute', 60],
	['hour', 24],
	['day', 30],
	['month', 12],
	['year', Infinity]
];

export function fromNow(iso: string, now: number): string {
	// Clamp: a device whose clock runs ahead would otherwise report a future time.
	let value = Math.max(0, Math.round((now - new Date(iso).getTime()) / SECOND_MS));
	for (const [unit, span] of LADDER) {
		if (value < span || span === Infinity) return RELATIVE.format(-value, unit);
		value = Math.round(value / span);
	}
	return RELATIVE.format(-value, 'year');
}

/**
 * Status column, following Traccar's own rule (traccar-web DeviceRow.jsx): an
 * ONLINE device shows the WORD, not a time, and only a device that is not online
 * shows how long ago it was last heard from. A device with no timestamp at all
 * falls back to the word too, since there is nothing to count from.
 *
 * The reason the word beats a number for a live device: a running counter on a
 * healthy row invites the reader to interpret its magnitude, and the magnitude of
 * "time since last packet" is meaningless while packets are arriving -- a
 * five-hour counter reads as five hours of DRIVING. "Online"
 * cannot be misread. The number is kept for exactly the case where its magnitude is
 * the point: the device has stopped, and how long ago it stopped is the question.
 */
export function statusText(info: Pick<DeviceDetail, 'status' | 'lastUpdate'>, now: number): string {
	if (info.status === 'online' || !info.lastUpdate) {
		return info.status.charAt(0).toUpperCase() + info.status.slice(1);
	}
	return fromNow(info.lastUpdate, now);
}

/**
 * Colour from Traccar's status, matching its own palette (getStatusColor): online
 * green, offline red, anything else neutral. This replaces colouring by AGE -- the
 * two disagreed, and a row that showed a green age while Traccar called the
 * device online was making a claim about freshness the flag was not making. One
 * source now answers both what the column says and what colour it says it in.
 */
export function statusColor(status: string): 'online' | 'offline' | 'unknown' {
	return status === 'online' ? 'online' : status === 'offline' ? 'offline' : 'unknown';
}

/**
 * A list line's state: the live feed's word where it has the device, else from the
 * newest stored fix. A phone counts as online by the push feed's own limit.
 */
export function deviceState(
	info: Pick<DeviceDetail, 'status' | 'lastUpdate'> | undefined,
	device: { source: string; lastFixtime: string | null },
	now: number
): { text: string; kind: 'online' | 'offline' | 'unknown' } {
	if (info) return { text: statusText(info, now), kind: statusColor(info.status) };
	const at = device.lastFixtime;
	if (!at) return { text: 'No fix yet', kind: 'unknown' };
	if (device.source === 'osmand' && now - Date.parse(at) < PUSH_ONLINE_MS) {
		return { text: 'Online', kind: 'online' };
	}
	return { text: fromNow(at, now), kind: 'unknown' };
}
