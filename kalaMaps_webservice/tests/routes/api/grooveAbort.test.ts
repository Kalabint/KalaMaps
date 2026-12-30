import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A groove request whose browser has gone must stop its query. event.request.signal
// is spent once the body has been read, so the route cancels through clientGone:
// the socket closing is what aborts the read.
const m = vi.hoisted(() => ({
	queryAnchorPasses: vi.fn(),
	requireDeviceParam: vi.fn()
}));

vi.mock('$lib/server/storage/groove', () => ({ queryAnchorPasses: m.queryAnchorPasses }));
vi.mock('$lib/server/security/permissions', () => ({ requireDeviceParam: m.requireDeviceParam }));

import { POST } from '../../../src/routes/(protected)/api/groove/+server';

const ANCHORS = [
	{ m: 0, t: 1767580800000, lon: 8.5, lat: 47.3, h: 90 },
	{ m: 200, t: 1767580820000, lon: 8.5025, lat: 47.3, h: 90 }
];

function event(socket: EventEmitter, readBody: () => Promise<unknown>) {
	return {
		locals: {},
		url: new URL('http://localhost/api/groove?device=alpha:7'),
		platform: { req: { socket } },
		request: { json: readBody }
	} as never;
}

/** A body that reads as `value`, or rejects with it when it is an Error. */
const reads = (value: unknown) => async () => {
	if (value instanceof Error) throw value;
	return value;
};

/** The signal the route handed the query. */
const signalOf = () => m.queryAnchorPasses.mock.calls[0][4] as AbortSignal;

beforeEach(() => {
	vi.clearAllMocks();
	m.requireDeviceParam.mockResolvedValue({ serverId: 'alpha', deviceId: 7 });
	m.queryAnchorPasses.mockResolvedValue([]);
});

describe('groove request abort', () => {
	it('hands the query a signal that aborts when the socket closes', async () => {
		const socket = new EventEmitter();
		m.queryAnchorPasses.mockImplementation(async () => {
			expect(socket.listenerCount('close')).toBe(1);
			expect(signalOf().aborted).toBe(false);
			socket.emit('close');
			expect(signalOf().aborted).toBe(true);
			return [];
		});
		const res = await POST(event(socket, reads({ anchors: ANCHORS })));
		expect(m.queryAnchorPasses).toHaveBeenCalledTimes(1);
		expect(m.queryAnchorPasses.mock.calls[0].slice(0, 2)).toEqual(['alpha', 7]);
		expect(res.status).toBe(200);
	});

	it('answers 499 when the cancelled query rejects', async () => {
		const socket = new EventEmitter();
		m.queryAnchorPasses.mockImplementation(async () => {
			socket.emit('close');
			throw new DOMException('Aborted', 'AbortError');
		});
		const res = await POST(event(socket, reads({ anchors: ANCHORS })));
		expect(res.status).toBe(499);
		expect(signalOf().aborted).toBe(true);
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('lets a real failure through and drops the socket listener', async () => {
		const socket = new EventEmitter();
		m.queryAnchorPasses.mockRejectedValue(new Error('boom'));
		await expect(POST(event(socket, reads({ anchors: ANCHORS })))).rejects.toThrow('boom');
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('answers 400 on a body that is not JSON, with the client still there', async () => {
		const socket = new EventEmitter();
		await expect(POST(event(socket, reads(new SyntaxError('bad json'))))).rejects.toMatchObject({
			status: 400
		});
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('answers 499 when the cancel broke the body read, not 400', async () => {
		const socket = new EventEmitter();
		const res = await POST(
			event(socket, async () => {
				socket.emit('close');
				throw new SyntaxError('bad json');
			})
		);
		expect(res.status).toBe(499);
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('asks for nothing on a drive of one anchor and leaves no listener', async () => {
		const socket = new EventEmitter();
		const res = await POST(event(socket, reads({ anchors: [ANCHORS[0]] })));
		expect(m.queryAnchorPasses).not.toHaveBeenCalled();
		expect(res.status).toBe(200);
		expect(socket.listenerCount('close')).toBe(0);
	});
});

describe('groove departed', () => {
	it('takes a boolean or nothing', async () => {
		for (const departed of [undefined, true, false]) {
			const res = await POST(event(new EventEmitter(), reads({ anchors: ANCHORS, departed })));
			expect(res.status).toBe(200);
		}
	});

	it('answers 400 on anything else, without reading', async () => {
		for (const departed of [null, 1, 'true']) {
			await expect(
				POST(event(new EventEmitter(), reads({ anchors: ANCHORS, departed })))
			).rejects.toMatchObject({ status: 400 });
		}
		expect(m.queryAnchorPasses).not.toHaveBeenCalled();
	});
});
