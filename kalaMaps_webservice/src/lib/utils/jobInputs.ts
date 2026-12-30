/**
 * Inputs of the jobs queued from Settings → Services: dates from a native date field
 * (YYYY-MM-DD, read as the viewer's local day) and a device choice, turned into the
 * params the workers read (docs/design/contracts.md, job kinds).
 *
 * The pruner and loader jobs take bare device numbers (`device_ids`) and apply them on
 * every Traccar connection, so one choice here is one device NUMBER: devices of different
 * servers that share a number are one option, and choosing it covers all of them.
 */

export interface JobDevice {
	serverId: string;
	id: number;
	name: string;
	disabled: boolean;
}

/** One option of the device choice: a device number and the devices behind it. */
export interface DeviceChoice {
	id: number;
	name: string;
	disabled: boolean;
	/** How many devices (across servers) carry this number. */
	count: number;
}

/**
 * The device choice's options, by name. The server name follows each device only when
 * devices of more than one server are listed; a number shared across servers is one
 * option naming every device behind it.
 */
export function deviceChoices(
	devices: JobDevice[],
	serverNames: Record<string, string> = {}
): DeviceChoice[] {
	const manyServers = new Set(devices.map((d) => d.serverId)).size > 1;
	const label = (d: JobDevice) =>
		manyServers ? `${d.name} (${serverNames[d.serverId] || d.serverId})` : d.name;
	const byId = new Map<number, JobDevice[]>();
	for (const d of devices) byId.set(d.id, [...(byId.get(d.id) ?? []), d]);
	return [...byId.entries()]
		.map(([id, ds]) => ({
			id,
			name: ds.map(label).join(' / '),
			disabled: ds.every((d) => d.disabled),
			count: ds.length
		}))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** How many devices the chosen numbers cover. */
export function deviceCount(choices: DeviceChoice[], ids: number[]): number {
	const want = new Set(ids);
	return choices.filter((c) => want.has(c.id)).reduce((n, c) => n + c.count, 0);
}

/** Local midnight of a YYYY-MM-DD day; undefined for an empty or malformed value. */
export function dayStart(day: string): Date | undefined {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
	if (!m) return undefined;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return isNaN(d.getTime()) ? undefined : d;
}

/** ISO instant without milliseconds, the form the loader parses. */
function isoSeconds(d: Date): string {
	return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** pruner.backfill / pruner.rebuild: `from_fixtime` in epoch seconds, `device_ids`. */
export function prunerParams(from: string, deviceIds: number[]): Record<string, unknown> {
	const p: Record<string, unknown> = {};
	const start = dayStart(from);
	if (start) p.from_fixtime = start.getTime() / 1000;
	if (deviceIds.length) p.device_ids = [...deviceIds].sort((a, b) => a - b);
	return p;
}

/**
 * loader.fetch: `from` and `to` as ISO instants, `device_ids`. The To day is included
 * (the range ends at the next local midnight); a To day that has not ended yet is left
 * out, so the worker reads up to now as it does without one. `whole` reads everything
 * Traccar holds instead (`full_history`), the dates aside: how positions added to
 * Traccar later, anywhere in the past, reach the cache.
 */
export function fetchParams(
	from: string,
	to: string,
	deviceIds: number[],
	now: Date = new Date(),
	whole = false
): { params: Record<string, unknown> } | { error: string } {
	const p: Record<string, unknown> = {};
	if (whole) {
		p.full_history = true;
		if (deviceIds.length) p.device_ids = [...deviceIds].sort((a, b) => a - b);
		return { params: p };
	}
	const start = dayStart(from);
	const end = dayStart(to);
	if (start && end && start > end) return { error: 'The start date is after the end date.' };
	if (start) p.from = isoSeconds(start);
	if (end) {
		const next = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
		if (next <= now) p.to = isoSeconds(next);
	}
	if (deviceIds.length) p.device_ids = [...deviceIds].sort((a, b) => a - b);
	return { params: p };
}

/** "1 May 2026" for a YYYY-MM-DD day. */
export function dayText(day: string): string {
	const d = dayStart(day);
	return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
}

/** A service's jobs that are still queued or running (the Services page polls while any are). */
export function activeJobsOf<T extends { kind: string; status: string }>(
	jobs: T[],
	svc: string
): T[] {
	return jobs.filter(
		(j) => j.kind.startsWith(svc + '.') && (j.status === 'queued' || j.status === 'running')
	);
}

/** The question before rebuilding the thinned positions, naming the chosen dates and devices. */
export function rebuildQuestion(from: string, devices: number): { title: string; body: string } {
	const who = devices ? `${devices} ${devices === 1 ? 'device' : 'devices'}` : 'all devices';
	const their = devices ? 'Their thinned positions' : 'All thinned positions';
	const day = dayText(from);
	return day
		? {
				title: `Rebuild the thinned positions of ${who} from ${day}?`,
				body:
					`${their} are deleted, and only those from ${day} on that are still in the input ` +
					'cache are built again. This runs long.'
			}
		: {
				title: `Rebuild the thinned positions of ${who} from the beginning?`,
				body:
					`${their} are deleted and built again from the input cache; what is no longer in ` +
					'it is lost. This runs long.'
			};
}
