import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render } from '@testing-library/svelte';
import FlyByPanel from '$lib/components/insights/FlyByPanel.svelte';
import type { Corridor } from '$lib/components/insights/flyby';
import { DEFAULT_SPEED_MARKS } from '$lib/shared/speedMarks';

vi.mock('$lib/theme', async (original) => ({
	...(await original<typeof import('$lib/theme')>()),
	cssColour: (name: string) => name
}));

type Op = { op: string; args: unknown[]; stroke: string };
let ops: Op[] = [];

/** A 2D context that records its calls; text is 6 px per character. */
function recorder(): CanvasRenderingContext2D {
	const state: Record<string, unknown> = {};
	return new Proxy(state, {
		get: (s, op: string) =>
			op in s
				? s[op]
				: (...args: unknown[]) => {
						ops.push({ op, args, stroke: String(s.strokeStyle) });
						return op === 'measureText' ? { width: String(args[0]).length * 6 } : undefined;
					},
		set: (s, k: string, v) => ((s[k] = v), true)
	}) as unknown as CanvasRenderingContext2D;
}

beforeAll(() => {
	const ctx = recorder();
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
});
afterAll(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

/** Plot of a panel 260 px high: 40 px above it, 26 px below. */
const PLOT = { left: 46, top: 40, h: 260 - 40 - 26 };

/** The full-width lines and the numbers right of the plot, for an axis up to topKmh. */
async function drawn(topKmh: number) {
	ops = [];
	const none = new Float32Array(1);
	const corridor = {
		grid: { values: none, nCols: 1, nRows: 95 },
		stats: { p10: none, p50: none, p90: none, n: new Int32Array(1), cdf: [null] },
		colM: 20,
		routeKm: 10,
		topKmh
	} as unknown as Corridor;
	const { unmount } = render(FlyByPanel, {
		props: { corridor, positionKm: null, mode: 'whole', speedMarks: DEFAULT_SPEED_MARKS }
	});
	await vi.waitFor(() => expect(ops.some((o) => o.op === 'fillText')).toBe(true));
	unmount();
	const right = 300 - 26;
	const lines = ops.filter(
		(o, i) =>
			o.op === 'lineTo' &&
			(o.args[0] as number) > right &&
			ops[i - 1].op === 'moveTo' &&
			ops[i - 1].args[0] === PLOT.left &&
			ops[i - 1].args[1] === o.args[1]
	);
	const numbers = ops.filter((o) => o.op === 'fillText' && (o.args[1] as number) > right);
	return {
		y: lines.map((o) => o.args[1] as number),
		text: numbers.map((o) => o.args[0]),
		textY: numbers.map((o) => o.args[2] as number)
	};
}

describe('FlyByPanel speed marks', () => {
	it('marks 50, 80 and 120 at their height on the speed axis', async () => {
		const { y, text, textY } = await drawn(140);
		expect(text).toEqual(['50', '80', '120']);
		expect(textY).toEqual(y);
		[50, 80, 120].forEach((v, i) =>
			expect(Math.abs(y[i] - (PLOT.top + PLOT.h * (1 - v / 140)))).toBeLessThanOrEqual(1)
		);
	});

	it('leaves out a speed the axis does not reach', async () => {
		expect((await drawn(90)).text).toEqual(['50', '80']);
		expect((await drawn(40)).text).toEqual([]);
	});

	it('leaves the top of the axis to its own number', async () => {
		expect((await drawn(80)).text).toEqual(['50']);
	});
});
