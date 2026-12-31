import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadReviewTrack } from '$lib/picture/reviewLoad';
import { LAT_M } from './fixes';

const LAYERS = [
	{ minZoom: 0, maxZoom: 7, layerName: '2048m' },
	{ minZoom: 7, maxZoom: 11, layerName: '256m' },
	{ minZoom: 11, maxZoom: 24, layerName: '32m' }
];

/** An invented drive northwards, a point every `step` metres. */
const drive = (step: number) =>
	Array.from({ length: Math.floor(4000 / step) + 1 }, (_, i) => ({
		ts: 1_000_000 + i * step * 50,
		lng: 8,
		lat: 47 + i * step * LAT_M,
		speed: 70,
		course: 0,
		alt: 0
	}));

afterEach(() => vi.unstubAllGlobals());

async function load(detail: string) {
	const asked: URLSearchParams[] = [];
	vi.stubGlobal('fetch', async (url: string) => {
		const q = new URL(url, 'http://km.test').searchParams;
		asked.push(q);
		const first = asked.length === 1;
		return new Response(
			JSON.stringify({
				positions: drive(first ? 2000 : 100),
				metadata: { detail: first ? detail : '32m' }
			})
		);
	});
	const source = await loadReviewTrack({
		layers: LAYERS,
		ref: { serverId: 's', deviceId: 1 },
		from: new Date('2017-01-01T00:00:00Z'),
		to: new Date('2026-12-31T00:00:00Z'),
		signal: new AbortController().signal,
		onLines: () => {}
	});
	return { source, asked };
}

describe('a review’s track', () => {
	it('gives a picture of a small frame the finer points of it, on their grid', async () => {
		const { source, asked } = await load('2048m');
		expect(source.base.ways[0]).toHaveLength(3);
		expect(asked[0].get('bbox')).toBe('-180,-85,180,85');
		const framed = await source.frame([
			[7.99, 46.99],
			[8.01, 47.05]
		]);
		expect(asked).toHaveLength(2);
		expect(asked[1].get('bbox')).not.toBe(asked[0].get('bbox'));
		expect(framed.ways[0]).toHaveLength(41);
		expect(framed.cell).toBe(32);
	});

	it('reads nothing again for a frame the skeleton is fine enough for', async () => {
		const { source, asked } = await load('2048m');
		const framed = await source.frame([
			[0, 40],
			[30, 55]
		]);
		expect(asked).toHaveLength(1);
		expect(framed.cell).toBe(2048);
		expect(framed.ways).toEqual(source.base.ways);
	});
});
