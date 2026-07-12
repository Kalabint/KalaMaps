import type { Map, AnimationOptions, CameraOptions, MapLibreEvent } from '$lib/types/mapbox';
import { ViewportPriority } from '$lib/types/mapbox';
import { easeCubicInOut } from 'd3-ease';
import { get } from 'svelte/store';
import { followDevice } from '$lib/stores/shared';
import { viewStateStore, type ViewState } from '$lib/stores/viewState';
import { updateURL } from '$lib/utils/viewStateUrl';
import { HeadingSpring } from '$lib/utils/viewport/headingSpring';
import { FollowEngine, type FollowFix, type FollowSample } from '$lib/utils/follow/followEngine';
import { browser } from '$app/environment';

const TRANSITION_DURATION = {
	NORMAL: 800,
	IMMEDIATE: 660,
	FOLLOW: 800
};
const POSITION_TOLERANCE = 0.000001;
const TILT_ROTATION_THRESHOLD = 15;
// Smoothing is the follow source's job (time-buffered playback — the internal
// FollowEngine for live feeds, interpolateFix over a playhead for replay). The
// VM just animates whatever target the source yields. Short fixed duration
// absorbs sub-frame jitter without adding visible lag.
const FOLLOW_DURATION_MS = 60;
// Heading smoothing (spring constants, input-rate speed-up) lives in
// HeadingSpring — pure math. Per-frame integration is capped here: the follow
// loop runs per RAF, so one call never integrates more than a tenth of a
// second of wall time.
const FOLLOW_FRAME_DT_MAX_S = 0.1;

enum ViewportState {
	IDLE,
	FOLLOWING,
	USER_INTERACTION,
	TRANSITIONING
}

/** Per-frame camera-target provider for a follow session (playback/scrub). */
export type FollowSource = () => FollowSample | null;

export interface ViewportManagerOptions {
	/** Zoom floor applied ONCE when a follow session engages (not on gesture resume). */
	engageZoomMin?: number;
	/**
	 * Called after a double-click permanently disengaged a page-driven follow
	 * session (one begun via beginFollow), so the page can update its UI state.
	 * Store-driven sessions (followDevice) clear the store instead.
	 */
	onFollowDisengage?: () => void;
}

/**
 * The single camera authority for every route/track view (/map, /trip-replay,
 * /tripshare). Owns the per-frame follow loop, the live position buffer, the
 * heading spring, gesture yield/resume, and store/URL sync.
 *
 * Follow sessions:
 * - live feed: `beginFollow()` + `pushFix()` per fix — the internal FollowEngine
 *   buffers and the loop samples it at (now - adaptive lag);
 * - playback/scrub: `beginFollow(source)` — the source returns the per-frame
 *   target from the page's own clock (interpolateFix over a playhead);
 * - /map's session is driven by the followDevice store (subscription below).
 *
 * Disengage is two-tier, uniform for all consumers: a casual gesture
 * (pan/drag/rotate/zoom) yields and follow auto-resumes 2 s after it ends
 * (deliberate); a double-click disengages permanently until re-engaged.
 */
export class ViewportManager {
	private map: Map;
	private state: ViewportState = ViewportState.IDLE;
	private unsubscribers: Array<() => void> = [];
	private isUpdatingFromManager = false;

	private currentPriority: ViewportPriority | null = null;
	private isTransitioning = false;
	private transitionTimeout: ReturnType<typeof setTimeout> | null = null;
	private currentMoveendHandler: (() => void) | null = null;
	private pendingUrlSync: Partial<ViewState> | null = null;
	private resumeFollowTimeout: ReturnType<typeof setTimeout> | null = null;
	private lastInteractionEndMs = 0;
	private headingSpring = new HeadingSpring(); // smooths the camera bearing toward the target heading
	private lastFollowMs = 0;
	private recenterUntilMs = 0; // a "jump to" transition is playing until this wall time

	// ── Follow session ──────────────────────────────────────────────────────
	private engine = new FollowEngine(); // live buffer for pushFix-fed sessions
	private followSource: FollowSource | null = null;
	private followActive = false;
	private followRaf: number | null = null;
	private storeDriven = false; // session came from the followDevice store
	private storeDeviceId: number | null = null; // subscription dedupe
	private pendingEngageZoom: number | undefined;
	// Map pointer is pressed. The per-frame easeTo calls _stop(false) →
	// handlers.stop() → handler.reset(), which wipes a not-yet-threshold gesture
	// every frame, so `dragstart` never fires and the camera can't be grabbed. While
	// the pointer is down the follow loop yields (below) so the gesture can develop.
	private pointerDown = false;

	constructor(
		map: Map,
		initialViewState: ViewState,
		private readonly opts: ViewportManagerOptions = {}
	) {
		this.map = map;

		viewStateStore.set(initialViewState);

		this.unsubscribers.push(
			followDevice.subscribe((deviceId: number | null) => {
				if (deviceId === this.storeDeviceId) return;
				// Tear down the previous follow before starting a new one, so a direct
				// switch A→B behaves like A→null→B (no stale follow state from A).
				this.storeDeviceId = deviceId;
				this.endFollow();
				if (deviceId !== null) {
					console.log(`[ViewportManager] starting follow on device ${deviceId}`);
					this.beginFollow();
					this.storeDriven = true;
				}
			})
		);

		this.unsubscribers.push(
			viewStateStore.subscribe((viewState: ViewState) => {
				if (!this.isUpdatingFromManager && this.hasSignificantDrift(viewState)) {
					this.goTo(viewState, ViewportPriority.URL_SYNC);
				}
			})
		);

		this.setupMapListeners();
	}

	/**
	 * Arm a follow session and start the per-frame loop. Without a source the
	 * session follows the internal live buffer (feed it via pushFix); with one,
	 * the source is asked for the target every frame (null → fall back to the
	 * buffer, so a page can hand scrub/playback targets over a live feed).
	 *
	 * Does NOT move the camera synchronously: the loop's first frame does the
	 * smooth recenter once this call stack has unwound and any previous
	 * animation has settled. Issuing a flyTo here — synchronously, right after
	 * stopping the previous animation in the same stack — corrupted MapLibre's
	 * render-task queue and hung the main thread.
	 */
	public beginFollow(source?: FollowSource): void {
		this.endFollow();
		this.followSource = source ?? null;
		this.followActive = true;
		this.state = ViewportState.FOLLOWING;
		this.pendingEngageZoom = this.opts.engageZoomMin;
		this.followRaf = requestAnimationFrame(this.followTick);
	}

	/** End the follow session: stop the loop, drop buffers, release transitions. */
	public endFollow(): void {
		if (this.followRaf !== null) {
			cancelAnimationFrame(this.followRaf);
			this.followRaf = null;
		}
		const wasActive = this.followActive;
		this.followActive = false;
		this.followSource = null;
		this.storeDriven = false;
		this.engine.reset();
		this.resetFollowSmoothing();
		if (wasActive) {
			console.log('[ViewportManager] ending follow');
			this.cancelCurrentTransition();
			this.state = ViewportState.IDLE;
		}
	}

	/**
	 * Feed a live fix into the follow buffer (any clock/rate; the adaptive lag
	 * turns it into smooth motion). Movement also drives the heading spring's
	 * input-rate measurement, so callers don't signal that separately.
	 */
	public pushFix(fix: FollowFix): void {
		if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return;
		if (fix.lat === 0 && fix.lng === 0) return; // Traccar default for "no fix"
		const last = this.engine.latest;
		if (!last || last.lat !== fix.lat || last.lng !== fix.lng) {
			this.headingSpring.noteInputFix();
		}
		this.engine.push(fix);
	}

	/**
	 * Signal that a genuine new fix arrived, for sources the VM cannot observe
	 * itself (replay/playback: per path point the playhead crosses). The heading
	 * spring infers the input rate from the cadence of these calls.
	 */
	public noteInputFix(): void {
		this.headingSpring.noteInputFix();
	}

	private resetFollowSmoothing(): void {
		this.headingSpring.reset();
		this.lastFollowMs = 0;
		this.recenterUntilMs = 0;
	}

	// The one follow loop, shared by every consumer. Ask the session source for
	// a target (playback/scrub), fall back to the live buffer sampled at
	// (now - adaptive lag), and animate one frame toward it.
	private followTick = (): void => {
		if (!this.followActive) {
			this.followRaf = null;
			return;
		}
		this.followRaf = requestAnimationFrame(this.followTick);
		const target =
			(this.followSource ? this.followSource() : null) ??
			this.engine.sampleAt(Date.now() - this.engine.lagMs);
		if (target) this.followFrame(target);
	};

	/**
	 * One follow frame: yield to the user, honor the post-gesture cooldown, then
	 * animate toward the target through the one `goTo()` mover (60 ms easeTo,
	 * same-priority mid-flight redirect — no map.stop).
	 *
	 * Rotation is a camera concern, so it lives here: only rotate toward heading
	 * when the map is pitched into 3D and the target is actually moving;
	 * otherwise keep the current bearing.
	 */
	private followFrame(target: FollowSample): void {
		if (!Number.isFinite(target.latitude) || !Number.isFinite(target.longitude)) return;
		if (this.state === ViewportState.USER_INTERACTION) return;
		// Pointer down but no drag threshold crossed yet: driving easeTo here would
		// reset the nascent gesture (see the pointerDown field). Yield until it either
		// ends or becomes a drag (→ USER_INTERACTION above).
		if (this.pointerDown) return;
		if (Date.now() - this.lastInteractionEndMs < 2000) return;

		const now = Date.now();
		// A "jump to" recenter transition is in flight → let it play out; don't
		// override it with the per-frame tight follow (overriding it is what made the
		// recenter/resume snap before).
		if (now < this.recenterUntilMs) {
			this.lastFollowMs = now;
			return;
		}

		// First follow frame after a gap = newly engaged (state was reset, so
		// lastFollowMs is 0) or resuming after a break (the 2 s interaction cooldown
		// leaves a >0.5 s hole in follow frames). Either event → one smooth "jump to".
		const rawDt = this.lastFollowMs ? (now - this.lastFollowMs) / 1000 : 0;
		const resuming = this.lastFollowMs === 0 || rawDt > 0.5;

		const MIN_SPEED_KMH = 5;
		const pitch = this.map.getPitch();
		const shouldRotate =
			pitch > TILT_ROTATION_THRESHOLD &&
			(target.speed ?? 0) >= MIN_SPEED_KMH &&
			typeof target.course === 'number' &&
			Number.isFinite(target.course);

		// HeadingSpring (critically damped) drives the camera bearing toward the
		// target heading — smooth ease-in-out, no overshoot. Seed from the current
		// camera bearing on a resume so it eases in from where the camera is. The
		// spring runs faster when fixes arrive faster (input rate from the
		// pushFix/noteInputFix cadence) so the heading keeps up at high replay
		// speed, capped so it isn't twitchy.
		let bearing: number | undefined;
		if (shouldRotate) {
			bearing =
				!this.headingSpring.isSeeded || resuming
					? this.headingSpring.seed(this.map.getBearing())
					: this.headingSpring.step(target.course!, Math.min(rawDt, FOLLOW_FRAME_DT_MAX_S));
		} else {
			// Not rotating → forget the spring state so it re-seeds next time.
			this.headingSpring.resetBearing();
		}

		const viewState: Partial<ViewState> = {
			longitude: target.longitude,
			latitude: target.latitude,
			...(bearing !== undefined ? { bearing } : {})
		};

		this.lastFollowMs = now;

		if (resuming) {
			// Newly engaged or resuming after a break → one smooth eased "jump to" the
			// target (followStateChanged → flyTo), and hold the per-frame tight follow
			// off until it lands so it isn't cut short.
			this.recenterUntilMs = now + TRANSITION_DURATION.IMMEDIATE + 200;
			// Anchor the flyTo to the committed zoom, not the live camera zoom. flyTo
			// arcs out and back; if a switch interrupts it mid-arc, a target-less flyTo
			// would lock onto the transient zoomed-out value. The store zoom is only
			// written by deliberate changes (initial/user), never the arc, so it stays
			// the stable zoom to return to across rapid device switches.
			let stableZoom = (get(viewStateStore) as ViewState).zoom;
			// Engage-once zoom floor (per-consumer option): applied on the session's
			// first recenter only — gesture resumes keep the user's chosen zoom.
			if (this.pendingEngageZoom !== undefined) {
				stableZoom = Math.max(stableZoom, this.pendingEngageZoom);
				this.pendingEngageZoom = undefined;
			}
			this.goTo(
				{ ...viewState, zoom: stableZoom, followStateChanged: true },
				ViewportPriority.DEVICE_FOLLOW
			);
			return;
		}

		this.driveFollow(viewState);
	}

	/**
	 * Tight per-frame follow drive: snap the camera to the already-smooth target
	 * (FollowEngine adaptive lag for live, interpolateFix over the playhead for
	 * playback) with jumpTo — deliberately NO easeTo. A fixed-duration easeTo is a
	 * low-pass whose lag grows with on-screen speed, so the camera trailed further
	 * the higher the playback multiplier, and its cubic ease restarted every frame
	 * stuttered. The source is already jitter-free, so we don't re-smooth the
	 * centre; the bearing stays spring-smoothed by the caller. Store/URL stay in
	 * sync as goTo would, minus the transition state machine (follow is one
	 * continuous state, not a train of transitions).
	 */
	private driveFollow(viewState: Partial<ViewState>): void {
		const next = { ...(get(viewStateStore) as ViewState), ...viewState };
		this.map.jumpTo({
			center: [next.longitude, next.latitude],
			...(viewState.bearing !== undefined ? { bearing: next.bearing } : {})
		});
		this.isUpdatingFromManager = true;
		viewStateStore.set(next);
		this.isUpdatingFromManager = false;
		if (browser) updateURL(next);
	}

	/**
	 * Fit the camera to a lng/lat bounding box, through the single `goTo` mover (so
	 * the store/URL stay correct — unlike a direct `map.fitBounds`, which moves the
	 * map behind the VM's back and leaves `viewStateStore.zoom` stale, making follow
	 * snap back to the page's initial zoom).
	 */
	public fitBounds(
		bounds: [[number, number], [number, number]],
		opts: { padding?: number; maxZoom?: number; pitch?: number } = {}
	): void {
		const cam = this.map.cameraForBounds(bounds, {
			padding: opts.padding ?? 60,
			...(opts.maxZoom !== undefined ? { maxZoom: opts.maxZoom } : {})
		});
		if (!cam || !cam.center) return;
		const center = cam.center as { lng: number; lat: number } & Record<number, number>;
		const lng = typeof center.lng === 'number' ? center.lng : center[0];
		const lat = typeof center.lat === 'number' ? center.lat : center[1];
		if (!Number.isFinite(lng) || !Number.isFinite(lat) || !Number.isFinite(cam.zoom)) return;
		this.cancelCurrentTransition();
		this.goTo(
			{
				longitude: lng,
				latitude: lat,
				zoom: cam.zoom,
				...(opts.pitch !== undefined ? { pitch: opts.pitch } : {})
			},
			ViewportPriority.URL_SYNC
		);
	}

	public goTo(
		viewState: Partial<ViewState>,
		priority: ViewportPriority,
		options: AnimationOptions = {}
	): void {
		if (this.currentPriority !== null && priority < this.currentPriority) {
			if (priority === ViewportPriority.URL_SYNC && this.state === ViewportState.USER_INTERACTION) {
				this.pendingUrlSync = viewState;
				return;
			}
			return;
		}

		if (
			priority === ViewportPriority.DEVICE_FOLLOW &&
			this.currentPriority === ViewportPriority.DEVICE_FOLLOW
		) {
			// Mid-flight redirect: detach handlers without stopping the animation.
			// MapLibre starts the new easeTo from the current in-flight camera position.
			if (this.transitionTimeout) {
				clearTimeout(this.transitionTimeout);
				this.transitionTimeout = null;
			}
			if (this.currentMoveendHandler) {
				this.map.off('moveend', this.currentMoveendHandler);
				this.currentMoveendHandler = null;
			}
			this.isTransitioning = false;
			this.currentPriority = null;
		} else {
			this.cancelCurrentTransition();
		}

		this.currentPriority = priority;
		this.isTransitioning = true;
		this.state = ViewportState.TRANSITIONING;

		const isFollowStateChange = viewState.followStateChanged === true;
		const isFollow = priority === ViewportPriority.DEVICE_FOLLOW && !isFollowStateChange;

		const currentViewState = get(viewStateStore) as ViewState;
		const newViewState: ViewState = { ...currentViewState, ...viewState };

		const duration = isFollow
			? FOLLOW_DURATION_MS
			: isFollowStateChange
				? TRANSITION_DURATION.IMMEDIATE
				: options.duration || TRANSITION_DURATION.NORMAL;

		const flyToOptions: CameraOptions & AnimationOptions = {
			center: [newViewState.longitude, newViewState.latitude],
			duration,
			easing: options.easing || easeCubicInOut
		};

		if ('zoom' in viewState) flyToOptions.zoom = newViewState.zoom;
		if ('bearing' in viewState) flyToOptions.bearing = newViewState.bearing;
		if ('pitch' in viewState) flyToOptions.pitch = newViewState.pitch;

		this.isUpdatingFromManager = true;
		viewStateStore.set(newViewState);

		const onTransitionFinish = () => {
			this.isTransitioning = false;
			this.currentPriority = null;
			this.isUpdatingFromManager = false;

			if (this.followActive) {
				this.state = ViewportState.FOLLOWING;
			} else {
				this.state = ViewportState.IDLE;
			}

			if (this.pendingUrlSync) {
				const pending = this.pendingUrlSync;
				this.pendingUrlSync = null;
				this.goTo(pending, ViewportPriority.URL_SYNC);
			}
		};

		this.currentMoveendHandler = () => {
			if (this.isTransitioning && this.currentPriority === priority) {
				this.map.off('moveend', this.currentMoveendHandler!);
				this.currentMoveendHandler = null;
				onTransitionFinish();
			}
		};

		this.map.on('moveend', this.currentMoveendHandler);

		if (priority === ViewportPriority.DEVICE_FOLLOW && !isFollowStateChange) {
			this.map.easeTo(flyToOptions);
		} else {
			this.map.flyTo(flyToOptions);
		}

		this.transitionTimeout = setTimeout(() => {
			if (this.isTransitioning && this.currentPriority === priority) {
				if (this.currentMoveendHandler) {
					this.map.off('moveend', this.currentMoveendHandler);
					this.currentMoveendHandler = null;
				}
				onTransitionFinish();
			}
			this.transitionTimeout = null;
		}, duration + 200);

		if (browser) {
			updateURL(newViewState);
		}
	}

	/**
	 * Release the current transition's bookkeeping. `stopCamera` also halts the
	 * in-flight animation via map.stop() — NEVER pass true from a live-gesture
	 * path: MapLibre's public stop() also stops active gesture HANDLERS
	 * (Camera._stop() → handlers.stop()), which kills the user's own drag — the
	 * root cause of "can't steer while following". On a real gesture MapLibre has
	 * already stopped the animation itself (handler activation → _stop(true)), so
	 * detaching our bookkeeping is all that's needed.
	 */
	private cancelCurrentTransition(stopCamera = true): void {
		if (this.transitionTimeout) {
			clearTimeout(this.transitionTimeout);
			this.transitionTimeout = null;
		}

		if (this.currentMoveendHandler) {
			this.map.off('moveend', this.currentMoveendHandler);
			this.currentMoveendHandler = null;
		}

		if (this.isTransitioning) {
			if (stopCamera) this.map.stop();
			this.isTransitioning = false;
			this.currentPriority = null;
		}
	}

	public userInteractionStarted(): void {
		console.log('[ViewportManager] user interaction started');
		// Cancel any scheduled resume as user continued interacting
		if (this.resumeFollowTimeout) {
			clearTimeout(this.resumeFollowTimeout);
			this.resumeFollowTimeout = null;
		}

		// A genuine user gesture pre-empts an in-flight transition: follow keeps a
		// 60 ms easeTo running almost every frame, so bailing on isTransitioning here
		// swallowed mid-follow pans and pinned the camera on the device. Detach our
		// bookkeeping only (stopCamera=false): the gesture already interrupted the
		// animation, and map.stop() would kill the gesture's own handlers.
		if (this.currentPriority !== null && this.currentPriority < ViewportPriority.USER_INTERACTION) {
			this.cancelCurrentTransition(false);
		}

		this.state = ViewportState.USER_INTERACTION;
		this.currentPriority = ViewportPriority.USER_INTERACTION;
		this.isUpdatingFromManager = false;
		this.resetFollowSmoothing();
	}

	public userInteractionEnded(): void {
		// Only leave interaction mode if we are in it — stray end events (e.g. the
		// tail of a programmatic transition) must not reset a live state machine.
		if (this.state !== ViewportState.USER_INTERACTION) return;
		console.log('[ViewportManager] user interaction ended');
		this.lastInteractionEndMs = Date.now();
		this.state = ViewportState.IDLE;

		if (this.resumeFollowTimeout) {
			clearTimeout(this.resumeFollowTimeout);
			this.resumeFollowTimeout = null;
		}
		this.resumeFollowTimeout = setTimeout(() => {
			// Just flip back to FOLLOWING. The follow loop detects the gap and does
			// the smooth "jump to" recenter itself — no raw-latest jump here.
			if (this.state === ViewportState.IDLE && this.followActive) {
				this.state = ViewportState.FOLLOWING;
			}
			this.resumeFollowTimeout = null;
		}, 2000);
		this.currentPriority = null;

		const center = this.map.getCenter();
		const finalViewState: ViewState = {
			longitude: center.lng,
			latitude: center.lat,
			zoom: this.map.getZoom(),
			pitch: this.map.getPitch(),
			bearing: this.map.getBearing()
		};

		this.isUpdatingFromManager = true;
		viewStateStore.set(finalViewState);

		if (browser) {
			updateURL(finalViewState);
		}

		setTimeout(() => {
			this.isUpdatingFromManager = false;
		}, 50);

		if (this.pendingUrlSync) {
			const pending = this.pendingUrlSync;
			this.pendingUrlSync = null;
			this.goTo(pending, ViewportPriority.URL_SYNC);
		}
	}

	private hasSignificantDrift(viewState: ViewState): boolean {
		const mapCenter = this.map.getCenter();
		const currentZoom = this.map.getZoom();
		const currentPitch = this.map.getPitch();
		const currentBearing = this.map.getBearing();

		return (
			Math.abs(mapCenter.lng - viewState.longitude) > POSITION_TOLERANCE ||
			Math.abs(mapCenter.lat - viewState.latitude) > POSITION_TOLERANCE ||
			Math.abs(currentZoom - viewState.zoom) > 0.01 ||
			Math.abs(currentPitch - viewState.pitch) > 0.1 ||
			Math.abs(currentBearing - viewState.bearing) > 0.1
		);
	}

	/** Double-click = permanent disengage (tier 2). Follow stays off until the
	 *  user re-engages via the page's LIVE/follow control. */
	private hardDisengageFollow(): void {
		console.log('[ViewportManager] follow disengaged (double-click)');
		const storeDriven = this.storeDriven;
		this.endFollow();
		if (storeDriven) {
			followDevice.set(null); // store is the UI state on /map
		} else {
			this.opts.onFollowDisengage?.();
		}
	}

	private setupMapListeners(): void {
		// React only to ACTUAL user gestures. Critical: pitchstart/rotatestart/zoomstart
		// ALSO fire when our own easeTo changes those properties programmatically. Filter
		// by `e.originalEvent` — set for user input (mouse/touch/wheel), undefined for
		// programmatic. dragstart is gesture-only and always safe.
		const onStart = (e: MapLibreEvent) => {
			if (e && e.type !== 'dragstart' && !e.originalEvent) return; // programmatic
			// No isTransitioning bail — the check above already proved this is a real
			// gesture, and during follow an easeTo is in flight nearly every frame, so
			// bailing here would drop it. Let it pre-empt (see userInteractionStarted).
			this.userInteractionStarted();
		};
		const onEnd = (e: MapLibreEvent) => {
			if (e && e.type !== 'dragend' && !e.originalEvent) return; // programmatic
			if (this.isTransitioning) return;
			this.userInteractionEnded();
		};

		this.map.on('dragstart', onStart);
		this.map.on('pitchstart', onStart);
		this.map.on('rotatestart', onStart);
		this.map.on('zoomstart', onStart);

		this.map.on('dragend', onEnd);
		this.map.on('pitchend', onEnd);
		this.map.on('rotateend', onEnd);
		this.map.on('zoomend', onEnd);

		// Pause the follow loop the instant the pointer goes down — BEFORE any drag
		// threshold — so the per-frame easeTo's _stop(false) can't reset the gesture
		// mid-press (the real "can't steer while following" cause). Cleared on release;
		// a real drag additionally flips into USER_INTERACTION via dragstart above.
		const pointerDown = () => (this.pointerDown = true);
		const pointerUp = () => (this.pointerDown = false);
		this.map.on('mousedown', pointerDown);
		this.map.on('touchstart', pointerDown);
		this.map.on('mouseup', pointerUp);
		this.map.on('touchend', pointerUp);
		this.map.on('touchcancel', pointerUp);
		this.map.on('dragend', pointerUp); // a drag can release off-canvas — clear here too

		// Tier 2 of the disengage model: double-click anywhere permanently stops
		// following (the default double-click zoom still plays — only follow ends).
		this.map.on('dblclick', () => {
			if (this.followActive) this.hardDisengageFollow();
		});
	}

	public destroy(): void {
		console.log('[ViewportManager] destroyed');
		// Stop the follow loop and any in-flight camera animation before the map is
		// torn down. MapShell runs this cleanup and THEN calls map.remove(); a
		// still-running easeTo/flyTo would otherwise tick onto a removed map and
		// crash. endFollow() also clears the transition timeout and moveend handler.
		this.endFollow();
		this.cancelCurrentTransition();

		this.unsubscribers.forEach((unsubscribe) => unsubscribe());
		this.unsubscribers = [];
	}
}
