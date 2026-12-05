/**
 * How far each stage of the pipeline may lag its input in normal running, from the settings
 * the services report in their heartbeats (km_workers.detail). The one source for the status
 * panel's "on time" rows, the per-device "loaded" / "pruned" / statistics checks and the
 * statistics' health on the services list. Two runs of slack everywhere, since a run may be
 * under way. null: the service does not report the setting, so there is no limit to judge by.
 */

export interface LagWorker {
	name: string;
	detail: Record<string, unknown>;
}

/** A number a worker reports in its heartbeat; null when it does not report it. */
export function reported(w: LagWorker | null, key: string): number | null {
	const v = Number(w?.detail[key]);
	return w && w.detail[key] !== undefined && Number.isFinite(v) ? v : null;
}

/** A service's worker: its own name, or the name with a suffix (fuposta-ingestor). */
export function workerOf<W extends LagWorker>(workers: W[], svc: string): W | null {
	return workers.find((w) => w.name === svc || w.name.startsWith(svc + '-')) ?? null;
}

/**
 * The loader behind its target, Traccar's last contact: the device poll moves the target
 * once every devicePollS, and the loader takes it on its next run.
 */
export function loaderLagS(loader: LagWorker | null, devicePollS: number): number | null {
	const tick = reported(loader, 'tick_s');
	return tick !== null ? devicePollS + 2 * tick : null;
}

/** The pruner's work behind the loader: it decides on a fix holdback_s after it, once per run. */
export function prunerLagS(pruner: LagWorker | null): number | null {
	const hold = reported(pruner, 'holdback_s');
	const tick = reported(pruner, 'tick_s');
	return hold !== null && tick !== null ? hold + 2 * tick : null;
}

/** The pruner's newest kept point behind the loader: besides, it keeps one at least every keepalive_s. */
export function prunerKeptLagS(pruner: LagWorker | null): number | null {
	const keep = reported(pruner, 'keepalive_s');
	const work = prunerLagS(pruner);
	return keep !== null && work !== null ? keep + work : null;
}

/** The statistics behind the pruner: the ingestor reads the kept points once per run. */
export function h3LagS(ingestor: LagWorker | null): number | null {
	const tick = reported(ingestor, 'tick_s');
	return tick !== null ? 2 * tick : null;
}

export interface StageLags {
	loaderS: number | null;
	prunerS: number | null;
	h3S: number | null;
}

export function stageLags(workers: LagWorker[], devicePollS: number): StageLags {
	return {
		loaderS: loaderLagS(workerOf(workers, 'loader'), devicePollS),
		prunerS: prunerLagS(workerOf(workers, 'pruner')),
		h3S: h3LagS(workerOf(workers, 'fuposta'))
	};
}
