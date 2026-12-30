/**
 * What the Services page says about jobs: which are automatic, what a job is for, where
 * a queued job stands, and how a finished job's `km_jobs.result` reads.
 *
 * Result shapes written by the workers: loader.fetch `{inserted}` (also on cancel);
 * loader.recheck `{checked, dropped, restored}` (also on cancel);
 * pruner.run / backfill `{kept, devices?, devices_done?, left?}`; fuposta.rebuild `{note}`
 * with status `succeeded` (the others use `done`); a failed job `{error}`.
 */

export interface JobLike {
	id: number;
	kind: string;
	status: string;
	params?: Record<string, unknown>;
	requestedBy?: number | null;
	progress?: Record<string, unknown>;
	result?: Record<string, unknown>;
}

export type OutcomeTone = 'done' | 'failed' | 'cancelled';

const num = (n: number) => n.toLocaleString('en-CH');
const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function isActive(job: JobLike): boolean {
	return job.status === 'queued' || job.status === 'running';
}

/**
 * Queued by a worker, not by a person: the loader's recon sweeps and late-upload
 * recoveries, and anything else created without a requesting user.
 */
export function isAutomatic(job: JobLike): boolean {
	const p = job.params ?? {};
	return !!p.recon || !!p.late_recovery || job.requestedBy === null;
}

/** The active jobs queued ahead of this one: the same kind, running or with a lower number. */
export function jobsAhead<T extends JobLike>(job: JobLike, active: T[]): T[] {
	return active
		.filter(
			(j) =>
				j.id !== job.id &&
				j.kind === job.kind &&
				(j.status === 'running' || (job.status === 'queued' && j.id < job.id))
		)
		.sort((a, b) => a.id - b.id);
}

function dayOf(d: Date): string {
	return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function instant(v: unknown): Date | null {
	if (typeof v === 'string' || isNum(v)) {
		const d = new Date(typeof v === 'number' ? v * 1000 : v);
		return isNaN(d.getTime()) ? null : d;
	}
	return null;
}

function devicesText(ids: unknown, names: Record<number, string>): string {
	const list = Array.isArray(ids) ? ids.filter(isNum) : [];
	if (!list.length) return 'all devices';
	return list.length <= 2
		? list.map((id) => names[id] ?? `device ${id}`).join(', ')
		: `${list.length} devices`;
}

/**
 * What a job is for: its devices and period, or the reason for an automatic one. A
 * `to` that sits at a midnight is the end of the last day included, so it reads as that day.
 */
export function jobSubject(job: JobLike, names: Record<number, string> = {}): string {
	const p = job.params ?? {};
	const who = devicesText(p.device_ids, names);
	if (p.recon) return `automatic check of ${who}`;
	if (p.late_recovery) return `automatic recovery of late positions of ${who}`;
	if (job.requestedBy === null) return `automatic, ${who}`;
	if (job.kind === 'fuposta.rebuild') return 'all devices';
	const parts = [who];
	if (p.full_history) parts.push('whole history');
	else {
		const from = instant(p.from ?? p.from_fixtime);
		const toRaw = instant(p.to);
		const to = toRaw && new Date(toRaw.getTime() - 1);
		if (from && to) parts.push(`${dayOf(from)} to ${dayOf(to)}`);
		else if (from) parts.push(`from ${dayOf(from)}`);
		else if (to) parts.push(`until ${dayOf(to)}`);
	}
	return parts.join(', ');
}

/** "Queued #7, after #5", "Running #7 · 40%". */
export function jobStateText(job: JobLike, active: JobLike[] = []): string {
	if (job.status === 'cancel_requested') return `Cancelling #${job.id}`;
	if (job.status === 'running') {
		const pct = job.progress?.pct;
		return `Running #${job.id}${isNum(pct) ? ` · ${pct}%` : ''}`;
	}
	const ahead = jobsAhead(job, active);
	const last = ahead[ahead.length - 1];
	return `Queued #${job.id}${last ? `, after #${last.id}` : ''}`;
}

/** The server's refusal of an identical job, in the form's words. */
export function conflictText(existing: { id: number; status: string }): string {
	return `Already ${existing.status} as #${existing.id}`;
}

/** A finished job's outcome, or null while it is still queued or running. */
export function jobOutcome(job: JobLike): { tone: OutcomeTone; text: string } | null {
	if (isActive(job) || job.status === 'cancel_requested') return null;
	const r = job.result ?? {};
	if (job.status === 'failed') {
		const e = r.error;
		return {
			tone: 'failed',
			text: `Failed: ${typeof e === 'string' && e ? e : 'no reason given'}`
		};
	}
	let what = '';
	if (job.kind === 'loader.fetch' && isNum(r.inserted))
		what = `${count(r.inserted, 'position', 'positions')} added`;
	else if (job.kind === 'loader.recheck' && isNum(r.checked))
		what =
			`${count(r.checked, 'position', 'positions')} checked, ` +
			`${num(isNum(r.dropped) ? r.dropped : 0)} newly dropped, ` +
			`${num(isNum(r.restored) ? r.restored : 0)} brought back`;
	else if (job.kind.startsWith('pruner.') && isNum(r.kept)) {
		what = `${count(r.kept, 'thinned position', 'thinned positions')} kept`;
		if (isNum(r.left) && r.left > 0)
			what += `, ${count(r.left, 'part', 'parts')} left as before: their positions are gone from the cache`;
	} else if (job.kind === 'fuposta.rebuild')
		what = 'statistics deleted, built again from the thinned positions';
	if (job.status === 'cancelled')
		return { tone: 'cancelled', text: what ? `Cancelled: ${what}` : 'Cancelled' };
	return { tone: 'done', text: what ? `Done: ${what}` : 'Done' };
}

/** Automatic jobs shown in a row before the rest are counted. */
export const AUTOMATIC_SHOWN = 3;

/** The row's other active jobs: every manual one, a few automatic ones, the rest counted. */
export function listedJobs<T extends JobLike>(
	active: T[],
	exceptId?: number
): { shown: T[]; moreAutomatic: number } {
	const rest = active.filter((j) => j.id !== exceptId).sort((a, b) => a.id - b.id);
	const manual = rest.filter((j) => !isAutomatic(j));
	const auto = rest.filter(isAutomatic);
	return {
		shown: [...manual, ...auto.slice(0, AUTOMATIC_SHOWN)].sort((a, b) => a.id - b.id),
		moreAutomatic: Math.max(0, auto.length - AUTOMATIC_SHOWN)
	};
}
