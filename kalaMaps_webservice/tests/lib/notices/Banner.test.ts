import { render } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import Banner from '$lib/notices/Banner.svelte';
import { clearNotice, raiseNotice, type NoticeSeverity } from '$lib/notices/store';

afterEach(() => clearNotice('a'));

describe('Banner', () => {
	it.each<[NoticeSeverity, string]>([
		['local', 'status'],
		['degraded', 'alert'],
		['blocking', 'alert']
	])('announces a %s notice as %s', (severity, role) => {
		raiseNotice({ id: 'a', severity, message: 'hi' });
		expect(render(Banner).getByRole(role).textContent).toContain('hi');
	});
});
