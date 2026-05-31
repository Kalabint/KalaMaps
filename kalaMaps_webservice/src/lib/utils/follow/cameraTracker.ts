// Camera tracker: rate-adaptive EMA on measurements + spring-damper for camera.
//
// Crucial design decision: NO prediction / extrapolation. When measurements stop,
// the filter's output stays at the latest smoothed measurement — it does NOT
// extrapolate forward using last velocity. The spring then catches up and the
// camera settles. This is what makes "stream stopped → camera coasts to a halt"
// work naturally without any special-case stationary detection.
//
// The camera ALWAYS trails the latest known measurement (via the spring's lag),
// never anticipates the next one. At 120 km/h with no new data, the camera
// arrives at the last known point and stops — it does not fly past expecting
// the vehicle to keep going.

// EMA time constant for position smoothing. At dt=1s, α=1-exp(-1/2)=0.39.
// Reduces GPS jitter (~5m) without losing too much responsiveness to real motion.
const POSITION_EMA_TAU_SEC = 2.0;

// Position spring (rad/s)². ω=√K. K=9 → ω=3 → time constant ~0.33s.
// Soft enough that the spring's natural lag IS the "trail behind" effect,
// without needing a separate buffer/playback head.
const SPRING_K = 9;
const SPRING_D = 2 * Math.sqrt(SPRING_K);

// Bearing comes from GPS course (Doppler, very stable) — not derived from lat/lng deltas.
const BEARING_K = 6;                        // ω≈2.45 → ~0.4s time constant
const BEARING_D = 2 * Math.sqrt(BEARING_K);
const BEARING_MIN_SPEED_KMH = 8;            // below this, course reading is noise; freeze
const COURSE_EMA_ALPHA = 0.35;              // EMA on incoming GPS course before spring

const MIN_DT_SEC = 0.001;
const MAX_DT_SEC = 0.1;

/** Equirectangular approximation — fine for sub-1km comparisons. */
function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const mPerDegLat = 111_320;
    const mPerDegLng = 111_320 * Math.cos(lat1 * Math.PI / 180);
    const dx = (lng2 - lng1) * mPerDegLng;
    const dy = (lat2 - lat1) * mPerDegLat;
    return Math.sqrt(dx * dx + dy * dy);
}

export interface TrackerOutput {
    lat: number;
    lng: number;
    bearing: number | null;
    speedKmh: number;
    snap: boolean;  // true when a far jump was just absorbed → caller should animate
}

// If a measurement lands more than this far from the tracker's current camera
// position, the tracker snaps its internal state and signals the caller to use
// an animated transition (easeTo) instead of a per-frame jumpTo.
const SNAP_THRESHOLD_M = 200;

interface FilterState {
    lat: number;
    lng: number;
    initialized: boolean;
    lastMeasMs: number;
    smoothedCourseDeg: number | null;
    lastSpeedKmh: number;
}

interface SpringState {
    lat: number;
    lng: number;
    velLatDegPerSec: number;
    velLngDegPerSec: number;
    bearingDeg: number;
    bearingVelDegPerSec: number;
    bearingInitialized: boolean;
    lastTickMs: number;
}

export class CameraTracker {
    private filter: FilterState = {
        lat: 0, lng: 0,
        initialized: false,
        lastMeasMs: 0,
        smoothedCourseDeg: null,
        lastSpeedKmh: 0
    };
    private spring: SpringState = {
        lat: 0, lng: 0,
        velLatDegPerSec: 0, velLngDegPerSec: 0,
        bearingDeg: 0, bearingVelDegPerSec: 0,
        bearingInitialized: false,
        lastTickMs: 0
    };
    private pendingSnap = false;

    /** Reset all state. Call when follow starts/stops. */
    reset(): void {
        this.filter.initialized = false;
        this.filter.smoothedCourseDeg = null;
        this.filter.lastSpeedKmh = 0;
        this.spring.velLatDegPerSec = 0;
        this.spring.velLngDegPerSec = 0;
        this.spring.bearingVelDegPerSec = 0;
        this.spring.bearingInitialized = false;
        this.spring.lastTickMs = 0;
        this.pendingSnap = false;
    }

    /**
     * Feed a new GPS measurement.
     * @param courseDeg GPS-reported heading (0-360°). Used as bearing source.
     * @param speedKmh  GPS-reported speed in km/h. Used for bearing-validity gating.
     */
    measure(
        lat: number,
        lng: number,
        courseDeg?: number,
        speedKmh?: number,
        nowMs: number = Date.now()
    ): void {
        const speed = typeof speedKmh === 'number' ? speedKmh : 0;
        this.filter.lastSpeedKmh = speed;

        if (!this.filter.initialized) {
            this.filter.lat = lat;
            this.filter.lng = lng;
            this.filter.initialized = true;
            this.filter.lastMeasMs = nowMs;
            // Seed the spring at the measurement to avoid flying from the origin.
            this.spring.lat = lat;
            this.spring.lng = lng;
            this.spring.velLatDegPerSec = 0;
            this.spring.velLngDegPerSec = 0;
            this.spring.lastTickMs = nowMs;
            this.maybeUpdateCourse(courseDeg, speed);
            return;
        }

        // Far-jump snap: if this measurement is way beyond the spring's current pose
        // (new follow target, big teleport, GPS jump), don't drag the spring across —
        // snap state to the new position and flag the caller to use an animated
        // transition. The spring's slow approach would look broken for >200m jumps.
        const distM = distanceMeters(this.spring.lat, this.spring.lng, lat, lng);
        if (distM > SNAP_THRESHOLD_M) {
            this.filter.lat = lat;
            this.filter.lng = lng;
            this.spring.lat = lat;
            this.spring.lng = lng;
            this.spring.velLatDegPerSec = 0;
            this.spring.velLngDegPerSec = 0;
            this.filter.lastMeasMs = nowMs;
            this.pendingSnap = true;
            this.maybeUpdateCourse(courseDeg, speed);
            return;
        }

        // Rate-adaptive EMA: α depends on time since last measurement so the same
        // POSITION_EMA_TAU_SEC produces consistent smoothing across all input rates.
        const dtSec = Math.max(MIN_DT_SEC, (nowMs - this.filter.lastMeasMs) / 1000);
        const alpha = 1 - Math.exp(-dtSec / POSITION_EMA_TAU_SEC);
        this.filter.lat += alpha * (lat - this.filter.lat);
        this.filter.lng += alpha * (lng - this.filter.lng);
        this.filter.lastMeasMs = nowMs;

        this.maybeUpdateCourse(courseDeg, speed);
    }

    /** Advance state by dt and return current camera output. Null if uninitialized. */
    tick(nowMs: number = Date.now()): TrackerOutput | null {
        if (!this.filter.initialized) return null;

        const dtSec = Math.max(
            MIN_DT_SEC,
            Math.min(MAX_DT_SEC, this.spring.lastTickMs ? (nowMs - this.spring.lastTickMs) / 1000 : MIN_DT_SEC)
        );
        this.spring.lastTickMs = nowMs;

        // Position spring chases the filter's smoothed measurement position.
        // No predict step on the filter — target is STATIC between measurements,
        // so the spring naturally arrives and stops when the stream pauses.
        const errLat = this.filter.lat - this.spring.lat;
        const errLng = this.filter.lng - this.spring.lng;
        const accelLat = SPRING_K * errLat - SPRING_D * this.spring.velLatDegPerSec;
        const accelLng = SPRING_K * errLng - SPRING_D * this.spring.velLngDegPerSec;
        this.spring.velLatDegPerSec += accelLat * dtSec;
        this.spring.velLngDegPerSec += accelLng * dtSec;
        this.spring.lat += this.spring.velLatDegPerSec * dtSec;
        this.spring.lng += this.spring.velLngDegPerSec * dtSec;

        // Bearing spring follows the EMA-smoothed GPS course (Doppler-stable),
        // only when speed indicates the heading is meaningful.
        let bearingOut: number | null = null;
        if (this.filter.smoothedCourseDeg !== null && this.filter.lastSpeedKmh > BEARING_MIN_SPEED_KMH) {
            const target = this.filter.smoothedCourseDeg;
            if (!this.spring.bearingInitialized) {
                this.spring.bearingDeg = target;
                this.spring.bearingVelDegPerSec = 0;
                this.spring.bearingInitialized = true;
            } else {
                const errBearing = ((target - this.spring.bearingDeg + 540) % 360) - 180;
                const accel = BEARING_K * errBearing - BEARING_D * this.spring.bearingVelDegPerSec;
                this.spring.bearingVelDegPerSec += accel * dtSec;
                this.spring.bearingDeg = (this.spring.bearingDeg + this.spring.bearingVelDegPerSec * dtSec + 360) % 360;
            }
            bearingOut = this.spring.bearingDeg;
        } else {
            // Below threshold: damp the bearing-spring so it doesn't coast on after we release.
            this.spring.bearingVelDegPerSec *= Math.exp(-dtSec * BEARING_D);
        }

        const snap = this.pendingSnap;
        this.pendingSnap = false;

        return {
            lat: this.spring.lat,
            lng: this.spring.lng,
            bearing: bearingOut,
            speedKmh: this.filter.lastSpeedKmh,
            snap
        };
    }

    private maybeUpdateCourse(courseDeg: number | undefined, speedKmh: number): void {
        if (speedKmh < BEARING_MIN_SPEED_KMH) return; // course meaningless at low speed
        let course = courseDeg;
        // Fallback: some protocols (e.g. osmand) report course=0 unconditionally even when
        // the device is clearly moving. Detect that and derive heading from the filter's
        // tracked position velocity instead. atan2(east, north) gives clockwise-from-north.
        if (typeof course !== 'number' || course === 0) {
            const vLat = this.filter.velLatDegPerSec;
            const vLng = this.filter.velLngDegPerSec;
            if (vLat === 0 && vLng === 0) return; // nothing to derive from yet
            const mPerDegLat = 111_320;
            const mPerDegLng = 111_320 * Math.cos(this.filter.lat * Math.PI / 180);
            const velE = vLng * mPerDegLng;
            const velN = vLat * mPerDegLat;
            course = (Math.atan2(velE, velN) * 180 / Math.PI + 360) % 360;
        }
        if (this.filter.smoothedCourseDeg === null) {
            this.filter.smoothedCourseDeg = course;
            return;
        }
        const delta = ((course - this.filter.smoothedCourseDeg + 540) % 360) - 180;
        this.filter.smoothedCourseDeg = (this.filter.smoothedCourseDeg + COURSE_EMA_ALPHA * delta + 360) % 360;
    }
}
