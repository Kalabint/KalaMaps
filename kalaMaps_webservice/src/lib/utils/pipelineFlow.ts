/**
 * The data pipeline as four stations, source to sinks, for the panel on the
 * settings pages: Traccar, then each worker together with the store it fills.
 * Built from one status read (/api/status/pipeline) and the write rates
 * sampled from it.
 */
import { ago, agoSeconds } from '$lib/utils/settingsPage';

export interface FlowWorker {
	name: string;
	version: string;
	ageS: number;
	alive: boolean;
	health?: 'fresh' | 'behind' | 'stale';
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
}

export type FlowState = 'ok' | 'warn' | 'off';
export type FlowService = 'loader' | 'pruner' | 'fuposta';

export interface FlowRow {
	label: string;
	value: string;
	/** Table name, shown with internal names only. */
	internal?: string;
	tone?: FlowState;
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
}
/** The rate is taken over this window, so one busy tick does not jump it about. */
export const RATE_WINDOW_MS = 60_000;

/** Adds the tables' write counters as a sample and drops those older than the window. */
export function pushSample(samples: FlowSample[], tables: FlowTable[], now: number): FlowSample[] {
	const written: Record<string, number> = {};
	for (const t of tables) if (t.written !== null) written[t.name] = t.written;
	return [...samples.filter((s) => now - s.t <= RATE_WINDOW_MS), { t: now, written }];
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
function schedule(w: FlowWorker | null, switchedOff = false): Verdict {
	if (!w) return { state: 'off', word: 'not started', overdue: false };
	if (!w.alive) return { state: 'off', word: 'not responding', overdue: true };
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
	unit: string;
	rate: number | null;
	switchedOff?: boolean;
	history: FlowRow | null;
	remaining: FlowRow;
	devices: number;
	detail?: string;
	feeds: string | null;
}

function station(s: Stage): FlowStation {
	const job = s.worker?.detail.current_job;
	const busy = job !== null && job !== undefined && job !== '';
	const t = Number(s.worker?.detail.tick_s);
	const { state, word, overdue } = schedule(s.worker, s.switchedOff);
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
				value: `${count(s.table?.rows ?? null)} ${s.unit}`,
				internal: s.table?.name
			},
			{ label: 'Newest', value: ago(s.table?.latestFixtime ?? null) },
			s.history ?? EMPTY,
			s.remaining,
			{ label: 'Devices', value: String(s.devices) },
			s.detail !== undefined ? { label: 'Detail', value: s.detail } : EMPTY,
			busy ? { label: 'Job', value: `#${job}` } : EMPTY
		],
		feeds: s.feeds
	};
}

export function buildFlow(status: PipelineStatus, samples: FlowSample[]): FlowStation[] {
	const worker = (svc: string) =>
		status.workers.find((w) => w.name === svc || w.name.startsWith(svc + '-')) ?? null;
	const table = (name: string) => status.tables.find((t) => t.name === name) ?? null;
	const loader = worker('loader');
	const pruner = worker('pruner');
	const ingestor = worker('fuposta');
	const { working, failing } = status.connections;
	const d = status.devices;

	const traccar: FlowStation = {
		id: 'traccar',
		title: 'Traccar',
		internal: '',
		state: working + failing === 0 || failing > 0 ? (working > 0 ? 'warn' : 'off') : 'ok',
		word: working + failing === 0 ? 'no connection' : '',
		busy: false,
		flowing: false,
		href: '/settings/connections',
		rows: [
			{ label: 'Working', value: String(working) },
			{ label: 'Failing', value: String(failing), tone: failing > 0 ? 'off' : undefined }
		],
		feeds: null
	};

	const switchedOff = pruner?.alive === true && pruner.detail.enabled === false;
	const noH3 = d.h3Enabled === 0;

	return [
		traccar,
		station({
			svc: 'loader',
			title: 'Loader',
			worker: loader,
			table: table('km_positions'),
			store: 'Input cache',
			unit: 'positions',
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
			store: 'Pruned positions',
			unit: 'positions',
			rate: writeRate(samples, 'km_pruned'),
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
			unit: 'rows',
			rate: writeRate(samples, 'km_h3_agg'),
			history: null,
			remaining:
				d.h3Behind > 0
					? { label: 'Remaining', value: devices(d.h3Behind), tone: 'warn' }
					: { label: 'Remaining', value: noH3 ? '—' : 'none' },
			devices: d.h3Enabled,
			detail: typeof ingestor?.detail.h3_mode === 'string' ? ingestor.detail.h3_mode : undefined,
			feeds: 'Statistics'
		})
	];
}

/** The state of the line between two stations: a source that is not in order shows on it. */
export function linkState(from: FlowStation, to: FlowStation): FlowState {
	return from.id === 'traccar' && from.state !== 'ok' ? from.state : to.state;
}
