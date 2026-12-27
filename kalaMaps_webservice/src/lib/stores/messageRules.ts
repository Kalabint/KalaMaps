/**
 * The session user's message rules and the targets by name, as /api/messages/rules
 * lists them: read when the first surface asks, emptied when the last one has gone,
 * so that another account never sees them.
 */
import { writable } from 'svelte/store';
import type { RulePatch, RuleView, TargetView } from '$lib/utils/messages';

export interface RuleData {
	rules: RuleView[];
	targets: TargetView[];
}

/** null until the first answer. */
const data = writable<RuleData | null>(null, () => {
	void loadRules();
	return () => data.set(null);
});

export const messageRules = { subscribe: data.subscribe };

export async function loadRules(): Promise<void> {
	try {
		const res = await fetch('/api/messages/rules', { cache: 'no-store' });
		if (!res.ok) return;
		const body: Partial<RuleData> = await res.json();
		if (Array.isArray(body.rules) && Array.isArray(body.targets)) data.set(body as RuleData);
	} catch {
		/* the list held stays */
	}
}

async function send(method: string, url: string, body?: object): Promise<void> {
	const res = await fetch(url, {
		method,
		headers: body && { 'content-type': 'application/json' },
		body: body && JSON.stringify(body)
	});
	if (!res.ok) {
		const e = (await res.json().catch(() => null)) as { message?: string } | null;
		throw new Error(e?.message ?? `HTTP ${res.status}`);
	}
	await loadRules();
}

export const makeRule = (rule: {
	serverId: string;
	deviceId: number;
	kind: string;
	targetId: number;
	placeId?: number;
	hours?: number;
	percent?: number;
}) =>
	send('POST', '/api/messages/rules', {
		...rule,
		tz: Intl.DateTimeFormat().resolvedOptions().timeZone
	});

export const changeRule = (id: number, patch: RulePatch) =>
	send('PATCH', `/api/messages/rules/${id}`, patch);

export const removeRule = (id: number) => send('DELETE', `/api/messages/rules/${id}`);

const TARGET_KEY = 'km-message-target';

/** The target picked last, else the first. */
export function preferredTarget(targets: readonly TargetView[]): number | null {
	const last = typeof localStorage === 'undefined' ? 0 : Number(localStorage.getItem(TARGET_KEY));
	return (targets.find((t) => t.id === last) ?? targets[0])?.id ?? null;
}

export function keepTarget(id: number): void {
	localStorage.setItem(TARGET_KEY, String(id));
}
