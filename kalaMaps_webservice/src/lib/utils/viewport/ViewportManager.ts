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
                    console.log('[ViewportManager] Detected external store edit, syncing via goTo');
                    this.goTo(viewState, ViewportPriority.URL_SYNC);
                }
            })
        );
        
        this.setupMapListeners();
    }
    
    public followDevice(deviceId: number): void {
        console.log(`[ViewportManager] Command: followDevice(${deviceId})`);

        // If there's a new follow device incoming, cancel the current one.
        this.cancelCurrentTransition();
        
        if (this.currentFollowedDeviceId === deviceId) {
            console.log(`[ViewportManager] Already following device ${deviceId}`);
            return;
        }
        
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
        this.currentFollowedDeviceId = null;
        this.state = ViewportState.IDLE;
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

    public endReplayMode(): void {
        this.cancelCurrentTransition();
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
        
        const currentViewState = get(viewStateStore) as ViewState;
        
        if (
            Math.abs(currentViewState.longitude - latestPosition.longitude) < POSITION_TOLERANCE &&
            Math.abs(currentViewState.latitude - latestPosition.latitude) < POSITION_TOLERANCE
        ) {
            return;
        }
        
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
        console.log(`[ViewportManager] goTo called with priority ${ViewportPriority[priority]}`);
        
        if (this.currentPriority !== null && priority < this.currentPriority) {
            if (priority === ViewportPriority.URL_SYNC && this.state === ViewportState.USER_INTERACTION) {
                this.pendingUrlSync = viewState;
                return;
            }
            console.log(`[ViewportManager] Ignoring lower priority request: ${ViewportPriority[priority]}`);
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
        let duration: number;
        if (priority === ViewportPriority.DEVICE_FOLLOW && !isFollowStateChange) {
            duration = 80;
        } else {
            duration = isFollowStateChange ? TRANSITION_DURATION.IMMEDIATE : (options.duration || TRANSITION_DURATION.NORMAL);
        }
        
        const currentViewState = get(viewStateStore) as ViewState;
        const newViewState: ViewState = { ...currentViewState, ...viewState };
        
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
            
            console.log('[ViewportManager] Transition completed');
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
                console.log('[ViewportManager] Transition timeout backup triggered');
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
            console.log('[ViewportManager] Transition cancelled and state reset');
        }
    }
    
    public userInteractionStarted(): void {
        console.log('[ViewportManager] Event: userDidStartInteraction');
        // Cancel any scheduled resume as user continued interacting
        if (this.resumeFollowTimeout) {
            clearTimeout(this.resumeFollowTimeout);
            this.resumeFollowTimeout = null;
        }
        
        if (this.isTransitioning && this.currentPriority !== ViewportPriority.USER_INTERACTION) {
            console.log('[ViewportManager] Ignoring interaction during transition');
            return;
        }
        
        if (this.currentPriority !== null && this.currentPriority < ViewportPriority.USER_INTERACTION) {
            this.cancelCurrentTransition();
        }
        
        if (this.state === ViewportState.FOLLOWING) {
            console.log('[ViewportManager] User interaction while following device - pausing follow');
            // Keep the currentFollowedDeviceId so we can resume later, but mark state as user interaction
            this.state = ViewportState.USER_INTERACTION;
        }
        
        // State may have been set above when pausing follow; ensure it is USER_INTERACTION
        this.state = ViewportState.USER_INTERACTION;
        this.currentPriority = ViewportPriority.USER_INTERACTION;
    }
    
    public userInteractionEnded(): void {
        console.log('[ViewportManager] Event: userDidEndInteraction');
        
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
        this.map.on('movestart', () => {
            if (this.isTransitioning) return;
            this.userInteractionStarted();
        });
        
        this.map.on('dragend', () => {
            if (this.isTransitioning) return;
            
            this.userInteractionEnded();
        });
        
        this.map.on('moveend', () => {
            if (this.isTransitioning) {
                return;
            }
            
            if (this.state === ViewportState.USER_INTERACTION) {
                this.userInteractionEnded();
            }
        });
    }
    
    public isFollowing(): boolean {
        return this.state === ViewportState.FOLLOWING;
    }
    
    public getFollowedDeviceId(): number | null {
        return this.currentFollowedDeviceId;
    }

    public destroy(): void {
        console.log('[ViewportManager] Destroyed');
        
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
