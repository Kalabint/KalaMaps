import type { PulseWidgetDef } from './types';
import { layoutToStore } from './layout';

export type SaveResult = { ok: true; stored: string[] | null } | { ok: false; error: string };

/**
 * PUTs a layout to /api/user/prefs: the default layout goes as null. What is sent is
 * decided before the request, so the caller keeps exactly that on success.
 */
export async function persistLayout(
	entries: readonly string[] | null,
	defs: readonly PulseWidgetDef[],
	fetchFn: typeof fetch = fetch
): Promise<SaveResult> {
	const stored = layoutToStore(entries, defs);
	try {
		const res = await fetchFn('/api/user/prefs', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ pulseWidgets: stored })
		});
		if (!res.ok) {
			const body = await res.json().catch(() => null);
			return { ok: false, error: body?.message ?? `HTTP ${res.status}` };
		}
		return { ok: true, stored };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
}
