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
    private lastFollowUrlUpdateMs = 0;
    private farJumpUntilMs = 0;
    
    constructor(map: Map, initialViewState: ViewState) {
        this.map = map;
        
        viewStateStore.set(initialViewState);
        
        this.unsubscribers.push(
            followDevice.subscribe((deviceId: number | null) => {
                if (deviceId !== this.currentFollowedDeviceId) {
                    if (deviceId === null) {
                        this.stopFollowing();
                    } else {
                        this.followDevice(deviceId);
                    }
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

        // If there's a new follow device incoming, cancel the current one.
        this.cancelCurrentTransition();
        this.resetFollowSmoothing();

        if (this.currentFollowedDeviceId === deviceId) return;

        this.currentFollowedDeviceId = deviceId;
        this.state = ViewportState.FOLLOWING;
        
        const $LiveData = get(LiveData);
        const lastPosition = $LiveData?.positions?.[deviceId];
        
        if (lastPosition && 
            typeof lastPosition.latitude === 'number' &&
            typeof lastPosition.longitude === 'number') {
            this.goTo({
                longitude: lastPosition.longitude,
                latitude: lastPosition.latitude,
                followStateChanged: true
            }, ViewportPriority.DEVICE_FOLLOW);
        }
    }
    
    public stopFollowing(): void {
        console.log('[ViewportManager] ending follow');
        this.currentFollowedDeviceId = null;
        this.state = ViewportState.IDLE;
        this.resetFollowSmoothing();
    }

    private resetFollowSmoothing(): void {
        this.lastFedDeviceLat = null;
        this.lastFedDeviceLng = null;
    }

    public replayGoTo(
        pos: { latitude: number; longitude: number; course: number; speed: number },
        zoom?: number
    ): void {
        if (this.state === ViewportState.USER_INTERACTION) return;
        if (Date.now() - this.lastInteractionEndMs < 2000) return;

        const MIN_SPEED_KMH = 5;
        const pitch = this.map.getPitch();
        const shouldRotate = pitch > TILT_ROTATION_THRESHOLD && pos.speed >= MIN_SPEED_KMH;
        const bearing = shouldRotate ? pos.course : this.map.getBearing();

        this.goTo(
            { longitude: pos.longitude, latitude: pos.latitude, bearing, ...(zoom !== undefined ? { zoom } : {}) },
            ViewportPriority.DEVICE_FOLLOW
        );
    }

    /**
     * Set the camera directly to a target — used by the live follow tracker which
     * provides already-smoothed (α-β filtered + spring-damped) positions every
     * RAF frame. No internal animation; the caller's smoothing IS the animation.
     * Respects USER_INTERACTION state and the 2s post-interaction cooldown.
     */
    public setFollowTarget(
        lat: number,
        lng: number,
        bearing: number | null = null,
        zoom?: number,
        animateMs: number = 0
    ): void {
        // Refuse NaN/Infinity outright — MapLibre crashes "failed to invert matrix"
        // when fed bad numbers. Better to skip the frame than to break the canvas.
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (bearing !== null && !Number.isFinite(bearing)) bearing = null;
        if (zoom !== undefined && !Number.isFinite(zoom)) zoom = undefined;

        if (this.state === ViewportState.USER_INTERACTION) return;
        if (Date.now() - this.lastInteractionEndMs < 2000) return;
        // Skip mid-flight per-frame updates while an animated jump is still playing —
        // otherwise jumpTo every 16ms would override the in-progress easeTo.
        if (Date.now() < this.farJumpUntilMs) return;

        // Auto-detect far jump from current map position. Triggers smooth easeTo for
        // follow-on-click, device switching, GPS teleport, etc. — without needing the
        // caller to know about distance. Cheap: just an equirectangular hypot.
        if (animateMs === 0) {
            const cam = this.map.getCenter();
            const dLat = (lat - cam.lat) * 111_320;
            const dLng = (lng - cam.lng) * 111_320 * Math.cos(cam.lat * Math.PI / 180);
            if (Math.sqrt(dLat * dLat + dLng * dLng) > 200) {
                animateMs = 800;
            }
        }

        const opts: any = { center: [lng, lat] };
        if (bearing !== null) opts.bearing = bearing;
        if (zoom !== undefined) opts.zoom = zoom;

        if (animateMs > 0) {
            // Smooth animated transition for far jumps (e.g. switching devices, teleport).
            opts.duration = animateMs;
            this.map.easeTo(opts);
            this.farJumpUntilMs = Date.now() + animateMs;
        } else {
            this.map.jumpTo(opts);
        }

        const current = get(viewStateStore) as ViewState;
        const next: ViewState = {
            ...current,
            latitude: lat,
            longitude: lng,
            ...(bearing !== null ? { bearing } : {}),
            ...(zoom !== undefined ? { zoom } : {})
        };
        this.isUpdatingFromManager = true;
        viewStateStore.set(next);
        // Throttle URL writes: at 60Hz the browser may silently drop history.replaceState
        // calls (or rate-limit them). 4Hz is plenty for the URL to reflect motion.
        const nowMs = Date.now();
        if (browser && nowMs - this.lastFollowUrlUpdateMs > 250) {
            this.lastFollowUrlUpdateMs = nowMs;
            updateURL(next);
        }
        setTimeout(() => { this.isUpdatingFromManager = false; }, 50);
    }

    public endReplayMode(): void {
        this.cancelCurrentTransition();
        this.resetFollowSmoothing();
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
            if (this.state === ViewportState.IDLE && this.currentFollowedDeviceId !== null) {
                this.state = ViewportState.FOLLOWING;
                this.updateWithLatestDevicePosition();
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
        if (this.transitionTimeout) {
            clearTimeout(this.transitionTimeout);
            this.transitionTimeout = null;
        }
        
        if (this.currentMoveendHandler) {
            this.map.off('moveend', this.currentMoveendHandler);
            this.currentMoveendHandler = null;
        }
        
        this.unsubscribers.forEach(unsubscribe => unsubscribe());
        this.unsubscribers = [];
    }
}
