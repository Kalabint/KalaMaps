/** The hook's gzip over a pulled answer: nothing piles up, and dropping it ends the source. */
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({
	ensureSchema: vi.fn(),
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn(),
	kmTransaction: vi.fn()
}));
vi.mock('$lib/server/devicePoller', () => ({ startDevicePoller: vi.fn(), DEVICE_POLL_S: 30 }));
vi.mock('$lib/server/devicePoints', () => ({ devicePoints: vi.fn() }));
// The second of hooks.server's sequence is its gzip, taken alone.
vi.mock('@sveltejs/kit/hooks', () => ({ sequence: (...h: unknown[]) => h[1] }));

import { handle } from '../../../src/hooks.server';
import { pulledStream } from '$lib/server/observations';

/** A source of `count` chunks of one window's size, and what became of it. */
function source(count: number) {
	const state = { made: 0, returned: false, done: vi.fn(), sent: '' };
	async function* chunks() {
		try {
			while (state.made < count) {
				state.made++;
				// as poorly compressible as a chunk can be, so the step's buffer fills
				const chunk = `${randomBytes(600_000).toString('base64')}\n`;
				if (count < 10) state.sent += chunk;
				yield chunk;
			}
		} finally {
			state.returned = true;
		}
	}
	const gone = new AbortController();
	const body = pulledStream(chunks(), gone.signal, state.done);
	return { state, gone, body };
}

async function compressed(body: ReadableStream<Uint8Array>) {
	const request = new Request('http://192.0.2.10:27155/api/observations', {
		headers: { 'accept-encoding': 'gzip' }
	});
	const res = await handle({
		event: { request } as never,
		resolve: async () =>
			new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } })
	});
	expect(res.headers.get('content-encoding')).toBe('gzip');
	return res;
}

const settle = () => new Promise((r) => setTimeout(r, 300));

describe('gzip over the observations', () => {
	it('gives the same text back', async () => {
		const { state, body } = source(3);
		const res = await compressed(body);
		const got = gunzipSync(Buffer.from(await res.arrayBuffer())).toString();
		expect(got).toBe(state.sent);
		expect(state.done).toHaveBeenCalledTimes(1);
	});

	it('reads no further than its buffer while the client takes nothing', async () => {
		const { state, body } = source(1000);
		const reader = (await compressed(body)).body!.getReader();
		await settle();
		const unread = state.made;
		expect(unread).toBeLessThanOrEqual(3);
		await reader.read();
		await settle();
		expect(state.made).toBeLessThanOrEqual(unread + 1);
		await reader.cancel();
	});

	it('ends the source when the answer is dropped', async () => {
		const { state, body } = source(1000);
		const reader = (await compressed(body)).body!.getReader();
		await reader.read();
		await reader.cancel();
		await settle();
		expect(state.done).toHaveBeenCalledTimes(1);
		expect(state.returned).toBe(true);
		const made = state.made;
		await settle();
		expect(state.made).toBe(made);
	});

	it('frees the hold at once when the client goes', async () => {
		const { state, gone, body } = source(1000);
		const reader = (await compressed(body)).body!.getReader();
		await reader.read();
		gone.abort();
		expect(state.done).toHaveBeenCalledTimes(1);
		await reader.cancel();
	});
});
