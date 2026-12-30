import { describe, it, expect } from 'vitest';
import {
	checkComment,
	farEnough,
	fraction,
	imageType,
	scrub,
	strokePath,
	STROKES_MAX_CHARS
} from '$lib/shared/comments';

const META = {
	text: 'the button is hidden',
	strokes: [[[0.1, 0.2]]],
	page: '/map?zoom=12',
	version: 'v1.0.0+abc1234',
	view: { w: 360, h: 646, dpr: 3 },
	theme: 'dark',
	log: [{ at: '2026-01-01T00:00:00.000Z', kind: 'error', text: 'boom' }],
	shot: { w: 540, h: 969 }
};
const check = (change: Record<string, unknown>) =>
	checkComment(JSON.stringify({ ...META, ...change }));

describe('checkComment', () => {
	it('keeps a whole comment, with a picture or without', () => {
		expect(check({})).toEqual(META);
		expect(check({ shot: null })?.shot).toBeNull();
		expect(check({ text: '' })).toBeDefined();
		expect(check({ strokes: [] })).toBeDefined();
	});

	it('refuses what says nothing, is too large or has another shape', () => {
		for (const change of [
			{ text: ' ', strokes: [] },
			{ text: 'x'.repeat(2001) },
			{ strokes: [[]] },
			{ strokes: [[[1.5, 0]]] },
			{ strokes: [Array(STROKES_MAX_CHARS / 8).fill([0.5, 0.5])] },
			{ page: 'https://elsewhere.example/' },
			{ page: '//elsewhere.example/' },
			{ theme: 'pink' },
			{ view: { w: 0, h: 646, dpr: 3 } },
			{ log: Array(21).fill(META.log[0]) },
			{ log: [{ ...META.log[0], more: 1 }] },
			{ shot: { w: 1.5, h: 2 } },
			{ extra: true }
		])
			expect(check(change), JSON.stringify(change).slice(0, 80)).toBeUndefined();
		expect(checkComment('not json')).toBeUndefined();
		expect(checkComment('null')).toBeUndefined();
	});

	it('hides secrets in the page and in the log', () => {
		const kept = check({
			page: '/map?access_token=s3cret&zoom=3',
			log: [{ ...META.log[0], text: 'GET /tripshare/abc123/data 401' }]
		})!;
		expect(kept.page).toBe('/map?access_token=<hidden>&zoom=3');
		expect(kept.log[0].text).toBe('GET /tripshare/<token>/data 401');
	});
});

describe('scrub', () => {
	it('leaves ordinary addresses alone, and hides what a name gives away', () => {
		const url = '/statistics/review?device=traccar:7&from=2026-01-01&keyboard=1';
		expect(scrub(url)).toBe(url.replace('keyboard=1', 'keyboard=<hidden>'));
		expect(scrub('/map?lat=1.5&lon=2')).toBe('/map?lat=1.5&lon=2');
	});

	it('masks keys, passwords in addresses, bearers and web tokens', () => {
		expect(scrub('key kmk_abc-123 x')).toBe('key kmk_<key> x');
		expect(scrub('http://anna:pw@host/x')).toBe('http://host/x');
		expect(scrub('Authorization: Bearer abc.def')).toBe('Authorization: Bearer <hidden>');
		expect(scrub('t=eyJhbGci.eyJzdWIi.sig-_')).toBe('t=<token>');
	});
});

describe('paint geometry', () => {
	const box = { left: 10, top: 20, width: 200, height: 400 };

	it('keeps points as fractions of the picture, inside it', () => {
		expect(fraction(60, 120, box)).toEqual([0.25, 0.25]);
		expect(fraction(0, 900, box)).toEqual([0, 1]);
	});

	it('leaves out a point closer than 3 px', () => {
		expect(farEnough([0.5, 0.5], [0.51, 0.5], 200, 400)).toBe(false);
		expect(farEnough([0.5, 0.5], [0.5, 0.51], 200, 400)).toBe(true);
	});

	it('draws a single point as a dot', () => {
		expect(strokePath([[0.1, 0.2]])).toBe('M0.1,0.2h0L0.1,0.2');
	});
});

describe('imageType', () => {
	const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

	it('knows WebP and JPEG by their first bytes, and nothing else', () => {
		expect(imageType(bytes('RIFF....WEBPVP8 '))).toBe('image/webp');
		expect(imageType(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
		expect(imageType(bytes('<svg></svg>'))).toBeUndefined();
	});
});
