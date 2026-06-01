import type { Map, AnimationOptions } from '$lib/types/mapbox';
import { ViewportPriority } from '$lib/types/mapbox';
import { easeCubicInOut } from 'd3-ease';
import { get } from 'svelte/store';
import { LiveData, followDevice, deviceData } from '$lib/stores/shared';
import { viewStateStore, type ViewState } from '$lib/stores/viewState';
import { updateURL } from '$lib/utils/viewStateUrl';
import { browser } from '$app/environment';

const TRANSITION_DURATION = {
    NORMAL: 800,
    IMMEDIATE: 660,
    FOLLOW: 800
};
const POSITION_TOLERANCE = 0.000001;
const TILT_ROTATION_THRESHOLD = 15;
// Smoothing is the caller's job (time-delayed buffered playback in both /map and
// /trip-replay). VM just animates whatever target it's told to. Short fixed
// duration absorbs sub-frame jitter without adding visible lag.
const FOLLOW_DURATION_MS = 60;
// Heading is smoothed with a critically-damped spring (no overshoot), restored
// from the original follow camera and stiffened a touch. ω = √K = 3 rad/s →
// ~0.33 s time constant. This is the per-frame equivalent of the old 800 ms cubic
// ease-per-fix: a strong low-pass that absorbs GPS-course noise and the per-fix
// angular-velocity kinks. Raise K to chase the heading harder, lower to soften.
const BEARING_SPRING_K = 9;
const BEARING_SPRING_D = 2 * Math.sqrt(BEARING_SPRING_K); // critical damping
// The heading spring's speed-up is driven by the INPUT RATE — how many genuine
// fixes arrive per wall-second, measured inside the VM (noteInputFix). The pages
// just signal "a fix happened"; the VM infers the Hz. Live is a few Hz and jittery,
// replay is a steady stream, so we measure with a sliding window (averages out the
// live variance). timeScale = inputHz / BASELINE, clamped to [1, MAX]: at/below
// baseline (live, 1× replay) no speed-up; fast replay chases harder but is capped
// so it stays smooth instead of twitchy.
const INPUT_RATE_WINDOW_MS = 4000;   // sliding window for measuring input Hz — wide
                                     // (3–5 s) so the rate (and thus the spring speed)
                                     // doesn't wobble with live's few-Hz jitter
const INPUT_RATE_BASELINE_HZ = 5;    // at/below this, heading runs at 1× (no speed-up)
const HEADING_RATE_MAX = 6;          // cap on heading spring speed-up — lower = smoother

enum ViewportState {
    IDLE,
    FOLLOWING,
    USER_INTERACTION,
    TRANSITIONING
}

export class ViewportManager {
    private map: Map;
    private state: ViewportState = ViewportState.IDLE;
    private currentFollowedDeviceId: number | null = null;
    private unsubscribers: Array<() => void> = [];
    private isUpdatingFromManager = false;
    
    private currentPriority: ViewportPriority | null = null;
    private isTransitioning = false;
    private transitionTimeout: ReturnType<typeof setTimeout> | null = null;
    private currentMoveendHandler: (() => void) | null = null;
    private pendingUrlSync: Partial<ViewState> | null = null;
    private resumeFollowTimeout: ReturnType<typeof setTimeout> | null = null;
    private lastInteractionEndMs = 0;
    private lastFedDeviceLat: number | null = null;
    private lastFedDeviceLng: number | null = null;
    private followBearingDeg: number | null = null;  // spring-smoothed heading
    private followBearingVelDeg = 0;                  // bearing spring velocity (deg/s)
    private lastFollowMs = 0;
    private fixWallTimes: number[] = [];              // wall times of recent fixes (input-rate window)
    private inputRateHz = 0;                          // measured input rate (fixes/sec)
    private recenterUntilMs = 0;                      // a "jump to" transition is playing until this wall time

    constructor(map: Map, initialViewState: ViewState) {
        this.map = map;
        
        viewStateStore.set(initialViewState);
        
        this.unsubscribers.push(
            followDevice.subscribe((deviceId: number | null) => {
                if (deviceId !== this.currentFollowedDeviceId) {
                    // Tear down the previous follow before starting a new one, so a direct
                    // switch A→B behaves like A→null→B (no stale follow state from A).
                    this.stopFollowing();
                    if (deviceId !== null) this.followDevice(deviceId);
                    this.currentFollowedDeviceId = deviceId;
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
    
    public followDevice(deviceId: number): void {
        console.log(`[ViewportManager] starting follow on device ${deviceId}`);

        // Stop any in-flight animation from the previous follow, then arm following.
        // We do NOT move the camera here: the per-frame follow() loop is the single
        // camera authority and does the smooth jump-to on its next frame, once this
        // call stack has unwound and map.stop() has settled. Issuing a flyTo here —
        // synchronously, right after stopping the previous animation in the same stack
        // — corrupted MapLibre's render-task queue and hung the main thread.
        this.cancelCurrentTransition();
        this.resetFollowSmoothing();

        if (this.currentFollowedDeviceId === deviceId) return;

        this.currentFollowedDeviceId = deviceId;
        this.state = ViewportState.FOLLOWING;
    }

    public stopFollowing(): void {
        console.log('[ViewportManager] ending follow');
        this.cancelCurrentTransition();
        this.currentFollowedDeviceId = null;
        this.state = ViewportState.IDLE;
        this.resetFollowSmoothing();
    }

    private resetFollowSmoothing(): void {
        this.lastFedDeviceLat = null;
        this.lastFedDeviceLng = null;
        this.followBearingDeg = null;
        this.followBearingVelDeg = 0;
        this.lastFollowMs = 0;
        this.fixWallTimes = [];
        this.inputRateHz = 0;
        this.recenterUntilMs = 0;
    }

    /**
     * Signal that a genuine new fix arrived (live: per WS fix for the followed
     * device; replay: per path point the playhead crosses). The VM infers the input
     * rate from the cadence of these calls — a sliding window over wall time, which
     * averages out live's few-Hz jitter while tracking replay's steady stream. Pages
     * pass no rate/speed value; only the event.
     */
    public noteInputFix(): void {
        const now = Date.now();
        this.fixWallTimes.push(now);
        const cutoff = now - INPUT_RATE_WINDOW_MS;
        while (this.fixWallTimes.length && this.fixWallTimes[0] < cutoff) this.fixWallTimes.shift();
        this.inputRateHz = this.fixWallTimes.length * (1000 / INPUT_RATE_WINDOW_MS);
    }

    /**
     * The single per-frame follow entry point, shared by /map (live) and
     * /trip-replay. The caller smooths via FollowEngine and hands us an already
     * time-buffered target every RAF frame; we just animate to it through the one
     * `goTo()` mover (60 ms easeTo, same-priority mid-flight redirect — no map.stop).
     *
     * Rotation is a camera concern, so it lives here: only rotate toward heading
     * when the map is pitched into 3D and the target is actually moving; otherwise
     * keep the current bearing.
     */
    public follow(
        target: { latitude: number; longitude: number; course?: number; speed?: number },
        zoom?: number
    ): void {
        if (!Number.isFinite(target.latitude) || !Number.isFinite(target.longitude)) return;
        if (this.state === ViewportState.USER_INTERACTION) return;
        if (Date.now() - this.lastInteractionEndMs < 2000) return;

        const now = Date.now();
        // A "jump to" recenter transition is in flight → let it play out; don't
        // override it with the per-frame tight follow (overriding it is what made the
        // recenter/resume snap before).
        if (now < this.recenterUntilMs) { this.lastFollowMs = now; return; }

        // First follow call after a gap = newly followed (state was reset, so
        // lastFollowMs is 0) or resuming after a break (the 2 s interaction cooldown
        // leaves a >0.5 s hole in follow calls). Either event → one smooth "jump to".
        const rawDt = this.lastFollowMs ? (now - this.lastFollowMs) / 1000 : 0;
        const resuming = this.lastFollowMs === 0 || rawDt > 0.5;

        const MIN_SPEED_KMH = 5;
        const pitch = this.map.getPitch();
        const shouldRotate =
            pitch > TILT_ROTATION_THRESHOLD &&
            (target.speed ?? 0) >= MIN_SPEED_KMH &&
            typeof target.course === 'number' &&
            Number.isFinite(target.course);

        // Critically-damped spring drives the camera bearing toward the target heading
        // — smooth ease-in-out, no overshoot. Seed from the current camera bearing on a
        // resume so it eases in from where the camera is. The spring runs faster when
        // fixes arrive faster (inputRateHz, measured in the VM) so the heading keeps up
        // at high replay speed, capped so it isn't twitchy. Substepped for stability.
        let bearing: number | undefined;
        if (shouldRotate) {
            if (this.followBearingDeg === null || resuming) {
                this.followBearingDeg = this.map.getBearing();
                this.followBearingVelDeg = 0;
            } else {
                const timeScale = Math.max(1, Math.min(this.inputRateHz / INPUT_RATE_BASELINE_HZ, HEADING_RATE_MAX));
                let remaining = Math.min(rawDt, 0.1) * timeScale;
                const STEP = 0.02;
                let guard = 128;
                while (remaining > 1e-4 && guard-- > 0) {
                    const dt = Math.min(remaining, STEP);
                    const err = ((target.course! - this.followBearingDeg + 540) % 360) - 180;
                    const accel = BEARING_SPRING_K * err - BEARING_SPRING_D * this.followBearingVelDeg;
                    this.followBearingVelDeg += accel * dt;
                    this.followBearingDeg = (this.followBearingDeg + this.followBearingVelDeg * dt + 360) % 360;
                    remaining -= dt;
                }
            }
            bearing = this.followBearingDeg;
        } else {
            // Not rotating → forget the spring state so it re-seeds next time.
            this.followBearingDeg = null;
            this.followBearingVelDeg = 0;
        }

        const viewState: Partial<ViewState> = {
            longitude: target.longitude,
            latitude: target.latitude,
            ...(bearing !== undefined ? { bearing } : {}),
            ...(zoom !== undefined && Number.isFinite(zoom) ? { zoom } : {})
        };

        this.lastFollowMs = now;

        if (resuming) {
            // Newly followed or resuming after a break → one smooth eased "jump to" the
            // device (followStateChanged → flyTo), and hold the per-frame tight follow
            // off until it lands so it isn't cut short.
            this.recenterUntilMs = now + TRANSITION_DURATION.IMMEDIATE + 200;
            // Anchor the flyTo to the committed zoom, not the live camera zoom. flyTo
            // arcs out and back; if a switch interrupts it mid-arc, a target-less flyTo
            // would lock onto the transient zoomed-out value. The store zoom is only
            // written by deliberate changes (initial/user), never the arc, so it stays
            // the stable zoom to return to across rapid device switches.
            const stableZoom = (zoom !== undefined && Number.isFinite(zoom))
                ? zoom
                : (get(viewStateStore) as ViewState).zoom;
            this.goTo({ ...viewState, zoom: stableZoom, followStateChanged: true }, ViewportPriority.DEVICE_FOLLOW);
            return;
        }

        this.goTo(viewState, ViewportPriority.DEVICE_FOLLOW);
    }

    /** Release the follow transition state (call when follow stops). */
    public endFollow(): void {
        this.cancelCurrentTransition();
        this.resetFollowSmoothing();
    }

    /**
     * Fit the camera to a lng/lat bounding box, through the single `goTo` mover (so
     * the store/URL stay correct — unlike a direct `map.fitBounds`, which moves the
     * map behind the VM's back and leaves `viewStateStore.zoom` stale, making follow
     * snap back to the page's initial zoom).
     */
    public fitBounds(bounds: [[number, number], [number, number]], padding = 60): void {
        const cam = this.map.cameraForBounds(bounds, { padding });
        if (!cam || !cam.center) return;
        const center = cam.center as any;
        const lng = typeof center.lng === 'number' ? center.lng : center[0];
        const lat = typeof center.lat === 'number' ? center.lat : center[1];
        if (!Number.isFinite(lng) || !Number.isFinite(lat) || !Number.isFinite(cam.zoom)) return;
        this.cancelCurrentTransition();
        this.goTo({ longitude: lng, latitude: lat, zoom: cam.zoom }, ViewportPriority.URL_SYNC);
    }

    public updateWithLatestDevicePosition(): void {
        if (this.state !== ViewportState.FOLLOWING || this.currentFollowedDeviceId === null) {
            return;
        }
        
        const $LiveData = get(LiveData);
        const latestPosition = $LiveData?.positions?.[this.currentFollowedDeviceId];
        
        if (!latestPosition) {
            return;
        }
        
        if (
            typeof latestPosition.latitude !== 'number' ||
            typeof latestPosition.longitude !== 'number' ||
            (latestPosition.latitude === 0 && latestPosition.longitude === 0)
        ) {
            const $deviceData = get(deviceData);
            const deviceName = $deviceData?.[this.currentFollowedDeviceId]?.name ?? `ID ${this.currentFollowedDeviceId}`;
            console.warn(`[ViewportManager] Ignoring invalid position data for ${deviceName}:`, latestPosition);
            return;
        }
        
        // Dedupe: this function fires on every WS message (any device). Skip if the
        // followed device's raw position hasn't changed since last time we fed the VM.
        // Comparing against viewstate is unreliable because EMA smoothing leaves a gap.
        if (
            this.lastFedDeviceLat === latestPosition.latitude &&
            this.lastFedDeviceLng === latestPosition.longitude
        ) {
            return;
        }
        this.lastFedDeviceLat = latestPosition.latitude;
        this.lastFedDeviceLng = latestPosition.longitude;

        const currentViewState = get(viewStateStore) as ViewState;
        const minSpeedInKnots = 4 * 0.539957;
        const shouldRotate = currentViewState.pitch > TILT_ROTATION_THRESHOLD &&
                            latestPosition.speed > minSpeedInKnots &&
                            latestPosition.course !== undefined;
        
        const newViewState: Partial<ViewState> = {
            longitude: latestPosition.longitude,
            latitude: latestPosition.latitude,
            ...(shouldRotate && { bearing: latestPosition.course })
        };
        
        this.goTo(newViewState, ViewportPriority.DEVICE_FOLLOW, {
            duration: TRANSITION_DURATION.FOLLOW,
            easing: easeCubicInOut
        });
    }
    
    public goTo(viewState: Partial<ViewState>, priority: ViewportPriority, options: AnimationOptions = {}): void {
        if (this.currentPriority !== null && priority < this.currentPriority) {
            if (priority === ViewportPriority.URL_SYNC && this.state === ViewportState.USER_INTERACTION) {
                this.pendingUrlSync = viewState;
                return;
            }
            return;
        }

        if (priority === ViewportPriority.DEVICE_FOLLOW && this.currentPriority === ViewportPriority.DEVICE_FOLLOW) {
            // Mid-flight redirect: detach handlers without stopping the animation.
            // MapLibre starts the new easeTo from the current in-flight camera position.
            if (this.transitionTimeout) { clearTimeout(this.transitionTimeout); this.transitionTimeout = null; }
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
            : (isFollowStateChange ? TRANSITION_DURATION.IMMEDIATE : (options.duration || TRANSITION_DURATION.NORMAL));

        const flyToOptions: any = {
            center: [newViewState.longitude, newViewState.latitude],
            duration,
            easing: options.easing || easeCubicInOut
        };

        if ('zoom'    in viewState) flyToOptions.zoom    = newViewState.zoom;
        if ('bearing' in viewState) flyToOptions.bearing = newViewState.bearing;
        if ('pitch'   in viewState) flyToOptions.pitch   = newViewState.pitch;

        this.isUpdatingFromManager = true;
        viewStateStore.set(newViewState);

        const onTransitionFinish = () => {
            this.isTransitioning = false;
            this.currentPriority = null;
            this.isUpdatingFromManager = false;
            
            if (this.currentFollowedDeviceId !== null) {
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
    
    private cancelCurrentTransition(): void {
        if (this.transitionTimeout) {
            clearTimeout(this.transitionTimeout);
            this.transitionTimeout = null;
        }
        
        if (this.currentMoveendHandler) {
            this.map.off('moveend', this.currentMoveendHandler);
            this.currentMoveendHandler = null;
        }
        
        if (this.isTransitioning) {
            this.map.stop();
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

        if (this.isTransitioning && this.currentPriority !== ViewportPriority.USER_INTERACTION) {
            return;
        }

        if (this.currentPriority !== null && this.currentPriority < ViewportPriority.USER_INTERACTION) {
            this.cancelCurrentTransition();
        }

        if (this.state === ViewportState.FOLLOWING) {
            // Keep currentFollowedDeviceId so we can resume later; mark as user-interaction.
            this.state = ViewportState.USER_INTERACTION;
        }
        
        // State may have been set above when pausing follow; ensure it is USER_INTERACTION
        this.state = ViewportState.USER_INTERACTION;
        this.currentPriority = ViewportPriority.USER_INTERACTION;
        this.resetFollowSmoothing();
    }
    
    public userInteractionEnded(): void {
        console.log('[ViewportManager] user interaction ended');
        this.lastInteractionEndMs = Date.now();
        this.state = ViewportState.IDLE;

        if (this.resumeFollowTimeout) { clearTimeout(this.resumeFollowTimeout); this.resumeFollowTimeout = null; }
        this.resumeFollowTimeout = setTimeout(() => {
            // Just flip back to FOLLOWING. The per-frame follow() loop detects the gap
            // and does the smooth "jump to" recenter itself — no raw-latest jump here.
            if (this.state === ViewportState.IDLE && this.currentFollowedDeviceId !== null) {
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

    private setupMapListeners(): void {
        // React only to ACTUAL user gestures. Critical: pitchstart/rotatestart/zoomstart
        // ALSO fire when our own easeTo changes those properties programmatically. Filter
        // by `e.originalEvent` — set for user input (mouse/touch/wheel), undefined for
        // programmatic. dragstart is gesture-only and always safe.
        const onStart = (e: any) => {
            if (e && e.type !== 'dragstart' && !e.originalEvent) return; // programmatic
            if (this.isTransitioning) return;
            this.userInteractionStarted();
        };
        const onEnd = (e: any) => {
            if (e && e.type !== 'dragend' && !e.originalEvent) return;   // programmatic
            if (this.isTransitioning) return;
            this.userInteractionEnded();
        };

        this.map.on('dragstart',   onStart);
        this.map.on('pitchstart',  onStart);
        this.map.on('rotatestart', onStart);
        this.map.on('zoomstart',   onStart);

        this.map.on('dragend',   onEnd);
        this.map.on('pitchend',  onEnd);
        this.map.on('rotateend', onEnd);
        this.map.on('zoomend',   onEnd);
    }
    
    public isFollowing(): boolean {
        return this.state === ViewportState.FOLLOWING;
    }
    
    public getFollowedDeviceId(): number | null {
        return this.currentFollowedDeviceId;
    }

    public destroy(): void {
        console.log('[ViewportManager] destroyed');
        // Stop any in-flight camera animation before the map is torn down. MapShell
        // runs this cleanup and THEN calls map.remove(); a still-running easeTo/flyTo
        // would otherwise tick onto a removed map and crash. This only bit when
        // following (trip-replay → /map mid-chase), since that is the one teardown
        // path with a live animation. cancelCurrentTransition() also clears the
        // transition timeout and moveend handler.
        this.cancelCurrentTransition();

        this.unsubscribers.forEach(unsubscribe => unsubscribe());
        this.unsubscribers = [];
    }
}
