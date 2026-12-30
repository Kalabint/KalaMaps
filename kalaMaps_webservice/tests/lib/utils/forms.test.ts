import { describe, it, expect, vi } from 'vitest';
import { get } from 'svelte/store';
import type { SubmitFunction } from '@sveltejs/kit';
import { confirmSubmit, keepPage } from '$lib/utils/forms';
import { activeNotice } from '$lib/notices/store';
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

const lost = { type: 'error' as const, error: new TypeError('Failed to fetch') };

async function answer(submit: ReturnType<typeof confirmSubmit>, result: unknown) {
	const { input } = setup();
	const update = vi.fn();
	const after = await submit(input);
	await after!({ result, update } as never);
	return update;
}

describe('a post that got no answer', () => {
	it('is not applied, and the banner says so until a post is answered', async () => {
		expect(await answer(keepPage, lost)).not.toHaveBeenCalled();
		expect(get(activeNotice)?.message).toBe('No connection. Please try again.');
		expect(await answer(keepPage, { type: 'success', status: 200 })).toHaveBeenCalledOnce();
		expect(get(activeNotice)).toBeNull();
	});

	it('leaves a server error to SvelteKit', async () => {
		const result = { type: 'error', status: 500, error: { message: 'Internal Error' } };
		expect(await answer(keepPage, result)).toHaveBeenCalledOnce();
		expect(get(activeNotice)).toBeNull();
	});

	it('is not applied after a confirmed question either', async () => {
		const { input } = setup();
		const guard = confirmSubmit(question);
		guard(input);
		get(openQuestion)!.answer(true);
		await settle();
		const after = await guard(input);
		const update = vi.fn();
		await after!({ result: lost, update } as never);
		expect(update).not.toHaveBeenCalled();
	});
});
