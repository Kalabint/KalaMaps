/**
 * km_msg_targets, km_msg_rules and what a user sees of their events. Every rule
 * statement is bound to one user id. The evaluation's own reads and writes are in
 * server/messages/notifier.ts.
 */
import type {
	AdminTarget,
	RuleInput,
	RulePatch,
	RuleView,
	TargetInput,
	TargetKind,
	TargetView
} from '$lib/utils/messages';
import { kmQuery } from './kalamapsDb';

export const RULES_MAX = 200;

/**
 * Whether rule r may run: switched on, its account usable, its device enabled and still
 * granted to it, its place still the account's own. Asked before evaluating and again
 * before every attempt to send, so that a right taken away stops both.
 */
export const RULE_MAY_RUN = `r.enabled AND EXISTS (
	SELECT 1 FROM km_users u
	  JOIN km_devices d ON d.server_id = r.server_id AND d.device_id = r.device_id AND NOT d.disabled
	 WHERE u.id = r.user_id AND NOT u.disabled AND (u.expires_at IS NULL OR u.expires_at > now())
	   AND (u.is_admin OR (
	        EXISTS (SELECT 1 FROM km_device_access a WHERE a.user_id = u.id AND a.kind = 'allow'
	                AND a.server_id = r.server_id AND a.device_id = r.device_id)
	        AND NOT EXISTS (SELECT 1 FROM km_device_access b WHERE b.user_id = u.id AND b.kind = 'block'
	                AND b.server_id = r.server_id AND b.device_id = r.device_id))))
	AND (r.place_id IS NULL OR EXISTS (
	     SELECT 1 FROM km_user_places p WHERE p.id = r.place_id AND p.user_id = r.user_id))`;

/** Days of positions a silence rule needs before it knows the device's rhythm. */
export const RHYTHM_MIN_DAYS = 7;

export async function listRules(userId: number): Promise<RuleView[]> {
	const r = await kmQuery<RuleView>(
		`SELECT r.id::int AS id, r.server_id AS "serverId", r.device_id::int AS "deviceId",
		        d.name AS device, r.kind, r.place_id::int AS "placeId", p.name AS place,
		        r.hours, r.percent, r.target_id::int AS "targetId", t.name AS target,
		        r.with_place AS "withPlace", r.with_link AS "withLink", r.with_coords AS "withCoords",
		        r.enabled, (NOT r.enabled OR (${RULE_MAY_RUN})) AS active,
		        (r.kind = 'silent' AND s.usual_at IS NOT NULL AND s.usual_s IS NULL) AS learning,
		        (SELECT max(e.sent_at) FROM km_msg_events e WHERE e.rule_id = r.id) AS "lastSentAt",
		        (SELECT CASE e.status
		                  WHEN 'failed' THEN 'Sending failed: ' || coalesce(e.last_error, 'no answer')
		                  WHEN 'late' THEN 'Not sent: noticed too late'
		                  WHEN 'pending' THEN CASE WHEN e.last_error IS NOT NULL
		                       THEN 'Trying again: ' || e.last_error END
		                END
		           FROM km_msg_events e WHERE e.rule_id = r.id
		          ORDER BY e.id DESC LIMIT 1) AS problem
		   FROM km_msg_rules r
		   JOIN km_devices d ON d.server_id = r.server_id AND d.device_id = r.device_id
		   JOIN km_msg_targets t ON t.id = r.target_id
		   LEFT JOIN km_user_places p ON p.id = r.place_id
		   LEFT JOIN km_msg_devices s ON s.server_id = r.server_id AND s.device_id = r.device_id
		  WHERE r.user_id = $1
		  ORDER BY d.name, array_position(ARRAY['arrives', 'leaves', 'silent', 'battery'], r.kind),
		           p.name, r.id`,
		[userId]
	);
	return r.rows;
}

/**
 * A rule of one user, device, kind and place exists once: making it again switches it on
 * with the target given. 'place' or 'target' where the user has none of that id.
 */
export async function saveRule(
	userId: number,
	v: RuleInput,
	origin: string
): Promise<number | 'place' | 'target' | 'full'> {
	if (v.placeId !== null) {
		const p = await kmQuery('SELECT 1 FROM km_user_places WHERE id = $1 AND user_id = $2', [
			v.placeId,
			userId
		]);
		if (!p.rowCount) return 'place';
	}
	const t = await kmQuery('SELECT 1 FROM km_msg_targets WHERE id = $1', [v.targetId]);
	if (!t.rowCount) return 'target';
	const n = await kmQuery<{ n: number }>(
		'SELECT count(*)::int AS n FROM km_msg_rules WHERE user_id = $1',
		[userId]
	);
	if (n.rows[0].n >= RULES_MAX) return 'full';
	const r = await kmQuery<{ id: number }>(
		`INSERT INTO km_msg_rules (user_id, server_id, device_id, kind, place_id, hours, percent,
		                           target_id, tz, origin)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		 ON CONFLICT (user_id, server_id, device_id, kind, COALESCE(place_id, 0)) DO UPDATE SET
		   hours = EXCLUDED.hours, percent = EXCLUDED.percent, target_id = EXCLUDED.target_id,
		   tz = EXCLUDED.tz, origin = EXCLUDED.origin, enabled = true, armed_at = now(), state = NULL
		 RETURNING id::int AS id`,
		[
			userId,
			v.serverId,
			v.deviceId,
			v.kind,
			v.placeId,
			v.hours,
			v.percent,
			v.targetId,
			v.tz,
			origin
		]
	);
	return r.rows[0].id;
}

const PATCH_COLUMNS: Record<keyof RulePatch, string> = {
	enabled: 'enabled',
	withPlace: 'with_place',
	withLink: 'with_link',
	withCoords: 'with_coords',
	targetId: 'target_id',
	hours: 'hours',
	percent: 'percent'
};

/** false when the user has no rule of this id, or no target of the one named. */
export async function patchRule(userId: number, id: number, patch: RulePatch): Promise<boolean> {
	if (patch.targetId !== undefined) {
		const t = await kmQuery('SELECT 1 FROM km_msg_targets WHERE id = $1', [patch.targetId]);
		if (!t.rowCount) return false;
	}
	const keys = Object.keys(patch) as (keyof RulePatch)[];
	const sets = keys.map((k, i) => `${PATCH_COLUMNS[k]} = $${i + 3}`);
	// Switched on, or another threshold: what already is, is no news.
	if (patch.enabled || patch.hours !== undefined || patch.percent !== undefined)
		sets.push('armed_at = now()', 'state = NULL');
	const r = await kmQuery(
		`UPDATE km_msg_rules SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2`,
		[userId, id, ...keys.map((k) => patch[k])]
	);
	return !!r.rowCount;
}

export async function deleteRule(userId: number, id: number): Promise<boolean> {
	const r = await kmQuery('DELETE FROM km_msg_rules WHERE user_id = $1 AND id = $2', [userId, id]);
	return !!r.rowCount;
}

/** What any user may know of the targets: their names. */
export async function listTargetNames(): Promise<TargetView[]> {
	const r = await kmQuery<TargetView>(
		'SELECT id::int AS id, name FROM km_msg_targets ORDER BY name'
	);
	return r.rows;
}

export async function listTargets(): Promise<AdminTarget[]> {
	const r = await kmQuery<AdminTarget>(
		`SELECT t.id::int AS id, t.name, t.kind, t.url, t.token IS NOT NULL AS "hasToken",
		        (SELECT count(*)::int FROM km_msg_rules r WHERE r.target_id = t.id) AS rules
		   FROM km_msg_targets t ORDER BY t.name`
	);
	return r.rows;
}

export async function getTarget(
	id: number
): Promise<{ kind: TargetKind; url: string; token: string | null } | null> {
	const r = await kmQuery<{ kind: TargetKind; url: string; token: string | null }>(
		'SELECT kind, url, token FROM km_msg_targets WHERE id = $1',
		[id]
	);
	return r.rows[0] ?? null;
}

/**
 * id null makes a target. An empty token keeps the stored one, unless the address now
 * names another host: the token is not sent to a place it was not entered for.
 * 'name' where the name is taken, null where there is no target of the id.
 */
export async function saveTarget(
	id: number | null,
	v: TargetInput,
	clearToken = false
): Promise<number | 'name' | null> {
	try {
		if (id === null) {
			const r = await kmQuery<{ id: number }>(
				`INSERT INTO km_msg_targets (name, kind, url, token) VALUES ($1, $2, $3, $4)
				 RETURNING id::int AS id`,
				[v.name, v.kind, v.url, v.token]
			);
			return r.rows[0].id;
		}
		const old = await getTarget(id);
		if (!old) return null;
		const sameHost = new URL(old.url).origin === new URL(v.url).origin;
		const token = v.token ?? (clearToken || !sameHost ? null : old.token);
		await kmQuery(
			'UPDATE km_msg_targets SET name = $2, kind = $3, url = $4, token = $5 WHERE id = $1',
			[id, v.name, v.kind, v.url, token]
		);
		return id;
	} catch (e) {
		if ((e as { code?: string }).code === '23505') return 'name';
		throw e;
	}
}

export async function deleteTarget(id: number): Promise<boolean> {
	const r = await kmQuery('DELETE FROM km_msg_targets WHERE id = $1', [id]);
	return !!r.rowCount;
}
