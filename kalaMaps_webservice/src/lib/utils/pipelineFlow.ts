/**
 * The data pipeline as four stations, source to sinks, for the panel on the
 * settings pages: Traccar, then each worker together with the store it fills.
 * Built from one status read (/api/status/pipeline) and the write rates
 * sampled from it.
 */
import { ago, agoSeconds } from '$lib/utils/settingsPage';
import { h3LagS, prunerLagS, reported, workerOf } from '$lib/utils/stageLag';

export interface FlowWorker {
	name: string;
	version: string;
	ageS: number;
	alive: boolean;
	health?: 'fresh' | 'behind' | 'idle';
	detail: Record<string, unknown>;
}
export interface FlowTable {
	name: string;
	rows: number | null;
	latestFixtime: string | null;
	written: number | null;
}
export interface PipelineStatus {
	workers: FlowWorker[];
	tables: FlowTable[];
	connections: { working: number; failing: number };
	/** OsmAnd phones: enabled ones, and registered-but-disabled ones that never sent a fix. */
	phones: { enabled: number; pending: number };
	devices: {
		/** Devices that are not disabled. */
		enabled: number;
		/** Of those known to the loader, the ones with a history to cover. */
		withData: number;
		loaderDone: number;
		prunerDone: number;
		loadedFrac: number;
		prunedFrac: number;
		h3Enabled: number;
		h3Behind: number;
	};
	/** The statistics' cell queue and the rules it is remaking with (nulls: unknown). */
	h3?: {
		rules: string | null;
		state: 'done' | 'rolling' | 'preparing' | null;
		queue: number | null;
		failed: number | null;
	};
}

export type FlowState = 'ok' | 'warn' | 'off';
export type FlowService = 'loader' | 'pruner' | 'fuposta';

export interface FlowRow {
	label: string;
	value: string;
	/** Table name, shown with internal names only. */
	internal?: string;
	tone?: FlowState;
	/** Shown on hover: what the value is judged by. */
	title?: string;
}
export interface FlowStation {
	id: 'traccar' | FlowService;
	title: string;
	/** Worker name and version, shown with internal names only. */
	internal: string;
	state: FlowState;
	/** The state in a word, beside the title. */
	word: string;
	/** A job is running on this worker. */
	busy: boolean;
	/** Rows are being written to this station's store right now. */
	flowing: boolean;
	href: string;
	rows: FlowRow[];
	/** The pages that read this station's store. */
	feeds: string | null;
}

// ---- write rates ---------------------------------------------------------

export interface FlowSample {
	t: number;
	written: Record<string, number>;
	/** Cells in the statistics' queue at the sample. */
	queue?: number | null;
}
/** The rate is taken over this window, so one busy tick does not jump it about. */
export const RATE_WINDOW_MS = 60_000;

/** Adds the tables' write counters as a sample and drops those older than the window. */
export function pushSample(
	samples: FlowSample[],
	tables: FlowTable[],
	now: number,
	queue: number | null = null
): FlowSample[] {
	const written: Record<string, number> = {};
	for (const t of tables) if (t.written !== null) written[t.name] = t.written;
	return [...samples.filter((s) => now - s.t <= RATE_WINDOW_MS), { t: now, written, queue }];
}

/** Queue cells done per second over the samples; null until two samples tell, or while it grows. */
export function drainRate(samples: FlowSample[]): number | null {
	const known = samples.filter((s) => s.queue != null);
	if (known.length < 2) return null;
	const first = known[0];
	const last = known[known.length - 1];
	const done = first.queue! - last.queue!;
	if (done <= 0 || last.t <= first.t) return null;
	return (done / (last.t - first.t)) * 1000;
}

/** Rows written per minute to `table` over the samples; null until two samples tell. */
export function writeRate(samples: FlowSample[], table: string): number | null {
	const known = samples.filter((s) => s.written[table] !== undefined);
	if (known.length < 2) return null;
	const first = known[0];
	const last = known[known.length - 1];
	const rows = last.written[table] - first.written[table];
	// a counter that went back was reset: no rate until the window has moved past it
	if (rows < 0 || last.t <= first.t) return null;
	return (rows / (last.t - first.t)) * 60_000;
}

// ---- stations ------------------------------------------------------------

const count = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-CH'));
const devices = (n: number) => `${n} ${n === 1 ? 'device' : 'devices'}`;

function rateText(rate: number | null): string {
	if (rate === null) return '—';
	return `${count(rate > 0 && rate < 1 ? 1 : Math.round(rate))}/min`;
}

/** A slot a station leaves empty: it keeps its line, so the rows below stay level. */
const EMPTY: FlowRow = { label: '', value: '' };

/** How far the history is caught up, and how many devices are still being worked on. */
function progress(
	done: number,
	of: number,
	frac: number,
	verb: string
): { history: FlowRow | null; remaining: FlowRow } {
	if (of === 0) return { history: null, remaining: { label: 'Remaining', value: '—' } };
	if (done >= of)
		return {
			history: { label: 'History', value: `100% ${verb}` },
			remaining: { label: 'Remaining', value: 'none' }
		};
	return {
		history: { label: 'History', value: `${Math.floor(frac * 100)}% ${verb}`, tone: 'warn' },
		remaining: { label: 'Remaining', value: devices(of - done), tone: 'warn' }
	};
}

interface Verdict {
	state: FlowState;
	word: string;
	/** The last run is what the verdict rests on: it takes the verdict's colour. */
	overdue: boolean;
}

/**
 * A worker in a word. It reports at every run, so the age of its last report
 * tells: delayed once a run is overdue, not responding once the server gives it up.
 */
function schedule(w: FlowWorker | null, switchedOff = false, idleWord?: string): Verdict {
	if (!w) return { state: 'off', word: 'not started', overdue: false };
	if (!w.alive) return { state: 'off', word: 'not responding', overdue: true };
	if (idleWord) return { state: 'off', word: idleWord, overdue: false };
	if (switchedOff) return { state: 'warn', word: 'switched off', overdue: false };
	const t = Number(w.detail.tick_s);
	return Number.isFinite(t) && t > 0 && w.ageS > 2 * t
		? { state: 'warn', word: 'delayed', overdue: true }
		: { state: 'ok', word: 'on schedule', overdue: false };
}

interface Stage {
	svc: FlowService;
	title: string;
	worker: FlowWorker | null;
	table: FlowTable | null;
	store: string;
	rate: number | null;
	switchedOff?: boolean;
	/** Alive but with nothing to do: grey, with this word. */
	idleWord?: string;
	history: FlowRow | null;
	remaining: FlowRow;
	devices: number;
	detail?: string;
	/** How far behind the stage before it this one's newest may be, and why. */
	lag?: {
		from: FlowTable | null;
		limitS: number;
		why: string;
		/** Judged on the work done, not the age: devices whose processing lags their input. */
		behindDevices?: number;
	} | null;
	feeds: string | null;
}

/** "45 s", "12 min", "1 h 11 min", "60 d": a span for a sentence. */
function span(s: number): string {
	const sec = Math.round(s);
	if (sec < 90) return `${sec} s`;
	const min = Math.round(sec / 60);
	if (min < 90) return `${min} min`;
	if (min < 48 * 60) return `${Math.floor(min / 60)} h ${min % 60} min`;
	return `${Math.round(min / 1440)} d`;
}

/**
 * The Workers row: busy slots of all, from the heartbeat. Once the oldest unit runs past the
 * worker's own stall limit it shows how long, in the warning colour: a hang does not stop
 * the heartbeat, so this is where it shows.
 */
function workersRow(w: FlowWorker | null): FlowRow {
	const busy = reported(w, 'busy');
	const slots = reported(w, 'slots');
	if (busy === null || slots === null) return { label: 'Workers', value: '—' };
	const row: FlowRow = { label: 'Workers', value: `${busy} of ${slots} busy` };
	const oldest = reported(w, 'oldest_s');
	const stall = reported(w, 'stall_s');
	if (oldest !== null && stall !== null) {
		row.title = `A unit running over ${span(stall)} counts as stalled.`;
		if (oldest > stall) {
			row.value += `, one for ${span(oldest)}`;
			row.tone = 'warn';
		}
	}
	return row;
}

/**
 * The statistics' Remaking row: a rules change being set up or merged in, cell by cell, with
 * the cells left and the time left at the current pace; ordinary queue work as a count;
 * cells set aside after failing, in the error colour. Empty when there is nothing to do.
 */
function remakingRow(h3: PipelineStatus['h3'], rate: number | null): FlowRow | null {
	if (!h3 || h3.queue === null) return null;
	const left = `${count(h3.queue)} cells left`;
	const eta = rate ? `, about ${span(h3.queue / rate)}` : '';
	const aside = h3.failed ? `, ${count(h3.failed)} set aside` : '';
	const tone: FlowState | undefined = h3.failed ? 'off' : undefined;
	if (h3.state === 'preparing')
		return {
			label: 'Remaking',
			value: `setting up rules ${h3.rules}${aside}`,
			tone: tone ?? 'warn'
		};
	if (h3.state === 'rolling')
		return {
			label: 'Remaking',
			value: `rules ${h3.rules}: ${left}${eta}${aside}`,
			tone: tone ?? 'warn'
		};
	if (h3.queue > 0 || h3.failed) return { label: 'Remaking', value: `${left}${eta}${aside}`, tone };
	return null;
}

/**
 * The Newest row: its age, and once it lags the stage before it by more than the limit
 * the workers' own settings give, how far, in the warning colour. Without those
 * settings reported there is no limit to judge by, and the age stands alone.
 */
function newestRow(table: FlowTable | null, lag: Stage['lag']): FlowRow {
	const own = table?.latestFixtime ?? null;
	const row: FlowRow = { label: 'Newest', value: ago(own) };
	if (lag?.behindDevices !== undefined) {
		// The newest kept point of a parked device legitimately trails its newest fix, so
		// the age says nothing about lag; the devices whose processing trails do.
		row.title = lag.why;
		if (lag.behindDevices > 0) {
			row.value = `${ago(own)}, ${devices(lag.behindDevices)} behind`;
			row.tone = 'warn';
		} else if (own) {
			row.value = `${ago(own)}, on time`;
		}
		return row;
	}
	const up = lag?.from?.latestFixtime ?? null;
	if (!lag || !own || !up) return row;
	const behind = (Date.parse(up) - Date.parse(own)) / 1000;
	row.title = lag.why;
	if (behind > lag.limitS) {
		row.value = `${ago(own)}, ${span(behind)} behind`;
		row.tone = 'warn';
	} else {
		// its age is the hold-back the workers keep on purpose, not lag
		row.value = `${ago(own)}, on time`;
	}
	return row;
}

function station(s: Stage): FlowStation {
	const job = s.worker?.detail.current_job;
	const busy = job !== null && job !== undefined && job !== '';
	const t = Number(s.worker?.detail.tick_s);
	const { state, word, overdue } = schedule(s.worker, s.switchedOff, s.idleWord);
	return {
		state,
		word,
		id: s.svc,
		title: s.title,
		internal: s.worker
			? `${s.worker.name} ${s.worker.version}` + (Number.isFinite(t) ? `, every ${t} s` : '')
			: '',
		busy,
		flowing: (s.rate ?? 0) > 0,
		href: `/settings/services/${s.svc}`,
		// Every worker station has the same rows in the same order, an unused one left
		// empty, so a label sits at the same height in each and nothing moves when a row
		// fills (a job starts, the history catches up). The rare ones come last.
		rows: [
			s.worker
				? {
						label: 'Last run',
						value: agoSeconds(s.worker.ageS),
						tone: overdue ? state : undefined
					}
				: { label: 'Last run', value: '—' },
			{ label: 'Rate', value: rateText(s.rate) },
			{
				label: s.store,
				value: count(s.table?.rows ?? null),
				internal: s.table?.name
			},
			newestRow(s.table, s.lag),
			s.history ?? EMPTY,
			s.remaining,
			{ label: 'Devices', value: String(s.devices) },
			workersRow(s.worker),
			s.detail !== undefined ? { label: 'Detail', value: s.detail } : EMPTY,
			busy ? { label: 'Job', value: `#${job}` } : EMPTY
		],
		feeds: s.feeds
	};
}

export function buildFlow(status: PipelineStatus, samples: FlowSample[]): FlowStation[] {
	const worker = (svc: string) => workerOf(status.workers, svc);
	const table = (name: string) => status.tables.find((t) => t.name === name) ?? null;
	const loader = worker('loader');
	const pruner = worker('pruner');
	const ingestor = worker('fuposta');
	const { working, failing } = status.connections;
	const d = status.devices;

	const { enabled: phones, pending } = status.phones;
	const sources: FlowStation = {
		id: 'traccar',
		title: 'Data sources',
		internal: '',
		state: working + phones === 0 ? 'off' : failing > 0 ? 'warn' : 'ok',
		word: working + phones > 0 ? '' : failing > 0 ? 'failing' : 'none connected',
		busy: false,
		flowing: false,
		href: '/settings/connections',
		rows: [
			{ label: 'Traccar', value: String(working) },
			...(failing > 0 ? [{ label: 'Failing', value: String(failing), tone: 'off' as const }] : []),
			{ label: 'Phones', value: String(phones) },
			...(pending > 0 ? [{ label: 'Pending', value: String(pending) }] : [])
		],
		feeds: null
	};

	const switchedOff = pruner?.alive === true && pruner.detail.enabled === false;

	// How far each stage may lag the one before it, from what the workers report (stageLag).
	// The pruner is judged on the work it has processed (km_pruner_state front against the
	// loader's checked positions), not on its newest kept point: a parked device keeps one
	// only every keepalive.
	// prunerDone implies loaderDone, so the gap is the loaded devices the pruner trails.
	const pLimit = prunerLagS(pruner);
	const prunerLag =
		pLimit !== null
			? {
					from: table('km_positions'),
					limitS: pLimit,
					behindDevices: Math.max(d.loaderDone - d.prunerDone, 0),
					why:
						`Newest kept point: a device standing still keeps one only every ` +
						`${span(reported(pruner, 'keepalive_s') ?? 0)}, so its age is not lag. Behind is a ` +
						`device whose processed fixes trail the ones the loader has checked for ` +
						`spikes by more than ${span(pLimit)} (hold-back ` +
						`${span(reported(pruner, 'holdback_s')!)}, a run every ` +
						`${span(reported(pruner, 'tick_s')!)}). The check itself takes a phone that ` +
						`sends straight here about 5 min.`
				}
			: null;
	// Only while every device with data takes part: otherwise the newest pruned point can
	// belong to a device the ingestor never reads.
	const iLimit = d.h3Enabled >= d.withData ? h3LagS(ingestor) : null;
	const h3Lag =
		iLimit !== null
			? {
					from: table('km_pruned'),
					limitS: iLimit,
					why:
						`On time up to ${span(iLimit)} behind the thinned positions: the ingestor ` +
						`reads them once per run, every ${span(reported(ingestor, 'tick_s')!)}.`
				}
			: null;
	const noH3 = d.h3Enabled === 0;

	return [
		sources,
		station({
			svc: 'loader',
			title: 'Loader',
			worker: loader,
			table: table('km_positions'),
			store: 'Input cache',
			rate: writeRate(samples, 'km_positions'),
			...progress(d.loaderDone, d.withData, d.loadedFrac, 'loaded'),
			devices: d.enabled,
			feeds: null
		}),
		station({
			svc: 'pruner',
			title: 'Pruner',
			worker: pruner,
			table: table('km_pruned'),
			store: 'Thinned positions',
			rate: writeRate(samples, 'km_pruned'),
			lag: prunerLag,
			switchedOff,
			...progress(d.prunerDone, d.withData, d.prunedFrac, 'pruned'),
			devices: d.withData,
			feeds: 'Map, Replay, Share links'
		}),
		station({
			svc: 'fuposta',
			title: 'H3 ingestor',
			worker: ingestor,
			table: table('km_h3_agg'),
			store: 'H3 database',
			rate: writeRate(samples, 'km_h3_agg'),
			lag: h3Lag,
			idleWord: noH3 ? 'Statistics off' : undefined,
			history: remakingRow(status.h3, drainRate(samples)),
			remaining:
				d.h3Behind > 0
					? { label: 'Remaining', value: devices(d.h3Behind), tone: 'warn' }
					: { label: 'Remaining', value: noH3 ? '—' : 'none' },
			devices: d.h3Enabled,
			detail: typeof ingestor?.detail.h3_mode === 'string' ? ingestor.detail.h3_mode : undefined,
			feeds: 'Insights'
		})
	];
}

/** The state of the line between two stations: a source that is not in order shows on it. */
export function linkState(from: FlowStation, to: FlowStation): FlowState {
	return from.id === 'traccar' && from.state !== 'ok' ? from.state : to.state;
}
