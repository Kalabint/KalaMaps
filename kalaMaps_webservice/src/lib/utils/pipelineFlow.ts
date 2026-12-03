/**
 * The data pipeline as a row of stations, for the flow strip on the settings
 * pages: Traccar, then worker and store by turns. Built from the two status
 * feeds the pages already poll (workers, tables).
 */
import { ago } from '$lib/utils/settingsPage';
import { DATA_STATE, runState } from '$lib/utils/workerDetail';

export interface FlowWorker {
	name: string;
	version?: string;
	ageS?: number;
	alive: boolean;
	health?: 'fresh' | 'behind' | 'stale';
	detail: Record<string, unknown>;
}
export interface FlowTable {
	name: string;
	rows: number | null;
	latestFixtime: string | null;
}

export type FlowState = 'ok' | 'warn' | 'off';
export type FlowService = 'loader' | 'pruner' | 'fuposta';

export interface FlowNode {
	id: 'traccar' | 'loader' | 'cache' | 'pruner' | 'pruned' | 'ingestor' | 'h3';
	kind: 'source' | 'worker' | 'store';
	title: string;
	/** Worker or table name, shown with internal names only. */
	internal: string;
	/** The service page this station belongs to (a worker and the store it fills). */
	svc: FlowService | null;
	state: FlowState;
	value: string;
	lines: string[];
	/** A job is running on this worker. */
	busy: boolean;
	href: string | null;
	/** The pages that read this store. */
	feeds: string | null;
}

/** The pruner counts as behind when the pruned positions trail the input cache by more. */
export const PRUNER_BEHIND_S = 3600;

const count = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-CH'));

function findWorker(workers: FlowWorker[], svc: string): FlowWorker | null {
	return workers.find((w) => w.name === svc || w.name.startsWith(svc + '-')) ?? null;
}

function every(w: FlowWorker): string {
	const t = Number(w.detail.tick_s);
	return Number.isFinite(t) && t > 0 ? `every ${t} s` : '';
}

/** "light, 2 devices": the statistics detail and how many devices take part. */
function ingestorScope(w: FlowWorker): string {
	const n = Number(w.detail.h3_enabled_devices ?? 0);
	const devices = `${n} ${n === 1 ? 'device' : 'devices'}`;
	return typeof w.detail.h3_mode === 'string' ? `${w.detail.h3_mode}, ${devices}` : devices;
}

function store(
	id: FlowNode['id'],
	title: string,
	svc: FlowService,
	unit: string,
	t: FlowTable | null,
	feeds: string | null
): FlowNode {
	return {
		id,
		kind: 'store',
		title,
		internal: t?.name ?? '',
		svc,
		state: 'ok',
		value: count(t?.rows ?? null),
		lines: [unit, `latest ${ago(t?.latestFixtime ?? null)}`],
		busy: false,
		href: null,
		feeds
	};
}

function worker(
	id: FlowNode['id'],
	title: string,
	svc: FlowService,
	w: FlowWorker | null,
	state: FlowState,
	value: string,
	extra: string[]
): FlowNode {
	const job = w?.detail.current_job;
	const busy = job !== null && job !== undefined && job !== '';
	return {
		id,
		kind: 'worker',
		title,
		internal: w?.name ?? svc,
		svc,
		state,
		value,
		lines: [...extra, busy ? `job #${job}` : w ? every(w) : ''].filter(Boolean),
		busy,
		href: `/settings/services/${svc}`,
		feeds: null
	};
}

export function buildFlow(workers: FlowWorker[], tables: FlowTable[]): FlowNode[] {
	const table = (name: string) => tables.find((t) => t.name === name) ?? null;
	const loader = findWorker(workers, 'loader');
	const pruner = findWorker(workers, 'pruner');
	const ingestor = findWorker(workers, 'fuposta');
	const cache = table('km_positions');
	const pruned = table('km_pruned');

	const sources = loader ? Number(loader.detail.sources ?? 0) : null;
	const traccar: FlowNode = {
		id: 'traccar',
		kind: 'source',
		title: 'Traccar',
		internal: '',
		svc: null,
		state: sources === null ? 'off' : sources > 0 ? 'ok' : 'warn',
		value: sources === null ? '—' : String(sources),
		lines: [sources === 1 ? 'connection' : 'connections'],
		busy: false,
		href: '/settings/connections',
		feeds: null
	};

	const paused = pruner?.alive === true && pruner.detail.enabled === false;
	const lagS =
		cache?.latestFixtime && pruned?.latestFixtime
			? (Date.parse(cache.latestFixtime) - Date.parse(pruned.latestFixtime)) / 1000
			: 0;
	const prunerBehind = pruner?.alive === true && !paused && lagS > PRUNER_BEHIND_S;

	const stale = ingestor?.health === 'stale';
	const noDevices = Number(ingestor?.detail.h3_enabled_devices ?? 0) === 0;

	return [
		traccar,
		worker(
			'loader',
			'Loader',
			'loader',
			loader,
			!loader?.alive ? 'off' : sources ? 'ok' : 'warn',
			loader ? runState(loader.alive) : 'not reported',
			[]
		),
		store('cache', 'Input cache', 'loader', 'positions', cache, null),
		worker(
			'pruner',
			'Pruner',
			'pruner',
			pruner,
			!pruner?.alive ? 'off' : paused || prunerBehind ? 'warn' : 'ok',
			!pruner ? 'not reported' : paused ? 'paused' : runState(pruner.alive),
			prunerBehind ? ['behind'] : []
		),
		store('pruned', 'Pruned positions', 'pruner', 'positions', pruned, 'Map, Replay, Share links'),
		worker(
			'ingestor',
			'H3 ingestor',
			'fuposta',
			ingestor,
			!ingestor?.alive ? 'off' : ingestor.health === 'fresh' ? 'ok' : 'warn',
			ingestor ? runState(ingestor.alive) : 'not reported',
			!ingestor?.health
				? []
				: stale && noDevices
					? ['no device takes part']
					: [DATA_STATE[ingestor.health], ingestorScope(ingestor)]
		),
		store('h3', 'H3 database', 'fuposta', 'rows', table('km_h3_agg'), 'Statistics')
	];
}

/** The worker of a service page, by its heartbeat name. */
export function flowWorker(workers: FlowWorker[], svc: FlowService): FlowWorker | null {
	return findWorker(workers, svc);
}

/** The state of the arrow leaving station `i`: that of the worker on either side of it. */
export function arrowState(nodes: FlowNode[], i: number): FlowState {
	const w = nodes[i].kind === 'worker' ? nodes[i] : nodes[i + 1];
	return w?.kind === 'worker' ? w.state : 'off';
}
