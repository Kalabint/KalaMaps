import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
import { followDevice, LiveData } from '$lib/stores/shared';
import { turboHex } from '$lib/utils/colormap';
import { cardNode } from '$lib/stores/cardDismissed';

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
	const view = render(VehicleGauges, { speed, time: 0, rpm, ignition: true });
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
	it('puts the speed last, so that the corner is its own', async () => {
		const { container } = await replay(50, 1500);
		const order = [...container.querySelectorAll('.gauge')].map((g) => g.id);
		expect(order).toEqual(['rpm-gauge', 'speed-gauge']);
	});

	it('shows rpm only with a wide screen, the ignition on and a reading', async () => {
		const { container, rerender } = await replay(50, 2400);
		expect(shown(container, 'rpm-gauge')).toBe(true);

		await rerender({ ignition: false, rpm: 800 });
		expect(shown(container, 'rpm-gauge')).toBe(false);
		expect(dial(container, 'rpm-gauge')!.text).toBe('2400');

		await rerender({ ignition: true });
		expect(shown(container, 'rpm-gauge')).toBe(true);
		expect(dial(container, 'rpm-gauge')!.text).toBe('800');

		await rerender({ time: 11_000, rpm: null });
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
			positions: {
				7: {
					speed: 10,
					fixTime: '2026-01-01T12:00:00Z',
					attributes: { ignition: true, io36: 3500 }
				}
			}
		} as never);
		await tick();
		expect(el(container, '.gauges').classList.contains('hidden')).toBe(false);
		expect(dial(container, 'speed-gauge')!.text).toBe('19 km/h'); // 10 knots
		// What the card and the scale make room by: the live gauges, not a replay's.
		expect(el(container, '.gauges').classList.contains('live')).toBe(true);
		LiveData.update((d) => ({ ...d, devices: { 7: { status: 'offline' } } }) as never);
		await tick();
		expect(el(container, '.gauges').classList.contains('live')).toBe(false);
		LiveData.update((d) => ({ ...d, devices: {} }));
		await tick();
		expect(dial(container, 'rpm-gauge')!.text).toBe('3500');
		expect(shown(container, 'rpm-gauge')).toBe(true);

		followDevice.set(null);
		await tick();
		expect(dial(container, 'speed-gauge')).toBeNull();
		expect(dial(container, 'rpm-gauge')).toBeNull();
	});

	it('holds the replay dial by the samples own times, without an ignition', async () => {
		const { container, rerender } = render(VehicleGauges, { speed: 50, time: 100_000, rpm: 1200 });
		await tick();
		expect(shown(container, 'rpm-gauge')).toBe(true);

		await rerender({ time: 105_000, rpm: null });
		expect(shown(container, 'rpm-gauge')).toBe(true);
		expect(dial(container, 'rpm-gauge')!.text).toBe('1200');

		// back in the replay is not a late row
		await rerender({ time: 96_000, rpm: 700 });
		expect(dial(container, 'rpm-gauge')!.text).toBe('700');

		// no sample at the playhead
		await rerender({ time: null, rpm: null });
		expect(shown(container, 'rpm-gauge')).toBe(false);
		await rerender({ time: 97_000 });
		expect(shown(container, 'rpm-gauge')).toBe(false);
	});

	it('shows no rpm with a speed alone', async () => {
		const { container } = render(VehicleGauges, { speed: 50 });
		await tick();
		expect(el(container, '.gauges').classList.contains('live')).toBe(false);
		expect(dial(container, 'speed-gauge')!.text).toBe('50 km/h');
		expect(shown(container, 'rpm-gauge')).toBe(false);
	});

	it('holds the live dial by fix time, ignores a late row and starts anew per device', async () => {
		const at = (s: number, attributes: object) => ({
			speed: 0,
			fixTime: new Date(Date.UTC(2026, 0, 1, 12, 0, s)).toISOString(),
			attributes
		});
		const send = async (positions: object) => {
			LiveData.set({ positions } as never);
			await tick();
		};
		const { container } = render(VehicleGauges);
		followDevice.set('7');
		await send({ 7: at(20, { rpm: 1100 }) });
		expect(shown(container, 'rpm-gauge')).toBe(true);
		expect(dial(container, 'rpm-gauge')!.text).toBe('1100');

		await send({ 7: at(25, {}) });
		expect(shown(container, 'rpm-gauge')).toBe(true);

		await send({ 7: at(19, { ignition: false }) });
		expect(shown(container, 'rpm-gauge')).toBe(true);

		// an older fix time and no rpm: nothing carried over, and not ignored as late
		followDevice.set('8');
		await send({ 8: at(5, { ignition: true }) });
		expect(shown(container, 'rpm-gauge')).toBe(false);
		await send({ 8: at(6, { rpm: 900 }) });
		expect(dial(container, 'rpm-gauge')!.text).toBe('900');

		// followed, but no position yet
		followDevice.set('9');
		await tick();
		expect(shown(container, 'rpm-gauge')).toBe(false);
	});
});

describe('VehicleGauges and the device card', () => {
	/** The gauges at rest with a card reaching up under them; how far they move for it. */
	async function moved(phone: boolean) {
		const media = vi.mocked(window.matchMedia).getMockImplementation()!;
		vi.mocked(window.matchMedia).mockImplementation((q) => ({ ...media(q), matches: phone }));
		const layout = {
			offsetParent: document.body,
			offsetLeft: 200,
			offsetTop: 500,
			offsetWidth: 150,
			offsetHeight: 150
		};
		for (const [key, value] of Object.entries(layout))
			Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => value });
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				disconnect() {}
			}
		);
		const card = document.createElement('div');
		document.body.append(card);
		card.getBoundingClientRect = () => new DOMRect(0, 400, 360, 300);
		cardNode.set(card);
		const { container, unmount } = render(VehicleGauges, { speed: 50 });
		await tick();
		await tick();
		const translate = el(container, '.gauges').style.translate;
		unmount();
		cardNode.set(null);
		card.remove();
		for (const key of Object.keys(layout)) delete (HTMLElement.prototype as never)[key];
		vi.mocked(window.matchMedia).mockImplementation(media);
		vi.unstubAllGlobals();
		return translate;
	}

	it('stand on the card on a phone', async () => {
		expect(await moved(true)).toBe('0 -258px');
	});

	it('keep their one place on a desktop', async () => {
		expect(await moved(false)).toBe('');
	});
});
