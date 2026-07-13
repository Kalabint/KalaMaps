// Playback clock: the single playhead-advance loop for track playback,
// extracted from /trip-replay's tick() so /tripshare's play mode drives the
// exact same machinery (wall-time × speed advance, gap fast-forward,
// fix-crossing signals) instead of growing a parallel loop. Owns its RAF;
// otherwise pure — no map, no stores. Pages read playheadTs/currentIndex from
// the per-frame callback and derive their own marker/camera state.

// Gap fast-forward: a segment longer than GAP_MIN_MS counts as a data gap
// (device not reporting). When skipGaps is on, it is crossed in at most
// GAP_MAX_WALL_MS of wall-clock regardless of speedMult — but never slower
// than the chosen speed.
const GAP_MIN_MS = 60 * 1000;
const GAP_MAX_WALL_MS = 15 * 1000;

// Camera lag behind the playhead in PATH TIME (so at speedMult=10 the camera is
// 80 ms wall-clock behind; at 1× it is 800 ms). Makes the chase-cam trail the
// actual path slightly — turns lag, bearing changes lag, no whip-around.
// Consumers sample `interpolateFix(positions, playheadTs - CAM_LAG_PATH_MS)`.
export const CAM_LAG_PATH_MS = 800;

export interface PlayableFix {
	ts: number;
}

export class PlaybackClock {
	playing = false;
	playheadTs = 0;
	speedMult = 1;
	skipGaps = true;

	private lastTickAt: number | null = null;
	private raf: number | null = null;
	private index = 0; // largest i with positions[i].ts <= playheadTs

	constructor(
		private readonly hooks: {
			positions: () => readonly PlayableFix[];
			/** Every frame after the playhead advanced. `crossed` = fixes passed this
			 *  frame (feed each to ViewportManager.noteInputFix while following). */
			onFrame: (playheadTs: number, index: number, crossed: number) => void;
			/** Playhead reached the last fix (the clock has already paused). */
			onEnd?: () => void;
		}
	) {}

	get currentIndex(): number {
		return this.index;
	}

	/** Move the playhead and re-align the index (binary search). */
	seek(ts: number): void {
		this.playheadTs = ts;
		this.index = this.alignIndex(ts);
	}

	play(fromTs?: number): void {
		if (this.hooks.positions().length < 2) return;
		this.seek(fromTs ?? this.playheadTs);
		this.playing = true;
		this.lastTickAt = null;
		if (this.raf === null) this.raf = requestAnimationFrame(this.tick);
	}

	pause(): void {
		this.playing = false;
		if (this.raf !== null) {
			cancelAnimationFrame(this.raf);
			this.raf = null;
		}
		this.lastTickAt = null;
	}

	private alignIndex(ts: number): number {
		const positions = this.hooks.positions();
		let lo = 0,
			hi = positions.length - 1,
			res = 0;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (positions[mid].ts <= ts) {
				res = mid;
				lo = mid + 1;
			} else {
				hi = mid - 1;
			}
		}
		return res;
	}

	private tick = (now: number): void => {
		if (!this.playing) {
			this.raf = null;
			return;
		}
		const positions = this.hooks.positions();
		if (this.lastTickAt !== null && positions.length >= 2) {
			// The array may have been replaced under us (LOD merge, live append) —
			// re-align if the cached index no longer brackets the playhead.
			if (this.index >= positions.length || positions[this.index].ts > this.playheadTs) {
				this.index = this.alignIndex(this.playheadTs);
			}
			let mult = this.speedMult;
			const next = positions[this.index + 1];
			if (this.skipGaps && next) {
				const seg = next.ts - positions[this.index].ts;
				// The multiplier that covers `seg` within the budget is seg / budget; take
				// the larger so a gap caps at GAP_MAX_WALL_MS without slowing playback.
				if (seg > GAP_MIN_MS) mult = Math.max(mult, seg / GAP_MAX_WALL_MS);
			}
			this.playheadTs += (now - this.lastTickAt) * mult;
			let crossed = 0;
			while (this.index < positions.length - 1 && positions[this.index + 1].ts <= this.playheadTs) {
				this.index++;
				crossed++;
			}
			this.hooks.onFrame(this.playheadTs, this.index, crossed);
			if (this.index >= positions.length - 1) {
				this.pause();
				this.hooks.onEnd?.();
				return;
			}
		}
		this.lastTickAt = now;
		this.raf = requestAnimationFrame(this.tick);
	};
}
