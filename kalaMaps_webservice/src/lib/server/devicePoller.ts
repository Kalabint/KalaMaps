import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { syncServerDevices } from '$lib/server/devices';
import { env } from '$env/dynamic/private';
import { logger } from '$lib/logger';

/**
 * Device-freshness poller. Periodically refreshes km_devices.last_fixtime from each
 * enabled connection's Traccar /devices lastUpdate. This is the loader's catch-up
 * TARGET — the loader itself only reads km_devices, never polls Traccar's device list,
 * so a target left stale here would stop the loader from seeing new data. ~10-min
 * cadence matches the pipeline's lag; live positions come from the WS relay separately.
 */

const POLL_MS = Math.max(60_000, Number(env.DEVICE_POLL_MS ?? 600_000)); // default 10 min, floor 1 min
/** How often the loader's targets move: what a live device's "loaded" is judged by. */
export const DEVICE_POLL_S = POLL_MS / 1000;

let started = false;

async function pollOnce(): Promise<void> {
	// Fully self-contained: the callers fire-and-forget (`void pollOnce()`), so any
	// escape here is an unhandledRejection that kills the process (it did, on a DB
	// outage — the connections query was outside the try).
	try {
		const r = await kmQuery<{ server_id: string; api_url: string; service_token: string }>(
			`SELECT server_id, api_url, service_token FROM km_connections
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
