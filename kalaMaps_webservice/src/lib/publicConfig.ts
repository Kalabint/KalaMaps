import { env } from '$env/dynamic/public';

// FuturePositionStats configuration (safe for client-side use)
export const futurePositionStatsConfig = {
	plotUpdateThrottleMs: parseInt(env.PUBLIC_FUTURE_POSITION_STATS_PLOT_UPDATE_THROTTLE_MS || '2000')
} as const;
