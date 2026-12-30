import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';
import type { PipelineStatus } from '$lib/utils/pipelineFlow';
import { h3LagS, stageLags, workerOf, type StageLags } from '$lib/utils/stageLag';
import { DEVICE_POLL_S } from '$lib/server/devicePoller';
import type { DevicePoints } from '$lib/utils/pointCount';
import type { DeviceRef } from '$lib/deviceRef';

export interface WorkerStatus {
	name: string;
	lastSeen: string;
	ageS: number;
	alive: boolean;
	version: string;
	detail: Record<string, unknown>;
	// Data-freshness axis, SEPARATE from liveness (alive/lastSeen). Set on the fuposta
	// ingestor — overlaid on its km_workers heartbeat, or synthesised if it is down — to
	// show how far its h3 output trails the live edge: 'fresh' → green, 'behind' → orange,
	// 'idle' → grey (nothing to ingest: no device has Statistics on). Other workers leave it undefined (heartbeat liveness is enough).
	health?: 'fresh' | 'behind' | 'idle';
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

	// The fuposta (h3) ingestor heartbeats km_workers for LIVENESS (last_seen / alive).
	// Its output can legitimately trail the live edge during a backfill, so overlay that
	// data-lag as a SEPARATE `health` axis (green/orange/grey; undefined if it cannot be read) — "behind" must never read
	// as "last seen". If no heartbeat exists (ingestor down) synthesise a row whose
	// liveness is unknown (alive=false) but still surface the data-lag.
	const fup = workerOf(workers, 'fuposta');
	const lag = await fupostaDataLag(h3LagS(fup));
	if (fup) {
		fup.health = lag.health;
		fup.detail = { ...fup.detail, ...lag.detail };
	} else {
		workers.push({
			name: 'fuposta-ingestor',
			lastSeen: new Date(0).toISOString(),
			ageS: 0,
			alive: false,
			version: 'derived',
			detail: lag.detail,
			health: lag.health
		});
		workers.sort((a, b) => a.name.localeCompare(b.name));
	}

	return workers;
}

/**
 * The newest fix the h3 ingestor has processed, read off its own cursors
 * (system_cursors, worker 'h3': the last bead's fixtime and id per device).
 * km_h3_agg has no index on its timestamps, so asking the table itself reads all of it.
 */
const H3_FRONT_SQL = `(SELECT max(c.last_fixtime) FROM system_cursors c WHERE c.worker_name = 'h3')`;

// fuposta DATA-LAG (not liveness): compare the newest fix the h3 ingestor has processed
// against the newest pruned bead of the devices it ingests (h3 on, not disabled: its source). Not against
// km_devices.last_fixtime: that is Traccar's lastUpdate, the last contact, which can be
// later than any fix. fresh = within limitS of that target (stageLag: the ingestor's own
// runs); behind = lagging, or devices on but no h3 output yet; idle = no enabled devices. The newest processed
// fix comes from H3_FRONT_SQL. Returned as a `health` axis to overlay on the ingestor's
// km_workers heartbeat — liveness is the heartbeat's job, not this.
export async function fupostaDataLag(limitS: number | null): Promise<{
	health: 'fresh' | 'behind' | 'idle' | undefined;
	detail: Record<string, unknown>;
}> {
	try {
		const r = await kmQuery<{ h3_front: string | null; target: string | null; n: string }>(
			`SELECT EXTRACT(EPOCH FROM ${H3_FRONT_SQL}) AS h3_front,
			        EXTRACT(EPOCH FROM max((SELECT max(p.fixtime) FROM km_pruned p
			          WHERE p.server_id = d.server_id AND p.deviceid = d.device_id))) AS target,
			        count(*) AS n
			 FROM km_devices d WHERE d.h3_enabled AND NOT d.disabled`
		);
		const h3Front = r.rows[0]?.h3_front != null ? parseFloat(r.rows[0].h3_front) : null;
		const target = r.rows[0]?.target != null ? parseFloat(r.rows[0].target) : null;
		const enabled = parseInt(r.rows[0]?.n ?? '0');
		let health: 'fresh' | 'behind' | 'idle';
		if (enabled === 0) {
			health = 'idle';
		} else if (h3Front == null) {
			health = 'behind';
		} else if (target != null && target - h3Front <= (limitS ?? 0)) {
			health = 'fresh';
		} else {
			health = 'behind';
		}
		return {
			health,
			detail: {
				source: 'derived · h3 ingest cursors',
				h3_enabled_devices: enabled,
				latest_h3: h3Front != null ? new Date(h3Front * 1000).toISOString() : '—'
			}
		};
	} catch (err) {
		logger.warn('fupostaDataLag failed', {
			message: err instanceof Error ? err.message : String(err)
		});
		return { health: undefined, detail: { source: 'derived · h3 ingest cursors' } };
	}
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
	/** Rows written since the statistics were last reset: a counter, for the write rate. */
	written: number | null;
}

// Tables that live in kalamaps_db — the pipeline: loader buffer -> pruner
// archive -> h3 aggregate. km_h3_agg is the always-present consumer-facing table
// (km_h3_stats is heavy-mode only and would read empty in light).
const KM_HEALTH_TABLES = ['km_positions', 'km_pruned', 'km_h3_agg'];

export interface TableStatRow {
	n_live_tup: string | number;
	reltuples: number;
	relpages: number;
	/** Current heap size in blocks (pg_relation_size / block_size). */
	pages: number;
	/** No vacuum or analyse timestamp survives: the statistics were wiped. */
	counters_reset: boolean;
	written: string;
}

/**
 * The table's live row count. n_live_tup is kept current as rows are written, while
 * pg_class.reltuples moves only on vacuum/analyse (weeks on a large table). Crash recovery
 * wipes the cumulative statistics (n_live_tup, n_tup_ins, every last_* timestamp); n_live_tup
 * then counts only net inserts since, a tiny positive number, so it is not trusted until a
 * vacuum or analyse has run. Meanwhile the planner's own extrapolation stands in:
 * reltuples / relpages x current pages. A never-analysed table (reltuples -1) has no
 * estimate, so it keeps n_live_tup.
 */
export function estimateRows(r: TableStatRow): number {
	const live = Number(r.n_live_tup);
	if (r.counters_reset && r.reltuples > 0 && r.relpages > 0)
		return Math.round((r.reltuples / r.relpages) * r.pages);
	return live > 0 ? live : Math.max(Math.round(r.reltuples), 0);
}

/** The statistics row estimateRows reads for one km table; null where there is no such table. */
export async function tableStatRow(name: string): Promise<TableStatRow | null> {
	// `written` is the insert counter the rate is taken from; a reset shows as a drop,
	// which writeRate (pipelineFlow) already treats as no rate.
	const est = await kmQuery<TableStatRow>(
		`SELECT s.n_live_tup, c.reltuples::float8 AS reltuples, c.relpages,
		        pg_relation_size(c.oid) / current_setting('block_size')::float8 AS pages,
		        (s.last_vacuum IS NULL AND s.last_autovacuum IS NULL
		         AND s.last_analyze IS NULL AND s.last_autoanalyze IS NULL) AS counters_reset,
		        s.n_tup_ins + CASE WHEN c.relname = 'km_h3_agg' THEN s.n_tup_upd ELSE 0 END AS written
		 FROM pg_class c JOIN pg_stat_user_tables s ON s.relid = c.oid
		 WHERE c.relname = $1`,
		[name]
	);
	return est.rows[0] ?? null;
}

async function oneKmTableStatus(name: string): Promise<TableStatus> {
	try {
		const est = await tableStatRow(name);
		if (!est) return { name, rows: null, latestFixtime: null, written: null };
		let latest: string | null = null;
		try {
			// km_h3_agg has no row fixtime: its front is the ingestor's cursor
			const fx = await kmQuery<{ m: Date | null }>(
				name === 'km_h3_agg'
					? `SELECT ${H3_FRONT_SQL} AS m`
					: // per device, down the (server_id, deviceid, fixtime) index: a plain
						// max(fixtime) reads the whole table and runs into the statement timeout
						`SELECT max((SELECT max(t.fixtime) FROM ${name} t
						             WHERE t.server_id = d.server_id AND t.deviceid = d.device_id)) AS m
						 FROM km_devices d`
			);
			latest = fx.rows[0]?.m ? new Date(fx.rows[0].m).toISOString() : null;
		} catch {
			latest = null;
		}
		return {
			name,
			rows: estimateRows(est),
			latestFixtime: latest,
			written: parseInt(est.written)
		};
	} catch (err) {
		logger.warn('kmTableStatus failed', {
			name,
			message: err instanceof Error ? err.message : String(err)
		});
		return { name, rows: null, latestFixtime: null, written: null };
	}
}

export async function tableStatus(): Promise<TableStatus[]> {
	return Promise.all(KM_HEALTH_TABLES.map(oneKmTableStatus));
}

export interface DeviceProgress {
	serverId: string;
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
	// 'off' = not opted in; 'behind' = a real backlog of un-ingested clean rows; 'fresh' = caught up.
	h3: 'off' | 'behind' | 'fresh';
	/** Stored positions (devicePoints.ts); absent where they could not be read. */
	points?: DevicePoints;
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
	/** True while worker-owned tables (km_pruned/km_loader_state/system_cursors)
	 *  don't exist yet — fresh volume, pruner/fuposta bootstraps still running. */
	bootstrapping?: boolean;
}

// Per-device back→front backfill progress: the loader's delivery front
// (km_loader_state.backfill_at, or now once merged) and the pruner's historical
// front (km_pruner_state.backfill_at), each as a fraction of [earliest, now].
// This is what the tick-driven pipeline is *doing* — the progress bar.
/**
 * Where the loader's opt-in retention cuts raw (loader.py retention): rows older than its
 * retention_days are deleted while km_pruned keeps them, so raw missing below it is by design.
 * The loader publishes retention_days in its heartbeat (null while the cap is off), so its
 * env fallback is not re-derived here. A naive UTC timestamp string, like km_positions.fixtime.
 */
export function retentionCutoff(days: unknown, now = Date.now()): string | null {
	const d = days == null || days === '' ? NaN : Number(days);
	if (!Number.isFinite(d) || d <= 0) return null;
	return new Date(now - d * 86400_000).toISOString().replace('Z', '');
}

export async function backfillProgress(only: DeviceRef[] | null = null): Promise<BackfillProgress> {
	// Catch-up model: a device's coverage is [floor, target].
	//   floor  = now − coverage_window (now-window) or earliest_fixtime probe (now-all)
	//   target = km_devices.last_fixtime (the device's last known point)
	//   loader_front = the contiguous catch-up cursor (km_loader_state.backfill_at)
	//   pruner_front = how far pruning has reached WITHIN the loaded-backfill region:
	//     max(km_pruned.fixtime) at or below loader_front. Not the pruner's live/forward
	//     edge, which for an online device sits at the recent block (the pruner pruned the live edge, not the history the loader is
	//     still backfilling) and would read as 100% pruned over 75% loaded. Measuring the
	//     actual km_pruned data ≤ loader_front keeps pruned ≤ loaded and truthful.
	//   pruner_seen = the newest fix the pruner has processed (km_pruner_state.state).
	//     A device that ended standing still has no pruned row near its last fix, so
	//     pruner_front alone stops short of the target for good. Once the device is
	//     fully loaded, what the pruner has processed counts as pruned.
	let r;
	let lags: StageLags;
	try {
		const workers = await kmQuery<{ name: string; detail: Record<string, unknown> }>(
			`SELECT name, detail FROM km_workers`
		);
		lags = stageLags(workers.rows, DEVICE_POLL_S);
		const cutoff = retentionCutoff(workerOf(workers.rows, 'loader')?.detail.retention_days);
		[r] = await Promise.all([
			kmQuery(
				`SELECT d.server_id, d.device_id, d.name, d.disabled, d.coverage_window,
		        d.h3_enabled, d.source,
		        EXTRACT(EPOCH FROM d.last_fixtime)              AS target,
		        EXTRACT(EPOCH FROM ls.earliest_fixtime)         AS earliest,
		        -- a pushed device (nothing to fetch, so no loader state) with whole-history
		        -- coverage: its oldest stored fix. Two index-ordered LIMIT 1 probes on
		        -- (server_id, deviceid, fixtime); Traccar devices skip them.
		        CASE WHEN d.source <> 'traccar' AND d.coverage_window IS NULL THEN
		          EXTRACT(EPOCH FROM least(
		            (SELECT a.fixtime FROM km_positions a
		              WHERE a.server_id = d.server_id AND a.deviceid = d.device_id
		              ORDER BY a.fixtime LIMIT 1),
		            (SELECT b.fixtime FROM km_pruned b
		              WHERE b.server_id = d.server_id AND b.deviceid = d.device_id
		              ORDER BY b.fixtime LIMIT 1)))
		        END                                             AS push_earliest,
		        -- the oldest raw row, and whether the archive reaches below it inside the
		        -- coverage: then raw positions are missing there (trimmed in window mode,
		        -- say) whatever the loader cursor says. With loader retention on, raw below its
		        -- cutoff is deleted by design: $2 lifts the floor to it (null: off). Two LIMIT 1 / EXISTS probes on
		        -- (server_id, deviceid, fixtime); pushed devices skip them.
		        EXTRACT(EPOCH FROM raw.raw_min)                 AS raw_min,
		        (raw.raw_min IS NOT NULL AND EXISTS (SELECT 1 FROM km_pruned g
		          WHERE g.server_id = d.server_id AND g.deviceid = d.device_id
		            AND g.fixtime >= greatest($2::timestamp,
		                  CASE WHEN d.coverage_window IS NOT NULL
		                  THEN (now() AT TIME ZONE 'UTC') - d.coverage_window
		                  ELSE ls.earliest_fixtime END)
		            AND g.fixtime < raw.raw_min))               AS pruned_below_raw,
		        EXTRACT(EPOCH FROM (now() - d.coverage_window)) AS window_floor,
		        EXTRACT(EPOCH FROM ls.backfill_at)              AS loader_front,
		        EXTRACT(EPOCH FROM ls.despiked_fixtime)         AS despiked,
		        EXTRACT(EPOCH FROM (
		          SELECT max(p.fixtime) FROM km_pruned p
		          WHERE p.server_id = d.server_id AND p.deviceid = d.device_id
		            AND p.fixtime <= ls.backfill_at
		        ))                                              AS pruner_front,
		        (ps.state->>'last_fixtime')::float              AS pruner_seen,
		        -- a clean or not yet despiked row past the pruner's front: work still to do.
		        -- Spikes never reach the pruner, so they don't count. One comparison, so the
		        -- (server_id, deviceid, fixtime) index starts at the front.
		        EXISTS (SELECT 1 FROM km_positions q
		          WHERE q.server_id = d.server_id AND q.deviceid = d.device_id
		            AND q.is_spike IS DISTINCT FROM true
		            AND q.fixtime > coalesce(to_timestamp((ps.state->>'last_fixtime')::float)
		                                       AT TIME ZONE 'UTC', '-infinity'))
		                                                        AS unpruned,
		        -- the h3 ingest's source front: the newest pruned bead
		        CASE WHEN d.h3_enabled AND NOT d.disabled THEN
		          EXTRACT(EPOCH FROM (SELECT max(p3.fixtime) FROM km_pruned p3
		            WHERE p3.server_id = d.server_id AND p3.deviceid = d.device_id))
		        END                                             AS pruned_newest,
		        -- h3 freshness in TIME: the oldest km_pruned bead past the ingest cursor IS
		        -- the ingest frontier (the ingestor walks km_pruned forward in (fixtime, id);
		        -- the cursor in system_cursors is the done-prefix bound). Gated on the
		        -- ingestor's desired set (h3_enabled AND NOT disabled): a disabled device keeps
		        -- its km_pruned archive forever but is not behind — the ingestor will never
		        -- consume it. The fixtime bound lets the index scan start at the cursor.
		        CASE WHEN d.h3_enabled AND NOT d.disabled THEN
		          EXTRACT(EPOCH FROM (SELECT p2.fixtime FROM km_pruned p2
		            WHERE p2.server_id = d.server_id AND p2.deviceid = d.device_id
		              AND p2.fixtime >= coalesce(sc.last_fixtime, '-infinity')
		              AND (sc.last_fixtime IS NULL OR (p2.fixtime, p2.id) > (sc.last_fixtime, sc.last_pos_id))
		            ORDER BY p2.fixtime, p2.id LIMIT 1))
		        END                                          AS h3_oldest_pending
		 FROM km_devices d
		 LEFT JOIN km_loader_state ls ON ls.server_id = d.server_id AND ls.deviceid = d.device_id
		 LEFT JOIN km_pruner_state ps ON ps.server_id = d.server_id AND ps.deviceid = d.device_id
		 LEFT JOIN LATERAL (
		   SELECT CASE WHEN d.source = 'traccar' THEN
		     (SELECT a.fixtime FROM km_positions a
		       WHERE a.server_id = d.server_id AND a.deviceid = d.device_id
		         AND a.fixtime >= coalesce(greatest($2::timestamp,
		               CASE WHEN d.coverage_window IS NOT NULL
		               THEN (now() AT TIME ZONE 'UTC') - d.coverage_window
		               ELSE ls.earliest_fixtime END), '-infinity')
		       ORDER BY a.fixtime LIMIT 1) END AS raw_min
		 ) raw ON true
		 LEFT JOIN system_cursors sc ON sc.worker_name = 'h3'
		   AND sc.server_id = d.server_id AND sc.device_id = d.device_id
		 WHERE ($1::text[] IS NULL OR (d.server_id, d.device_id) IN (
		   SELECT s, n FROM unnest($1::text[], $3::bigint[]) AS pairs(s, n)))
		 ORDER BY d.server_id, d.device_id`,
				[only?.map((d) => d.serverId) ?? null, cutoff, only?.map((d) => d.deviceId) ?? null]
			)
		]);
	} catch (err) {
		// 42P01 undefined_table: fresh volume, the pruner/fuposta bootstraps haven't
		// created their tables yet (km_pruned/km_loader_state/system_cursors are
		// worker-owned). A starting pipeline is a state, not a server error.
		if ((err as { code?: string })?.code === '42P01') {
			return {
				devices: [],
				aggregate: { devices: 0, loadedFrac: 0, prunedFrac: 0, loaderDone: 0, prunerDone: 0 },
				bootstrapping: true
			};
		}
		throw err;
	}
	const devices = r.rows.map((row) => deviceProgress(row, lags));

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

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const iso = (e: number | null) => (e != null ? new Date(e * 1000).toISOString() : null);
const num = (v: unknown) => (v != null ? parseFloat(v as string) : null);

/**
 * One device's progress from its backfillProgress row (epoch seconds as numbers or strings).
 * Each stage is done once it is within its lag limit of its input (stageLag); a limit the
 * services do not report counts as 0.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function deviceProgress(row: Record<string, any>, lags: StageLags): DeviceProgress {
	const target = num(row.target);
	// A pushed device (position source other than Traccar) has nothing to fetch and no
	// loader state: whatever is stored is loaded. Its whole-history floor is its oldest fix.
	const pushed = row.source != null && row.source !== 'traccar';
	const floor =
		row.coverage_window != null
			? num(row.window_floor)
			: pushed
				? num(row.push_earliest)
				: num(row.earliest);
	const hasData = floor != null && target != null && target > floor;
	const span = hasData ? Math.max(target! - floor!, 1) : 0;
	// loader frontier, never below the floor; null state = nothing loaded yet = floor
	const lf = num(row.loader_front);
	const loaderFront = hasData
		? pushed
			? target!
			: Math.max(lf != null ? lf : floor!, floor!)
		: null;
	// Raw positions missing below the oldest one kept while the archive holds rows there
	// (probed in backfillProgress): the cursor claims coverage the cache no longer has.
	const rawMin = num(row.raw_min);
	const rawMissing = hasData && !!row.pruned_below_raw && rawMin != null;
	// A live device is always a little behind its last contact: the device poll moves the
	// target, the loader takes it on its next run. Within that it is loaded.
	const loaderDone = hasData && !rawMissing && loaderFront! >= target! - (lags.loaderS ?? 0);
	const seen = loaderDone ? num(row.pruner_seen) : null;
	const pf = Math.max(num(row.pruner_front) ?? -Infinity, Math.min(seen ?? -Infinity, target ?? 0));
	// The target is Traccar's lastUpdate: the last contact, which can be later than the
	// last fix. Once the loader is done and no row is past the pruner's front, the device
	// is pruned, however far that front stays short of the target.
	const prunedOut = loaderDone && !row.unpruned;
	const prunerFront = hasData ? Math.max(pf, prunedOut ? (seen ?? floor!) : floor!) : null;
	// The pruner's input ends where the loader's spike check has got to, which for a phone
	// pushing straight here is minutes behind its newest fix. Its newest positions wait out
	// the hold-back: within that limit of the input, the device is pruned.
	const input = loaderDone ? Math.min(num(row.despiked) ?? loaderFront!, loaderFront!) : null;
	const prunerDone = prunedOut || (loaderDone && input! - prunerFront! <= (lags.prunerS ?? 0));
	const loadedFrac = !hasData
		? 0
		: loaderDone
			? 1
			: rawMissing
				? clamp((Math.min(loaderFront!, target!) - rawMin!) / span)
				: clamp((loaderFront! - floor!) / span);
	// never above loaded: with raw missing, loaded counts from raw_min, pruned from the floor
	const prunedFrac = hasData
		? prunerDone
			? 1
			: Math.min(loadedFrac, clamp((prunerFront! - floor!) / span))
		: 0;
	// h3 freshness in TIME: how far the ingest frontier lags the device's last fix. The
	// frontier = the oldest clean row not yet ingested (ingestor marks oldest-id first,
	// contiguously). Stationary/below-MIN_SPEED points get marked too, so a parked device
	// has nothing pending and reads fresh (lag 0) — this is the MARKER frontier, not the
	// emitted-cell frontier, so it won't refire the old false-'behind' on stationary tails.
	// Behind once it lags its source (the newest pruned bead, not lastUpdate) by more than
	// its limit.
	const h3OldestPending = num(row.h3_oldest_pending);
	const prunedNewest = num(row.pruned_newest);
	const h3Status: 'off' | 'behind' | 'fresh' = !row.h3_enabled
		? 'off'
		: h3OldestPending == null
			? 'fresh'
			: prunedNewest != null && prunedNewest - h3OldestPending > (lags.h3S ?? 0)
				? 'behind'
				: 'fresh';
	return {
		serverId: String(row.server_id),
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
		prunerDone,
		h3: h3Status
	};
}

/** Enabled position sources (the loader's own gate), by whether Traccar accepts the token. */
export async function connectionHealth(): Promise<PipelineStatus['connections']> {
	const r = await kmQuery<{ working: string; failing: string }>(
		`SELECT count(*) FILTER (WHERE last_auth_error IS NULL) AS working,
		        count(*) FILTER (WHERE last_auth_error IS NOT NULL) AS failing
		 FROM km_connections
		 WHERE enabled AND api_url IS NOT NULL AND service_token IS NOT NULL`
	);
	return { working: parseInt(r.rows[0].working), failing: parseInt(r.rows[0].failing) };
}

/** OsmAnd phones (km_devices.source): the enabled ones, and the pending ones the auto-register
 *  switch added (disabled, no fix yet: the test dismissPhone uses). km_devices is small. */
export async function phoneHealth(): Promise<PipelineStatus['phones']> {
	const r = await kmQuery<{ enabled: string; pending: string }>(
		`SELECT count(*) FILTER (WHERE NOT disabled) AS enabled,
		        count(*) FILTER (WHERE disabled AND last_fixtime IS NULL) AS pending
		 FROM km_devices WHERE source = 'osmand'`
	);
	return { enabled: parseInt(r.rows[0].enabled), pending: parseInt(r.rows[0].pending) };
}

/** The statistics' cell queue: the rules note on km_h3_agg ('rules N', 'rules N rolling',
 *  'rules N preparing'), the cells waiting and those set aside after failing. Nulls while
 *  the ingestor's tables are missing (a fresh volume, an older ingestor). */
async function h3Queue(): Promise<PipelineStatus['h3']> {
	try {
		const r = await kmQuery<{ note: string | null; queue: string; failed: string }>(
			`SELECT obj_description('km_h3_agg'::regclass) AS note,
			        (SELECT count(*) FROM km_h3_todo) AS queue,
			        (SELECT count(*) FROM km_h3_todo_failed) AS failed`
		);
		const row = r.rows[0];
		const m = /^rules (\S+)(?: (rolling|preparing))?$/.exec(row?.note ?? '');
		return {
			rules: m ? m[1] : null,
			state: m ? ((m[2] as 'rolling' | 'preparing' | undefined) ?? 'done') : null,
			queue: Number(row.queue),
			failed: Number(row.failed)
		};
	} catch {
		return { rules: null, state: null, queue: null, failed: null };
	}
}

/** Everything the pipeline panel shows, in one read: counts only, no names. */
export async function pipelineStatus(): Promise<PipelineStatus> {
	const [workers, tables, connections, phones, progress, h3] = await Promise.all([
		workerStatus(),
		tableStatus(),
		connectionHealth(),
		phoneHealth(),
		backfillProgress(),
		h3Queue()
	]);
	const active = progress.devices.filter((d) => !d.disabled);
	return {
		workers,
		tables,
		connections,
		phones,
		devices: {
			enabled: active.length,
			withData: progress.aggregate.devices,
			loaderDone: progress.aggregate.loaderDone,
			prunerDone: progress.aggregate.prunerDone,
			loadedFrac: progress.aggregate.loadedFrac,
			prunedFrac: progress.aggregate.prunedFrac,
			h3Enabled: active.filter((d) => d.h3 !== 'off').length,
			h3Behind: active.filter((d) => d.h3 === 'behind').length
		},
		h3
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
	'TRACCAR_URL',
	'OIDC_ENABLED',
	'OIDC_CLIENT_ID',
	'OIDC_CLIENT_SECRET',
	'OIDC_ISSUER_URL',
	'KM_REGISTRATION',
	'OSMAND_SERVER_ID',
	'OSMAND_MAX_PENDING'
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
