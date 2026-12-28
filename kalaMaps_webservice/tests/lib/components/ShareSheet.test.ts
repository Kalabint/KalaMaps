import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import ShareSheet from '$lib/components/ShareSheet.svelte';
import { shareTarget } from '$lib/share/open';

vi.mock('$app/navigation', () => ({ pushState: vi.fn() }));

beforeAll(() => {
	HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
		this.open = false;
	};
});
afterEach(() => {
	cleanup();
	shareTarget.set(null);
	localStorage.clear();
});

async function placesSwitch() {
	const view = render(ShareSheet);
	shareTarget.set({ serverId: 'a1b2', deviceId: 30, drive: { from: 0, to: 1 } });
	const box = await view.findByRole('switch', { name: 'Names of my places' });
	// The sheet reads what is stored once it is open.
	await new Promise((r) => setTimeout(r));
	return box;
}

describe('ShareSheet', () => {
	it('shows the names of my places unless switched off, whatever the old key holds', async () => {
		localStorage.setItem('km.share', '{"places":false}');
		expect(await placesSwitch()).toBeChecked();
	});

	it('keeps them off once switched off', async () => {
		localStorage.setItem('km.share.2', '{"places":false}');
		expect(await placesSwitch()).not.toBeChecked();
	});
});
