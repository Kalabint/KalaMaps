import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { pool } from '$lib/server/storage/traccarDb';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';

export interface WorkerStatus {
	name: string;
	lastSeen: string;
	ageS: number;
	alive: boolean;
	version: string;
	detail: Record<string, unknown>;
}

export async function workerStatus(): Promise<WorkerStatus[]> {
	const r = await kmQuery(
		`SELECT name, last_seen, version, detail,
		        EXTRACT(EPOCH FROM (now() - last_seen)) AS age_s,
		        COALESCE((detail->>'tick_s')::float, 60) AS tick_s
		 FROM km_workers ORDER BY name`
	);
	return r.rows.map((row) => ({
		name: row.name,
		lastSeen: row.last_seen.toISOString(),
		ageS: Math.round(parseFloat(row.age_s)),
		alive: parseFloat(row.age_s) < 3 * parseFloat(row.tick_s),
		version: row.version,
		detail: row.detail
	}));
}

export interface HealthStatus {
	status: 'ok' | 'degraded';
	db: { kalamapsDb: boolean; traccarDb: boolean };
	workers: { alive: number; dead: number };
	jobs: { running: number; queued: number; failedRecent: number };
}

// One aggregated system-health read; degraded = a DB unreachable or a dead
// worker. Job counts are informational (a failed job may already be handled).
export async function healthStatus(): Promise<HealthStatus> {
	const kalamapsDb = await kmQuery('SELECT 1').then(
		() => true,
		() => false
	);
	const traccarDb = await pool.query('SELECT 1').then(
		() => true,
		() => false
	);

	let alive = 0;
	let dead = 0;
	let jobs = { running: 0, queued: 0, failedRecent: 0 };
	if (kalamapsDb) {
		for (const w of await workerStatus()) {
			if (w.alive) alive++;
			else dead++;
		}
		const r = await kmQuery(
			`SELECT count(*) FILTER (WHERE status = 'running') AS running,
			        count(*) FILTER (WHERE status = 'queued') AS queued,
			        count(*) FILTER (WHERE status = 'failed'
			                         AND finished_at > now() - interval '24 hours') AS failed_recent
			 FROM km_jobs`
		);
		jobs = {
			running: parseInt(r.rows[0].running),
			queued: parseInt(r.rows[0].queued),
			failedRecent: parseInt(r.rows[0].failed_recent)
		};
	}

	return {
		status: kalamapsDb && traccarDb && dead === 0 ? 'ok' : 'degraded',
		db: { kalamapsDb, traccarDb },
		workers: { alive, dead },
		jobs
	};
}

export interface TableStatus {
	name: string;
	rows: number | null;
	latestFixtime: string | null;
}

// earlier-database (main pool) tables worth surfacing: just the raw source now. The h3
// stats moved to kalamaps_db (km_h3_stats, in KM_HEALTH_TABLES below); the 9 legacy
// kalaMaps_<D>m_<T>min LOD tables are superseded by km_pruned.
const HEALTH_TABLES = ['tc_positions'];

async function oneTableStatus(name: string): Promise<TableStatus> {
	try {
		const est = await pool.query(
			`SELECT reltuples::bigint AS rows FROM pg_class WHERE relname = $1`,
			[name]
		);
		if (est.rowCount === 0) return { name, rows: null, latestFixtime: null };
		let latest: string | null = null;
		try {
			// the traccar-pool health tables carry a fixtime btree — index-only hop;
			// degrade to no freshness (not no row count) if it can't run
			const fx = await pool.query(`SELECT fixtime FROM "${name}" ORDER BY fixtime DESC LIMIT 1`);
			latest = fx.rowCount && fx.rows[0].fixtime ? fx.rows[0].fixtime.toISOString() : null;
		} catch {
			latest = null;
		}
		return { name, rows: parseInt(est.rows[0].rows), latestFixtime: latest };
	} catch (err) {
		logger.warn('tableStatus failed', {
			name,
			message: err instanceof Error ? err.message : String(err)
		});
		return { name, rows: null, latestFixtime: null };
	}
}

// Tables that live in kalamaps_db (the pruner output joins the overview here).
const KM_HEALTH_TABLES = ['km_pruned', 'km_h3_stats'];

async function oneKmTableStatus(name: string): Promise<TableStatus> {
	try {
		const est = await kmQuery<{ rows: string }>(
			`SELECT reltuples::bigint AS rows FROM pg_class WHERE relname = $1`,
			[name]
		);
		if (est.rowCount === 0) return { name, rows: null, latestFixtime: null };
		let latest: string | null = null;
		try {
			// km_h3_stats keeps highest_fixtime (per-cell), not a row fixtime
			const col = name === 'km_h3_stats' ? 'highest_fixtime' : 'fixtime';
			const fx = await kmQuery<{ m: Date | null }>(`SELECT max(${col}) AS m FROM ${name}`);
			latest = fx.rows[0]?.m ? new Date(fx.rows[0].m).toISOString() : null;
		} catch {
			latest = null;
		}
		return { name, rows: parseInt(est.rows[0].rows), latestFixtime: latest };
	} catch (err) {
		logger.warn('kmTableStatus failed', {
			name,
			message: err instanceof Error ? err.message : String(err)
		});
		return { name, rows: null, latestFixtime: null };
	}
}

export async function tableStatus(): Promise<TableStatus[]> {
	const [km, legacy] = await Promise.all([
		Promise.all(KM_HEALTH_TABLES.map(oneKmTableStatus)),
		Promise.all(HEALTH_TABLES.map(oneTableStatus))
	]);
	return [...km, ...legacy];
}

export interface DeviceProgress {
	deviceId: number;
	name: string;
	disabled: boolean;
	coverage: 'now-all' | 'now-window';
	hasData: boolean;
	earliest: string | null;
	loadedTo: string | null;
	prunedTo: string | null;
	loadedFrac: number;
	prunedFrac: number;
	loaderDone: boolean;
	prunerDone: boolean;
}

export interface BackfillProgress {
	devices: DeviceProgress[];
	aggregate: { devices: number; loadedFrac: number; prunedFrac: number; loaderDone: number; prunerDone: number };
}

// Per-device back→front backfill progress: the loader's delivery front
// (km_loader_state.backfill_at, or now once merged) and the pruner's historical
// front (km_pruner_state.backfill_at), each as a fraction of [earliest, now].
// This is what the tick-driven pipeline is *doing* — the progress bar.
export async function backfillProgress(): Promise<BackfillProgress> {
	// Catch-up model: a device's coverage is [floor, target].
	//   floor  = now − coverage_window (now-window) or earliest_fixtime probe (now-all)
	//   target = km_devices.last_fixtime (the device's last known point)
	//   loader frontier = the contiguous catch-up cursor (backfill_at); pruner front = its backfill_at
	const r = await kmQuery(
		`SELECT d.device_id, d.name, d.disabled, d.coverage_window,
		        EXTRACT(EPOCH FROM d.last_fixtime)              AS target,
		        EXTRACT(EPOCH FROM ls.earliest_fixtime)         AS earliest,
		        EXTRACT(EPOCH FROM (now() - d.coverage_window)) AS window_floor,
		        EXTRACT(EPOCH FROM ls.backfill_at)              AS loader_front,
		        EXTRACT(EPOCH FROM ps.backfill_at)              AS pruner_front
		 FROM km_devices d
		 LEFT JOIN km_loader_state ls ON ls.server_id = d.server_id AND ls.deviceid = d.device_id
		 LEFT JOIN km_pruner_state ps ON ps.server_id = d.server_id AND ps.deviceid = d.device_id
		 ORDER BY d.device_id`
	);
	const clamp = (x: number) => Math.max(0, Math.min(1, x));
	const iso = (e: number | null) => (e != null ? new Date(e * 1000).toISOString() : null);
	const num = (v: unknown) => (v != null ? parseFloat(v as string) : null);

	const devices: DeviceProgress[] = r.rows.map((row) => {
		const target = num(row.target);
		const floor = row.coverage_window == null ? num(row.earliest) : num(row.window_floor);
		const hasData = floor != null && target != null && target > floor;
		const span = hasData ? Math.max(target! - floor!, 1) : 0;
		// loader frontier, never below the floor; null state = nothing loaded yet = floor
		const lf = num(row.loader_front);
		const loaderFront = hasData ? Math.max(lf != null ? lf : floor!, floor!) : null;
		const pf = num(row.pruner_front);
		const prunerFront = hasData ? Math.max(pf != null ? pf : floor!, floor!) : null;
		const loadedFrac = hasData ? clamp((loaderFront! - floor!) / span) : 0;
		const prunedFrac = hasData ? clamp((prunerFront! - floor!) / span) : 0;
		const loaderDone = hasData && loaderFront! >= target!;
		return {
			deviceId: Number(row.device_id),
			name: row.name ?? String(row.device_id),
			disabled: !!row.disabled,
			coverage: row.coverage_window == null ? 'now-all' : 'now-window',
			hasData,
			earliest: iso(floor),
			loadedTo: iso(loaderFront),
			prunedTo: iso(prunerFront),
			loadedFrac,
			prunedFrac,
			loaderDone,
			prunerDone: hasData && prunedFrac >= 0.999
		};
	});

	const withData = devices.filter((d) => d.hasData);
	const n = withData.length || 1;
	return {
		devices,
		aggregate: {
			devices: withData.length,
			loadedFrac: withData.reduce((s, d) => s + d.loadedFrac, 0) / n,
			prunedFrac: withData.reduce((s, d) => s + d.prunedFrac, 0) / n,
			loaderDone: withData.filter((d) => d.loaderDone).length,
			prunerDone: withData.filter((d) => d.prunerDone).length
		}
	};
}

export interface CronStatus {
	jobname: string;
	schedule: string;
	active: boolean;
	lastStatus: string | null;
	lastStart: string | null;
	lastDurationS: number | null;
}

export async function cronStatus(): Promise<CronStatus[]> {
	try {
		const r = await pool.query(
			`SELECT j.jobname, j.schedule, j.active,
			        d.status AS last_status, d.start_time,
			        EXTRACT(EPOCH FROM (d.end_time - d.start_time)) AS dur_s
			 FROM cron.job j
			 LEFT JOIN LATERAL (
			   SELECT * FROM cron.job_run_details WHERE jobid = j.jobid
			   ORDER BY start_time DESC LIMIT 1
			 ) d ON true
			 ORDER BY j.jobname`
		);
		return r.rows.map((row) => ({
			jobname: row.jobname,
			schedule: row.schedule,
			active: row.active,
			lastStatus: row.last_status,
			lastStart: row.start_time ? row.start_time.toISOString() : null,
			lastDurationS: row.dur_s === null ? null : Math.round(parseFloat(row.dur_s))
		}));
	} catch (err) {
		logger.warn('cronStatus failed', {
			message: err instanceof Error ? err.message : String(err)
		});
		return [];
	}
}

// Env-class display: curated keys, secrets masked server-side
const ENV_KEYS = [
	'NODE_ENV',
	'PORT',
	'HOST',
	'POSTGRES_HOST',
	'POSTGRES_PORT',
	'POSTGRES_DB',
	'KM_DB',
	'POSTGRES_USER',
	'POSTGRES_PASSWORD',
	'POSTGRES_MAX_CONNECTIONS',
	'TRACCAR_URL',
	'OIDC_ENABLED',
	'OIDC_CLIENT_ID',
	'OIDC_CLIENT_SECRET',
	'OIDC_ISSUER_URL',
	'KM_REGISTRATION',
	'KM_ADMIN_USERNAME',
	'KM_ADMIN_PASSWORD'
];
const REDACT = /SECRET|PASSWORD|TOKEN|KEY/i;

export function envStatus(): { key: string; value: string; redacted: boolean }[] {
	return ENV_KEYS.map((key) => {
		const raw = env[key] ?? process.env[key];
		const redacted = REDACT.test(key);
		return {
			key,
			value: raw === undefined ? '—' : redacted ? '••••••••' : raw,
			redacted
		};
	});
}
