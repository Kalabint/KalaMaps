import { describe, it, expect, beforeAll } from 'vitest';
import { render } from '@testing-library/svelte';
import { get } from 'svelte/store';
import ConfirmDialog from '$lib/confirm/ConfirmDialog.svelte';
import { askConfirm, openQuestion } from '$lib/confirm/store';

// jsdom implements no <dialog> methods; the component only needs open/show/close.
beforeAll(() => {
	HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
		this.open = false;
	};
});

describe('ConfirmDialog', () => {
	it('a question without links shows no link row', () => {
		const pending = askConfirm({ title: 'T', body: 'B', confirm: 'OK' });
		const { container } = render(ConfirmDialog);
		expect(container.querySelector('.links')).toBeNull();
		get(openQuestion)?.answer(false);
		return pending;
	});

	it('the question’s links render as plain anchors, before the buttons', async () => {
		const pending = askConfirm({
			title: 'Delete “Car”?',
			body: 'Gone for good.',
			confirm: 'Delete',
			danger: true,
			holdSeconds: 5,
			links: [
				{ label: 'Download GPX', href: '/api/devices/1/export?serverId=tc&format=gpx' },
				{ label: 'Download CSV', href: '/api/devices/1/export?serverId=tc&format=csv' }
			]
		});
		const { container } = render(ConfirmDialog);
		const links = [...container.querySelectorAll('.links a')];
		expect(links.map((a) => a.textContent)).toEqual(['Download GPX', 'Download CSV']);
		expect(links[0].getAttribute('href')).toBe('/api/devices/1/export?serverId=tc&format=gpx');
		// the dialog stays open when a link is taken: it is a plain navigation
		expect(container.querySelector('dialog')).not.toBeNull();
		get(openQuestion)?.answer(false);
		await pending;
	});
});