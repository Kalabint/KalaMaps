import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';

/**
 * Append-only audit trail of auth and admin actions (mirrors Traccar's
 * LogAction set: login/logout/create/edit/remove + setup/register).
 * Best-effort: an audit failure must never break the action it records.
 */
export async function audit(
	actor: { id: number | null; username: string },
	action: string,
	target = '',
	detail: Record<string, unknown> = {}
): Promise<void> {
	try {
		await kmQuery(
			`INSERT INTO km_audit (actor_id, actor_username, action, target, detail)
			 VALUES ($1, $2, $3, $4, $5)`,
			[actor.id, actor.username, action, target, JSON.stringify(detail)]
		);
	} catch (err) {
		logger.warn('Audit write failed', {
			action,
			target,
			message: err instanceof Error ? err.message : String(err)
		});
	}
}
