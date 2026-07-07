import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { KNOWN_KINDS } from './jobs';

export interface Schedule {
	id: number;
	kind: string;
	params: Record<string, unknown>;
	cron: string;
	enabled: boolean;
	lastEnqueued: string | null;
}

const CRON_FIELD = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/;

/** 5-field cron validation (minute hour dom month dow). */
export function validateCron(cron: string): string | null {
	const fields = cron.trim().split(/\s+/);
	if (fields.length !== 5) return 'Cron must have 5 fields (minute hour day month weekday)';
	for (const f of fields) {
		if (!CRON_FIELD.test(f)) return `Invalid cron field: ${f}`;
	}
	return null;
}

interface ScheduleRow {
	id: string;
	kind: string;
	params: Record<string, unknown>;
	cron: string;
	enabled: boolean;
	last_enqueued: Date | null;
}

function rowToSchedule(row: ScheduleRow): Schedule {
	return {
		id: parseInt(row.id),
		kind: row.kind,
		params: row.params,
		cron: row.cron,
		enabled: row.enabled,
		lastEnqueued: row.last_enqueued?.toISOString() ?? null
	};
}

export async function listSchedules(): Promise<Schedule[]> {
	const r = await kmQuery<ScheduleRow>('SELECT * FROM km_schedules ORDER BY id');
	return r.rows.map(rowToSchedule);
}

function validateScheduleFields(kind: string, cron: string): string | null {
	const known = KNOWN_KINDS[kind];
	if (!known) return `Unknown job kind: ${kind}`;
	if (!known.schedulable) return `${kind} is not schedulable`;
	return validateCron(cron);
}

export async function createSchedule(
	fields: { kind: string; params: Record<string, unknown>; cron: string; enabled: boolean },
	userId: number
): Promise<{ schedule?: Schedule; invalid?: string }> {
	const invalid = validateScheduleFields(fields.kind, fields.cron);
	if (invalid) return { invalid };
	const r = await kmQuery<ScheduleRow>(
		`INSERT INTO km_schedules (kind, params, cron, enabled, updated_by)
		 VALUES ($1, $2, $3, $4, $5) RETURNING *`,
		[fields.kind, JSON.stringify(fields.params), fields.cron, fields.enabled, userId]
	);
	return { schedule: rowToSchedule(r.rows[0]) };
}

export async function updateSchedule(
	id: number,
	fields: { kind: string; params: Record<string, unknown>; cron: string; enabled: boolean },
	userId: number
): Promise<{ schedule?: Schedule; invalid?: string }> {
	const invalid = validateScheduleFields(fields.kind, fields.cron);
	if (invalid) return { invalid };
	const r = await kmQuery<ScheduleRow>(
		`UPDATE km_schedules SET kind=$2, params=$3, cron=$4, enabled=$5, updated_by=$6
		 WHERE id=$1 RETURNING *`,
		[id, fields.kind, JSON.stringify(fields.params), fields.cron, fields.enabled, userId]
	);
	if (r.rowCount === 0) return { invalid: 'Schedule not found' };
	return { schedule: rowToSchedule(r.rows[0]) };
}

export async function deleteSchedule(id: number): Promise<void> {
	await kmQuery('DELETE FROM km_schedules WHERE id = $1', [id]);
}
