<!--
  A review's period: Month, Year or All, and the arrows to the one before and
  after. The page lays the two parts out apart, the sheet of picture and video
  takes both in one row.
-->
<script lang="ts">
	import { periodKey, shiftPeriod, withKind, type ReviewPeriod } from '$lib/shared/review';

	let {
		period,
		title,
		since,
		disabled = false,
		part = 'both',
		onpick
	}: {
		period: ReviewPeriod;
		title: string;
		/** The first day on record: nothing is offered before it. */
		since: string | null;
		disabled?: boolean;
		part?: 'kind' | 'step' | 'both';
		onpick: (period: ReviewPeriod) => void;
	} = $props();

	const KINDS = [
		['month', 'Month'],
		['year', 'Year'],
		['all', 'All']
	] as const;

	const now = new Date();
	const thisMonth = now.getFullYear() * 12 + now.getMonth();
	const isLast = $derived(
		period.kind === 'year'
			? period.year >= now.getFullYear()
			: period.year * 12 + period.month - 1 >= thisMonth
	);
	const isFirst = $derived(
		!!since && periodKey(period) <= since.slice(0, period.kind === 'year' ? 4 : 7)
	);
</script>

{#snippet kinds()}
	<div class="seg kind" role="group" aria-label="Month, year or all">
		{#each KINDS as [kind, label] (kind)}
			<button
				type="button"
				aria-pressed={period.kind === kind}
				{disabled}
				onclick={() => onpick(withKind(period, kind, new Date()))}>{label}</button
			>
		{/each}
	</div>
{/snippet}

{#snippet arrow(by: -1 | 1, end: boolean)}
	<!-- The whole record has neither: the room stays, so the title keeps its place. -->
	<div class="seg step" class:none={period.kind === 'all'}>
		<button
			type="button"
			aria-label="The {period.kind} {by < 0 ? 'before' : 'after'}"
			disabled={disabled || end}
			onclick={() => onpick(shiftPeriod(period, by))}
		>
			<span class="material-icons">{by < 0 ? 'chevron_left' : 'chevron_right'}</span>
		</button>
	</div>
{/snippet}

{#snippet step()}
	<div class="when">
		{@render arrow(-1, isFirst)}
		<svelte:element this={part === 'both' ? 'p' : 'h1'} class="title">{title}</svelte:element>
		{@render arrow(1, isLast)}
	</div>
{/snippet}

{#if part === 'both'}
	<div class="both">
		{@render step()}
		{@render kinds()}
	</div>
{:else if part === 'kind'}
	{@render kinds()}
{:else}
	{@render step()}
{/if}

<style>
	.kind {
		flex: none;
	}
	.when {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		width: 100%;
		max-width: 560px;
		margin: 0 auto;
	}
	.step.none {
		visibility: hidden;
	}
	h1.title {
		margin: 0;
		font-size: 24px;
		font-weight: 700;
		color: var(--km-text-strong);
	}
	@media (max-width: 600px) {
		.kind {
			align-self: center;
		}
	}
	/* One row in a sheet, where every line is the preview's. */
	.both {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 16px;
	}
	.both .when {
		flex: 1;
		min-width: 0;
		gap: 2px;
	}
	.both .step button {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 32px;
		padding: 0;
	}
	.both .kind button {
		padding: 0 8px;
	}
	.both button {
		min-height: 40px;
	}
	p.title {
		margin: 0;
		min-width: 0;
		text-align: center;
		font-size: 13px;
		font-weight: 700;
		color: var(--km-text-strong);
	}
</style>
