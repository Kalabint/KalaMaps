import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { resolvePulseScope } from '$lib/server/pulseScope';
import { deviceRefKey } from '$lib/deviceRef';
import {
	queryPulseDays,
	queryPulseFleet,
	queryPulseTrips,
	queryPulseSeries,
	queryPulseTail,
	queryPulseCellDiscovery,
	queryPulseSpeedBands,
	pulseDayLabels,
	pulseWindowBounds,
	type PulseFleetDay
} from '$lib/server/storage/pulse';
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
 * GET /api/pulse — the activity summary behind /statistics.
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
 *             movingS and trips (queryPulseFleet).
 *   days      window length, default 7, capped at 31.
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

	const days = clampDays(url.searchParams.get('days'));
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
	// Speed bands, new cells and the live tail fail on their own: null, and the
	// page leaves that card out. Trips and series are the page, so they fail it.
	const part = <T>(name: string, p: Promise<T>): Promise<T | null> =>
		p.catch((e) => {
			logger.warn(`API /api/pulse [${reqId}] ${name} failed`, { error: String(e) });
			return null;
		});
	const detailP = primary
		? Promise.all([
				queryPulseTrips(timeZone, primary.serverId, primary.deviceId, from, to),
				queryPulseSeries(timeZone, primary.serverId, primary.deviceId, from, to),
				parts.has('speedBands')
					? part(
							'speedBands',
							queryPulseSpeedBands(timeZone, primary.serverId, primary.deviceId, from, to)
						)
					: Promise.resolve(null),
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
			]).then(([trips, series, speedBands, cellDiscovery, tail]) => ({
				trips,
				series,
				speedBands,
				cellDiscovery,
				tail
			}))
		: Promise.resolve(null);

	// The list over every device shows no trips or moving time, so it reads without them.
	const readDays = deviceParam ? queryPulseDays : queryPulseFleet;
	const [results, detail] = await Promise.all([
		Promise.all(
			[...byServer].map(
				([serverId, ids]): Promise<PulseFleetDay[]> => readDays(timeZone, serverId, ids, from, to)
			)
		),
		detailP
	]);
	const deviceDays = results.flat();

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
