import { describe, it, expect, vi } from 'vitest';
import { get } from 'svelte/store';
import type { SubmitFunction } from '@sveltejs/kit';
import { confirmSubmit } from '$lib/utils/forms';
import { openQuestion } from '$lib/confirm/store';

type Input = Parameters<SubmitFunction>[0];

function setup() {
	const form = document.createElement('form');
	const button = document.createElement('button');
	form.append(button);
	document.body.append(form);
	const submits: (HTMLElement | null | undefined)[] = [];
	form.requestSubmit = (s?: HTMLElement | null) => void submits.push(s);
	const cancel = vi.fn();
	const input = { formElement: form, submitter: button, cancel } as unknown as Input;
	return { form, button, submits, cancel, input };
}

const question = { title: 'Delete?', body: 'B', confirm: 'Delete' };
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('confirmSubmit', () => {
	it('cancels the submit and asks; a declined question sends nothing', async () => {
		const { submits, cancel, input } = setup();
		const then = vi.fn();
		confirmSubmit(question, then)(input);
		expect(cancel).toHaveBeenCalledOnce();
		get(openQuestion)!.answer(false);
		await settle();
		expect(submits).toEqual([]);
		expect(then).not.toHaveBeenCalled();
	});

	it('a confirmed question submits again with the same button, which goes through once', async () => {
		const { button, submits, cancel, input } = setup();
		const after = vi.fn();
		const guard = confirmSubmit(question, () => after);
		guard(input);
		get(openQuestion)!.answer(true);
		await settle();
		expect(submits).toEqual([button]);
		// The second run, from requestSubmit: let through, and `then` runs.
		expect(guard(input)).toBe(after);
		expect(cancel).toHaveBeenCalledOnce();
		// A third submit asks again.
		guard(input);
		expect(cancel).toHaveBeenCalledTimes(2);
		get(openQuestion)!.answer(false);
	});
});
