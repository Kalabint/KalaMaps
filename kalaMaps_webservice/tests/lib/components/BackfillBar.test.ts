import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import BackfillBar from '$lib/components/BackfillBar.svelte';

const halves = (props: Record<string, unknown>) =>
	[...render(BackfillBar, { props }).container.querySelectorAll('.bf-half')].map((h) =>
		[...h.querySelectorAll('span:not(.material-icons)')].map((s) => s.textContent)
	);

describe('BackfillBar', () => {
	it('puts the loader left and the pruner right, each with share and count', () => {
		const counts = { raw: '0', kept: '2.8 M', title: 't' };
		expect(halves({ loadedFrac: 1, prunedFrac: 0.94, counts })).toEqual([
			['100%', '0'],
			['94%', '2.8 M']
		]);
	});

	it('shows the shares alone while the counts are unknown', () => {
		expect(halves({ loadedFrac: 0.5, prunedFrac: 0 })).toEqual([
			['50%', ''],
			['0%', '']
		]);
	});

	it('shows the dash and an empty bar without data', () => {
		const { container } = render(BackfillBar, { props: { hasData: false } });
		expect(container.querySelector('.bf-track')?.children).toHaveLength(0);
		expect(container).toHaveTextContent('—');
		expect(container).not.toHaveTextContent('%');
	});
});
