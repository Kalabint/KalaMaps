import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { syncServerDevices } from '$lib/server/devices';
import { syncServerUsers, userCount } from '$lib/server/users';
import { userIssuer } from '$lib/server/connections';
import { getEffectiveSetting } from '$lib/server/settings';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';

/**
 * Device-freshness poller. Periodically refreshes km_devices.last_fixtime from each
 * enabled connection's Traccar /devices lastUpdate. This is the loader's catch-up
 * TARGET — the loader itself only reads km_devices, never polls Traccar's device list,
 * so a target left stale here would stop the loader from seeing new data. ~10-min
 * cadence matches the pipeline's lag; live positions come from the WS relay separately.
 * Each round also adds the accounts Traccar has and KalaMaps has not (users.ts).
 */

const POLL_MS = Math.max(60_000, Number(env.DEVICE_POLL_MS ?? 600_000)); // default 10 min, floor 1 min
/** How often the loader's targets move: what a live device's "loaded" is judged by. */
export const DEVICE_POLL_S = POLL_MS / 1000;

let started = false;

/** Why the last round of a connection left users out; `users` null = all of them. */
export interface UserSyncFailure {
	users: number | null;
	reason: string;
}

/** No entry while the last round worked. */
const userFailures = new Map<string, UserSyncFailure>();

function takenReason(names: string[]): string {
	const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
	const subject = names.length === 1 ? 'the user name' : 'the user names';
	const verb = names.length === 1 ? 'is' : 'are';
	return `${subject} ${names.slice(0, 3).join(', ')}${more} ${verb} taken.`;
}

export function userSyncFailure(serverId: string): UserSyncFailure | null {
	return userFailures.get(serverId) ?? null;
}

interface PolledConnection {
	server_id: string;
	api_url: string;
	service_token: string;
	oidc_issuer: string | null;
}

async function pollUsers(c: PolledConnection): Promise<void> {
	try {
		// An account made here would take the "create administrator" page from the first person.
		if ((await userCount()) === 0) return;
		const issuer = await userIssuer({
			serverId: c.server_id,
			apiUrl: c.api_url,
			oidcIssuer: c.oidc_issuer
		});
		const autoEnable = (await getEffectiveSetting('webservice.oidc_auto_enable')) === true;
		const r = await syncServerUsers(c.server_id, c.api_url, c.service_token, issuer, autoEnable, {
			addOnly: true
		});
		const taken = r.takenUsernames;
		if (taken.length) {
			userFailures.set(c.server_id, { users: taken.length, reason: takenReason(taken) });
		} else userFailures.delete(c.server_id);
		if (r.created || r.grantErrors) {
			logger.info('user-poll: accounts added', {
				server: c.server_id,
				created: r.created,
				grantErrors: r.grantErrors
			});
		}
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		userFailures.set(c.server_id, { users: null, reason: message });
		logger.warn('user-poll failed', { server: c.server_id, message });
	}
}

export async function pollOnce(): Promise<void> {
	// Fully self-contained: the callers fire-and-forget (`void pollOnce()`), so any
	// escape here is an unhandledRejection that kills the process (it did, on a DB
	// outage — the connections query was outside the try).
	try {
		const r = await kmQuery<PolledConnection>(
			`SELECT server_id, api_url, service_token, oidc_issuer FROM km_connections
			 WHERE enabled AND api_url IS NOT NULL AND service_token IS NOT NULL`
		);
		for (const c of r.rows) {
			try {
				const n = await syncServerDevices(c.server_id, c.api_url, c.service_token);
				logger.debug('device-poll: refreshed targets', { server: c.server_id, devices: n.total });
			} catch (e) {
				logger.warn('device-poll failed', {
					server: c.server_id,
					message: e instanceof Error ? e.message : String(e)
				});
			}
			await pollUsers(c);
		}
	} catch (e) {
		logger.warn('device-poll skipped (DB unavailable)', {
			message: e instanceof Error ? e.message : String(e)
		});
	}
}

/** Start the background poller once. Safe to call multiple times (no-op after first). */
export function startDevicePoller(): void {
	if (started) return;
	started = true;
	setTimeout(() => void pollOnce(), 5_000); // a first refresh shortly after startup
	setInterval(() => void pollOnce(), POLL_MS);
	logger.info('device-freshness poller started', { everyMs: POLL_MS });
}
