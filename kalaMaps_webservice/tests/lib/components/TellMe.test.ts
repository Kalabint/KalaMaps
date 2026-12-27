import { cleanup, render, fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TellMe from '$lib/components/TellMe.svelte';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

/** The two lists the component reads, and what it writes. */
function server(rules: object[] = []) {
	const sent: [string, string, unknown][] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (init?.method) sent.push([init.method, url, JSON.parse(String(init.body))]);
			const body = url.startsWith('/api/devices')
				? [
						{ serverId: 'a', id: 2, name: 'Van', disabled: false },
						{ serverId: 'a', id: 1, name: 'Bus', disabled: false },
						{ serverId: 'a', id: 3, name: 'Off', disabled: true }
					]
				: { rules, targets: [{ id: 5, name: 'Phone' }] };
			return new Response(JSON.stringify(body));
		})
	);
	return sent;
}

describe('the rules on a place', () => {
	it('are made with one tap, for the first enabled device and the only target', async () => {
		const sent = server();
		const view = render(TellMe, { placeId: 9 });
		await fireEvent.click(await view.findByRole('button', { name: /Arrives/ }));
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]).toEqual([
			'POST',
			'/api/messages/rules',
			expect.objectContaining({
				serverId: 'a',
				deviceId: 1,
				kind: 'arrives',
				placeId: 9,
				targetId: 5
			})
		]);
		expect(view.queryByRole('option', { name: 'Off' })).toBeNull();
	});

	it('are switched off with one tap, and show the device they are for', async () => {
		const sent = server([
			{ id: 4, serverId: 'a', deviceId: 2, kind: 'leaves', placeId: 9, enabled: true, targetId: 5 }
		]);
		const view = render(TellMe, { placeId: 9 });
		const leaves = await view.findByRole('button', { name: /Leaves/ });
		await waitFor(() => expect(leaves.getAttribute('aria-pressed')).toBe('true'));
		await fireEvent.click(leaves);
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]).toEqual(['PATCH', '/api/messages/rules/4', { enabled: false }]);
	});
});
