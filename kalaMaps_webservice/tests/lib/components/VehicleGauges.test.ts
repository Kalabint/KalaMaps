import { describe, it, expect, beforeEach } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
import { followDevice, LiveData } from '$lib/stores/shared';
import { turboHex } from '$lib/utils/colormap';

beforeEach(() => {
	window.innerWidth = 1200;
	followDevice.set(null);
	LiveData.set({ devices: {}, positions: {}, events: [] });
});

const el = (root: Element, selector: string) => root.querySelector<SVGElement>(selector)!;

/** What a dial draws, read from the page. */
function dial(root: Element, id: 'speed-gauge' | 'rpm-gauge') {
	const gauge = el(root, `#${id}`);
	if (!gauge.querySelector('svg')) return null;
	const arc = el(gauge, '.arc');
	const [text, label, min, max] = [...gauge.querySelectorAll('text')].map((t) => t.textContent);
	return {
		text,
		label,
		min,
		max,
		// the share of the half circle the arc covers
		share: 1 - Number(arc.style.getPropertyValue('--offset')),
		angle: parseFloat(el(gauge, '.needle').style.getPropertyValue('--angle')),
		color: arc.style.stroke
	};
}

const shown = (root: Element, id: string) => !el(root, `#${id}`).classList.contains('away');

async function replay(speed: number, rpm: number | null = null) {
	const view = render(VehicleGauges, { speed, rpm, ignition: true });
	await tick();
	return view;
}

describe('VehicleGauges drawing', () => {
	it('draws the rounded speed and the rpm on their scales', async () => {
		const { container } = await replay(96.4, 1500);
		expect(dial(container, 'speed-gauge')).toMatchObject({
			text: '96 km/h',
			label: 'km/h',
			min: '0',
			max: '200'
		});
		expect(dial(container, 'speed-gauge')!.share).toBeCloseTo(0.48);
		expect(dial(container, 'speed-gauge')!.angle).toBeCloseTo(86.4);
		expect(dial(container, 'rpm-gauge')).toMatchObject({
			text: '1500',
			label: '',
			min: '0',
			max: '6000',
			share: 0.25,
			angle: 45
		});
	});

	it('gives a speed on a sector limit the lower sector, in percent of the scale', async () => {
		const { container, rerender } = await replay(0);
		// [km/h, sector]: 100 km/h is exactly 50 %; 14 km/h comes out a hair above 7 %
		for (const [kmh, sector] of [
			[0, 0],
			[100, 49],
			[101, 50],
			[14, 7],
			[200, 99]
		]) {
			await rerender({ speed: kmh });
			expect(dial(container, 'speed-gauge')!.color).toBe(turboHex(sector / 100));
		}
	});

	it('gives an rpm on a sector limit the lower sector, in revolutions', async () => {
		const { container, rerender } = await replay(0, 0);
		for (const [rpm, color] of [
			[0, '#66cc66'],
			[2000, '#66cc66'],
			[2001, '#99cc66'],
			[5500, '#ff9900'],
			[5501, '#ff0000']
		] as const) {
			await rerender({ rpm });
			expect(dial(container, 'rpm-gauge')!.color).toBe(color);
		}
	});

	it('stops arc, needle and colour at the ends of the scale but prints the reading', async () => {
		const { container, rerender } = await replay(230, 6500);
		expect(dial(container, 'speed-gauge')).toMatchObject({
			text: '230 km/h',
			share: 1,
			angle: 180
		});
		expect(dial(container, 'speed-gauge')!.color).toBe(turboHex(0.99));
		expect(dial(container, 'rpm-gauge')).toMatchObject({ text: '6500', share: 1, angle: 180 });
		expect(dial(container, 'rpm-gauge')!.color).toBe('#ff0000');

		await rerender({ speed: -5, rpm: -50.4 });
		expect(dial(container, 'speed-gauge')).toMatchObject({ text: '-5 km/h', share: 0, angle: 0 });
		expect(dial(container, 'speed-gauge')!.color).toBe(turboHex(0));
		expect(dial(container, 'rpm-gauge')).toMatchObject({ text: '-50', share: 0, angle: 0 });
		expect(dial(container, 'rpm-gauge')!.color).toBe('#66cc66');
	});

	it('writes nothing to the page for an unchanged value', async () => {
		const { container, rerender } = await replay(96.4, 2500);
		const writes: MutationRecord[] = [];
		const seen = new MutationObserver((records) => writes.push(...records));
		seen.observe(container, {
			subtree: true,
			childList: true,
			attributes: true,
			characterData: true
		});
		await rerender({ speed: 96.2, rpm: 2500 }); // rounds to the same 96
		expect(writes).toEqual([]);
		await rerender({ speed: 97.6 });
		expect(writes.length).toBeGreaterThan(0);
		expect(dial(container, 'speed-gauge')!.text).toBe('98 km/h');
		seen.disconnect();
	});
});

describe('VehicleGauges visibility', () => {
	it('shows rpm only with a wide screen, the ignition on and a reading', async () => {
		const { container, rerender } = await replay(50, 2400);
		expect(shown(container, 'rpm-gauge')).toBe(true);

		await rerender({ ignition: false, rpm: 800 });
		expect(shown(container, 'rpm-gauge')).toBe(false);
		expect(dial(container, 'rpm-gauge')!.text).toBe('2400');

		await rerender({ ignition: true });
		expect(shown(container, 'rpm-gauge')).toBe(true);
		expect(dial(container, 'rpm-gauge')!.text).toBe('800');

		await rerender({ rpm: null });
		expect(shown(container, 'rpm-gauge')).toBe(false);

		await rerender({ rpm: 900 });
		window.innerWidth = 800;
		window.dispatchEvent(new Event('resize'));
		await tick();
		expect(shown(container, 'rpm-gauge')).toBe(false);
		expect(dial(container, 'speed-gauge')!.text).toBe('50 km/h');
	});

	it('follows the followed device live and clears the dials when following stops', async () => {
		const { container } = render(VehicleGauges);
		await tick();
		expect(el(container, '.gauges').classList.contains('hidden')).toBe(true);
		expect(dial(container, 'speed-gauge')).toBeNull();

		followDevice.set('7');
		LiveData.set({
			positions: { 7: { speed: 10, attributes: { ignition: true, io36: 3500 } } }
		} as never);
		await tick();
		expect(el(container, '.gauges').classList.contains('hidden')).toBe(false);
		expect(dial(container, 'speed-gauge')!.text).toBe('19 km/h'); // 10 knots
		expect(dial(container, 'rpm-gauge')!.text).toBe('3500');
		expect(shown(container, 'rpm-gauge')).toBe(true);

		followDevice.set(null);
		await tick();
		expect(dial(container, 'speed-gauge')).toBeNull();
		expect(dial(container, 'rpm-gauge')).toBeNull();
	});
});
