import { describe, it, expect } from 'vitest';
import { buildSettingsNav, ownPages, serviceLabel, workerLabel } from '$lib/settingsNav';

describe('buildSettingsNav', () => {
	it('lists System first in the main group, for admins and others', () => {
		for (const isAdmin of [true, false]) {
			const labels = buildSettingsNav({ isAdmin })[0].items.map((i) => i.label);
			expect(labels[0]).toBe('System');
			expect(labels[1]).toBe('Devices');
		}
	});

	it('labels the Services group Loader, Pruner and H3 ingestor, keeping the fuposta URL', () => {
		const services = buildSettingsNav({ isAdmin: true }).find((g) => g.label === 'Services')!;
		expect(services.items.map((i) => [i.label, i.href, i.worker])).toEqual([
			['Stored data', '/settings/data', undefined],
			['Loader', '/settings/services/loader', 'loader'],
			['Pruner', '/settings/services/pruner', 'pruner'],
			['H3 ingestor', '/settings/services/fuposta', 'fuposta']
		]);
	});

	it('puts Stored data at the end of the list for who has no Services group', () => {
		const [main] = buildSettingsNav({ isAdmin: false });
		expect(main.items.at(-1)).toMatchObject({ label: 'Stored data', href: '/settings/data' });
		const hrefs = buildSettingsNav({ isAdmin: true })[0].items.map((i) => i.href);
		expect(hrefs).not.toContain('/settings/data');
	});

	it('has no Services group for non-admins', () => {
		expect(buildSettingsNav({ isAdmin: false }).some((g) => g.label === 'Services')).toBe(false);
	});
});

describe('serviceLabel / workerLabel', () => {
	it('gives the service page header text', () => {
		expect(serviceLabel('loader')).toBe('Loader');
		expect(serviceLabel('pruner')).toBe('Pruner');
		expect(serviceLabel('fuposta')).toBe('H3 ingestor');
	});

	it('maps the fuposta workers only', () => {
		expect(workerLabel('fuposta')).toBe('H3 ingestor');
		expect(workerLabel('fuposta-ingestor')).toBe('H3 ingestor');
		expect(workerLabel('loader')).toBe('loader');
		expect(workerLabel('pruner')).toBe('pruner');
	});
});

describe('share links', () => {
	const href = (isAdmin: boolean) =>
		buildSettingsNav({ isAdmin })[0].items.find((i) => i.label === 'Share links')?.href;

	it('leads an admin to all links and everyone else to their own', () => {
		expect(href(true)).toBe('/settings/shares');
		expect(href(false)).toBe('/settings/shares/mine');
	});
});

describe('ownPages', () => {
	it('gives the own pages, with share links by role', () => {
		const pages = (isAdmin: boolean) => ownPages({ isAdmin }).map((i) => [i.label, i.href]);
		const own = [
			['Preferences', '/settings/preferences'],
			['Access keys', '/settings/access-keys']
		];
		expect(pages(true)).toEqual([...own, ['Share links', '/settings/shares']]);
		expect(pages(false)).toEqual([...own, ['Share links', '/settings/shares/mine']]);
	});
});
