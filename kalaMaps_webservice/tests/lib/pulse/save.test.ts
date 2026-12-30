import { describe, it, expect, vi } from 'vitest';
import { persistLayout } from '$lib/components/pulse/save';
import { WIDGET_DEFS } from '$lib/components/pulse/registry';
import { moveWidget } from '$lib/components/pulse/layout';

const ok = () => vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
const sent = (f: ReturnType<typeof ok>) => JSON.parse(f.mock.calls[0][1].body).pulseWidgets;

describe('persistLayout (Done, the header Edit toggle and Reset to default)', () => {
	it('Reset to default: a null draft is saved as null', async () => {
		const f = ok();
		expect(await persistLayout(null, WIDGET_DEFS, f)).toEqual({ ok: true, stored: null });
		expect(f.mock.calls[0][0]).toBe('/api/user/prefs');
		expect(f.mock.calls[0][1].method).toBe('PUT');
		expect(sent(f)).toBeNull();
	});
	it('saves an edited layout as its list and keeps exactly what it sent', async () => {
		const f = ok();
		const draft = moveWidget(null, WIDGET_DEFS, 'records', -1);
		const r = await persistLayout(draft, WIDGET_DEFS, f);
		expect(r).toEqual({ ok: true, stored: draft });
		expect(sent(f)).toEqual(draft);
	});
	it('a draft equal to the default goes as null', async () => {
		const f = ok();
		await persistLayout(moveWidget(null, WIDGET_DEFS, 'pulse-hero', -1), WIDGET_DEFS, f);
		expect(sent(f)).toBeNull();
	});
	it('a failed save returns the server message, or the status, and stores nothing', async () => {
		const bad = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ message: 'Invalid pulseWidgets' }) });
		expect(await persistLayout(null, WIDGET_DEFS, bad)).toEqual({ ok: false, error: 'Invalid pulseWidgets' });
		const nobody = vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => { throw new Error('x'); } });
		expect(await persistLayout(null, WIDGET_DEFS, nobody)).toEqual({ ok: false, error: 'HTTP 502' });
		const down = vi.fn().mockRejectedValue(new Error('offline'));
		expect(await persistLayout(null, WIDGET_DEFS, down)).toEqual({ ok: false, error: 'offline' });
	});
});
