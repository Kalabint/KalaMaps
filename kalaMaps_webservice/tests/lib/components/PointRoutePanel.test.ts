import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import PointRoutePanel from '$lib/components/map/PointRoutePanel.svelte';
import { pointRouteStats, pointRouteLateQuality } from '$lib/stores/pointRoute';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://localhost/map'), data: {} }) };
});
vi.stubGlobal(
	'ResizeObserver',
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
);

const devices = [{ serverId: 's', id: 1, name: 'Van' }];
const stats = {
	deviceId: 1,
	serverId: 's',
	from: Date.parse('2026-01-02T07:00:00Z'),
	to: Date.parse('2026-01-02T07:20:00Z'),
	durationS: 1200,
	movingS: 1100,
	distanceKm: 12.3,
	avgKmh: 37,
	avgMovingKmh: 40,
	maxKmh: 80,
	points: 100,
	quality: null,
	detail: ''
};

describe('PointRoutePanel: the drive card on a phone', () => {
	afterEach(() => {
		pointRouteStats.set(null);
		pointRouteLateQuality.set(null);
	});
	// The card fades in; jsdom has no Web Animations.
	Element.prototype.animate ??= () =>
		({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;

	const show = (foldable: boolean) => {
		vi.stubGlobal('matchMedia', () => ({ matches: false }));
		pointRouteStats.set(stats);
		return render(PointRoutePanel, { props: { devices, foldable } });
	};

	it('foldable, it starts as one line naming the drive, and a tap opens it', async () => {
		const { container, getByLabelText } = show(true);
		expect(container.querySelector('.pr-open')?.textContent).toMatch(/Van.*2026.*12\.3 km/s);
		expect(container.querySelector('.pr-line')).toBeNull();
		await fireEvent.click(getByLabelText('Open'));
		expect(container.querySelector('.pr-line')?.textContent).toContain('max');
		await fireEvent.click(getByLabelText('Fold'));
		expect(container.querySelector('.pr-line')).toBeNull();
	});

	it('not foldable, it starts with its figures line', () => {
		const { container } = show(false);
		expect(container.querySelector('.pr-line')).not.toBeNull();
		expect(container.querySelector('.pr-open')).toBeNull();
	});

	it('counts warnings that come after the card in its header, and lists them on a tap', async () => {
		const { container } = show(false);
		pointRouteLateQuality.set({
			fixes: 100,
			gaps: 0,
			gapS: 0,
			gapShare: 0,
			longestGapS: 0,
			scatterP90M: 9,
			offsetP50M: null,
			offsetP90M: null
		});
		await tick();
		expect(container.querySelector('.pr-warn')).toBeNull();
		await fireEvent.click(container.querySelector('.pr-late')!);
		expect(container.querySelector('.pr-warn')?.textContent).toContain('Jittery');
		expect(container.querySelector('.pr-late')).toBeNull();
	});
});
