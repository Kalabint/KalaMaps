/**
 * Saved tuning exists only under `vite dev`, where the tuning panels are. In
 * production the baked-in defaults are authoritative: nothing is read from or
 * written to localStorage, so a browser's stale saved value cannot override them.
 */
export function readSavedTuning(key: string): Record<string, unknown> | null {
	if (!import.meta.env.DEV) return null;
	try {
		return JSON.parse(localStorage.getItem(key) ?? 'null');
	} catch {
		// Unreadable, or no storage (SSR).
		return null;
	}
}

export function writeSavedTuning(key: string, value: unknown): void {
	if (import.meta.env.DEV && typeof localStorage !== 'undefined')
		localStorage.setItem(key, JSON.stringify(value));
}
