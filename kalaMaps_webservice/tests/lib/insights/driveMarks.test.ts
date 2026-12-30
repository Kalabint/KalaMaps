import { describe, it, expect } from 'vitest';
import { applySweep, isToggleTap, tapMarks } from '$lib/utils/driveMarks';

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

const plain = { ctrlKey: false, metaKey: false, shiftKey: false };

describe('isToggleTap', () => {
	it('is a plain pick for a bare tap with at most one mark', () => {
		expect(isToggleTap(plain, 0)).toBe(false);
		expect(isToggleTap(plain, 1)).toBe(false);
	});
	it('toggles with Ctrl, Cmd or Shift, or while 2+ are marked', () => {
		expect(isToggleTap({ ...plain, ctrlKey: true }, 0)).toBe(true);
		expect(isToggleTap({ ...plain, metaKey: true }, 1)).toBe(true);
		expect(isToggleTap({ ...plain, shiftKey: true }, 1)).toBe(true);
		expect(isToggleTap(plain, 2)).toBe(true);
	});
});

describe('tapMarks: the open row follows the last mark', () => {
	const one = (key: string) => ({ key });
	const ctrl = { ...plain, ctrlKey: true };
	it('a plain tap marks that row alone and opens it', () => {
		const r = tapMarks(m('a'), one('b'), plain, 'a');
		expect(keys(r.marks)).toBe('b');
		expect(r.open?.key).toBe('b');
	});
	it('a plain tap on the open row closes it and clears the marks', () => {
		const r = tapMarks(m('a'), one('a'), plain, 'a');
		expect(r.marks).toEqual([]);
		expect(r.open).toBeNull();
	});
	it('a toggling tap adds the row and opens it, as the last mark', () => {
		const r = tapMarks(m('a'), one('b'), ctrl, 'a');
		expect(keys(r.marks)).toBe('ab');
		expect(r.open?.key).toBe('b');
	});
	it('a plain tap while 2+ are marked toggles: on an unmarked row it joins', () => {
		const r = tapMarks(m('a', 'b'), one('c'), plain, 'b');
		expect(keys(r.marks)).toBe('abc');
		expect(r.open?.key).toBe('c');
	});
	it('unmarking the last mark hands the open row to the one before', () => {
		const r = tapMarks(m('a', 'b', 'c'), one('c'), plain, 'c');
		expect(keys(r.marks)).toBe('ab');
		expect(r.open?.key).toBe('b');
	});
	it('unmarking the only mark with a modifier keeps it, and its row open', () => {
		const r = tapMarks(m('a'), one('a'), ctrl, 'a');
		expect(keys(r.marks)).toBe('a');
		expect(r.open?.key).toBe('a');
	});
});
