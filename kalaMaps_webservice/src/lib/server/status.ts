import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';
import { MOBISTA_ENABLED } from '$lib/server/config';

export interface WorkerStatus {
	name: string;
	lastSeen: string;
	ageS: number;
	alive: boolean;
	version: string;
	detail: Record<string, unknown>;
	// Set only on DERIVED workers (those with no km_workers heartbeat, e.g. the
	// fuposta ingestor, whose liveness is inferred from its output freshness).
	// 'fresh' → green, 'behind' → orange, 'stale' → red/grey. `alive` mirrors
	// 'fresh' so binary heartbeat consumers stay sensible.
	health?: 'fresh' | 'behind' | 'stale';
}

export async function workerStatus(): Promise<WorkerStatus[]> {
	const r = await kmQuery(
		`SELECT name, last_seen, version, detail,
		        EXTRACT(EPOCH FROM (now() - last_seen)) AS age_s,
		        COALESCE((detail->>'tick_s')::float, 60) AS tick_s
		 FROM km_workers ORDER BY name`
	);
	const workers: WorkerStatus[] = r.rows.map((row) => ({
		name: row.name,
		lastSeen: row.last_seen.toISOString(),
		ageS: Math.round(parseFloat(row.age_s)),
		alive: parseFloat(row.age_s) < 3 * parseFloat(row.tick_s),
		version: row.version,
		detail: row.detail
	}));

	// The fuposta (h3) ingestor never writes km_workers — it is autonomous. Derive
	// its liveness from km_h3_stats freshness vs the enabled devices' last fixtime
	// (the same signal the per-device h3 toggle colour uses) so the System dot is
	// not perpetually grey. Only synthesise when no real fuposta heartbeat exists.
	if (!workers.some((w) => w.name === 'fuposta' || w.name.startsWith('fuposta-'))) {
		workers.push(await deriveFupostaWorker());
		workers.sort((a, b) => a.name.localeCompare(b.name));
	}

	return workers;
}

// fuposta liveness from h3 output freshness: compare max(highest_fixtime) across
// km_h3_stats against the h3-enabled devices' newest last_fixtime (their truth).
// fresh = within a day of that target; behind = lagging; stale = no enabled
// devices or no h3 output at all. Mirrors backfillProgress' FRESH_S window.
async function deriveFupostaWorker(): Promise<WorkerStatus> {
	const FRESH_S = 86400;
	let health: 'fresh' | 'behind' | 'stale' = 'stale';
	let detail: Record<string, unknown> = { source: 'derived · km_h3_stats freshness' };
	let lastSeen = new Date(0).toISOString();
	let ageS = 0;
	try {
		const r = await kmQuery<{ h3_front: string | null; target: string | null; n: string }>(
			`SELECT EXTRACT(EPOCH FROM (SELECT max(highest_fixtime) FROM km_h3_stats)) AS h3_front,
			        EXTRACT(EPOCH FROM max(d.last_fixtime)) AS target,
			        count(*) FILTER (WHERE d.h3_enabled) AS n
			 FROM km_devices d WHERE d.h3_enabled`
		);
		const h3Front = r.rows[0]?.h3_front != null ? parseFloat(r.rows[0].h3_front) : null;
		const target = r.rows[0]?.target != null ? parseFloat(r.rows[0].target) : null;
		const enabled = parseInt(r.rows[0]?.n ?? '0');
		if (enabled === 0 || h3Front == null) {
			health = 'stale';
		} else if (target != null && target - h3Front <= FRESH_S) {
			health = 'fresh';
		} else {
			health = 'behind';
		}
		if (h3Front != null) {
			lastSeen = new Date(h3Front * 1000).toISOString();
			ageS = Math.max(0, Math.round(Date.now() / 1000 - h3Front));
		}
		detail = {
			source: 'derived · km_h3_stats freshness',
			h3_enabled_devices: enabled,
			latest_h3: h3Front != null ? new Date(h3Front * 1000).toISOString() : '—'
		};
	} catch (err) {
		logger.warn('deriveFupostaWorker failed', {
			message: err instanceof Error ? err.message : String(err)
		});
	}
	return {
		name: 'fuposta-ingestor',
		lastSeen,
		ageS,
		alive: health === 'fresh',
		version: 'derived',
		detail,
		health
	};
}

export interface HealthStatus {
	status: 'ok' | 'degraded';
	db: { kalamapsDb: boolean };
	workers: { alive: number; dead: number };
	jobs: { running: number; queued: number; failedRecent: number };
}

// One aggregated system-health read; degraded = the DB unreachable or a dead
// worker. Job counts are informational (a failed job may already be handled).
export async function healthStatus(): Promise<HealthStatus> {
	const kalamapsDb = await kmQuery('SELECT 1').then(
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
		status: kalamapsDb && dead === 0 ? 'ok' : 'degraded',
		db: { kalamapsDb },
		workers: { alive, dead },
		jobs
	};
}

export interface TableStatus {
	name: string;
	rows: number | null;
	latestFixtime: string | null;
}

// Tables that live in kalamaps_db — the pipeline: loader buffer -> pruner
// archive -> h3 stats. (The legacy tables of the earlier database are retired.)
const KM_HEALTH_TABLES = ['km_positions', 'km_pruned', 'km_h3_stats'];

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
	return Promise.all(KM_HEALTH_TABLES.map(oneKmTableStatus));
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
	// Aggregate-pipeline health dots (no % — a lagging aggregate isn't a defect):
	// 'off' = not opted in, 'behind' = >1 day behind the device's last point, 'fresh' = within a day.
	h3: 'off' | 'behind' | 'fresh';
	mobista: 'off' | 'behind' | 'fresh';
}

export interface BackfillProgress {
	devices: DeviceProgress[];
	aggregate: {
		devices: number;
		loadedFrac: number;
		prunedFrac: number;
		loaderDone: number;
		prunerDone: number;
	};
}

// Per-device back→front backfill progress: the loader's delivery front
// (km_loader_state.backfill_at, or now once merged) and the pruner's historical
// front (km_pruner_state.backfill_at), each as a fraction of [earliest, now].
// This is what the tick-driven pipeline is *doing* — the progress bar.
export async function backfillProgress(
	deviceIds: number[] | null = null
): Promise<BackfillProgress> {
	// Catch-up model: a device's coverage is [floor, target].
	//   floor  = now − coverage_window (now-window) or earliest_fixtime probe (now-all)
	//   target = km_devices.last_fixtime (the device's last known point)
	//   loader_front = the contiguous catch-up cursor (km_loader_state.backfill_at)
	//   pruner_front = how far pruning has reached WITHIN the loaded-backfill region:
	//     max(km_pruned.fixtime) at or below loader_front. NOT km_pruner_state.backfill_at —
	//     that's the pruner's live/forward edge, which for an online device sits at the
	//     recent block (the pruner pruned the live edge, not the history the loader is
	//     still backfilling) and would read as 100% pruned over 75% loaded. Measuring the
	//     actual km_pruned data ≤ loader_front keeps pruned ≤ loaded and truthful.
	const r = await kmQuery(
		`SELECT d.device_id, d.name, d.disabled, d.coverage_window,
		        d.h3_enabled, d.mobista_enabled,
		        EXTRACT(EPOCH FROM d.last_fixtime)              AS target,
		        EXTRACT(EPOCH FROM ls.earliest_fixtime)         AS earliest,
		        EXTRACT(EPOCH FROM (now() - d.coverage_window)) AS window_floor,
		        EXTRACT(EPOCH FROM ls.backfill_at)              AS loader_front,
		        EXTRACT(EPOCH FROM (
		          SELECT max(p.fixtime) FROM km_pruned p
		          WHERE p.server_id = d.server_id AND p.deviceid = d.device_id
		            AND p.fixtime <= ls.backfill_at
		        ))                                              AS pruner_front,
		        EXTRACT(EPOCH FROM (
		          SELECT max(h.highest_fixtime) FROM km_h3_stats h WHERE h.device_id = d.device_id
		        ))                                              AS h3_front
		 FROM km_devices d
		 LEFT JOIN km_loader_state ls ON ls.server_id = d.server_id AND ls.deviceid = d.device_id
		 WHERE ($1::bigint[] IS NULL OR d.device_id = ANY($1::bigint[]))
		 ORDER BY d.device_id`,
		[deviceIds]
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
		// Aggregate-pipeline health: fresh = the pipeline's latest output is within a day
		// of the device's last point (not wall-clock now, so a fully-ingested offline
		// device reads fresh, not perma-behind). The mobility-analysis sidecar has no output table yet.
		const FRESH_S = 86400;
		const aggStatus = (enabled: boolean, frontEpoch: number | null): 'off' | 'behind' | 'fresh' => {
			if (!enabled) return 'off';
			if (target != null && frontEpoch != null && target - frontEpoch <= FRESH_S) return 'fresh';
			return 'behind';
		};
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
			prunerDone: hasData && prunedFrac >= 0.999,
			h3: aggStatus(!!row.h3_enabled, num(row.h3_front)),
			// the mobility-analysis sidecar has no output table and is gated off — always 'off'
			mobista: MOBISTA_ENABLED ? aggStatus(!!row.mobista_enabled, null) : 'off'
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
