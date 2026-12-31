import type { Map, AnimationOptions, CameraOptions, MapLibreEvent } from '$lib/types/mapbox';
import { ViewportPriority } from '$lib/types/mapbox';
import { easeCubicInOut } from 'd3-ease';
import { get } from 'svelte/store';
import { followDevice, followPoint, type FollowPoint } from '$lib/stores/shared';
import { viewStateStore, type ViewState } from '$lib/stores/viewState';
import { updateURL } from '$lib/utils/viewStateUrl';
import { HeadingSpring } from '$lib/utils/viewport/headingSpring';
import { CameraRecenter, isOffLeash } from '$lib/utils/viewport/cameraRecenter';
import { FollowEngine, type FollowFix, type FollowSample } from '$lib/utils/follow/followEngine';
import { motionOf } from '$lib/utils/follow/liveMotion';
import { browser } from '$app/environment';
import { FOLLOW_BAND_PX } from '$lib/utils/cardPlacement';

const TRANSITION_DURATION = {
	NORMAL: 800
};
const POSITION_TOLERANCE = 0.000001;
const TILT_ROTATION_THRESHOLD = 15;
// Heading smoothing (spring constants, input-rate speed-up) lives in
// HeadingSpring — pure math. Per-frame integration is capped here: the follow
// loop runs per RAF, so one call never integrates more than a tenth of a
// second of wall time.
const FOLLOW_FRAME_DT_MAX_S = 0.1;
// Follow is yielded for this long after a gesture ends, so the user can look
// around without the camera fighting them. It is WALL time, so at high playback
// speed the target runs a long way during it — the recenter below (snap when
// off-leash) is what makes that safe, not a shorter cooldown.
const INTERACTION_COOLDOWN_MS = 2000;
// How long the follow loop yields after a wheel tick, so the scroll-zoom gesture can
// survive long enough to activate. See the lastWheelMs field.
const WHEEL_YIELD_MS = 250;
// Leash. Beyond this many viewport-heights from the camera, an eased catch-up is
// the wrong move — it would pan across half the world, and at high playback speed
// the target outruns the pan anyway. Snap instead.
const SNAP_VIEWPORTS = 1.5;
// The held follow position is re-aimed once it is closer than this to what covers
// the map or to an edge of the canvas.
const FOLLOW_MARGIN_PX = 60;
// Height of a follow target in the free part of a tilted map, from its top, when
// looking ahead or under a card over the top: the top two thirds show where it is
// heading. On a flat map the target is in the middle, and the tilt steers between.
const LOOK_AHEAD_Y = 2 / 3;
// Time constant (s) of the eased change of the target's screen height.
const FOCUS_EASE_S = 0.4;
// A cover that got smaller frees its space once its size has held this long, so that one
// that animates or is being resized moves the camera once.
const COVER_SETTLE_MS = 200;
// A follow frame this close to the camera leaves it alone: far below what shows, also
// in the magnified foreground of a pitched map, and above float round-off.
const STILL_CENTER_PX = 0.01;
const STILL_ZOOM = 1e-5;
const STILL_BEARING_DEG = 0.001;

/** A held follow position along one axis, in px of the `free` uncovered length:
 *  moved to the fraction `at` of it when `stale`, covered or within the margin of an end. */
function holdIn(held: number, free: number, at: number, stale: boolean): number {
	const margin = free >= 2 * FOLLOW_MARGIN_PX ? FOLLOW_MARGIN_PX : free / 4;
	return stale || held < margin || held > free - margin ? free * at : held;
}

/** A cover's size, or the window x where the free map starts, in px, watched for having
 *  come to rest smaller by more than FOLLOW_MARGIN_PX: a card's height changes with its
 *  text, and that must not move the camera. */
class SettlingCover {
	private rested = 0;
	private seen = 0;
	private seenAt = 0;

	reset(px: number): void {
		this.rested = this.seen = px;
	}

	/** True once, in the frame such a size has held for COVER_SETTLE_MS. */
	shrank(px: number, now: number): boolean {
		if (px !== this.seen) {
			this.seen = px;
			this.seenAt = now;
		}
		if (now - this.seenAt < COVER_SETTLE_MS) return false;
		const freed = this.rested - px > FOLLOW_MARGIN_PX;
		// A few px less keeps the size it rested at, so that such steps add up.
		if (freed || px > this.rested) this.rested = px;
		return freed;
	}
}

/** Whether what `wanted` sets is what `have` already shows, at `zoom`. */
function isStill(have: ViewState, wanted: Partial<ViewState>, zoom: number): boolean {
	const turn = (deg: number) => deg - 360 * Math.round(deg / 360); // shortest way round
	const pxPerDeg = (512 * 2 ** zoom) / 360;
	const x = turn(wanted.longitude! - have.longitude) * pxPerDeg;
	const y =
		((wanted.latitude! - have.latitude) * pxPerDeg) / Math.cos((have.latitude * Math.PI) / 180);
	return (
		Math.hypot(x, y) < STILL_CENTER_PX &&
		(wanted.zoom === undefined || Math.abs(wanted.zoom - have.zoom) < STILL_ZOOM) &&
		(wanted.bearing === undefined ||
			Math.abs(turn(wanted.bearing - have.bearing)) < STILL_BEARING_DEG)
	);
}

/** The canvas's left edge in window x, its size, and how much of its width (from the
 *  left) and height (from the bottom and from the top) is covered. `right` is the map
 *  container's right edge in window x. */
interface FreeArea {
	left: number;
	right: number;
	width: number;
	covered: number;
	height: number;
	under: number;
	above: number;
}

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
	/**
	 * Fired on each genuine user camera gesture (pan/zoom/rotate/pitch), already
	 * filtered against our own programmatic moves via the same guard the follow-yield
	 * uses. Lets a consumer know the viewer has taken the camera off its last
	 * automated framing — e.g. to stop re-fitting a view they have since adjusted.
	 */
	onUserGesture?: () => void;
}

/**
 * The single camera authority for every route/track view (/map, /trip-replay,
 * /tripshare). Owns the per-frame follow loop, the live position buffer, the
 * heading spring, gesture yield/resume, and store/URL sync.
 *
 * Follow sessions:
 * - live feed: `beginFollow()` + `pushFix()` per fix — the internal FollowEngine
 *   buffers, the loop samples it behind the feed and publishes the point (followPoint);
 * - playback/scrub: `beginFollow(source)` — the source returns the per-frame
 *   target from the page's own clock (trackSample at a playhead);
 * - /map's session is driven by the followDevice store (subscription below).
 *
 * Disengage is two-tier, uniform for all consumers: a casual gesture
 * (pan/drag/rotate/zoom) yields and follow auto-resumes 2 s after it ends,
 * except a transient session, which ends with the gesture; a double-click
 * disengages permanently until re-engaged.
 *
 * Engaging and resuming both run an eased recenter that re-aims at the live target
 * every frame (so it converges even when the target is moving at 60x playback), and
 * snap instead of easing when the target is off-leash — see CameraRecenter/isOffLeash.
 * Nothing in the camera path is a low-pass: every filter whose lag scales with target
 * velocity (easeTo, spring-damper) has been tried here and removed.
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
	private transientFollow = false;
	private headingSpring = new HeadingSpring(); // smooths the camera bearing toward the target heading
	private recenter = new CameraRecenter(); // eased catch-up onto the target on engage/resume
	private lastFollowMs = 0;
	private redrawQueued = false; // see queueRedraw
	private aheadRequested = false; // see lookAhead
	private focusYNow = 0.5; // target's screen height as a fraction of the canvas from the top, eased
	private holdY = 0.5; // wanted, see followY
	private holdFocus = 0.5; // the focus holdY was chosen for
	private holdTop = 0; // the covered top holdY was chosen for
	private leftEdge = new SettlingCover(); // canvas left + covered, in window x
	private bottomCover = new SettlingCover();
	// The target's x while following, in window px: a panel floating in, or resizing
	// the map container, does not move it. See followX.
	private holdX = 0; // wanted
	private xNow = 0; // applied value, eased toward holdX
	private holdRight = 0; // map's right edge holdX was chosen at
	private rightMovedAt: number | null = null; // while that edge has not come to rest

	// ── Follow session ──────────────────────────────────────────────────────
	private ownEngine = new FollowEngine(); // live buffer for pushFix-fed sessions
	// The store-driven follow takes the device's own, which its marker steps otherwise.
	private engine = this.ownEngine;
	private followSource: FollowSource | null = null;
	private followActive = false;
	private followRaf: number | null = null;
	private pageDriven = false; // followNow ran since the loop's last callback
	private publishes = false; // followPoint holds this session's point
	private storeDriven = false; // session came from the followDevice store
	private storeDeviceId: string | null = null; // subscription dedupe
	private pendingEngageZoom: number | undefined;
	private requestedZoom: number | undefined; // see zoomFollow
	// Map pointer is pressed. The per-frame jumpTo calls _stop(false) →
	// handlers.stop() → handler.reset(), which wipes a not-yet-threshold gesture
	// every frame, so `dragstart` never fires and the camera can't be grabbed. While
	// the pointer is down the follow loop yields (below) so the gesture can develop.
	private pointerDown = false;
	// Same wound, different gesture: scroll-zoom has NO pointer-down phase, so the gate
	// above cannot cover it. The per-frame jumpTo reset the ScrollZoomHandler's
	// accumulated delta on every frame, `zoomstart` never fired, and the wheel did
	// nothing at all while following. Timestamp of the last wheel tick — the loop yields
	// for WHEEL_YIELD_MS after it, long enough for the handler to activate (from then on
	// USER_INTERACTION takes over, exactly as for a drag).
	private lastWheelMs = 0;
	// Genuine user camera input so far: gesture starts and wheel ticks. An automated
	// fit compares it with the count at its request (see fitBoundsSettled).
	private userMoves = 0;

	constructor(
		map: Map,
		initialViewState: ViewState,
		private readonly opts: ViewportManagerOptions = {}
	) {
		this.map = map;

		viewStateStore.set(initialViewState);

		this.unsubscribers.push(
			followDevice.subscribe((deviceId: string | null) => {
				if (deviceId === this.storeDeviceId) return;
				// Tear down the previous follow before starting a new one, so a direct
				// switch A→B behaves like A→null→B (no stale follow state from A).
				this.storeDeviceId = deviceId;
				this.endFollow();
				if (deviceId !== null) {
					console.log(`[ViewportManager] starting follow on device ${deviceId}`);
					this.beginFollow();
					this.storeDriven = true;
					this.engine = motionOf(deviceId);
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
	 *
	 * `engageZoomMin` overrides the consumer's configured floor for THIS session
	 * only (still engage-once). Playback needs it: the configured floor is tuned
	 * for a live feed at real speed and is far too tight once the ×-chip multiplies
	 * the ground speed.
	 *
	 * `transient`: engages without the post-gesture cooldown and ends when a map
	 * gesture ends, instead of resuming.
	 */
	public beginFollow(source?: FollowSource, engageZoomMin?: number, transient = false): void {
		this.endFollow();
		this.followSource = source ?? null;
		this.followActive = true;
		this.transientFollow = transient;
		if (transient) this.lastInteractionEndMs = 0;
		this.state = ViewportState.FOLLOWING;
		this.pendingEngageZoom = engageZoomMin ?? this.opts.engageZoomMin;
		this.followRaf = requestAnimationFrame(this.followTick);
	}

	/**
	 * Ease the running follow to `zoom`, in or out (engageZoomMin only zooms in). A
	 * user gesture drops the request, and none is taken while one is in progress.
	 */
	public zoomFollow(zoom: number): void {
		if (this.followActive && this.state !== ViewportState.USER_INTERACTION) {
			this.requestedZoom = zoom;
		}
	}

	/** The zoom the follow is on its way to: requested, engaging or being eased to,
	 *  else the camera's own. */
	public get followZoom(): number {
		if (this.requestedZoom !== undefined) return this.requestedZoom;
		if (this.pendingEngageZoom !== undefined) {
			return Math.max((get(viewStateStore) as ViewState).zoom, this.pendingEngageZoom);
		}
		return this.recenter.targetZoom ?? this.map.getZoom();
	}

	/** Ask for the follow target below the middle of a tilted map (followY). Off, it is
	 *  centred, unless something covers the top. */
	public lookAhead(on: boolean): void {
		this.aheadRequested = on;
	}

	/** End the follow session: stop the loop, drop buffers, release transitions. */
	public endFollow(): void {
		if (this.followRaf !== null) {
			cancelAnimationFrame(this.followRaf);
			this.followRaf = null;
		}
		this.redrawQueued = false;
		this.pageDriven = false;
		const wasActive = this.followActive;
		this.followActive = false;
		this.followSource = null;
		this.transientFollow = false;
		this.storeDriven = false;
		this.engine.setWay([]);
		this.engine = this.ownEngine;
		this.engine.reset();
		this.publishPoint(null);
		this.resetFollowSmoothing();
		if (wasActive) {
			console.log('[ViewportManager] ending follow');
			this.cancelCurrentTransition();
			this.state = ViewportState.IDLE;
		}
	}

	/**
	 * Feed the live fixes of one update into the follow buffer, at their own fix
	 * times (followEngine).
	 */
	public pushFix(fix: FollowFix | FollowFix[]): void {
		const good = (Array.isArray(fix) ? fix : [fix]).filter(
			// (0, 0) is Traccar's default for "no fix".
			(f) => Number.isFinite(f.lat) && Number.isFinite(f.lng) && (f.lat !== 0 || f.lng !== 0)
		);
		this.engine.push(good);
	}

	/** The forecast's way ahead of the followed device, for it to run on between fixes. */
	public setWay(way: [number, number][], kmh?: number[]): void {
		this.engine.setWay(way, kmh);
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
		this.recenter.cancel();
		this.requestedZoom = undefined;
		this.lastFollowMs = 0;
	}

	// The one follow loop, shared by every consumer. It stays out while a page drives
	// with followNow: two follow frames in one browser frame draw the map twice.
	private followTick = (): void => {
		if (!this.followActive) {
			this.followRaf = null;
			return;
		}
		this.followRaf = requestAnimationFrame(this.followTick);
		if (this.pageDriven) this.pageDriven = false;
		else this.runFollowFrame();
	};

	/**
	 * Run one follow frame now. A playback page calls it from its clock's frame
	 * callback, after setting the playhead, so the camera and the marker come from
	 * the same playhead in the same callback. The loop skips its own frame for it,
	 * whichever of the two callbacks runs first, and takes over again once the calls
	 * stop. The map is drawn once that callback's page updates are done (queueRedraw).
	 */
	public followNow(): void {
		if (!this.followActive) return;
		this.pageDriven = true;
		this.runFollowFrame();
	}

	// Ask the session source for a target (playback/scrub), fall back to the live
	// buffer, and animate one frame toward it. A live target is published first:
	// what marks the vehicle moves with it, also while a gesture holds the camera.
	private runFollowFrame(): void {
		let target = this.followSource ? this.followSource() : null;
		if (target) this.publishPoint(null);
		else {
			const step = this.engine.step(Date.now());
			if (step) {
				// Per fix the vehicle reaches, not per delivery: a batch is no burst.
				for (let i = 0; i < step.crossed; i++) this.headingSpring.noteInputFix();
				const { sample, ts, passedTs, ahead } = step;
				this.publishPoint({
					key: this.storeDriven ? this.storeDeviceId : null,
					lat: sample.latitude,
					lng: sample.longitude,
					ts,
					passedTs,
					ahead
				});
				target = sample;
			}
		}
		if (target) this.followFrame(target);
	}

	private publishPoint(point: FollowPoint | null): void {
		if (!point && !this.publishes) return;
		this.publishes = point !== null;
		followPoint.set(point);
	}

	/**
	 * One follow frame: yield to the user, honor the post-gesture cooldown, then
	 * either run the eased recenter (engage/resume) or drive the tight follow.
	 *
	 * Rotation is a camera concern, so it lives here: only rotate toward heading
	 * when the map is pitched into 3D and the target is actually moving;
	 * otherwise keep the current bearing.
	 */
	private followFrame(target: FollowSample): void {
		if (!Number.isFinite(target.latitude) || !Number.isFinite(target.longitude)) return;
		if (this.state === ViewportState.USER_INTERACTION) return;
		// Pointer down but no drag threshold crossed yet: driving the camera here
		// would reset the nascent gesture (see the pointerDown field). Yield until it
		// either ends or becomes a drag (→ USER_INTERACTION above).
		if (this.pointerDown) return;

		const now = Date.now();
		// A wheel tick just landed: yield so the scroll-zoom handler isn't reset out from
		// under itself by this frame's jumpTo (see lastWheelMs).
		if (now - this.lastWheelMs < WHEEL_YIELD_MS) return;
		// A scroll zoom runs on after its last wheel tick (its ease, then a 200 ms timer
		// before zoomend). This frame's jumpTo would stop it short and fire zoomend after
		// the recenter below has already read the stored zoom.
		if (this.map.scrollZoom.isActive()) return;
		if (now - this.lastInteractionEndMs < INTERACTION_COOLDOWN_MS) return;

		// First follow frame after a gap = newly engaged (state was reset, so
		// lastFollowMs is 0) or resuming after a break (the interaction cooldown leaves
		// a >0.5 s hole in follow frames). Either event → open a recenter. A hole while a
		// recenter is still open is a slow frame, not a break: under load every frame
		// can take over 0.5 s, and reopening restarted the ease from the camera each
		// frame, so the camera never left where it was.
		const rawDt = this.lastFollowMs ? (now - this.lastFollowMs) / 1000 : 0;
		const resuming = this.lastFollowMs === 0 || (rawDt > 0.5 && !this.recenter.active);
		this.lastFollowMs = now;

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

		// Engage/resume: ease onto the target — unless it is off-leash, in which case
		// snap (recenter stays closed and the tight follow below lands on it directly).
		const tilt = Math.min(1, pitch / TILT_ROTATION_THRESHOLD);
		const ease = 1 - Math.exp(-Math.min(rawDt, FOLLOW_FRAME_DT_MAX_S) / FOCUS_EASE_S);
		const area = this.freeArea(); // one layout read for both axes
		const x = this.followX(area, resuming, ease);
		this.followY(area, tilt, resuming, ease);
		let aim = this.aimAt(target, bearing, x);

		let snapZoom: number | undefined;
		if (resuming || this.requestedZoom !== undefined) snapZoom = this.openRecenter(aim, now);
		if (snapZoom !== undefined) {
			// The snap changes the zoom in this frame: the offset is a screen distance,
			// so its ground length scales with it.
			const k = 2 ** (this.map.getZoom() - snapZoom);
			aim = {
				lng: target.longitude + (aim.lng - target.longitude) * k,
				lat: target.latitude + (aim.lat - target.latitude) * k
			};
		}

		const frame = this.recenter.step(aim, now);
		this.driveFollow(
			frame
				? {
						longitude: frame.lng,
						latitude: frame.lat,
						zoom: frame.zoom,
						...(bearing !== undefined ? { bearing } : {})
					}
				: {
						longitude: aim.lng,
						latitude: aim.lat,
						...(bearing !== undefined ? { bearing } : {}),
						...(snapZoom !== undefined ? { zoom: snapZoom } : {})
					}
		);
	}

	/**
	 * Canvas x for the target in this follow frame. On a resume it is the middle of
	 * the part of the canvas no panel covers; after that it is held in window px. It
	 * moves to the free middle again, eased, when the held x is under the panel or
	 * within FOLLOW_MARGIN_PX of it or of a side, or when the free part has gained space
	 * on its left: a panel over the map covers less, or one beside it lets the canvas grow.
	 *
	 * The map's right edge moves with the window's width only, no panel stands there. While it moves, and COVER_SETTLE_MS on, the held x follows at once: the
	 * canvas is resized frames after its container, a layout's panel later still.
	 */
	private followX(area: FreeArea, resuming: boolean, ease: number): number {
		const { left, right, width, covered } = area;
		const from = covered < width ? covered : 0;
		const now = Date.now();
		if (resuming) {
			this.leftEdge.reset(left + covered);
			this.rightMovedAt = null;
		} else if (Math.abs(right - this.holdRight) > 0.5) this.rightMovedAt = now;
		this.holdRight = right;
		const resized = this.rightMovedAt !== null;
		// The frame that finds the edge rested still renews: frames can be far apart.
		if (resized && now - this.rightMovedAt! >= COVER_SETTLE_MS) this.rightMovedAt = null;
		const freed = this.leftEdge.shrank(left + covered, now);
		const stale = resuming || resized || freed;
		this.holdX = left + from + holdIn(this.holdX - left - from, width - from, 0.5, stale);
		const atOnce = resuming || resized;
		this.xNow = atOnce ? this.holdX : this.xNow + (this.holdX - this.xNow) * ease;
		return this.xNow - left;
	}

	/**
	 * Set focusYNow, the target's height for this follow frame. On a resume, or when
	 * the wanted fraction or the covered top changes, it is that fraction of the canvas
	 * between its covered top and bottom; after that it is held. It moves there again,
	 * eased, when the held height is under a cover or within FOLLOW_MARGIN_PX of it, or
	 * the covered bottom has become smaller. The fraction is the middle on a flat map
	 * and, looking ahead or under a covered top, LOOK_AHEAD_Y at a `tilt` of 1.
	 */
	private followY(area: FreeArea, tilt: number, resuming: boolean, ease: number): void {
		const { height, under } = area;
		const bottom = under < height ? under : 0;
		// Covers that overlap, or leave too little room, fall back to the bottom one alone.
		const top = area.above > 0 && height - bottom - area.above >= FOLLOW_BAND_PX ? area.above : 0;
		const free = height - bottom - top;
		const ahead = this.aheadRequested || top > 0;
		const at = ahead ? 0.5 + (LOOK_AHEAD_Y - 0.5) * tilt : 0.5;
		if (resuming) this.bottomCover.reset(under);
		const freed = this.bottomCover.shrank(under, Date.now());
		if (free > 0) {
			const stale = resuming || freed || at !== this.holdFocus || top !== this.holdTop;
			this.holdY = (top + holdIn(this.holdY * height - top, free, at, stale)) / height;
			this.holdFocus = at;
			this.holdTop = top;
		}
		this.focusYNow = resuming ? this.holdY : this.focusYNow + (this.holdY - this.focusYNow) * ease;
	}

	/**
	 * Camera centre that puts the target at canvas x `x` (default: the middle) and
	 * focusYNow of the canvas height. The offset is the ground vector between the
	 * canvas centre and that point in the current camera, rotated to `bearing` when
	 * this frame sets one, so it follows pitch, zoom and bearing.
	 */
	private aimAt(target: FollowSample, bearing?: number, x?: number): { lng: number; lat: number } {
		const aim = { lng: target.longitude, lat: target.latitude };
		const { clientWidth: w, clientHeight: h } = this.map.getCanvas();
		if (!w || !h) return aim;
		const atX = x ?? w / 2;
		if (Math.abs(atX - w / 2) < 0.5 && Math.abs(this.focusYNow - 0.5) < 1e-3) return aim;
		const c = this.map.unproject([w / 2, h / 2]);
		const f = this.map.unproject([atX, h * this.focusYNow]);
		const k = Math.cos((aim.lat * Math.PI) / 180);
		let e = (c.lng - f.lng) * k,
			n = c.lat - f.lat;
		if (!Number.isFinite(e) || !Number.isFinite(n)) return aim;
		if (bearing !== undefined) {
			const d = ((bearing - this.map.getBearing()) * Math.PI) / 180;
			[e, n] = [e * Math.cos(d) + n * Math.sin(d), n * Math.cos(d) - e * Math.sin(d)];
		}
		return { lng: aim.lng + e / k, lat: aim.lat + n };
	}

	/**
	 * Open a recenter onto the target — or, if it is off-leash, leave the recenter
	 * closed and return the zoom the caller should snap with this frame.
	 *
	 * The zoom recentring settles on is the COMMITTED zoom, not the live camera zoom:
	 * the store zoom is only written by deliberate changes (initial/user), so it stays
	 * the stable zoom to return to across rapid device switches.
	 */
	private openRecenter(dest: { lng: number; lat: number }, now: number): number | undefined {
		let targetZoom = (get(viewStateStore) as ViewState).zoom;
		// Engage-once zoom floor (per-consumer option): applied on the session's first
		// recenter only — gesture resumes keep the user's chosen zoom.
		if (this.pendingEngageZoom !== undefined) {
			targetZoom = Math.max(targetZoom, this.pendingEngageZoom);
			this.pendingEngageZoom = undefined;
		}
		if (this.requestedZoom !== undefined) {
			targetZoom = this.requestedZoom;
			this.requestedZoom = undefined;
		}

		const center = this.map.getCenter();
		const camera = {
			lng: center.lng,
			lat: center.lat,
			zoom: this.map.getZoom(),
			heightPx: this.map.getCanvas().clientHeight || 600
		};
		if (isOffLeash(camera, dest, SNAP_VIEWPORTS)) {
			this.recenter.cancel();
			return targetZoom;
		}

		this.recenter.open(camera, targetZoom, now);
		return undefined;
	}

	/**
	 * Tight per-frame follow drive: snap the camera to the already-smooth target
	 * (FollowEngine adaptive lag for live, trackSample at the playhead for
	 * playback) with jumpTo — deliberately NO easeTo. A fixed-duration easeTo is a
	 * low-pass whose lag grows with on-screen speed, so the camera trailed further
	 * the higher the playback multiplier, and its cubic ease restarted every frame
	 * stuttered. The source is already jitter-free, so we don't re-smooth the
	 * centre; the bearing stays spring-smoothed by the caller. Store/URL stay in
	 * sync as goTo would, minus the transition state machine (follow is one
	 * continuous state, not a train of transitions).
	 *
	 * A camera already there is not moved or redrawn. The test is against the map, not
	 * the last frame's target, so a slow creep adds up and a camera moved from outside
	 * is put back.
	 */
	private driveFollow(viewState: Partial<ViewState>): void {
		const stored = get(viewStateStore) as ViewState;
		const next = { ...stored, ...viewState };
		const center = this.map.getCenter();
		const zoom = this.map.getZoom();
		const camera = {
			longitude: center.lng,
			latitude: center.lat,
			zoom,
			pitch: this.map.getPitch(),
			bearing: this.map.getBearing()
		};
		if (isStill(camera, viewState, zoom)) {
			// The store can still hold the destination of a flight (goTo) that never
			// moved the camera; only then is it written without a camera move.
			if (isStill(stored, viewState, zoom)) return;
		} else {
			this.map.jumpTo({
				center: [next.longitude, next.latitude],
				...(viewState.bearing !== undefined ? { bearing: next.bearing } : {}),
				...(viewState.zoom !== undefined ? { zoom: next.zoom } : {})
			});
			this.queueRedraw();
		}
		this.isUpdatingFromManager = true;
		viewStateStore.set(next);
		this.isUpdatingFromManager = false;
		if (browser) updateURL(next);
	}

	/**
	 * Draw the moved camera in the browser frame that moved it: DOM markers follow
	 * jumpTo at once, and left to the map's own frame callback, which is queued ahead
	 * of the follow's, the canvas would show them over the previous camera. Drawn in
	 * a microtask, not at once: a playback page's marker is a deck.gl layer, which
	 * Svelte hands over in a microtask of the same callback, queued before this one.
	 */
	private queueRedraw(): void {
		if (this.redrawQueued) return;
		this.redrawQueued = true;
		queueMicrotask(() => {
			if (!this.redrawQueued) return; // the follow ended meanwhile
			this.redrawQueued = false;
			this.map.redraw();
		});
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
		const room = this.freeArea();
		// A short or narrow map takes less: cameraForBounds answers nothing when the
		// paddings leave no room, and the camera would stay where it was.
		const side = Math.min(room.height, room.width - room.covered);
		const wanted = opts.padding ?? 60;
		const pad = side > 0 ? Math.min(wanted, Math.round(side / 5)) : wanted;
		if (room.above + 2 * pad >= room.height) room.above = 0;
		const cam = this.map.cameraForBounds(bounds, {
			padding: { top: pad + room.above, bottom: pad, right: pad, left: pad + room.covered },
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

	/**
	 * Pixels of the canvas, from its left edge (window x `canvasLeft`), under a panel
	 * that floats over the map. Read when the camera is framed (each fit, each follow
	 * frame), so what is framed lands beside the panel. A panel opening or closing
	 * does not itself move a camera that follows nothing.
	 */
	public coveredLeft: (canvasLeft: number) => number = () => 0;

	/**
	 * Pixels of the canvas, from its bottom edge up, under a card that floats over the
	 * map; `canvas` is its box in window px. Read by each follow frame, so the followed
	 * device stays above the card. A card opening moves the camera only when it would
	 * hide the device; a card going frees its space to the follow.
	 */
	public coveredBottom: (canvas: DOMRect) => number = () => 0;

	/**
	 * Pixels of the canvas, from its top edge down, under a card that floats over the
	 * map; `canvas` is its box in window px. Read like `coveredBottom`. Zero for a
	 * page with no such card.
	 */
	public coveredTop: (canvas: DOMRect) => number = () => 0;

	private freeArea(): FreeArea {
		const canvas = this.map.getCanvas();
		const box = canvas.getBoundingClientRect();
		return {
			left: box.left,
			right: this.map.getContainer().getBoundingClientRect().right,
			width: canvas.clientWidth,
			covered: this.coveredLeft(box.left),
			height: canvas.clientHeight,
			under: this.coveredBottom(box),
			above: Math.max(0, this.coveredTop(box))
		};
	}

	/** The user-input count an automated fit compares against; see fitBoundsSettled. */
	public get userMoveCount(): number {
		return this.userMoves;
	}

	/**
	 * `fitBounds` once the canvas has stopped resizing. A page whose panel or band
	 * mounts with the data it frames (route analysis' chart band) shrinks the canvas
	 * a frame or two after the data arrives; a fit against the old size keeps its
	 * zoom through the resize and ends up under the band. Waits for the canvas size
	 * to hold over two frames (at most MAX_SETTLE_FRAMES).
	 *
	 * This is the automated fit, and it yields: it is dropped once a follow session
	 * is active, the map pointer is down, or the user has moved the camera (gesture
	 * or wheel) since `since`, the userMoveCount when the caller asked for the
	 * framing (by default, this call). Under load the wait runs to seconds, and a fit
	 * landing then would throw away the camera the user or a follow has taken.
	 */
	public fitBoundsSettled(
		bounds: [[number, number], [number, number]],
		opts: { padding?: number; maxZoom?: number; pitch?: number } = {},
		since = this.userMoves
	): void {
		const MAX_SETTLE_FRAMES = 60;
		const size = () => {
			const c = this.map.getCanvas();
			return `${c.clientWidth}x${c.clientHeight}`;
		};
		let last = size();
		let same = 0;
		let frames = 0;
		const step = () => {
			if (this.followActive || this.pointerDown || this.userMoves !== since) {
				console.log('[ViewportManager] framing dropped: the camera is taken');
				return;
			}
			const now = size();
			same = now === last ? same + 1 : 0;
			last = now;
			if (same >= 2 || ++frames >= MAX_SETTLE_FRAMES) this.fitBounds(bounds, opts);
			else requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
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

		this.cancelCurrentTransition();

		this.currentPriority = priority;
		this.isTransitioning = true;
		this.state = ViewportState.TRANSITIONING;

		const currentViewState = get(viewStateStore) as ViewState;
		const newViewState: ViewState = { ...currentViewState, ...viewState };

		const duration = options.duration || TRANSITION_DURATION.NORMAL;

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

		this.map.flyTo(flyToOptions);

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
		// The camera a gesture leaves goes to viewStateStore in every state: a follow
		// begun before the gesture ended (a chart press inside a scroll zoom's finish)
		// has already left USER_INTERACTION, and its recenter reads the stored zoom.
		const camera = this.commitCamera();
		// Only leave interaction mode if we are in it — stray end events (e.g. the
		// tail of a programmatic transition) must not reset a live state machine.
		if (this.state !== ViewportState.USER_INTERACTION) return;
		console.log('[ViewportManager] user interaction ended');
		this.lastInteractionEndMs = Date.now();
		this.state = ViewportState.IDLE;
		if (this.transientFollow) this.endFollow();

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

		if (browser) {
			updateURL(camera);
		}

		if (this.pendingUrlSync) {
			const pending = this.pendingUrlSync;
			this.pendingUrlSync = null;
			this.goTo(pending, ViewportPriority.URL_SYNC);
		}
	}

	/** Write the map's camera to viewStateStore and return it. */
	private commitCamera(): ViewState {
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
		setTimeout(() => {
			this.isUpdatingFromManager = false;
		}, 50);
		return finalViewState;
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
		// The wheel is the exception: a scroll zoom MapLibre starts from its 40 ms
		// wheel-classification timeout (a single notch) fires zoomstart and zoomend with
		// no originalEvent. Its zoomstart is told apart by the scroll handler being active,
		// its zoomend by arriving inside the interaction it opened (no programmatic move
		// runs during one: goTo yields, follow yields).
		const onStart = (e: MapLibreEvent) => {
			const wheel = e?.type === 'zoomstart' && this.map.scrollZoom.isActive();
			if (e && e.type !== 'dragstart' && !e.originalEvent && !wheel) return; // programmatic
			this.userMoves++;
			this.opts.onUserGesture?.(); // a real gesture reached here — the viewer took the camera
			// No isTransitioning bail — the check above already proved this is a real
			// gesture, and during follow an easeTo is in flight nearly every frame, so
			// bailing here would drop it. Let it pre-empt (see userInteractionStarted).
			this.userInteractionStarted();
		};
		const onEnd = (e: MapLibreEvent) => {
			const wheel = e?.type === 'zoomend' && this.state === ViewportState.USER_INTERACTION;
			if (e && e.type !== 'dragend' && !e.originalEvent && !wheel) return; // programmatic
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
		if (browser) window.addEventListener('mouseup', this.mouseRelease, true);
		this.map.on('touchend', pointerUp);
		this.map.on('touchcancel', pointerUp);
		this.map.on('dragend', pointerUp); // a drag can release off-canvas — clear here too

		// The same gate for the wheel, which never goes through a pointer press (see the
		// lastWheelMs field). Without it, scroll-zoom is dead the whole time follow runs.
		this.map.on('wheel', () => {
			this.lastWheelMs = Date.now();
			this.userMoves++;
		});

		// Tier 2 of the disengage model: double-click anywhere permanently stops
		// following (the default double-click zoom still plays — only follow ends).
		this.map.on('dblclick', () => {
			if (this.followActive) this.hardDisengageFollow();
		});
	}

	/**
	 * A mouse release, wherever it lands. MapLibre ends a mouse drag only on a
	 * mouseup over the map container (its drag handlers have no mouseupWindow): released
	 * over the device list or a side panel, the drag stays active until the next mouse
	 * move, and until then no dragend commits the camera. The camera is final at the
	 * release, so a gesture in progress commits it here.
	 */
	private mouseRelease = (): void => {
		if (!this.pointerDown) return;
		this.pointerDown = false;
		if (this.state === ViewportState.USER_INTERACTION) updateURL(this.commitCamera());
	};

	public destroy(): void {
		console.log('[ViewportManager] destroyed');
		if (browser) window.removeEventListener('mouseup', this.mouseRelease, true);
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
