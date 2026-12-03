import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { askConfirm, openQuestion } from '$lib/confirm/store';

const question = { title: 'T', body: 'B', confirm: 'OK' };

describe('askConfirm', () => {
	it('opens the question and resolves with the answer', async () => {
		const pending = askConfirm(question);
		const open = get(openQuestion);
		expect(open?.title).toBe('T');
		open!.answer(true);
		await expect(pending).resolves.toBe(true);
		expect(get(openQuestion)).toBeNull();
	});

	it('a newer question cancels the open one', async () => {
		const first = askConfirm(question);
		const second = askConfirm({ ...question, title: 'U' });
		await expect(first).resolves.toBe(false);
		expect(get(openQuestion)?.title).toBe('U');
		get(openQuestion)!.answer(false);
		await expect(second).resolves.toBe(false);
		expect(get(openQuestion)).toBeNull();
	});
});
