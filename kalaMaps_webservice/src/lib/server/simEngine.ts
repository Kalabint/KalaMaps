// SIM_POSTGRES_HOST/PORT/DB (default: POSTGRES_*) point the sim at Traccar's DB: tc_positions is not in kalamaps_db.
import pg from 'pg';
import { WebSocket } from 'ws';
import type { WebSocketServer } from 'ws';
import { env } from '$env/dynamic/private';

export const SIM_TABLES = [
	'tc_positions',
	'kalaMaps_8m_64min',
	'kalaMaps_16m_64min',
	'kalaMaps_32m_64min',
	'kalaMaps_64m_64min',
	'kalaMaps_128m_64min',
	'kalaMaps_256m_128min',
	'kalaMaps_512m_256min',
	'kalaMaps_1024m_512min',
	'kalaMaps_8192m_2048min'
] as const;

export type SimTable = (typeof SIM_TABLES)[number];
export type SimMode = 'time' | 'row';

export function isDevSimEnabled(): boolean {
	return env.NODE_ENV === 'development';
}

// Time-mode chunk: 30 minutes of fixtime data per query
const TIME_CHUNK_MS = 30 * 60 * 1000;
// Pre-fetch next chunk when this many ms remain in current chunk
const TIME_CHUNK_PREFETCH_MS = 5 * 60 * 1000;

export interface SimStatus {
	running: boolean;
	currentServertime: string | null;
	startServertime: string | null;
	deviceCount: number;
	/** Device ids being replayed (bare ids: the source table is one Traccar's). */
	deviceIds: number[];
	table: SimTable | null;
	mode: SimMode | null;
	rowsPerSec: number | null;
	loop: boolean;
}

export interface SimStartOpts {
	startServertime: Date;
	deviceIds: number[];
	table: SimTable;
	mode: SimMode;
	rowsPerSec?: number;
	loop?: boolean;
}

interface SimRow {
	id?: number; // only present for tc_positions
	deviceid: number;
	timing_ts: number; // epoch ms used for delay calc (servertime or fixtime)
	fixtime_iso: string;
	latitude: number;
	longitude: number;
	speed: number;
	course: number;
	altitude: number;
}

class SimulationEngine {
	private pool: pg.Pool | null = null;

	private _running = false;
	private _startServertime: Date | null = null;
	private _table: SimTable | null = null;
	private _mode: SimMode | null = null;
	private _rowsPerSec = 5;
	private _deviceIds: number[] = [];
	private _loop = false;

	// Time mode: wall-clock tracking
	private _wallClockStart = 0;
	private _simOffsetMs = 0; // extra offset from scrub operations

	// Row mode cursors
	private _lastRowId = 0; // tc_positions: PK cursor
	private _loopStartRowId = 0; // PK at loop start (for reset)
	private _lastRowFixtime: Date | null = null; // pruned tables: fixtime cursor

	// Last position timestamp fired (for status display in row mode)
	private _lastFiredFixtimeIso: string | null = null;

	private _pendingTimers: ReturnType<typeof setTimeout>[] = [];
	private _nextBatchTimer: ReturnType<typeof setTimeout> | null = null;

	private get wss(): WebSocketServer | null {
		return (
			(globalThis as typeof globalThis & { __kalaMapsSimWss?: WebSocketServer }).__kalaMapsSimWss ??
			null
		);
	}

	private getPool(): pg.Pool {
		if (!this.pool) {
			this.pool = new pg.Pool({
				host: process.env.SIM_POSTGRES_HOST ?? process.env.POSTGRES_HOST ?? 'localhost',
				port: parseInt(process.env.SIM_POSTGRES_PORT ?? process.env.POSTGRES_PORT ?? '5432'),
				database: process.env.SIM_POSTGRES_DB ?? process.env.POSTGRES_DB,
				user: process.env.POSTGRES_USER,
				password: process.env.POSTGRES_PASSWORD,
				max: 3,
				idleTimeoutMillis: 30000,
				statement_timeout: 60000
			});
		}
		return this.pool;
	}

	// ── Public API ────────────────────────────────────────────────────────────

	async start(opts: SimStartOpts): Promise<void> {
		this.stop();

		this._startServertime = opts.startServertime;
		this._table = opts.table;
		this._mode = opts.mode;
		this._rowsPerSec = Math.max(0.5, Math.min(opts.rowsPerSec ?? 5, 100));
		this._deviceIds = opts.deviceIds;
		this._loop = opts.loop ?? false;
		this._simOffsetMs = 0;
		this._wallClockStart = Date.now();
		this._lastFiredFixtimeIso = null;
		this._running = true;

		if (this._mode === 'row') {
			if (this._table === 'tc_positions') {
				this._lastRowId = await this._findStartId(opts.startServertime);
				this._loopStartRowId = this._lastRowId;
				this._lastRowFixtime = null;
			} else {
				this._lastRowFixtime = opts.startServertime;
				this._loopStartRowId = 0;
				this._lastRowId = 0;
			}
			this._scheduleRowBatch();
		} else {
			await this._loadTimeChunk(opts.startServertime);
		}
	}

	stop(): void {
		this._running = false;
		for (const t of this._pendingTimers) clearTimeout(t);
		this._pendingTimers = [];
		if (this._nextBatchTimer) {
			clearTimeout(this._nextBatchTimer);
			this._nextBatchTimer = null;
		}
	}

	async scrub(deltaMs: number): Promise<void> {
		if (!this._running || !this._startServertime) return;

		this.stop();
		this._running = true;

		if (this._mode === 'row') {
			const currentMs =
				this._startServertime.getTime() + this._simOffsetMs + (Date.now() - this._wallClockStart);
			const newMs = currentMs + deltaMs;
			this._simOffsetMs = newMs - this._startServertime.getTime();
			this._wallClockStart = Date.now();
			if (this._table === 'tc_positions') {
				this._lastRowId = await this._findStartId(new Date(newMs));
				this._lastRowFixtime = null;
			} else {
				this._lastRowFixtime = new Date(newMs);
			}
			this._scheduleRowBatch();
		} else {
			this._simOffsetMs += Date.now() - this._wallClockStart + deltaMs;
			this._wallClockStart = Date.now();
			const newFrom = new Date(this._startServertime.getTime() + this._simOffsetMs);
			await this._loadTimeChunk(newFrom);
		}
	}

	// Live rate change (row mode) — keeps the current cursor, just reschedules.
	setRate(rowsPerSec: number): void {
		this._rowsPerSec = Math.max(0.5, Math.min(rowsPerSec, 100));
		if (!this._running || this._mode !== 'row') return;
		for (const t of this._pendingTimers) clearTimeout(t);
		this._pendingTimers = [];
		if (this._nextBatchTimer) {
			clearTimeout(this._nextBatchTimer);
			this._nextBatchTimer = null;
		}
		this._scheduleRowBatch();
	}

	getStatus(): SimStatus {
		let currentServertime: string | null = null;
		if (this._running && this._startServertime) {
			if (this._mode === 'row') {
				// In row mode show the fixtime of the last fired position
				currentServertime = this._lastFiredFixtimeIso;
			} else {
				const ms =
					this._startServertime.getTime() + this._simOffsetMs + (Date.now() - this._wallClockStart);
				currentServertime = new Date(ms).toISOString();
			}
		}
		return {
			running: this._running,
			currentServertime,
			startServertime: this._startServertime?.toISOString() ?? null,
			deviceCount: this._deviceIds.length,
			deviceIds: [...this._deviceIds],
			table: this._table,
			mode: this._mode,
			rowsPerSec: this._mode === 'row' ? this._rowsPerSec : null,
			loop: this._loop
		};
	}

	// ── Time-mode ─────────────────────────────────────────────────────────────

	private async _loadTimeChunk(from: Date): Promise<void> {
		if (!this._running || !this._table) return;

		const to = new Date(from.getTime() + TIME_CHUNK_MS);
		let rows: SimRow[];
		try {
			rows = await this._queryTimeChunk(from, to);
		} catch (err) {
			console.error(
				'[SimEngine] DB query error:',
				err instanceof Error ? err.message : String(err)
			);
			return;
		}
		if (!this._running) return;
		if (rows.length === 0) {
			if (this._loop && this._startServertime) {
				this._simOffsetMs = 0;
				this._wallClockStart = Date.now();
				this._loadTimeChunk(this._startServertime);
			} else {
				this._running = false;
			}
			return;
		}

		const wallAtChunkStart = Date.now();
		const chunkFromMs = from.getTime();

		for (const row of rows) {
			const targetDelay = row.timing_ts - chunkFromMs - (Date.now() - wallAtChunkStart);
			const delay = Math.max(0, targetDelay);
			const t = setTimeout(() => {
				if (this._running) this._broadcast(row);
			}, delay);
			this._pendingTimers.push(t);
		}

		// Pre-fetch next chunk before this one ends
		const lastTs = rows[rows.length - 1].timing_ts;
		const prefetchDelay = Math.max(0, lastTs - chunkFromMs - TIME_CHUNK_PREFETCH_MS);
		this._nextBatchTimer = setTimeout(() => {
			if (this._running) this._loadTimeChunk(to);
		}, prefetchDelay);
	}

	private async _queryTimeChunk(from: Date, to: Date): Promise<SimRow[]> {
		const table = this._table!;
		const isRaw = table === 'tc_positions';

		// tc_positions: filter by fixtime (indexed), order by servertime (reception order)
		// pruned tables: filter + order by fixtime
		const sql = isRaw
			? `
				SELECT
					id,
					deviceid,
					EXTRACT(EPOCH FROM servertime)::float8 * 1000  AS timing_ts,
					TO_CHAR(fixtime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fixtime_iso,
					latitude, longitude,
					COALESCE(speed, 0)   AS speed,
					COALESCE(course, 0)  AS course,
					COALESCE(altitude, 0) AS altitude
				FROM tc_positions
				WHERE deviceid = ANY($1)
				  AND fixtime >= $2 AND fixtime < $3
				  AND NOT (longitude = 0 AND latitude = 0)
				ORDER BY servertime
			`
			: `
				SELECT
					deviceid,
					EXTRACT(EPOCH FROM fixtime)::float8 * 1000  AS timing_ts,
					TO_CHAR(fixtime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fixtime_iso,
					ST_Y(geom)::float8 AS latitude,
					ST_X(geom)::float8 AS longitude,
					COALESCE(speed, 0)   AS speed,
					COALESCE(course, 0)  AS course,
					COALESCE(altitude, 0) AS altitude
				FROM "${table}"
				WHERE deviceid = ANY($1)
				  AND fixtime >= $2 AND fixtime < $3
				  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
				ORDER BY fixtime
			`;

		const client = await this.getPool().connect();
		try {
			const result = await client.query(sql, [
				this._deviceIds,
				from.toISOString(),
				to.toISOString()
			]);
			return result.rows as SimRow[];
		} finally {
			client.release();
		}
	}

	// ── Row-mode (ID-based) ───────────────────────────────────────────────────

	private async _findStartId(from: Date): Promise<number> {
		// Get the id of the first row with fixtime >= from for any allowed device.
		// ORDER BY fixtime LIMIT 1 uses the (deviceid, fixtime) or fixtime index — much faster than MIN(id).
		const sql = `
			SELECT id
			FROM tc_positions
			WHERE deviceid = ANY($1)
			  AND fixtime >= $2
			ORDER BY fixtime, id
			LIMIT 1
		`;
		const client = await this.getPool().connect();
		try {
			const result = await client.query(sql, [this._deviceIds, from.toISOString()]);
			return (result.rows[0]?.id as number | null) ?? 0;
		} finally {
			client.release();
		}
	}

	private _scheduleRowBatch(): void {
		if (!this._running) return;

		// Batch = 5 seconds worth of rows so we don't query too often
		const batchSize = Math.ceil(this._rowsPerSec * 5);
		const intervalMs = 1000 / this._rowsPerSec;

		this._loadRowBatch(batchSize)
			.then((rows) => {
				if (!this._running) return;
				if (rows.length === 0) {
					if (this._loop && this._startServertime) {
						// Reset cursors back to sim start and restart
						if (this._table === 'tc_positions') {
							this._lastRowId = this._loopStartRowId;
						} else {
							this._lastRowFixtime = this._startServertime;
						}
						this._scheduleRowBatch();
					} else {
						this._running = false;
					}
					return;
				}

				rows.forEach((row, i) => {
					const t = setTimeout(() => {
						if (this._running) this._broadcast(row);
					}, i * intervalMs);
					this._pendingTimers.push(t);
				});

				// Schedule next batch to start just as this one ends
				const batchDurationMs = rows.length * intervalMs;
				this._nextBatchTimer = setTimeout(() => {
					if (this._running) this._scheduleRowBatch();
				}, batchDurationMs - 50); // small overlap to avoid gap
			})
			.catch((err) => {
				console.error('[SimEngine] Row batch error:', err.message);
			});
	}

	private async _loadRowBatch(limit: number): Promise<SimRow[]> {
		const table = this._table!;
		const isRaw = table === 'tc_positions';
		const client = await this.getPool().connect();
		try {
			let result;
			if (isRaw) {
				// PK scan on tc_positions — fastest possible (PK index, no time involved)
				result = await client.query(
					`
					SELECT
						id,
						deviceid,
						EXTRACT(EPOCH FROM servertime)::float8 * 1000  AS timing_ts,
						TO_CHAR(fixtime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fixtime_iso,
						latitude, longitude,
						COALESCE(speed, 0)   AS speed,
						COALESCE(course, 0)  AS course,
						COALESCE(altitude, 0) AS altitude
					FROM tc_positions
					WHERE id > $1
					  AND deviceid = ANY($2)
					  AND NOT (longitude = 0 AND latitude = 0)
					ORDER BY id
					LIMIT $3
				`,
					[this._lastRowId, this._deviceIds, limit]
				);

				const rows = result.rows as SimRow[];
				if (rows.length > 0) this._lastRowId = rows[rows.length - 1].id!;
				return rows;
			} else {
				// Pruned tables: page by fixtime cursor (fixtime index used)
				const cursor = this._lastRowFixtime ?? new Date(0);
				result = await client.query(
					`
					SELECT
						deviceid,
						EXTRACT(EPOCH FROM fixtime)::float8 * 1000  AS timing_ts,
						TO_CHAR(fixtime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fixtime_iso,
						ST_Y(geom)::float8 AS latitude,
						ST_X(geom)::float8 AS longitude,
						COALESCE(speed, 0)   AS speed,
						COALESCE(course, 0)  AS course,
						COALESCE(altitude, 0) AS altitude
					FROM "${table}"
					WHERE fixtime > $1
					  AND deviceid = ANY($2)
					  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
					ORDER BY fixtime
					LIMIT $3
				`,
					[cursor.toISOString(), this._deviceIds, limit]
				);

				const rows = result.rows as SimRow[];
				if (rows.length > 0) {
					// Advance cursor past the last fixtime in this batch
					this._lastRowFixtime = new Date(rows[rows.length - 1].timing_ts + 1);
				}
				return rows;
			}
		} finally {
			client.release();
		}
	}

	// ── Broadcast ─────────────────────────────────────────────────────────────

	private _broadcast(row: SimRow): void {
		this._lastFiredFixtimeIso = row.fixtime_iso;

		const wss = this.wss;
		if (!wss) return;

		const msg = JSON.stringify({
			positions: [
				{
					id: row.id ?? 0,
					deviceId: row.deviceid,
					latitude: row.latitude,
					longitude: row.longitude,
					fixTime: row.fixtime_iso,
					speed: row.speed,
					course: row.course,
					altitude: row.altitude,
					attributes: {}
				}
			]
		});

		for (const client of wss.clients) {
			if (client.readyState === WebSocket.OPEN) {
				client.send(msg);
			}
		}
	}
}

// ── Singleton via globalThis ──────────────────────────────────────────────────
declare global {
	var __kalaMapsSimEngine: SimulationEngine | undefined;
}
if (!globalThis.__kalaMapsSimEngine) {
	globalThis.__kalaMapsSimEngine = new SimulationEngine();
}
export const simEngine = globalThis.__kalaMapsSimEngine;
