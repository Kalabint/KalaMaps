import { afterEach, describe, expect, it } from 'vitest';
import {
	SWATCH_COUNT,
	deviceCss,
	deviceRgb,
	ownColorsStamp,
	setDeviceOrder,
	setOwnColors,
	swatches
} from '$lib/utils/deviceColor';

const refs = Array.from({ length: 12 }, (_, i) => ({ serverId: 'a', deviceId: 10 + i }));
setDeviceOrder(refs);

afterEach(() => setOwnColors({}));

describe('own colour', () => {
	it('wins over the automatic one, for that device only, until it is taken back', () => {
		const [first, second] = [deviceCss(refs[0]), deviceCss(refs[1])];
		setOwnColors({ 'a:10': { color: 3 } });
		const slot3 = swatches(refs[1], undefined)[3].css;
		expect(deviceCss(refs[0])).toBe(slot3);
		expect(`rgb(${deviceRgb(refs[0]).join(', ')})`).toBe(slot3);
		expect(deviceCss(refs[1])).toBe(second);
		expect(ownColorsStamp()).not.toBe('');
		setOwnColors({ 'a:10': {} });
		expect(deviceCss(refs[0])).toBe(first);
		expect(ownColorsStamp()).toBe('');
	});

	it('always offers the automatic colour once, also beyond the swatches', () => {
		for (const ref of refs) {
			const list = swatches(ref, undefined);
			expect(list).toHaveLength(SWATCH_COUNT);
			expect(list.filter((s) => s.auto).map((s) => s.css)).toEqual([deviceCss(ref)]);
		}
	});

	it("the automatic colour never takes the place of the user's own", () => {
		const ref = refs[9];
		for (let chosen = 0; chosen < SWATCH_COUNT; chosen++)
			expect(swatches(ref, chosen).some((s) => s.slot === chosen)).toBe(true);
	});
});
