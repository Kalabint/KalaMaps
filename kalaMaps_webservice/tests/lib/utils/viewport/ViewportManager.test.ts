import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ViewportManager } from '../../../../src/lib/utils/viewport/ViewportManager';
import { ViewportPriority } from '$lib/types/mapbox';
import { updateURL } from '$lib/utils/viewStateUrl';
import type { Map } from '$lib/types/mapbox';

vi.mock('$lib/stores/shared', () => ({
	LiveData: { subscribe: vi.fn() },
	followDevice: { subscribe: vi.fn() },
	deviceData: { subscribe: vi.fn() }
}));

// viewStateStore holds what was last set; `get` reads it.
const store = vi.hoisted(() => ({
	value: { longitude: 0, latitude: 0, zoom: 10, pitch: 0, bearing: 0 } as Record<string, number>
}));

vi.mock('$lib/stores/viewState', () => ({
	viewStateStore: {
		subscribe: vi.fn(),
		set: vi.fn((v: Record<string, number>) => (store.value = v)),
		update: vi.fn()
	}
}));

vi.mock('$lib/utils/viewStateUrl', () => ({
	updateURL: vi.fn()
}));

vi.mock('$app/environment', () => ({
	browser: true
}));

vi.mock('svelte/store', () => ({
	get: vi.fn(() => store.value)
}));

class MockMap {
	private listeners: { [event: string]: (() => void)[] } = {};
	flyTo = vi.fn();
	easeTo = vi.fn();
	stop = vi.fn();
	getCenter = vi.fn(() => ({ lng: 0, lat: 0 }));
	getZoom = vi.fn(() => 10);
	getPitch = vi.fn(() => 0);
	getBearing = vi.fn(() => 0);
	jumpTo = vi.fn();
	redraw = vi.fn();
	scrollZoom = { isActive: vi.fn(() => false) };
	getCanvas = vi.fn(() => ({ clientWidth: 400, clientHeight: 300 }));
	// 1 px = 0.001°, screen y grows southward
	unproject = vi.fn(([x, y]: [number, number]) => ({ lng: x * 0.001, lat: -y * 0.001 }));

	on(event: string, handler: () => void) {
		if (!this.listeners[event]) this.listeners[event] = [];
		this.listeners[event].push(handler);
	}

	off(event: string, handler: () => void) {
		if (this.listeners[event]) {
			this.listeners[event] = this.listeners[event].filter((h) => h !== handler);
		}
	}

	emit(event: string) {
		if (this.listeners[event]) {
			this.listeners[event].forEach((handler) => handler());
		}
	}
}

// A fake map with a camera the test can place anywhere, and a projection consistent
// with it: unproject reads the current camera, as the real map does, so a view the
// manager targets from one camera lands back exactly on it. 1 px = 0.001 deg at
// zoom 10, canvas 400 x 300.
class CameraMap {
	private cam = { lng: 0, lat: 0, zoom: 10 };
	private listeners: { [event: string]: (() => void)[] } = {};
	moving = false;
	flyTo = vi.fn((_options: { center: number[]; zoom: number }) => {
		this.moving = true;
	});
	jumpTo = vi.fn((o: { center: { lng: number; lat: number } | number[]; zoom?: number }) => {
		const c = Array.isArray(o.center) ? { lng: o.center[0], lat: o.center[1] } : o.center;
		this.cam = { lng: c.lng, lat: c.lat, zoom: o.zoom ?? this.cam.zoom };
		this.emit('moveend'); // a real jumpTo fires moveend
	});
	stop = vi.fn(() => {
		this.moving = false;
	});
	getCenter = vi.fn(() => ({ lng: this.cam.lng, lat: this.cam.lat }));
	getZoom = vi.fn(() => this.cam.zoom);
	getPitch = vi.fn(() => 0);
	getBearing = vi.fn(() => 0);
	redraw = vi.fn();
	scrollZoom = { isActive: vi.fn(() => false) };
	getCanvas = vi.fn(() => ({ clientWidth: 400, clientHeight: 300 }));
	isMoving = vi.fn(() => this.moving);
	unproject = vi.fn(([x, y]: [number, number]) => {
		const k = 0.001 * 2 ** (10 - this.cam.zoom);
		return { lng: this.cam.lng + (x - 200) * k, lat: this.cam.lat - (y - 150) * k };
	});
	/** Places the camera, as an in-flight animation would carry it. */
	setCamera(lng: number, lat: number, zoom: number): void {
		this.cam = { lng, lat, zoom };
	}

	on(event: string, handler: () => void) {
		if (!this.listeners[event]) this.listeners[event] = [];
		this.listeners[event].push(handler);
	}

	off(event: string, handler: () => void) {
		if (this.listeners[event]) {
			this.listeners[event] = this.listeners[event].filter((h) => h !== handler);
		}
	}

	emit(event: string) {
		if (this.listeners[event]) {
			this.listeners[event].forEach((handler) => handler());
		}
	}
}

describe('ViewportManager Priority System', () => {
	let mockMap: MockMap;
	let viewportManager: ViewportManager;

	beforeEach(() => {
		vi.clearAllMocks();
		mockMap = new MockMap();
		viewportManager = new ViewportManager(mockMap as unknown as Map, {
			longitude: 0,
			latitude: 0,
			zoom: 10,
			pitch: 0,
			bearing: 0
		});
	});

	it('should allow higher priority to interrupt lower priority', () => {
		viewportManager.goTo({ longitude: 1, latitude: 1 }, ViewportPriority.DEVICE_FOLLOW);
		expect(mockMap.flyTo).toHaveBeenCalledTimes(1);

		viewportManager.goTo({ longitude: 2, latitude: 2 }, ViewportPriority.USER_INTERACTION);
		expect(mockMap.stop).toHaveBeenCalled();
		expect(mockMap.flyTo).toHaveBeenCalledTimes(2);
	});

	it('should enqueue URL sync during user interaction', () => {
		viewportManager.goTo({ longitude: 1, latitude: 1 }, ViewportPriority.USER_INTERACTION);

		viewportManager.goTo({ longitude: 2, latitude: 2 }, ViewportPriority.URL_SYNC);
		expect(mockMap.flyTo).toHaveBeenCalledTimes(1);

		mockMap.emit('moveend');
	});

	it('should ignore lower priority requests', () => {
		viewportManager.goTo({ longitude: 1, latitude: 1 }, ViewportPriority.DEVICE_FOLLOW);
		expect(mockMap.flyTo).toHaveBeenCalledTimes(1);

		viewportManager.goTo({ longitude: 2, latitude: 2 }, ViewportPriority.URL_SYNC);
		expect(mockMap.flyTo).toHaveBeenCalledTimes(1);
	});

	// goTo is the transition mover (flyTo) only. The follow path never routes through
	// it: it drives jumpTo per frame. easeTo was the fixed-duration low-pass whose lag
	// grew with playback speed — it is gone, and must not come back.
	it('never uses easeTo', () => {
		viewportManager.goTo({ longitude: 1, latitude: 1 }, ViewportPriority.DEVICE_FOLLOW);
		viewportManager.goTo({ longitude: 2, latitude: 2 }, ViewportPriority.USER_INTERACTION);
		expect(mockMap.easeTo).not.toHaveBeenCalled();
	});

	it('setFollowFocus puts the target at that height when tilted: the centre moves by the ground offset', () => {
		vi.useFakeTimers();
		const frame = (viewportManager as unknown as { followFrame: (t: object) => void }).followFrame.bind(
			viewportManager
		);
		const target = { latitude: 0, longitude: 0, speed: 0 };
		const lastCenter = () => mockMap.jumpTo.mock.calls.at(-1)![0].center;

		viewportManager.setFollowFocus(2 / 3);
		for (let i = 0; i < 30; i++) {
			frame(target);
			vi.advanceTimersByTime(100);
		}
		// flat map: centred
		expect(lastCenter()[1]).toBeCloseTo(0, 9);

		mockMap.getPitch.mockReturnValue(60);
		for (let i = 0; i < 60; i++) {
			frame(target);
			vi.advanceTimersByTime(100);
		}
		// canvas centre y 150 → lat -0.15; 2/3 height y 200 → lat -0.2; aim = target + 0.05 north
		expect(lastCenter()[0]).toBeCloseTo(0, 9);
		expect(lastCenter()[1]).toBeCloseTo(0.05, 6);

		viewportManager.setFollowFocus(0.5);
		for (let i = 0; i < 40; i++) {
			frame(target);
			vi.advanceTimersByTime(100);
		}
		expect(lastCenter()[1]).toBeCloseTo(0, 3);
		vi.useRealTimers();
	});

	it('the focus offset turns with the bearing set in the same frame', () => {
		const aimAt = (
			viewportManager as unknown as {
				aimAt: (t: object, b?: number) => { lng: number; lat: number };
			}
		).aimAt.bind(viewportManager);
		(viewportManager as unknown as { focusYNow: number }).focusYNow = 2 / 3;
		const target = { latitude: 0, longitude: 0, speed: 0 };
		// camera bearing 0: offset 0.05 north; the frame turns to 90: offset 0.05 east
		expect(aimAt(target).lat).toBeCloseTo(0.05, 9);
		const turned = aimAt(target, 90);
		expect(turned.lng).toBeCloseTo(0.05, 9);
		expect(turned.lat).toBeCloseTo(0, 9);
	});

	it('ends a transient follow with the next map gesture; a plain one stays', () => {
		vi.useFakeTimers();
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		const active = () => (viewportManager as unknown as { followActive: boolean }).followActive;

		viewportManager.beginFollow(() => null, undefined, true);
		viewportManager.userInteractionStarted();
		viewportManager.userInteractionEnded();
		expect(active()).toBe(false);

		viewportManager.beginFollow(() => null);
		viewportManager.userInteractionStarted();
		viewportManager.userInteractionEnded();
		vi.advanceTimersByTime(2500);
		expect(active()).toBe(true);

		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('followNow drives the camera from the source in the calling frame', () => {
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		const jumpTo = vi.fn();
		(mockMap as unknown as { jumpTo: typeof jumpTo }).jumpTo = jumpTo;
		(mockMap as unknown as { getCanvas: () => object }).getCanvas = () => ({ clientHeight: 300 });
		vi.useFakeTimers();
		let ts = 0;
		viewportManager.beginFollow(() => ({ latitude: 0, longitude: ts * 1e-6, speed: 0 }));
		for (let i = 0; i < 30; i++) {
			viewportManager.followNow();
			vi.advanceTimersByTime(100);
		}
		ts = 1000;
		const drawn = mockMap.redraw.mock.calls.length;
		viewportManager.followNow();
		expect(jumpTo.mock.calls.at(-1)![0].center[0]).toBeCloseTo(0.001, 9);
		// the map is drawn in the same call, with the camera just set
		expect(mockMap.redraw.mock.calls.length).toBe(drawn + 1);
		viewportManager.endFollow();
		const n = jumpTo.mock.calls.length;
		viewportManager.followNow();
		expect(jumpTo.mock.calls.length).toBe(n);
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	// In route analysis the chart press came 159 ms after the last
	// wheel tick, inside the scroll zoom's finish. The first follow frame's jumpTo
	// stopped the zoom, userInteractionEnded returned early (state FOLLOWING), and the
	// recenter eased back to the zoom from before the wheel.
	it('a follow begun during a scroll zoom keeps the zoom the gesture ends on', () => {
		vi.useFakeTimers();
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		const frame = (viewportManager as unknown as { followFrame: (t: object) => void }).followFrame.bind(
			viewportManager
		);
		const active = () => (viewportManager as unknown as { followActive: boolean }).followActive;
		const target = { latitude: 0.001, longitude: 0.001, speed: 0 };

		// Wheel zoom-out from 10 to 6, still finishing; then the chart press.
		viewportManager.userInteractionStarted();
		mockMap.getZoom.mockReturnValue(6);
		mockMap.scrollZoom.isActive.mockReturnValue(true);
		viewportManager.beginFollow(() => target, undefined, true);

		frame(target);
		expect(mockMap.jumpTo).not.toHaveBeenCalled();

		// zoomend
		mockMap.scrollZoom.isActive.mockReturnValue(false);
		viewportManager.userInteractionEnded();
		expect(store.value.zoom).toBe(6);
		expect(updateURL).not.toHaveBeenCalled();
		expect(active()).toBe(true);

		for (let i = 0; i < 15; i++) {
			frame(target);
			vi.advanceTimersByTime(100);
		}
		const zooms = mockMap.jumpTo.mock.calls
			.map(([o]) => (o as { zoom?: number }).zoom)
			.filter((z): z is number => z !== undefined);
		expect(zooms.length).toBeGreaterThan(0);
		for (const z of zooms) expect(z).toBeCloseTo(6, 6);
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	// Route analysis under load: with every frame over 0.5 s apart, each frame counted
	// as a resume and reopened the recenter from the camera, so the chart press never
	// moved the camera (297 px off with 600 ms frames).
	it('a follow reaches its target when every frame takes over 0.5 s', () => {
		vi.useFakeTimers();
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		let at = { lng: 0, lat: 0 };
		mockMap.getCenter.mockImplementation(() => at);
		mockMap.jumpTo.mockImplementation((o: { center: [number, number] }) => {
			at = { lng: o.center[0], lat: o.center[1] };
		});
		viewportManager.beginFollow(() => ({ latitude: 0, longitude: 0.05, speed: 0 }), undefined, true);
		for (let i = 0; i < 4; i++) {
			viewportManager.followNow();
			vi.advanceTimersByTime(700);
		}
		expect(at.lng).toBeCloseTo(0.05, 9);
		viewportManager.endFollow();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	describe('fitBounds', () => {
		it('keeps the strip a floating panel covers out of the framing', () => {
			const paddings: unknown[] = [];
			(mockMap as unknown as { cameraForBounds: (b: unknown, o: { padding: unknown }) => object }).cameraForBounds =
				(_b, o) => {
					paddings.push(o.padding);
					return { center: { lng: 1.5, lat: 1.5 }, zoom: 12 };
				};
			const box: [[number, number], [number, number]] = [
				[1, 1],
				[2, 2]
			];
			viewportManager.fitBounds(box);
			viewportManager.coveredLeft = () => 440;
			viewportManager.fitBounds(box);
			viewportManager.fitBounds(box, { padding: 80 });
			expect(paddings).toEqual([
				{ top: 60, bottom: 60, right: 60, left: 60 },
				{ top: 60, bottom: 60, right: 60, left: 500 },
				{ top: 80, bottom: 80, right: 80, left: 520 }
			]);
		});
	});

	describe('coveredChanged', () => {
		// MockMap: canvas 400 x 300, 1 px = 0.001 deg, zoom 10.
		const still = () =>
			((mockMap as unknown as { isMoving: () => boolean }).isMoving = vi.fn(() => false));
		const last = () => mockMap.flyTo.mock.calls.at(-1)?.[0] as { center: number[]; zoom: number };

		it('records the first width and moves nothing', () => {
			still();
			viewportManager.coveredLeft = () => 100;
			viewportManager.coveredChanged();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
		});

		it('pans by the covered delta and keeps the zoom', () => {
			still();
			viewportManager.coveredChanged();
			viewportManager.coveredLeft = () => 100;
			viewportManager.coveredChanged();
			// Content moves 100 px right: the canvas centre becomes what lay at x 100.
			expect(last().zoom).toBeUndefined();
			expect(last().center[0]).toBeCloseTo(100 * 0.001, 9);
			expect(last().center[1]).toBeCloseTo(-150 * 0.001, 9);
		});

		it('a noted width moves nothing, and is what the next change starts from', () => {
			still();
			viewportManager.coveredLeft = () => 100;
			viewportManager.coveredNoted();
			viewportManager.coveredChanged();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
			viewportManager.coveredLeft = () => 0;
			viewportManager.coveredChanged();
			// Closing pans back: the centre becomes what lay 100 px right of it.
			expect(last().zoom).toBeUndefined();
			expect(last().center[0]).toBeCloseTo(300 * 0.001, 9);
		});

		it('leaves a moving camera alone and still records the width', () => {
			(mockMap as unknown as { isMoving: () => boolean }).isMoving = vi.fn(() => true);
			viewportManager.coveredChanged();
			viewportManager.coveredLeft = () => 100;
			viewportManager.coveredChanged();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
			still();
			viewportManager.coveredChanged();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
		});
	});

	// Toggles that arrive while the panel transition still runs are measured against
	// the camera it started from, so an even number of them lands back on the
	// original view however fast they come.
	describe('coveredChanged while a transition runs', () => {
		let map: CameraMap;
		let vm: ViewportManager;
		const lastFly = () => map.flyTo.mock.calls.at(-1)![0];
		const toggle = (covered: number) => {
			vm.coveredLeft = () => covered;
			vm.coveredChanged();
		};

		beforeEach(() => {
			map = new CameraMap();
			vm = new ViewportManager(map as unknown as Map, {
				longitude: 0,
				latitude: 0,
				zoom: 10,
				pitch: 0,
				bearing: 0
			});
			vm.coveredLeft = () => 0;
			vm.coveredNoted();
		});

		it('two fast toggles return to the start view', () => {
			toggle(100);
			// Content moves 100 px right: the centre is what lay 100 px left of it.
			expect(lastFly().zoom).toBeUndefined();
			expect(lastFly().center[0]).toBeCloseTo(-0.1, 9);
			expect(lastFly().center[1]).toBeCloseTo(0, 9);
			// Half-way through that animation the panel toggles back.
			map.setCamera(-0.05, 0.01, 10);
			toggle(0);
			expect(map.flyTo).toHaveBeenCalledTimes(2);
			// The second move is measured from the start view, not from the half-way
			// camera: the target is the original view, and the camera eases back from
			// where the viewer sees it.
			expect(lastFly().zoom).toBeUndefined();
			expect(lastFly().center[0]).toBeCloseTo(0, 9);
			expect(lastFly().center[1]).toBeCloseTo(0, 9);
			expect(map.getCenter().lng).toBeCloseTo(-0.05, 9);
			expect(map.getZoom()).toBe(10);
		});

		it('four fast toggles do not drift', () => {
			toggle(100);
			map.setCamera(-0.05, 0.01, 10);
			toggle(0);
			expect(lastFly().center[0]).toBeCloseTo(0, 9);
			map.setCamera(0.02, -0.01, 10);
			toggle(100);
			expect(lastFly().center[0]).toBeCloseTo(-0.1, 9);
			map.setCamera(-0.03, 0.02, 10);
			toggle(0);
			expect(lastFly().center[0]).toBeCloseTo(0, 9);
			expect(lastFly().center[1]).toBeCloseTo(0, 9);
			expect(map.flyTo).toHaveBeenCalledTimes(4);
			expect(map.getZoom()).toBe(10);
		});

		it('a slow pair still works: the next toggle measures the settled camera', () => {
			toggle(100);
			const opened = lastFly();
			// The animation lands and settles, ending the transition.
			map.setCamera(opened.center[0], opened.center[1], 10);
			map.moving = false;
			map.emit('moveend');
			toggle(0);
			// No start view to measure against: the settled camera is what moves.
			expect(map.jumpTo).not.toHaveBeenCalled();
			expect(lastFly().zoom).toBeUndefined();
			expect(lastFly().center[0]).toBeCloseTo(0, 9);
			expect(lastFly().center[1]).toBeCloseTo(0, 9);
		});

		it('a gesture during the transition retires the start view', () => {
			toggle(100);
			map.emit('dragstart');
			map.emit('dragend');
			map.moving = false;
			map.setCamera(0.05, 0.02, 12);
			toggle(0);
			// Measured from the camera the gesture left, not from the retired start.
			expect(map.jumpTo).not.toHaveBeenCalled();
			expect(lastFly().zoom).toBeUndefined();
			expect(lastFly().center[0]).toBeCloseTo(0.05 + 100 * 0.001 * 2 ** (10 - 12), 9);
			expect(lastFly().center[1]).toBeCloseTo(0.02, 9);
		});
	});

	describe('fitBoundsSettled yields', () => {
		let frames: Array<() => void>;
		const settle = () => {
			for (let i = 0; i < 5; i++) frames.splice(0).forEach((f) => f());
		};
		const box: [[number, number], [number, number]] = [
			[1, 1],
			[2, 2]
		];

		beforeEach(() => {
			frames = [];
			vi.stubGlobal(
				'requestAnimationFrame',
				vi.fn((f: () => void) => frames.push(f))
			);
			vi.stubGlobal('cancelAnimationFrame', vi.fn());
			(mockMap as unknown as { cameraForBounds: () => object }).cameraForBounds = () => ({
				center: { lng: 1.5, lat: 1.5 },
				zoom: 12
			});
		});

		it('fits when nothing took the camera', () => {
			viewportManager.fitBoundsSettled(box);
			settle();
			expect(mockMap.flyTo).toHaveBeenCalledTimes(1);
			vi.unstubAllGlobals();
		});

		it('drops the fit when a gesture or a wheel tick comes before it lands', () => {
			viewportManager.fitBoundsSettled(box);
			mockMap.emit('dragstart');
			mockMap.emit('dragend');
			settle();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
			viewportManager.fitBoundsSettled(box);
			mockMap.emit('wheel');
			settle();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
			vi.unstubAllGlobals();
		});

		it('drops the fit when the user moved the camera since the framing was asked for', () => {
			const since = viewportManager.userMoveCount;
			mockMap.emit('dragstart');
			mockMap.emit('dragend');
			viewportManager.fitBoundsSettled(box, {}, since);
			settle();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
			vi.unstubAllGlobals();
		});

		it('drops the fit once a follow session is active', () => {
			viewportManager.fitBoundsSettled(box);
			viewportManager.beginFollow(() => null, undefined, true);
			settle();
			expect(mockMap.flyTo).not.toHaveBeenCalled();
			viewportManager.endFollow();
			vi.unstubAllGlobals();
		});
	});
});
