import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { resolvePulseScope } from '$lib/server/pulseScope';
import { deviceRefKey } from '$lib/deviceRef';
import {
	queryPulseTail,
	queryPulseCellDiscovery,
	pulseDayLabels,
	pulseWindowBounds
} from '$lib/server/storage/pulse';
import { queryKeptFleet, queryKeptPulse } from '$lib/server/storage/keptTrips';
import { clampDays, groupByDeviceKey, sanitiseZone } from '$lib/utils/pulseWindow';

const DETAIL_PARTS = ['speedBands', 'cellDiscovery'] as const;

/** `parts` param -> the set to read. Absent means all of them (the original behaviour). */
function parseParts(raw: string | null): Set<string> {
	if (raw === null) return new Set(DETAIL_PARTS);
	const names = raw.split(',').filter(Boolean);
	const bad = names.find((n) => !(DETAIL_PARTS as readonly string[]).includes(n));
	if (bad) throw error(400, `Unknown parts value: ${bad}`);
	return new Set(names);
}

/**
 * GET /api/pulse — the activity summary behind /insights.
 *
 * Query params (all optional):
 *   tz        IANA zone the day buckets are cut on. Defaults to the server's.
 *             The caller sends the BROWSER's zone, so "today" is the user's
 *             today; the database's own zone is UTC and is never used for a
 *             day boundary.
 *   server    qualify the device. Required in practice, because a bare
 *             device_id does not identify a device across servers.
 *   device    narrow to one device. Omitted ⇒ every authorized device, which
 *             is what the page's per-device list needs; its byDay rows carry no
 *             movingS and trips (queryKeptFleet).
 *   days      window length, default 7; any length, back to 1970.
 *   parts     comma list of the optional detail parts to read: speedBands,
 *             cellDiscovery. Absent = both; empty = neither; an unknown name is
 *             a 400. A part not asked for is null in `detail`. Only with `device`.
 *
 * AUTHZ: the scope is the session user's authorized devices (admins see all),
 * intersected with whatever the params ask for — a device the user cannot see
 * is never queried, so there is no post-hoc filtering of a wider read. The one
 * exception is explicit: no `device` param means the user's OWN devices, which
 * is a narrower read than a client-chosen list, never a wider one.
 */
export async function GET(event: RequestEvent) {
	const { url } = event;
	const user = event.locals.user;
	const reqId = genReqId();

	const timeZone = sanitiseZone(url.searchParams.get('tz'));
	const parts = parseParts(url.searchParams.get('parts'));
	const deviceParam = url.searchParams.get('device');
	const scope = await resolvePulseScope(user!, url.searchParams.get('server'), deviceParam);
	if (scope.length === 0) {
		return json({ tz: timeZone, from: null, to: null, days: [], devices: [], today: null });
	}

	// Back to 1970 at most: no fix is older, and each day of the window is listed.
	const days = clampDays(url.searchParams.get('days'), Math.ceil(Date.now() / 86_400_000));
	// The window covers `days` LOCAL days ending today; pulseWindowBounds is the
	// one definition of those bounds, shared with /api/pulse/routine.
	const { from, to, today: todayLabel } = pulseWindowBounds(timeZone, days);

	logger.debug(`API /api/pulse [${reqId}]`, {
		userId: user!.id,
		devices: scope.length,
		days,
		tz: timeZone
	});

	// Group by server: one query per server the scope touches. The composite
	// key is the device identity (deviceRef.ts), so two servers carrying the
	// same id stay separate rows instead of being summed together.
	const byServer = new Map<string, number[]>();
	for (const d of scope) {
		const list = byServer.get(d.serverId) ?? [];
		list.push(d.deviceId);
		byServer.set(d.serverId, list);
	}

	// Per-device detail only for a single requested device.
	const primary = deviceParam ? scope[0] : null;
	// New cells and the live tail fail on their own: null, and the page leaves
	// that card out. The kept figures are the page, so they fail it.
	const part = <T>(name: string, p: Promise<T>): Promise<T | null> =>
		p.catch((e) => {
			logger.warn(`API /api/pulse [${reqId}] ${name} failed`, { error: String(e) });
			return null;
		});
	const detailP = primary
		? Promise.all([
				queryKeptPulse(timeZone, primary.serverId, primary.deviceId, from, to),
				parts.has('cellDiscovery')
					? part(
							'cellDiscovery',
							queryPulseCellDiscovery(
								primary.serverId,
								primary.deviceId,
								timeZone,
								todayLabel,
								days
							)
						)
					: Promise.resolve(null),
				part('tail', queryPulseTail(primary.serverId, primary.deviceId))
			])
		: Promise.resolve(null);

	// The list over every device shows no trips or moving time, so it reads without them.
	const [fleet, read] = await Promise.all([
		primary
			? []
			: Promise.all(
					[...byServer].map(([serverId, ids]) => queryKeptFleet(timeZone, serverId, ids, from, to))
				),
		detailP
	]);
	const [kept, cellDiscovery, tail] = read ?? [null, null, null];
	const detail = kept && {
		trips: kept.trips,
		series: kept.series,
		speedBands: parts.has('speedBands') ? kept.speedBands : null,
		cellDiscovery,
		tail
	};
	const deviceDays = kept ? kept.byDay : fleet.flat();

	// Re-key the per-device rows onto the COMPOSITE identity before handing them
	// out — groupByDeviceKey's docstring is the explanation for why this join
	// cannot match on deviceId alone.
	const byKey = groupByDeviceKey(deviceDays);

	return json({
		tz: timeZone,
		from: from.toISOString(),
		to: to.toISOString(),
		today: todayLabel,
		days: pulseDayLabels(timeZone, from, to),
		devices: scope.map((d) => ({
			key: deviceRefKey(d),
			serverId: d.serverId,
			deviceId: d.deviceId,
			byDay: byKey.get(deviceRefKey(d)) ?? []
		})),
		detail
	});
}
