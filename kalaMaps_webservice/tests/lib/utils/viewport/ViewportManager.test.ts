import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ViewportManager } from '../../../../src/lib/utils/viewport/ViewportManager';
import { ViewportPriority } from '$lib/types/mapbox';
import { updateURL } from '$lib/utils/viewStateUrl';
import { cardCover, cardCoverTop, type Box } from '$lib/utils/cardPlacement';
import type { Map } from '$lib/types/mapbox';
import { viewStateStore } from '$lib/stores/viewState';

vi.mock('$lib/stores/shared', () => ({
	LiveData: { subscribe: vi.fn() },
	followDevice: { subscribe: vi.fn() },
	followPoint: { set: vi.fn() },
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
	getContainer = vi.fn(() => ({ getBoundingClientRect: () => ({ right: 400 }) }));
	scrollZoom = { isActive: vi.fn(() => false) };
	getCanvas = vi.fn(() => ({
		clientWidth: 400,
		clientHeight: 300,
		getBoundingClientRect: () => ({ left: 0 })
	}));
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

	it('lookAhead puts the target at 2/3 height on a tilted map only, and switching eases', () => {
		vi.useFakeTimers();
		const frame = (viewportManager as unknown as { followFrame: (t: object) => void }).followFrame.bind(
			viewportManager
		);
		const target = { latitude: 0, longitude: 0, speed: 0 };
		// A camera already on the aim gets no jumpTo, so read where the camera is.
		let at = { lng: 0, lat: 0 };
		mockMap.getCenter.mockImplementation(() => at);
		mockMap.jumpTo.mockImplementation((o: { center: [number, number] }) => {
			at = { lng: o.center[0], lat: o.center[1] };
		});
		const lastCenter = () => [at.lng, at.lat];
		const frames = (n: number) => {
			for (let i = 0; i < n; i++) {
				frame(target);
				vi.advanceTimersByTime(100);
			}
		};
		// canvas centre y 150 → lat -0.15; 2/3 height y 200 → lat -0.2; aim = target + 0.05 north

		// off, tilted: centred
		mockMap.getPitch.mockReturnValue(60);
		frames(30);
		expect(lastCenter()[1]).toBeCloseTo(0, 9);

		// on, flat: centred
		mockMap.getPitch.mockReturnValue(0);
		viewportManager.lookAhead(true);
		frames(30);
		expect(lastCenter()[1]).toBeCloseTo(0, 9);

		// on, tilted: one frame eases part of the way, then lands
		mockMap.getPitch.mockReturnValue(60);
		frames(1);
		expect(lastCenter()[1]).toBeCloseTo(0.05 * (1 - Math.exp(-0.25)), 6);
		frames(60);
		expect(lastCenter()[0]).toBeCloseTo(0, 9);
		expect(lastCenter()[1]).toBeCloseTo(0.05, 5);

		// off again: eases back
		viewportManager.lookAhead(false);
		frames(1);
		expect(lastCenter()[1]).toBeCloseTo(0.05 * Math.exp(-0.25), 6);
		frames(40);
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

	it('followNow drives the camera from the source in the calling frame', async () => {
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		const jumpTo = vi.fn();
		(mockMap as unknown as { jumpTo: typeof jumpTo }).jumpTo = jumpTo;
		(mockMap as unknown as { getCanvas: () => object }).getCanvas = () => ({
			clientHeight: 300,
			getBoundingClientRect: () => ({ left: 0 })
		});
		vi.useFakeTimers();
		let ts = 0;
		viewportManager.beginFollow(() => ({ latitude: 0, longitude: ts * 1e-6, speed: 0 }));
		for (let i = 0; i < 30; i++) {
			viewportManager.followNow();
			vi.advanceTimersByTime(100);
		}
		await Promise.resolve();
		ts = 1000;
		const drawn = mockMap.redraw.mock.calls.length;
		viewportManager.followNow();
		expect(jumpTo.mock.calls.at(-1)![0].center[0]).toBeCloseTo(0.001, 9);
		// drawn in the same browser frame: a microtask later, not another frame callback
		await Promise.resolve();
		expect(mockMap.redraw.mock.calls.length).toBe(drawn + 1);
		viewportManager.endFollow();
		const n = jumpTo.mock.calls.length;
		viewportManager.followNow();
		expect(jumpTo.mock.calls.length).toBe(n);
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	describe('a page that drives the follow with followNow', () => {
		let queue: FrameRequestCallback[];
		let follows = 0;
		let driving: boolean;
		const source = () => {
			follows++;
			return null;
		};
		/** The page's clock: a frame callback that drives the follow while `driving`. */
		const clock = () => {
			requestAnimationFrame(clock);
			if (driving) viewportManager.followNow();
		};
		/** Follow frames run in each of the next `n` browser frames. */
		const frames = (n: number) =>
			Array.from({ length: n }, () => {
				const due = queue;
				queue = [];
				follows = 0;
				for (const cb of due) cb(0);
				return follows;
			});

		beforeEach(() => {
			queue = [];
			driving = true;
			vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => queue.push(cb));
			vi.stubGlobal('cancelAnimationFrame', () => {});
		});
		afterEach(() => {
			viewportManager.endFollow();
			vi.unstubAllGlobals();
		});

		it('gets one follow frame per browser frame, its callback ahead of the loop', () => {
			requestAnimationFrame(clock);
			viewportManager.beginFollow(source);
			expect(frames(4)).toEqual([1, 1, 1, 1]);

			driving = false; // the loop takes over in the next frame
			expect(frames(3)).toEqual([1, 1, 1]);
		});

		it('gets one follow frame per browser frame, its callback behind the loop', () => {
			viewportManager.beginFollow(source);
			requestAnimationFrame(clock);
			// The first frame has both: the loop cannot know yet that the page will call.
			expect(frames(4)).toEqual([2, 1, 1, 1]);

			driving = false; // the loop had already left this frame to the page
			expect(frames(3)).toEqual([0, 1, 1]);
		});

		it('leaves a new session to the loop', () => {
			viewportManager.beginFollow(source);
			viewportManager.followNow();
			queue = [];
			viewportManager.beginFollow(source);
			expect(frames(2)).toEqual([1, 1]);
		});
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

	describe('zoomFollow', () => {
		let zoom: number;
		/** A follow frame every 100 ms. */
		const frames = (n: number) => {
			for (let i = 0; i < n; i++) {
				viewportManager.followNow();
				vi.advanceTimersByTime(100);
			}
		};

		beforeEach(() => {
			vi.useFakeTimers();
			vi.stubGlobal('requestAnimationFrame', () => 0);
			vi.stubGlobal('cancelAnimationFrame', () => {});
			store.value = { longitude: 0, latitude: 0, zoom: 10, pitch: 0, bearing: 0 };
			zoom = 10;
			mockMap.getZoom.mockImplementation(() => zoom);
			mockMap.jumpTo.mockImplementation((o: { zoom?: number }) => {
				zoom = o.zoom ?? zoom;
			});
			viewportManager.beginFollow(() => ({ latitude: 0, longitude: 0, speed: 0 }), 12);
		});
		afterEach(() => {
			viewportManager.endFollow();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		});

		it('eases a running follow out and in, and says where it is heading', () => {
			expect(viewportManager.followZoom).toBe(12); // engaging
			frames(10);
			expect(zoom).toBeCloseTo(12, 9);

			viewportManager.zoomFollow(9);
			expect(viewportManager.followZoom).toBe(9); // requested
			frames(3);
			expect(zoom).toBeGreaterThan(9);
			expect(zoom).toBeLessThan(12);
			expect(viewportManager.followZoom).toBe(9); // being eased to
			frames(10);
			expect(zoom).toBeCloseTo(9, 9);
			expect(store.value.zoom).toBeCloseTo(9, 9);

			viewportManager.zoomFollow(15);
			frames(10);
			expect(zoom).toBeCloseTo(15, 9);
		});

		it('gives way to a gesture: the request is dropped, none is taken during it', () => {
			frames(10);
			viewportManager.zoomFollow(9);
			viewportManager.userInteractionStarted();
			viewportManager.zoomFollow(9);
			zoom = 13; // the viewer's own
			viewportManager.userInteractionEnded();
			vi.advanceTimersByTime(2000);
			frames(10);

			expect(zoom).toBe(13);
			expect(viewportManager.followZoom).toBe(13);
		});
	});

	describe('fitBounds', () => {
		it('pads a short map by less, so that a camera is still found', () => {
			const paddings: unknown[] = [];
			(mockMap as unknown as { cameraForBounds: (b: unknown, o: { padding: unknown }) => object }).cameraForBounds =
				(_b, o) => {
					paddings.push(o.padding);
					return { center: { lng: 1.5, lat: 1.5 }, zoom: 12 };
				};
			(mockMap as unknown as { getCanvas: () => object }).getCanvas = () => ({
				clientWidth: 360,
				clientHeight: 108,
				getBoundingClientRect: () => ({ left: 0 })
			});
			viewportManager.fitBounds([
				[1, 1],
				[2, 2]
			]);
			expect(paddings).toEqual([{ top: 22, bottom: 22, right: 22, left: 22 }]);
		});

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
});

// The canvas is a window onto a flat ground: 1 px = 0.001 deg at any zoom, its
// left edge and size set by the test. A follow frame's jumpTo moves the centre,
// so where the target shows on screen can be read back.
class ScreenMap {
	left = 0;
	width = 1000;
	height = 600;
	right = 1000; // the container's, which the window moves ahead of the canvas
	getContainer = () => ({ getBoundingClientRect: () => ({ right: this.right }) });
	center = { lng: 0, lat: 0 };
	flyTo = vi.fn();
	stop = vi.fn();
	bearing = 0;
	jumpTo = vi.fn((o: { center: [number, number]; bearing?: number }) => {
		this.center = { lng: o.center[0], lat: o.center[1] };
		this.bearing = o.bearing ?? this.bearing;
	});
	redraw = vi.fn();
	on = vi.fn();
	off = vi.fn();
	getCenter = () => this.center;
	getZoom = () => 10;
	pitch = 0;
	getPitch = () => this.pitch;
	getBearing = () => this.bearing;
	scrollZoom = { isActive: () => false };
	getCanvas = () => ({
		clientWidth: this.width,
		clientHeight: this.height,
		getBoundingClientRect: () => ({
			left: this.left,
			top: 0,
			right: this.left + this.width,
			bottom: this.height
		})
	});
	unproject = ([x, y]: [number, number]) => ({
		lng: this.center.lng + (x - this.width / 2) * 0.001,
		lat: this.center.lat - (y - this.height / 2) * 0.001
	});
}

describe('ViewportManager turning a tilted map', () => {
	let map: ScreenMap;
	let vm: ViewportManager;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		store.value = { longitude: 0, latitude: 0, zoom: 10, pitch: 60, bearing: -31 };
		map = new ScreenMap();
		map.pitch = 60;
		map.bearing = -31;
		vm = new ViewportManager(map as unknown as Map, {
			longitude: 0,
			latitude: 0,
			zoom: 10,
			pitch: 60,
			bearing: -31
		});
	});

	afterEach(() => {
		vm.endFollow();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	const frames = (n: number) => {
		for (let i = 0; i < n; i++) {
			vm.followNow();
			vi.advanceTimersByTime(100);
		}
	};
	// 0.0001 deg is about 11 m.
	const push = (lng: number, speed: number, course = 90) =>
		vm.pushFix({ ts: Date.now(), lat: 1, lng, speed, course });

	it('not for a phone lying still with one fix of 5 km/h', () => {
		vm.beginFollow();
		push(1, 0);
		frames(10);
		push(1.00001, 5.2, 353);
		frames(100);
		expect(map.bearing).toBe(-31);
	});

	it('not for a last fix that is old', () => {
		vm.beginFollow();
		push(1, 40);
		vi.advanceTimersByTime(3_600_000);
		frames(30);
		expect(map.bearing).toBe(-31);
	});

	it('to the course of a car that covers 25 m, and not again once it stands', () => {
		vm.beginFollow();
		push(1, 40);
		frames(10);
		push(1.0003, 40);
		frames(100);
		expect(map.bearing).toBeCloseTo(90, 0);
		// parked: the position is frozen, the last moving fix keeps its speed
		frames(400);
		map.bearing = -31; // turned by hand
		vm.userInteractionStarted();
		vm.userInteractionEnded();
		push(1.0003, 0);
		frames(100);
		expect(map.bearing).toBe(-31);
	});

	it('to the course of a playback source, as its speed says', () => {
		vm.beginFollow(() => ({ latitude: 1, longitude: 1, speed: 5, course: 90 }));
		frames(100);
		expect(map.bearing).toBeCloseTo(90, 0);
	});
});

describe('ViewportManager and a panel over the map', () => {
	const target = { latitude: 0, longitude: 0, speed: 0 };
	let map: ScreenMap;
	let vm: ViewportManager;
	let panelRight: number; // window x of the panel's right edge, 0 = closed

	/** The target's x in window px under the current camera. */
	const targetX = () => map.left + map.width / 2 + (target.longitude - map.center.lng) / 0.001;
	const frames = (n: number) => {
		for (let i = 0; i < n; i++) {
			vm.followNow();
			vi.advanceTimersByTime(100);
		}
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
		vi.stubGlobal('cancelAnimationFrame', vi.fn());
		store.value = { longitude: 0, latitude: 0, zoom: 10, pitch: 0, bearing: 0 };
		map = new ScreenMap();
		panelRight = 440;
		vm = new ViewportManager(map as unknown as Map, {
			longitude: 0,
			latitude: 0,
			zoom: 10,
			pitch: 0,
			bearing: 0
		});
		vm.coveredLeft = (canvasLeft) => (panelRight ? panelRight - canvasLeft : 0);
	});

	afterEach(() => {
		vm.endFollow();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	const follow = () => {
		vm.beginFollow(() => target);
		frames(15);
	};

	it('a covered-width change with no follow makes no camera call', () => {
		panelRight = 0;
		frames(2);
		panelRight = 440;
		frames(2);
		expect(map.flyTo).not.toHaveBeenCalled();
		expect(map.jumpTo).not.toHaveBeenCalled();
		expect(map.stop).not.toHaveBeenCalled();
	});

	it('a follow engaged with the panel open lands the target in the free middle', () => {
		follow();
		expect(targetX()).toBeCloseTo(720, 6);
	});

	it('looking ahead with the panel open: the free middle and 2/3 of the height', () => {
		map.pitch = 60;
		vm.lookAhead(true);
		follow();
		expect(targetX()).toBeCloseTo(720, 6);
		// screen y of the target: 1 px = 0.001 deg, canvas 600 high
		expect(300 + (map.center.lat - target.latitude) / 0.001).toBeCloseTo(400, 6);
	});

	it('a panel hidden while following: eases to the middle of the whole map', () => {
		follow();
		panelRight = 0;
		frames(2);
		// Not before the strip has held its size.
		expect(targetX()).toBeCloseTo(720, 6);
		frames(1);
		// 100 ms of a 0.4 s ease over the 220 px to x 500
		expect(targetX()).toBeCloseTo(720 - 220 * (1 - Math.exp(-0.25)), 6);
		frames(60);
		expect(targetX()).toBeCloseTo(500, 2);
	});

	it('a panel opened while following, clear of the target: it stays', () => {
		panelRight = 0;
		follow();
		panelRight = 300;
		frames(20);
		expect(targetX()).toBeCloseTo(500, 6);
	});

	it('a strip that is still shrinking moves nothing, then once to where it ends', () => {
		follow();
		for (panelRight = 400; panelRight > 100; panelRight -= 40) frames(1);
		expect(targetX()).toBeCloseTo(720, 6);
		panelRight = 100;
		frames(60);
		expect(targetX()).toBeCloseTo(550, 2);
	});

	it('a panel hidden and shown again at once moves nothing', () => {
		follow();
		panelRight = 0;
		frames(1);
		panelRight = 440;
		frames(10);
		expect(targetX()).toBeCloseTo(720, 6);
	});

	it('a panel beside the canvas hidden: to the new middle; shown again: it stays', () => {
		panelRight = 0;
		map.left = 400;
		map.width = 600;
		follow();
		expect(targetX()).toBeCloseTo(700, 6);
		map.left = 0;
		frames(1); // the canvas's width lags its left edge
		map.width = 1000;
		frames(60);
		expect(targetX()).toBeCloseTo(500, 2);
		map.left = 400;
		map.width = 600;
		frames(20);
		expect(targetX()).toBeCloseTo(500, 2);
	});

	it('a panel beside the canvas opening within the margin of the target re-aims', () => {
		panelRight = 0;
		follow();
		map.left = 450;
		map.width = 550;
		frames(60);
		expect(targetX()).toBeCloseTo(725, 2);
	});

	it("a height change keeps the target in the middle of the canvas's height", () => {
		panelRight = 0;
		follow();
		for (const height of [350, 600]) {
			map.height = height;
			frames(10);
			const y = height / 2 + (map.center.lat - target.latitude) / 0.001;
			expect(y).toBeCloseTo(height / 2, 6);
		}
	});

	it('a held x that ends under the panel eases to the free middle without a jump', () => {
		panelRight = 0;
		follow();
		expect(targetX()).toBeCloseTo(500, 6);
		panelRight = 640;
		frames(1);
		// 100 ms of a 0.4 s ease over the 320 px to x 820
		expect(targetX()).toBeCloseTo(500 + 320 * (1 - Math.exp(-0.25)), 6);
		frames(60);
		expect(targetX()).toBeCloseTo(820, 2);
	});

	it('a held x within the margin of the panel edge is re-aimed, one outside it is not', () => {
		panelRight = 0;
		follow();
		panelRight = 440; // 60 px left of the target
		frames(10);
		expect(targetX()).toBeCloseTo(500, 6);
		panelRight = 441;
		frames(60);
		expect(targetX()).toBeCloseTo(720.5, 2);
	});

	/** The window, and with it the container, is `width` px wide; the canvas is not yet. */
	const windowTo = (width: number) => (map.right = width);

	it('a window width change: in the free middle once the canvas has followed', () => {
		follow();
		windowTo(1600);
		frames(1);
		expect(targetX()).toBeCloseTo(720, 6);
		map.width = 1600;
		frames(1);
		expect(targetX()).toBeCloseTo(1020, 6);
		windowTo(900);
		frames(1);
		map.width = 900;
		frames(1);
		expect(targetX()).toBeCloseTo(670, 6);
	});

	it('an edge being dragged: each step is answered at once', () => {
		follow();
		for (const width of [1100, 1200, 1300, 1400]) {
			windowTo(width);
			map.width = width - 50; // the canvas lags
			frames(1);
			expect(targetX()).toBeCloseTo((440 + width - 50) / 2, 6);
		}
		map.width = 1400;
		frames(1);
		expect(targetX()).toBeCloseTo(920, 6);
	});

	it("a layout's panel arriving after the canvas is answered at once", () => {
		panelRight = 0;
		follow();
		windowTo(1600);
		map.width = 1600;
		frames(1);
		expect(targetX()).toBeCloseTo(800, 6);
		panelRight = 440;
		frames(1);
		expect(targetX()).toBeCloseTo(1020, 6);
	});

	it('once the width has rested, a panel opening leaves the target', () => {
		panelRight = 0;
		follow();
		windowTo(1600);
		map.width = 1600;
		frames(5);
		panelRight = 440;
		frames(10);
		expect(targetX()).toBeCloseTo(800, 6);
	});

	it('a docked panel moves the left edge: no re-aim while the canvas lags', () => {
		panelRight = 0;
		follow();
		map.left = 60; // the canvas keeps its width for a frame
		frames(1);
		map.width = 940;
		frames(10);
		expect(targetX()).toBeCloseTo(500, 6);
	});

	it('a resume after a gesture re-aims at the free middle', () => {
		follow();
		panelRight = 0;
		frames(5);
		vm.userInteractionStarted();
		vm.userInteractionEnded();
		vi.advanceTimersByTime(2500);
		frames(15);
		expect(targetX()).toBeCloseTo(500, 6);
	});

	it('an off-leash engage snaps the target to the free middle at the new zoom', () => {
		map.center = { lng: 50, lat: 0 };
		store.value = { ...store.value, zoom: 10 };
		vm.beginFollow(() => target, 12);
		vm.followNow();
		// 220 px right of the centre, at a quarter of the ground length per px
		expect(map.center.lng).toBeCloseTo(-0.055, 9);
	});

	describe('and a camera that is already there', () => {
		/** Ground length of one screen pixel at the fake's zoom 10, in degrees. */
		const PX = 360 / (512 * 2 ** 10);
		let at: { latitude: number; longitude: number; speed: number };
		const drive = (view: object) =>
			(vm as unknown as { driveFollow: (v: object) => void }).driveFollow(view);

		beforeEach(async () => {
			panelRight = 0;
			at = { latitude: 0, longitude: 0.01, speed: 0 };
			vm.beginFollow(() => at);
			frames(15);
			await Promise.resolve(); // the engage's redraw
			vi.clearAllMocks();
		});

		it('draws after the page has moved its marker in the same callback', async () => {
			const order: string[] = [];
			map.jumpTo.mockImplementationOnce(() => order.push('camera'));
			map.redraw.mockImplementationOnce(() => order.push('redraw'));
			at = { ...at, longitude: at.longitude + PX };
			// The page's state write queues Svelte's update before followNow runs.
			queueMicrotask(() => order.push('marker'));
			vm.followNow();
			await Promise.resolve();
			expect(order).toEqual(['camera', 'marker', 'redraw']);
		});

		it('draws once per callback however often the camera moved in it', async () => {
			for (let i = 0; i < 3; i++) {
				at = { ...at, longitude: at.longitude + PX };
				frames(1);
			}
			expect(map.jumpTo).toHaveBeenCalledTimes(3);
			await Promise.resolve();
			expect(map.redraw).toHaveBeenCalledTimes(1);
		});

		it.each(['endFollow', 'destroy'] as const)('draws nothing after %s()', async (end) => {
			at = { ...at, longitude: at.longitude + PX };
			vm.followNow();
			expect(map.jumpTo).toHaveBeenCalledTimes(1);
			// the mocked stores hand out no unsubscribe functions
			(vm as unknown as { unsubscribers: unknown[] }).unsubscribers = [];
			vm[end]();
			await Promise.resolve();
			expect(map.redraw).not.toHaveBeenCalled();
		});

		it('a standing target makes no jumpTo, redraw, store or URL write', () => {
			expect(map.center.lng).toBeCloseTo(at.longitude, 9);
			frames(30);
			expect(map.jumpTo).not.toHaveBeenCalled();
			expect(map.redraw).not.toHaveBeenCalled();
			expect(viewStateStore.set).not.toHaveBeenCalled();
			expect(updateURL).not.toHaveBeenCalled();
		});

		it('a target creeping less than the tolerance per frame is still followed', () => {
			for (let i = 0; i < 1000; i++) {
				at = { ...at, longitude: at.longitude + 0.001 * PX };
				frames(1);
				expect(Math.abs(at.longitude - map.center.lng)).toBeLessThan(0.02 * PX);
			}
			expect(map.jumpTo.mock.calls.length).toBeGreaterThan(0);
			expect(map.jumpTo.mock.calls.length).toBeLessThan(1000);
		});

		it('a moving target drives every frame', async () => {
			for (let i = 0; i < 10; i++) {
				at = { ...at, longitude: at.longitude + PX };
				frames(1);
				await Promise.resolve();
			}
			expect(map.jumpTo).toHaveBeenCalledTimes(10);
			expect(map.redraw).toHaveBeenCalledTimes(10);
		});

		it('the bearing alone drives, the shortest way round', () => {
			const view = { longitude: map.center.lng, latitude: map.center.lat };
			drive({ ...view, bearing: 1 });
			expect(map.jumpTo).toHaveBeenCalledTimes(1);
			map.bearing = -180;
			drive({ ...view, bearing: 180 });
			expect(map.jumpTo).toHaveBeenCalledTimes(1);
		});

		it('a camera moved by something else is put back', () => {
			map.center = { lng: map.center.lng + 5 * PX, lat: 0 };
			frames(1);
			expect(map.jumpTo).toHaveBeenCalledTimes(1);
			expect(map.center.lng).toBeCloseTo(at.longitude, 9);
		});

		// goTo writes its destination to the store before the camera gets there.
		it('a store left on another view is written without moving the camera', () => {
			store.value = { ...store.value, longitude: 1, latitude: 1 };
			frames(1);
			expect(map.jumpTo).not.toHaveBeenCalled();
			expect(map.redraw).not.toHaveBeenCalled();
			expect(store.value.longitude).toBeCloseTo(at.longitude, 9);
			expect(store.value.latitude).toBeCloseTo(0, 9);
			expect(updateURL).toHaveBeenCalledTimes(1);
		});
	});

	describe('and a card over its bottom', () => {
		let card: Box | null;
		/** The target's y in canvas px under the current camera. */
		const targetY = () => 300 + (map.center.lat - target.latitude) / 0.001;
		/** A 360 px card, centred, `top` px down the canvas. */
		const cardAt = (top: number) => {
			const left = (map.width - 360) / 2;
			return { left, right: left + 360, top, bottom: top + 170 };
		};

		beforeEach(() => {
			panelRight = 0;
			map.width = 390;
			card = null;
			vm.coveredBottom = (canvas) => cardCover(canvas, card);
		});

		it('closed: the middle, or 2/3 of the height looking ahead', () => {
			follow();
			expect(targetY()).toBeCloseTo(300, 6);
			map.pitch = 60;
			vm.lookAhead(true);
			frames(60);
			expect(targetY()).toBeCloseTo(400, 2);
		});

		it('open on a narrow map: the middle of the height above it', () => {
			card = cardAt(420);
			follow();
			expect(targetY()).toBeCloseTo(210, 6);
		});

		it('open on a narrow map, looking ahead: 2/3 of the height above it', () => {
			card = cardAt(420);
			map.pitch = 60;
			vm.lookAhead(true);
			follow();
			expect(targetY()).toBeCloseTo(280, 6);
		});

		it('open in the middle of a wide map: above it too', () => {
			map.width = 1000;
			card = cardAt(420);
			follow();
			expect(targetY()).toBeCloseTo(210, 6);
		});

		it('dragged aside on a wide map: as without it', () => {
			map.width = 1000;
			card = { left: 0, right: 360, top: 420, bottom: 590 };
			follow();
			expect(targetY()).toBeCloseTo(300, 6);
		});

		it('dragged to the upper half: ignored', () => {
			card = cardAt(20);
			follow();
			expect(targetY()).toBeCloseTo(300, 6);
		});

		it('opening and closing clear of the target does not move it', () => {
			follow();
			card = cardAt(420);
			frames(10);
			expect(targetY()).toBeCloseTo(300, 6);
			card = null;
			frames(10);
			expect(targetY()).toBeCloseTo(300, 6);
		});

		it('opening over the target eases it above the card, and back once it goes', () => {
			follow();
			card = cardAt(340); // 40 px below the target, inside the margin
			frames(1);
			// 100 ms of a 0.4 s ease over the 130 px to y 170
			expect(targetY()).toBeCloseTo(300 - 130 * (1 - Math.exp(-0.25)), 6);
			frames(60);
			expect(targetY()).toBeCloseTo(170, 2);
			card = null;
			frames(60);
			expect(targetY()).toBeCloseTo(300, 2);
		});

		it('a card 20 px shorter moves nothing; the card gone re-aims', () => {
			card = cardAt(420);
			follow();
			card = cardAt(440);
			frames(20);
			expect(targetY()).toBeCloseTo(210, 6);
			card = null;
			frames(60);
			expect(targetY()).toBeCloseTo(300, 2);
		});

		it('opening with no follow makes no camera call', () => {
			card = cardAt(300);
			frames(2);
			expect(map.jumpTo).not.toHaveBeenCalled();
			expect(map.flyTo).not.toHaveBeenCalled();
		});
	});

	describe('and a card over its top', () => {
		let strip: Box | null;
		let card: Box | null;
		/** The target's y in canvas px under the current camera. */
		const targetY = () => 300 + (map.center.lat - target.latitude) / 0.001;
		/** A 300 px strip, centred, whose bottom edge is `bottom` px down the canvas. */
		const stripTo = (bottom: number) => ({ left: 45, right: 345, top: bottom - 107, bottom });
		const cardAt = (top: number) => ({ left: 15, right: 375, top, bottom: top + 170 });

		beforeEach(() => {
			panelRight = 0;
			map.width = 390;
			strip = null;
			card = null;
			vm.coveredTop = (canvas) => cardCoverTop(canvas, strip);
			vm.coveredBottom = (canvas) => cardCover(canvas, card);
		});

		it('closed: the middle, as before', () => {
			follow();
			expect(targetY()).toBeCloseTo(300, 6);
		});

		it('under a strip a flat map has the target in the middle of the rest', () => {
			strip = stripTo(190);
			follow();
			expect(targetY()).toBeCloseTo((190 + 600) / 2, 6);
		});

		it('the tilt steers it steadily down to 2/3 of the rest, without a step', () => {
			strip = stripTo(190);
			follow();
			let last = targetY();
			// Every degree moves it a fifteenth of the way, up to 15; past that it stays.
			for (let pitch = 1; pitch <= 30; pitch++) {
				map.pitch = pitch;
				frames(40);
				const share = 0.5 + Math.min(1, pitch / 15) / 6;
				expect(targetY()).toBeCloseTo(190 + 410 * share, 1);
				expect(targetY() - last).toBeLessThan(410 / 90 + 0.1);
				last = targetY();
			}
		});

		it('with a card at the bottom too, the middle of what is left between them', () => {
			strip = stripTo(190);
			card = cardAt(420);
			follow();
			expect(targetY()).toBeCloseTo((190 + 420) / 2, 6);
		});

		it('a strip on a wide map does not count', () => {
			map.width = 1000;
			strip = { left: 20, right: 320, top: 80, bottom: 187 };
			follow();
			expect(targetY()).toBeCloseTo(300, 6);
		});

		it('a band of 110 px between strip and card still takes the target', () => {
			strip = stripTo(187);
			card = { left: 15, right: 375, top: 295, bottom: 600 };
			follow();
			expect(targetY()).toBeCloseTo(187 + 108 / 2, 6);
		});

		it('covers that leave under 70 px fall back to the bottom card alone', () => {
			strip = stripTo(190);
			card = { left: 15, right: 375, top: 250, bottom: 600 };
			follow();
			expect(targetY()).toBeCloseTo(125, 6);
			expect(Number.isFinite(map.center.lat)).toBe(true);
		});

		it('appearing and going eases rather than jumps', () => {
			follow();
			strip = stripTo(190);
			frames(1);
			const placed = (190 + 600) / 2;
			expect(targetY()).toBeCloseTo(300 + (placed - 300) * (1 - Math.exp(-0.25)), 6);
			frames(60);
			expect(targetY()).toBeCloseTo(placed, 2);
			strip = null;
			frames(1);
			expect(targetY()).toBeCloseTo(300 + (placed - 300) * Math.exp(-0.25), 3);
			frames(60);
			expect(targetY()).toBeCloseTo(300, 2);
		});

		it('with no follow it makes no camera call', () => {
			strip = stripTo(190);
			frames(2);
			expect(map.jumpTo).not.toHaveBeenCalled();
		});
	});
});
