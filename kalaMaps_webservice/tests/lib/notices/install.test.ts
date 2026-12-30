import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { installNotices, isSessionExpiredSignal } from '$lib/notices/install';
import { activeNotice, clearNotice } from '$lib/notices/store';
import { websocket_connection_lost } from '$lib/stores/shared';

const ORIGIN = 'http://localhost:3000';

describe('isSessionExpiredSignal', () => {
	it('matches a same-origin /api 401 (relative url)', () => {
		expect(isSessionExpiredSignal('/api/devices', 401, ORIGIN)).toBe(true);
	});

	it('matches a same-origin /api 401 (absolute url)', () => {
		expect(isSessionExpiredSignal(`${ORIGIN}/api/v1/mvt/10/1/2.mvt`, 401, ORIGIN)).toBe(true);
	});

	it('matches a Request object', () => {
		expect(isSessionExpiredSignal(new Request(`${ORIGIN}/api/live-bridge`), 401, ORIGIN)).toBe(
			true
		);
	});

	it('matches a URL object', () => {
		expect(isSessionExpiredSignal(new URL(`${ORIGIN}/api/devices`), 401, ORIGIN)).toBe(true);
	});

	it('ignores non-401 statuses', () => {
		expect(isSessionExpiredSignal('/api/devices', 200, ORIGIN)).toBe(false);
		expect(isSessionExpiredSignal('/api/devices', 503, ORIGIN)).toBe(false);
		expect(isSessionExpiredSignal('/api/devices', 403, ORIGIN)).toBe(false);
	});

	it('ignores 401s outside /api/ (page navs redirect instead)', () => {
		expect(isSessionExpiredSignal('/map', 401, ORIGIN)).toBe(false);
	});

	it('ignores cross-origin /api 401s (external services)', () => {
		expect(isSessionExpiredSignal('https://router.example.com/api/route', 401, ORIGIN)).toBe(
			false
		);
	});
});

const socket = vi.hoisted(() => ({ suspendTRCWebSocket: vi.fn(), resumeTRCWebSocket: vi.fn() }));
vi.mock('$lib/utils/live/traccar_ws', () => socket);

describe('installNotices', () => {
	beforeEach(() => {
		delete (window as unknown as Record<string, unknown>).__kmNoticesInstalled;
		clearNotice('session-expired');
		clearNotice('ws-connection');
		websocket_connection_lost.set(false);
	});

	function stubFetch(status: number) {
		const stub = vi.fn(async () => new Response(null, { status }));
		window.fetch = stub as unknown as typeof window.fetch;
		return stub;
	}

	it('raises the blocking session notice on a same-origin /api 401', async () => {
		const stub = stubFetch(401);
		installNotices();
		const res = await window.fetch('/api/devices');
		expect(res.status).toBe(401); // observer: response passes through untouched
		expect(stub).toHaveBeenCalledOnce();
		const notice = get(activeNotice);
		expect(notice?.id).toBe('session-expired');
		expect(notice?.severity).toBe('blocking');
		expect(notice?.action?.href).toContain('/?redirect=');
	});

	it('stays quiet on /api 200s and non-api 401s', async () => {
		stubFetch(200);
		installNotices();
		await window.fetch('/api/devices');
		expect(get(activeNotice)).toBeNull();
	});

	it('clears the session notice once a same-origin /api call succeeds again', async () => {
		// SPA logout->login keeps the store alive; the notice must self-heal.
		let status = 401;
		window.fetch = vi.fn(
			async () => new Response(null, { status })
		) as unknown as typeof window.fetch;
		installNotices();
		await window.fetch('/api/devices');
		expect(get(activeNotice)?.id).toBe('session-expired');
		status = 200; // session valid again (re-login)
		await window.fetch('/api/devices');
		expect(get(activeNotice)).toBeNull();
	});

	it('does not clear the session notice on successful cross-origin calls', async () => {
		let status = 401;
		window.fetch = vi.fn(
			async () => new Response(null, { status })
		) as unknown as typeof window.fetch;
		installNotices();
		await window.fetch('/api/devices');
		expect(get(activeNotice)?.id).toBe('session-expired');
		status = 200;
		await window.fetch('https://router.example.com/api/route');
		expect(get(activeNotice)?.id).toBe('session-expired');
	});

	it('closes the live socket with the notice and opens it when the notice clears', async () => {
		socket.suspendTRCWebSocket.mockClear();
		socket.resumeTRCWebSocket.mockClear();
		let status = 401;
		window.fetch = vi.fn(
			async () => new Response(null, { status })
		) as unknown as typeof window.fetch;
		installNotices();
		await window.fetch('/api/devices');
		expect(socket.suspendTRCWebSocket).toHaveBeenCalledOnce();
		expect(socket.resumeTRCWebSocket).not.toHaveBeenCalled();
		status = 200;
		await window.fetch('/api/devices');
		expect(socket.resumeTRCWebSocket).toHaveBeenCalledOnce();
	});

	it('is idempotent — a second install does not re-wrap fetch', () => {
		stubFetch(200);
		installNotices();
		const wrapped = window.fetch;
		installNotices();
		expect(window.fetch).toBe(wrapped);
	});

	it('mirrors the WS store: closed raises degraded, open clears it', () => {
		stubFetch(200);
		installNotices();
		websocket_connection_lost.set(true);
		expect(get(activeNotice)?.id).toBe('ws-connection');
		expect(get(activeNotice)?.severity).toBe('degraded');
		websocket_connection_lost.set(false);
		expect(get(activeNotice)).toBeNull();
	});

	it('blocking session notice outranks the WS notice', async () => {
		stubFetch(401);
		installNotices();
		websocket_connection_lost.set(true); // session death also kills the relay socket
		await window.fetch('/api/devices');
		expect(get(activeNotice)?.id).toBe('session-expired');
	});
});
