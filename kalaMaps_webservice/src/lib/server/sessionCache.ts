import { logger } from '$lib/logger';
import type { SessionUser } from '$lib/types';

interface CachedSession {
	user: SessionUser | null;
	timestamp: number;
	lastRefreshed: number;
	authorizedDeviceIds?: number[];
	devicesTimestamp?: number;
}

class SessionCache {
	private sessionStore: Map<string, CachedSession>;
	private static instance: SessionCache;
	private readonly SESSION_VALIDITY_TTL_MS = 1000 * 60 * 60 * 24;
	private readonly USER_DATA_REFRESH_INTERVAL_MS = 1000 * 60 * 30;
	// 1-minute TTL keeps MVT tile authorization fresh without hammering Traccar
	private readonly DEVICE_LIST_REFRESH_INTERVAL_MS = 1000 * 60 * 1;
	private cleanupIntervalTimer: NodeJS.Timeout;

	private constructor() {
		this.sessionStore = new Map();
		this.cleanupIntervalTimer = setInterval(() => this.cleanup(), 1000 * 60 * 60);
	}

	public static getInstance(): SessionCache {
		if (!SessionCache.instance) {
			SessionCache.instance = new SessionCache();
		}
		return SessionCache.instance;
	}

	public set(
		sessionId: string,
		sessionData: { user: SessionUser | null; authorizedDeviceIds?: number[] }
	): void {
		const now = Date.now();
		const hasDevices = sessionData.authorizedDeviceIds !== undefined;
		this.sessionStore.set(sessionId, {
			user: sessionData.user,
			timestamp: now,
			lastRefreshed: now,
			authorizedDeviceIds: sessionData.authorizedDeviceIds,
			devicesTimestamp: hasDevices ? now : undefined
		});
		logger.debug('CACHE SET', { sessionId, hasDevices });
	}

	public setDeviceIds(sessionId: string, deviceIds: number[]): void {
		const now = Date.now();
		const cached = this.sessionStore.get(sessionId);
		if (!cached) {
			this.sessionStore.set(sessionId, {
				user: null,
				timestamp: now,
				lastRefreshed: now,
				authorizedDeviceIds: deviceIds,
				devicesTimestamp: now
			});
			logger.debug('CACHE SET_DEVICES: new entry', { sessionId, count: deviceIds.length });
			return;
		}
		cached.authorizedDeviceIds = deviceIds;
		cached.devicesTimestamp = now;
		this.sessionStore.set(sessionId, { ...cached });
		logger.debug('CACHE SET_DEVICES: updated', { sessionId, count: deviceIds.length });
	}

	public get(
		sessionId: string,
		forceRefresh = false
	): {
		data: { user: SessionUser | null; authorizedDeviceIds?: number[] } | null;
		needsUserRefresh: boolean;
		needsDeviceRefresh: boolean;
	} {
		const cached = this.sessionStore.get(sessionId);

		if (!cached) {
			return { data: null, needsUserRefresh: true, needsDeviceRefresh: true };
		}

		const now = Date.now();
		if (now - cached.timestamp > this.SESSION_VALIDITY_TTL_MS) {
			this.sessionStore.delete(sessionId);
			return { data: null, needsUserRefresh: true, needsDeviceRefresh: true };
		}

		const needsUserRefresh =
			forceRefresh || now - cached.lastRefreshed > this.USER_DATA_REFRESH_INTERVAL_MS;
		const timeSinceDevices = cached.devicesTimestamp ? now - cached.devicesTimestamp : Infinity;
		const needsDeviceRefresh =
			forceRefresh ||
			!cached.devicesTimestamp ||
			timeSinceDevices > this.DEVICE_LIST_REFRESH_INTERVAL_MS;

		logger.debug('CACHE GET: hit', { sessionId, needsUserRefresh, needsDeviceRefresh });

		return {
			data: { user: cached.user, authorizedDeviceIds: cached.authorizedDeviceIds },
			needsUserRefresh,
			needsDeviceRefresh
		};
	}

	public delete(sessionId: string): void {
		this.sessionStore.delete(sessionId);
		logger.debug('CACHE DELETE', { sessionId });
	}

	private cleanup(): void {
		const now = Date.now();
		let expired = 0;
		for (const [id, session] of this.sessionStore.entries()) {
			if (now - session.timestamp > this.SESSION_VALIDITY_TTL_MS) {
				this.sessionStore.delete(id);
				expired++;
			}
		}
		if (expired > 0) logger.debug('CACHE cleanup', { expired, remaining: this.sessionStore.size });
	}
}

export const sessionCache = SessionCache.getInstance();
