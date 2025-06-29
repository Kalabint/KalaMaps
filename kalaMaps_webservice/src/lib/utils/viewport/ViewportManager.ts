import type { Map } from 'maplibre-gl';
import { easeCubicInOut } from 'd3-ease';
import { get } from 'svelte/store';
import { LiveData, followDevice, deviceData } from '$lib/stores/shared';
import { viewStateStore, type ViewState } from '$lib/stores/viewState';
import { updateURL } from '$lib/utils/viewStateUrl';
import { browser } from '$app/environment';

type AnimationOptions = {
    duration?: number;
    easing?: (t: number) => number;
};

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
    
    constructor(map: Map, initialViewState: ViewState) {
        this.map = map;
        
        viewStateStore.set(initialViewState);
        
        this.unsubscribers.push(
            followDevice.subscribe(deviceId => {
                if (deviceId !== this.currentFollowedDeviceId) {
                    if (deviceId === null) {
                        this.stopFollowing();
                    } else {
                        this.followDevice(deviceId);
                    }
                }
            })
        );
        
        this.unsubscribers.push(
            viewStateStore.subscribe(viewState => {
                if (!this.isUpdatingFromManager && this.shouldSyncToMap(viewState)) {
                    this.syncStoreToMap(viewState);
                }
            })
        );
        
        this.map.on('movestart', () => this.userDidInteract());
        this.map.on('moveend', () => this.userInteractionEnded());
    }
    
    public followDevice(deviceId: number): void {
        this.currentFollowedDeviceId = deviceId;
        this.state = ViewportState.FOLLOWING;
        
        const $LiveData = get(LiveData);
        const lastPosition = $LiveData?.positions?.[deviceId];
        
        if (lastPosition && 
            typeof lastPosition.latitude === 'number' &&
            typeof lastPosition.longitude === 'number') {
            this.goTo({
                longitude: lastPosition.longitude,
                latitude: lastPosition.latitude
            }, { duration: 800, easing: easeCubicInOut });
        }
    }
    
    public stopFollowing(): void {
        this.currentFollowedDeviceId = null;
        this.state = ViewportState.IDLE;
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
        
        const currentViewState = get(viewStateStore);
        const tolerance = 0.000001;
        
        if (
            Math.abs(currentViewState.longitude - latestPosition.longitude) < tolerance &&
            Math.abs(currentViewState.latitude - latestPosition.latitude) < tolerance
        ) {
            return;
        }
        
        const minSpeedInKmH = 4;
        const minSpeedInKnots = minSpeedInKmH * 0.539957;
        
        const newViewState: ViewState = {
            ...currentViewState,
            longitude: latestPosition.longitude,
            latitude: latestPosition.latitude,
            ...(currentViewState.pitch > 15 &&
                latestPosition.speed > minSpeedInKnots &&
                latestPosition.course !== undefined && { bearing: latestPosition.course })
        };
        
        this.updateViewState(newViewState, {
            duration: 800,
            easing: easeCubicInOut
        });
    }
    
    public goTo(target: Partial<ViewState>, options: AnimationOptions = {}): void {
        const currentViewState = get(viewStateStore);
        const newViewState: ViewState = {
            ...currentViewState,
            ...target
        };
        
        this.updateViewState(newViewState, options);
    }
    
    public userDidInteract(): void {
        if (this.state === ViewportState.FOLLOWING) {
            this.state = ViewportState.USER_INTERACTION;
        }
    }
    
    public userInteractionEnded(): void {
        if (this.state === ViewportState.USER_INTERACTION) {
            this.syncMapToStore();
            
            if (this.currentFollowedDeviceId !== null) {
                this.state = ViewportState.FOLLOWING;
            } else {
                this.state = ViewportState.IDLE;
            }
        }
    }
    
    private updateViewState(viewState: ViewState, options: AnimationOptions = {}): void {
        this.isUpdatingFromManager = true;
        viewStateStore.set(viewState);
        
        this.state = ViewportState.TRANSITIONING;
        
        const flyToOptions: any = {
            center: [viewState.longitude, viewState.latitude],
            bearing: viewState.bearing,
            duration: options.duration || 800,
            easing: options.easing || easeCubicInOut
        };
        
        if (this.currentFollowedDeviceId === null) {
            flyToOptions.zoom = viewState.zoom;
            flyToOptions.pitch = viewState.pitch;
        }
        
        this.map.flyTo(flyToOptions);
        
        setTimeout(() => {
            this.isUpdatingFromManager = false;
            if (this.state === ViewportState.TRANSITIONING) {
                this.state = this.currentFollowedDeviceId !== null ? ViewportState.FOLLOWING : ViewportState.IDLE;
            }
        }, (options.duration || 800) + 100);
        
        if (browser) {
            updateURL(viewState);
        }
    }
    
    private shouldSyncToMap(viewState: ViewState): boolean {
        const mapCenter = this.map.getCenter();
        const currentZoom = this.map.getZoom();
        const currentPitch = this.map.getPitch();
        const currentBearing = this.map.getBearing();
        
        return (
            Math.abs(mapCenter.lng - viewState.longitude) > 0.00001 ||
            Math.abs(mapCenter.lat - viewState.latitude) > 0.00001 ||
            (this.currentFollowedDeviceId !== null && Math.abs(currentBearing - viewState.bearing) > 0.1) ||
            (this.currentFollowedDeviceId === null &&
                (Math.abs(currentZoom - viewState.zoom) > 0.01 ||
                    Math.abs(currentPitch - viewState.pitch) > 0.1 ||
                    Math.abs(currentBearing - viewState.bearing) > 0.1))
        );
    }
    
    private syncStoreToMap(viewState: ViewState): void {
        if (this.state === ViewportState.USER_INTERACTION) {
            return;
        }
        
        this.updateViewState(viewState);
    }
    
    private syncMapToStore(): void {
        const center = this.map.getCenter();
        const newViewState: ViewState = {
            longitude: center.lng,
            latitude: center.lat,
            zoom: this.map.getZoom(),
            pitch: this.map.getPitch(),
            bearing: this.map.getBearing()
        };
        
        this.isUpdatingFromManager = true;
        viewStateStore.set(newViewState);
        
        if (browser) {
            updateURL(newViewState);
        }
        
        setTimeout(() => {
            this.isUpdatingFromManager = false;
        }, 50);
    }
    
    public destroy(): void {
        this.unsubscribers.forEach(unsubscribe => unsubscribe());
        this.unsubscribers = [];
    }
}
