import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { MOBISTA_ENABLED } from '$lib/server/config';

/** Known job kinds and which params they accept (loose validation). */
export const KNOWN_KINDS: Record<string, { service: string; schedulable: boolean }> = {
	// demand path: page a device/time range into km_positions, despike it, and
	// signal done = "data available, go ahead" to the requesting consumer
	'loader.fetch': { service: 'loader', schedulable: false },
	'pruner.run': { service: 'pruner', schedulable: false },
	'pruner.backfill': { service: 'pruner', schedulable: false },
	// wipes km_pruned (selected devices or all) and re-prunes — manual only
	'pruner.rebuild': { service: 'pruner', schedulable: false },
	// wipes ALL derived h3 state (agg tables + h3 cursors, one tx); the ingestor's live
	// loop then re-ingests from km_pruned. Auto-queued by the ingestor's devscan
	// reconcile whenever a device leaves the h3 set (the device-blind agg cannot
	// subtract a device's contribution); also creatable manually for a full rebuild.
	'fuposta.rebuild': { service: 'fuposta', schedulable: false },
	// the mobility-analysis sidecar is gated by MOBISTA_ENABLED — its kinds only exist when the sidecar ships
	...(MOBISTA_ENABLED
		? {
				'mobista.analyze': { service: 'mobista', schedulable: false },
				'mobista.analyze_all': { service: 'mobista', schedulable: true },
				'mobista.purge_device': { service: 'mobista', schedulable: false }
			}
		: {})
};

export interface Job {
	id: number;
	kind: string;
	params: Record<string, unknown>;
	status: string;
	requestedBy: number | null;
	worker: string | null;
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	progress: Record<string, unknown>;
	result: Record<string, unknown>;
}

interface JobRow {
	id: string;
	kind: string;
	params: Record<string, unknown>;
	status: string;
	requested_by: string | null;
	worker: string | null;
	created_at: Date;
	started_at: Date | null;
	finished_at: Date | null;
	progress: Record<string, unknown>;
	result: Record<string, unknown>;
}

function rowToJob(row: JobRow): Job {
	return {
		id: parseInt(row.id),
		kind: row.kind,
		params: row.params,
		status: row.status,
		requestedBy: row.requested_by === null ? null : parseInt(row.requested_by),
		worker: row.worker,
		createdAt: row.created_at.toISOString(),
		startedAt: row.started_at?.toISOString() ?? null,
		finishedAt: row.finished_at?.toISOString() ?? null,
		progress: row.progress,
		result: row.result
	};
}

export async function listJobs(filter: {
	kind?: string;
	status?: string;
	limit?: number;
}): Promise<Job[]> {
	const where: string[] = [];
	const params: unknown[] = [];
	if (filter.kind) {
		params.push(filter.kind);
		where.push(`kind = $${params.length}`);
	}
	if (filter.status) {
		params.push(filter.status);
		where.push(`status = $${params.length}`);
	}
	params.push(Math.min(filter.limit ?? 50, 200));
	const r = await kmQuery<JobRow>(
		`SELECT * FROM km_jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
		 ORDER BY id DESC LIMIT $${params.length}`,
		params
	);
	return r.rows.map(rowToJob);
}

export async function getJob(id: number): Promise<Job | null> {
	const r = await kmQuery<JobRow>('SELECT * FROM km_jobs WHERE id = $1', [id]);
	return r.rowCount === 0 ? null : rowToJob(r.rows[0]);
}

/**
 * Creates a queued job. Returns the job, or a conflict error string when an
 * identical kind+params job is already queued/running (the no-pile-up rule).
 */
export async function createJob(
	kind: string,
	params: Record<string, unknown>,
	userId: number
): Promise<{ job?: Job; conflict?: string; invalid?: string }> {
	if (!KNOWN_KINDS[kind]) return { invalid: `Unknown job kind: ${kind}` };
	const dup = await kmQuery<JobRow>(
		`SELECT * FROM km_jobs WHERE kind = $1 AND params = $2::jsonb
		 AND status IN ('queued', 'running') LIMIT 1`,
		[kind, JSON.stringify(params)]
	);
	if ((dup.rowCount ?? 0) > 0) {
		return { conflict: `Job #${dup.rows[0].id} (${kind}) is already ${dup.rows[0].status}` };
	}
	const r = await kmQuery<JobRow>(
		`INSERT INTO km_jobs (kind, params, requested_by) VALUES ($1, $2, $3) RETURNING *`,
		[kind, JSON.stringify(params), userId]
	);
	return { job: rowToJob(r.rows[0]) };
}

/**
 * Cooperative cancel: queued jobs cancel immediately (no worker holds them);
 * running jobs get cancel_requested for the worker to honor between chunks.
 */
export async function cancelJob(id: number): Promise<string | null> {
	const r = await kmQuery<{ status: string }>(
		`UPDATE km_jobs SET
		   status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE 'cancel_requested' END,
		   finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END
		 WHERE id = $1 AND status IN ('queued', 'running')
		 RETURNING status`,
		[id]
	);
	if (r.rowCount === 0) return 'Job is not queued or running';
	return null;
}
