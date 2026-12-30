import { describe, it, expect, beforeAll, vi } from 'vitest';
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
			links: [{ label: 'Export', href: '/api/devices/1/export?serverId=tc' }]
		});
		const { container } = render(ConfirmDialog);
		const links = [...container.querySelectorAll('.links a')];
		expect(links.map((a) => a.textContent)).toEqual(['Export']);
		expect(links[0].getAttribute('href')).toBe('/api/devices/1/export?serverId=tc');
		// the dialog stays open when a link is taken: it is a plain navigation
		expect(container.querySelector('dialog')).not.toBeNull();
		get(openQuestion)?.answer(false);
		await pending;
	});

	it('a note shows under the links once it is there, none when it is empty', async () => {
		let tell: (s: string) => void = () => {};
		const pending = askConfirm({
			title: 'T',
			body: 'B',
			confirm: 'OK',
			linksTitle: 'Export',
			links: [{ label: 'All', href: '/a' }],
			note: new Promise<string>((r) => (tell = r))
		});
		const { container } = render(ConfirmDialog);
		expect(container.querySelector('.links a')).not.toBeNull();
		expect(container.querySelector('.note')).toBeNull();
		tell('about 3');
		await vi.waitFor(() => expect(container.querySelector('.note')?.textContent).toBe('about 3'));
		get(openQuestion)?.answer(false);
		await pending;
	});

	it('lists what the question is about, each with its own link', async () => {
		const pending = askConfirm({
			title: 'Delete 2 devices?',
			body: 'Gone for good.',
			confirm: 'Delete',
			items: [{ label: 'Car', links: [{ label: 'Export', href: '/e/1' }] }, { label: 'Bike' }]
		});
		const { container } = render(ConfirmDialog);
		const rows = [...container.querySelectorAll('li')];
		expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual(['Car', 'Bike']);
		expect(rows[0].querySelector('a')?.getAttribute('href')).toBe('/e/1');
		expect(rows[1].querySelector('a')).toBeNull();
		get(openQuestion)?.answer(false);
		await pending;
	});
});
