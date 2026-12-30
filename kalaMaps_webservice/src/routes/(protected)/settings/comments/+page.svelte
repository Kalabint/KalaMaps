<script lang="ts">
	import { askConfirm } from '$lib/confirm/store';
	import Paint from '$lib/comments/Paint.svelte';
	import { apiFetch } from '$lib/utils/settingsPage';
	import type { CommentRow } from '$lib/shared/comments';

	let { data } = $props();

	const FILTERS = [
		{ key: 'open', label: 'Open' },
		{ key: 'done', label: 'Done' },
		{ key: 'all', label: 'All' }
	] as const;

	const time = new Intl.DateTimeFormat('en-GB', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});

	let filter = $state<(typeof FILTERS)[number]['key']>('open');
	let large = $state<CommentRow | null>(null);
	let errorMsg = $state('');

	// The server's order: open first, newest first.
	const shown = $derived(data.comments.filter((c) => filter === 'all' || c.state === filter));
	const count = (key: string) =>
		data.comments.filter((c) => key === 'all' || c.state === key).length;

	async function remove(c: CommentRow) {
		const yes = await askConfirm({
			title: 'Delete comment',
			body: 'The comment and its picture are gone for good.',
			confirm: 'Delete',
			danger: true
		});
		if (!yes) return;
		try {
			errorMsg = (await apiFetch('DELETE', `/api/comments/${c.id}`)).message;
		} catch {
			errorMsg = 'Could not reach the server.';
		}
	}
</script>

<svelte:head>
	<title>KalaMaps - Comments</title>
</svelte:head>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (large = null)} />

<!-- The picture with its paint; a blank sheet of the screen's shape without one. -->
{#snippet picture(c: CommentRow)}
	<span class="frame" style:aspect-ratio="{c.view.w} / {c.view.h}">
		{#if c.shot}
			<img src="/api/comments/{c.id}/shot" alt="The page of comment {c.id}" loading="lazy" />
		{:else}
			<span class="none">No screenshot</span>
		{/if}
		<Paint strokes={c.strokes} />
	</span>
{/snippet}

<div class="settings-content">
	<div class="ch">
		<h3>Comments</h3>
		<div class="filters" role="group" aria-label="Filter">
			{#each FILTERS as f (f.key)}
				<button
					type="button"
					class="btn"
					aria-pressed={filter === f.key}
					onclick={() => (filter = f.key)}
				>
					{f.label}
					{count(f.key)}
				</button>
			{/each}
		</div>
	</div>

	{#if errorMsg}
		<div class="notice warn" role="alert">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	{#each shown as c (c.id)}
		<article class="blk">
			<button type="button" class="thumb" onclick={() => (large = c)} aria-label="Show large">
				{@render picture(c)}
			</button>
			<div class="about">
				<p class="said">{c.text || 'Paint only'}</p>
				<div class="meta">
					#{c.id} · {time.format(new Date(c.at))} · {c.user} · {c.version} ·
					<span class="state" class:open={c.state === 'open'}>{c.state}</span>
				</div>
				<a class="page" href={c.page}>{c.page}</a>
				{#if c.answer}
					<p class="answer">{c.answer}</p>
				{/if}
				<button type="button" class="btn btn-danger-ghost" onclick={() => remove(c)}>Delete</button>
			</div>
		</article>
	{:else}
		<p class="ch-sub">No {filter === 'all' ? '' : filter} comments.</p>
	{/each}
</div>

{#if large}
	<button type="button" class="large" onclick={() => (large = null)} aria-label="Close">
		<span class="fit" style:width="min(96vw, calc(92dvh * {large.view.w / large.view.h}))">
			{@render picture(large)}
		</span>
	</button>
{/if}

<style>
	.filters {
		display: flex;
		gap: 4px;
		margin-left: auto;
	}

	.filters [aria-pressed='true'] {
		border-color: var(--km-accent);
	}

	article {
		display: flex;
		gap: 14px;
		align-items: flex-start;
	}

	.thumb {
		flex: 0 0 180px;
		padding: 0;
		border: 1px solid var(--km-border);
		background: var(--km-surface-deep);
		cursor: zoom-in;
	}

	.frame {
		display: block;
		position: relative;
		width: 100%;
	}

	img {
		display: block;
		width: 100%;
		height: 100%;
	}

	.none {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		color: var(--km-text-muted);
		font-size: 12px;
	}

	.about {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.said {
		margin: 0 0 6px;
		white-space: pre-wrap;
	}

	.meta,
	.page {
		display: block;
		font-size: 12px;
		color: var(--km-text-muted);
	}

	.page {
		margin: 2px 0 8px;
		color: var(--km-accent);
	}

	.state.open {
		color: var(--km-text-strong);
		font-weight: 600;
	}

	.answer {
		margin: 0 0 8px;
		padding-left: 10px;
		border-left: 3px solid var(--km-accent);
		white-space: pre-wrap;
	}

	.large {
		position: fixed;
		inset: 0;
		z-index: 2000;
		display: grid;
		place-items: center;
		padding: 0;
		border: 0;
		background: var(--km-surface-deep);
		cursor: zoom-out;
	}

	@media (max-width: 600px) {
		.thumb {
			flex-basis: 96px;
		}
	}
</style>
