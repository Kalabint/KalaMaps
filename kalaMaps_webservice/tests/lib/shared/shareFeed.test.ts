import { describe, expect, it } from 'vitest';
import { createSharePush, type ShareView } from '../../../src/lib/shared/shareFeed';
import type { PushEvent } from '../../../src/lib/shared/pushBus';
import type { PushLatestRow } from '../../../src/lib/shared/pushRelay';

const FROM = Date.parse('2025-01-01T10:00:00Z');
const TO = Date.parse('2025-01-01T11:00:00Z');

const position = (deviceId: number, fixTime: string) => ({
	id: 9,
	deviceId,
	fixTime,
	deviceTime: fixTime,
	serverTime: fixTime,
	latitude: 1.5,
	longitude: 2.5,
	speed: 10,
	course: 90,
	altitude: 400,
	accuracy: 5,
	attributes: { batteryLevel: 50 },
	valid: true
});

function harness(latest: string | null, speed = true, around: ShareView['around'] = []) {
	const sent: string[] = [];
	let listener: ((e: PushEvent) => void) | null = null;
	const rows: PushLatestRow[] = [
		{
			serverId: 'osmand',
			deviceId: 3,
			name: 'Invented',
			position: latest ? position(3, latest) : null
		}
	];
	const feed = createSharePush({
		serverId: 'osmand',
		deviceId: 3,
		subscribe: (l) => {
			listener = l;
			return () => (listener = null);
		},
		loadLatest: async () => rows,
		send: (f) => sent.push(f),
		view: () => ({ viewFromMs: FROM, viewToMs: TO, speed, around })
	});
	const emit = async (serverId: string, deviceId: number, fixTime: string) => {
		listener?.({ serverId, deviceId, positions: [position(deviceId, fixTime)] });
		await new Promise((r) => setTimeout(r, 0));
	};
	return { feed, sent, emit, listening: () => listener !== null };
}

describe('the live feed of a link to a device that sends straight here', () => {
	it('sends the newest fix and every later one as positions only', async () => {
		const h = harness('2025-01-01T10:05:00.000Z');
		await h.feed.start();
		await h.emit('osmand', 3, '2025-01-01T10:06:00.000Z');
		expect(h.sent.map((f) => JSON.parse(f))).toEqual(
			['2025-01-01T10:05:00.000Z', '2025-01-01T10:06:00.000Z'].map((fixTime) => ({
				positions: [
					{ fixTime, latitude: 1.5, longitude: 2.5, speed: 10, course: 90, altitude: 400 }
				]
			}))
		);
	});

	it('sends nothing of another device, another server or outside the window', async () => {
		const h = harness('2025-01-01T09:59:59.000Z');
		await h.feed.start();
		await h.emit('osmand', 4, '2025-01-01T10:06:00.000Z');
		await h.emit('other', 3, '2025-01-01T10:06:00.000Z');
		await h.emit('osmand', 3, '2025-01-01T11:00:01.000Z');
		expect(h.sent).toEqual([]);
	});

	it('leaves the speed out of every frame when the link does', async () => {
		const h = harness('2025-01-01T10:05:00.000Z', false);
		await h.feed.start();
		await h.emit('osmand', 3, '2025-01-01T10:06:00.000Z');
		expect(h.sent).toHaveLength(2);
		for (const f of h.sent) expect(f).not.toContain('speed');
	});

	it('sends nothing from inside the circle, the newest fix neither', async () => {
		const h = harness('2025-01-01T10:05:00.000Z', true, [{ lat: 1.5, lon: 2.5, radiusM: 150 }]);
		await h.feed.start();
		await h.emit('osmand', 3, '2025-01-01T10:06:00.000Z');
		expect(h.sent).toEqual([]);
	});

	it('stops listening when the socket goes', () => {
		const h = harness(null);
		h.feed.dispose();
		expect(h.listening()).toBe(false);
	});
});
