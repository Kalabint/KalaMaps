import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://x/settings/services/fuposta') }) };
});
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));

import Page from '../../../src/routes/(protected)/settings/services/[svc]/+page.svelte';

function data(svc: string) {
	return {
		svc,
		schema: [],
		overrides: {},
		kinds: [],
		activeJobs: [],
		devices: [],
		serverNames: {},
		tierDefaults: [],
		tiers: []
	};
}

describe('services page header', () => {
	it.each([
		['loader', 'Loader'],
		['pruner', 'Pruner'],
		['fuposta', 'H3 ingestor']
	])('%s reads %s', (svc, label) => {
		const { container } = render(Page, { data: data(svc) } as never);
		expect(container.querySelector('.ch h3')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			`Services · ${label}`
		);
	});
});
