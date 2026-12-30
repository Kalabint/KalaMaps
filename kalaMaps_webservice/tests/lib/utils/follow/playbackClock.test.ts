import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PlaybackClock } from '../../../../src/lib/utils/follow/playbackClock';

describe('PlaybackClock at the end of the track', () => {
	let tick: FrameRequestCallback;
	beforeEach(() => {
		vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
			tick = cb;
			return 1;
		});
		vi.stubGlobal('cancelAnimationFrame', () => {});
	});
	afterEach(() => vi.unstubAllGlobals());

	function playing(positions: { ts: number }[]) {
		const onFrame = vi.fn();
		const onEnd = vi.fn();
		const clock = new PlaybackClock({ positions: () => positions, onFrame, onEnd });
		clock.speedMult = 60;
		clock.play(positions[0].ts);
		tick(0);
		return { clock, onFrame, onEnd };
	}

	it('holds the playhead at the last fix after a long frame', () => {
		const { clock, onFrame, onEnd } = playing([{ ts: 0 }, { ts: 10_000 }, { ts: 20_000 }]);

		tick(1000); // 60 s of track, 20 s of it there

		expect(onFrame).toHaveBeenLastCalledWith(20_000, 2, 2);
		expect(clock.playheadTs).toBe(20_000);
		expect(clock.playing).toBe(false);
		expect(onEnd).toHaveBeenCalledTimes(1);
	});

	it('goes on into a fix appended between two frames', () => {
		const positions = [{ ts: 0 }, { ts: 10_000 }];
		const { clock, onFrame, onEnd } = playing(positions);

		tick(100); // at 6 s
		positions.push({ ts: 20_000 });
		tick(300); // at 18 s, past the former end

		expect(onFrame).toHaveBeenLastCalledWith(18_000, 1, 1);
		expect(clock.playing).toBe(true);
		expect(onEnd).not.toHaveBeenCalled();
	});
});
