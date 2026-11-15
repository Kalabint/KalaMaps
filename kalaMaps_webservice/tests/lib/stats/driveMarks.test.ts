import { describe, it, expect } from 'vitest';
import { applySweep } from '$lib/utils/driveMarks';

const m = (...keys: string[]) => keys.map((key) => ({ key }));
const keys = (r: { key: string }[]) => r.map((x) => x.key).join('');

describe('applySweep: a slide over rows', () => {
	it('adds the swept rows after the base, in the order swept, leaving gaps unmarked', () => {
		expect(keys(applySweep(m('a', 'b'), m('d', 'e'), true))).toBe('abde');
	});
	it('moves an already marked row to the end: the last row slid to is the one Play takes', () => {
		expect(keys(applySweep(m('a', 'b', 'c'), m('b'), true))).toBe('acb');
	});
	it('lists a row once when the sweep repeats it', () => {
		expect(keys(applySweep([], m('a', 'b', 'a'), true))).toBe('ab');
	});
	it('unmarks the swept rows', () => {
		expect(keys(applySweep(m('a', 'b', 'c'), m('b', 'c'), false))).toBe('a');
	});
	it('never empties the marks: the last of the base stays', () => {
		expect(keys(applySweep(m('a', 'b'), m('a', 'b'), false))).toBe('b');
	});
	it('an empty sweep (a cancelled slide) leaves the base', () => {
		expect(keys(applySweep(m('a', 'b'), [], true))).toBe('ab');
		expect(keys(applySweep(m('a', 'b'), [], false))).toBe('ab');
	});
});
