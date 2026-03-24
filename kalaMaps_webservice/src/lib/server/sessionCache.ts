import type { AuthResponse } from '$lib/types';
import { logger } from '$lib/logger';

interface CachedSession {
	validationResult: AuthResponse;
	timestamp: number; // When the session object itself was created/validated
	lastRefreshed: number; // When the user data (/session) was last fetched
	lastPath?: string;
	authorizedDeviceIds?: number[]; // Added: List of device IDs
	devicesTimestamp?: number; // Added: Timestamp for when device list was fetched
}

class SessionCache {
	private sessionStore: Map<string, CachedSession>;
	private static instance: SessionCache;
	private readonly SESSION_VALIDITY_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
	private readonly USER_DATA_REFRESH_INTERVAL_MS = 1000 * 60 * 30; // 30 minutes
	private readonly DEVICE_LIST_REFRESH_INTERVAL_MS = 1000 * 60 * 1; // 1 minute (MVT authorization)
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

	// Updated Set method
	public set(
		sessionId: string,
		sessionData: { user: any; authorizedDeviceIds?: number[] },
		path?: string
	): void {
		const now = Date.now();
		// Assume AuthResponse structure for validationResult
		const validationResult: AuthResponse = {
			success: true, // Assuming set is only called on success
			data: sessionData.user, // User data
			message: 'Cached session' // Or derive from input if needed
		};

		const hasDeviceData = sessionData.authorizedDeviceIds !== undefined;

		logger.debug('CACHE SET', {
			sessionId,
			path,
			timestamp: now,
			lastRefreshed: now,
			devicesTimestamp: hasDeviceData ? now : undefined, // Set devices timestamp if data provided
			hasUserData: !!sessionData.user,
			hasDeviceData
		});

		this.sessionStore.set(sessionId, {
			validationResult,
			timestamp: now, // Session creation/validation time
			lastRefreshed: now, // User data refresh time
			lastPath: path,
			authorizedDeviceIds: sessionData.authorizedDeviceIds, // Store device IDs if provided
			devicesTimestamp: hasDeviceData ? now : undefined // Store timestamp if provided
		});
	}

	// Added: Method to specifically update device IDs
	public setDeviceIds(sessionId: string, deviceIds: number[]): void {
		const cached = this.sessionStore.get(sessionId);
		const now = Date.now();
		
		if (!cached) {
			logger.info('CACHE SET_DEVICES: Session not found, creating new cache entry', { sessionId });
			// Auto-create cache entry with minimal data
			const validationResult: AuthResponse = {
				success: true,
				data: null, // User data not available yet
				message: 'Auto-created for device IDs'
			};
			
			this.sessionStore.set(sessionId, {
				validationResult,
				timestamp: now,
				lastRefreshed: now,
				authorizedDeviceIds: deviceIds,
				devicesTimestamp: now
			});
			
			logger.debug('CACHE SET_DEVICES: Created new cache entry with device IDs', {
				sessionId,
				count: deviceIds.length,
				timestamp: now
			});
			return;
		}
		
		// Update existing cache entry
		cached.authorizedDeviceIds = deviceIds;
		cached.devicesTimestamp = now;
		this.sessionStore.set(sessionId, { ...cached });
		logger.debug('CACHE SET_DEVICES: Updated device IDs in existing cache', {
			sessionId,
			count: deviceIds.length,
			timestamp: now
		});
	}

	// Updated Get method
	public get(
		sessionId: string,
		forceRefresh: boolean = false
	): {
		data: { user: any; authorizedDeviceIds?: number[] } | null; // Return combined structure
		needsUserRefresh: boolean;
		needsDeviceRefresh: boolean;
		lastPath?: string;
	} {
		const cached = this.sessionStore.get(sessionId);

		if (!cached) {
			logger.debug('CACHE GET: Miss', { sessionId });
			return { data: null, needsUserRefresh: true, needsDeviceRefresh: true };
		}

		const now = Date.now();
		const sessionExpired = now - cached.timestamp > this.SESSION_VALIDITY_TTL_MS;
		if (sessionExpired) {
			logger.debug('CACHE GET: Session Expired', { sessionId });
			this.sessionStore.delete(sessionId);
			return { data: null, needsUserRefresh: true, needsDeviceRefresh: true };
		}

		const timeSinceUserRefresh = now - cached.lastRefreshed;
		const userRefreshNeeded = forceRefresh || timeSinceUserRefresh > this.USER_DATA_REFRESH_INTERVAL_MS;

		const timeSinceDeviceRefresh = cached.devicesTimestamp
			? now - cached.devicesTimestamp
			: Infinity;
		const deviceRefreshNeeded =
			forceRefresh ||
			!cached.devicesTimestamp ||
			timeSinceDeviceRefresh > this.DEVICE_LIST_REFRESH_INTERVAL_MS;

		// Combine user data and device IDs for return
		const returnData = {
			user: cached.validationResult.data,
			authorizedDeviceIds: cached.authorizedDeviceIds
		};

		logger.debug('CACHE GET: Hit', {
			sessionId,
			needsUserRefresh: userRefreshNeeded,
			needsDeviceRefresh: deviceRefreshNeeded,
			hasUserData: !!returnData.user,
			hasDeviceData: returnData.authorizedDeviceIds !== undefined,
			lastPath: cached.lastPath
		});

		return {
			data: returnData,
			needsUserRefresh: userRefreshNeeded,
			needsDeviceRefresh: deviceRefreshNeeded,
			lastPath: cached.lastPath
		};
	}

	// Keep other methods (updateLastRefreshed - maybe remove/adapt?, delete, clear, cleanup, destroy, setPath)
	// Let's adapt updateLastRefreshed
	public updateUserRefreshed(sessionId: string, userData: any): void {
		const cached = this.sessionStore.get(sessionId);
		if (cached) {
			cached.lastRefreshed = Date.now();
			cached.validationResult = { ...cached.validationResult, data: userData }; // Update user data too
			this.sessionStore.set(sessionId, cached);
			logger.debug('CACHE UPDATE_USER_REFRESHED', { sessionId });
		}
	}

	// Delete, clear, cleanup, destroy remain mostly the same
	public delete(sessionId: string): void {
		logger.debug('Deleting cached session', { sessionId });
		this.sessionStore.delete(sessionId);
	}

	public clear(): void {
		logger.debug('Clearing entire session cache');
		this.sessionStore.clear();
	}

	private cleanup(): void {
		const now = Date.now();
		let expiredCount = 0;

		for (const [sessionId, session] of this.sessionStore.entries()) {
			if (now - session.timestamp > this.SESSION_VALIDITY_TTL_MS) {
				this.sessionStore.delete(sessionId);
				expiredCount++;
			}
		}

		if (expiredCount > 0) {
			logger.debug('Cleaned up expired sessions', {
				expiredCount,
				remainingCount: this.sessionStore.size
			});
		}
	}

	public destroy(): void {
		if (this.cleanupIntervalTimer) {
			clearInterval(this.cleanupIntervalTimer);
		}
		this.clear();
	}

	// setPath remains the same
	public setPath(sessionId: string, newPath: string): boolean {
		const cached = this.sessionStore.get(sessionId);
		if (!cached) {
			logger.warn('CACHE SETPATH: No cache entry found', { sessionId });
			return false;
		}
		const pathChanged = cached.lastPath !== newPath;
		if (pathChanged) {
			cached.lastPath = newPath;
			this.sessionStore.set(sessionId, { ...cached });
			logger.debug('CACHE SETPATH: Path updated in cache', { sessionId, newPath });
			return true;
		}
		return false;
	}
}

export const sessionCache = SessionCache.getInstance();
