// Critically-damped heading spring — the camera-bearing smoother extracted from
// ViewportManager, so chromeless pages (e.g. /tripshare) can rotate heading-up
// without dragging in the VM's stores / URL sync. Pure math: no map, no stores,
// no $app. State is (bearing, angular velocity); callers seed it from the
// current camera bearing, then step it toward a target heading each update.
//
// Heading is smoothed with a critically-damped spring (no overshoot), restored
// from the original follow camera and stiffened a touch. ω = √K = 3 rad/s →
// ~0.33 s time constant. This is the per-frame equivalent of the old 800 ms cubic
// ease-per-fix: a strong low-pass that absorbs GPS-course noise and the per-fix
// angular-velocity kinks. Raise K to chase the heading harder, lower to soften.
const BEARING_SPRING_K = 9;
const BEARING_SPRING_D = 2 * Math.sqrt(BEARING_SPRING_K); // critical damping

// The spring's speed-up is driven by the INPUT RATE — how many genuine fixes
// arrive per wall-second, measured here from the cadence of noteInputFix()
// calls. Callers just signal "a fix happened"; the spring infers the Hz. Live is
// a few Hz and jittery, replay is a steady stream, so we measure with a sliding
// window (averages out the live variance). timeScale = inputHz / BASELINE,
// clamped to [1, MAX]: at/below baseline (live, 1× replay) no speed-up; fast
// replay chases harder but is capped so it stays smooth instead of twitchy.
const INPUT_RATE_WINDOW_MS = 4000; // sliding window for measuring input Hz — wide
// (3–5 s) so the rate (and thus the spring speed)
// doesn't wobble with live's few-Hz jitter
const INPUT_RATE_BASELINE_HZ = 5; // at/below this, heading runs at 1× (no speed-up)
const HEADING_RATE_MAX = 6; // cap on heading spring speed-up — lower = smoother

export class HeadingSpring {
	private bearingDeg: number | null = null; // spring-smoothed heading
	private velDegPerS = 0; // bearing spring velocity (deg/s)
	private fixWallTimes: number[] = []; // wall times of recent fixes (input-rate window)
	private inputRateHz = 0; // measured input rate (fixes/sec)

	/** True once seeded — callers seed from the camera bearing on (re)engage. */
	get isSeeded(): boolean {
		return this.bearingDeg !== null;
	}

	/**
	 * Signal that a genuine new fix arrived. Drives the input-rate speed-up; a
	 * caller that never signals runs the spring at 1× (rate 0 → no speed-up).
	 */
	noteInputFix(nowMs: number = Date.now()): void {
		this.fixWallTimes.push(nowMs);
		const cutoff = nowMs - INPUT_RATE_WINDOW_MS;
		while (this.fixWallTimes.length && this.fixWallTimes[0] < cutoff) this.fixWallTimes.shift();
		this.inputRateHz = this.fixWallTimes.length * (1000 / INPUT_RATE_WINDOW_MS);
	}

	/**
	 * Seed the spring at a bearing (typically the current camera bearing) with
	 * zero velocity, so rotation eases in from where the camera is. Stored raw —
	 * the first step's wraparound math handles any input range.
	 */
	seed(bearingDeg: number): number {
		this.bearingDeg = bearingDeg;
		this.velDegPerS = 0;
		return bearingDeg;
	}

	/**
	 * Integrate the spring toward `targetDeg` over `dtS` seconds and return the
	 * smoothed bearing in [0, 360). Shortest-path 0–360 wraparound; substepped
	 * for stability. `dtS` is the caller-clamped elapsed time (per-RAF followers
	 * cap at ~0.1 s, per-fix followers at ~2 s — the 128-substep guard bounds one
	 * call at 2.56 s of integration). Unseeded → seeds at the target.
	 */
	step(targetDeg: number, dtS: number): number {
		if (this.bearingDeg === null) return this.seed(targetDeg);
		const timeScale = Math.max(
			1,
			Math.min(this.inputRateHz / INPUT_RATE_BASELINE_HZ, HEADING_RATE_MAX)
		);
		let remaining = dtS * timeScale;
		const STEP = 0.02;
		let guard = 128;
		while (remaining > 1e-4 && guard-- > 0) {
			const dt = Math.min(remaining, STEP);
			const err = ((targetDeg - this.bearingDeg + 540) % 360) - 180;
			const accel = BEARING_SPRING_K * err - BEARING_SPRING_D * this.velDegPerS;
			this.velDegPerS += accel * dt;
			this.bearingDeg = (this.bearingDeg + this.velDegPerS * dt + 360) % 360;
			remaining -= dt;
		}
		return this.bearingDeg;
	}

	/**
	 * Forget bearing + velocity only (keeps the input-rate window), so the spring
	 * re-seeds from the camera when rotation next engages. Use while following
	 * without rotating (stationary / flat pitch).
	 */
	resetBearing(): void {
		this.bearingDeg = null;
		this.velDegPerS = 0;
	}

	/** Full reset: bearing, velocity and the input-rate window. */
	reset(): void {
		this.resetBearing();
		this.fixWallTimes = [];
		this.inputRateHz = 0;
	}
}
