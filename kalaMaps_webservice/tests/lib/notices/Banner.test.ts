import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import Banner from '$lib/notices/Banner.svelte';
import { clearNotice, raiseNotice, type NoticeSeverity } from '$lib/notices/store';

afterEach(() => clearNotice('a'));

describe('Banner', () => {
	it.each<[NoticeSeverity, string]>([
		['hint', 'status'],
		['loading', 'status'],
		['local', 'alert'],
		['degraded', 'alert'],
		['blocking', 'alert']
	])('announces a %s notice as %s', (severity, role) => {
		raiseNotice({ id: 'a', severity, message: 'hi' });
		expect(render(Banner).getByRole(role).textContent).toContain('hi');
	});

	it('hides a message on a double click, and leaves the loading one', async () => {
		raiseNotice({ id: 'a', severity: 'hint', message: 'hi' });
		const out = render(Banner);
		await fireEvent.dblClick(out.getByRole('status'));
		expect(out.queryByRole('status')).toBeNull();
		raiseNotice({ id: 'a', severity: 'loading', message: 'Loading Tracks' });
		await tick();
		await fireEvent.dblClick(out.getByTestId('map-loading'));
		expect(out.queryByTestId('map-loading')).not.toBeNull();
	});
});
