<script lang="ts">
	import { tick } from 'svelte';
	import { activeNotice, clearNotice } from './store';
	import { obstacles, placeNotice } from './place';

	let pill = $state<HTMLDivElement>();
	let at = $state<ReturnType<typeof placeNotice> | null>(null);

	function place(): void {
		if (!pill) return;
		at = placeNotice(
			{ width: pill.offsetWidth, height: pill.offsetHeight },
			{ width: window.innerWidth, height: window.innerHeight },
			[...$obstacles]
				.filter(([el]) => getComputedStyle(el).visibility !== 'hidden')
				.map(([el, kind]) => ({ kind, rect: el.getBoundingClientRect() }))
		);
	}

	$effect(() => {
		void $activeNotice?.message;
		const around = [...$obstacles.keys()];
		if (!pill) return;
		void tick().then(place);
		// A dragged dock or a folded panel resizes the map; what only moves
		// (the device card) is caught by the slow look.
		const sizes = window.ResizeObserver && new ResizeObserver(place);
		for (const el of [pill, ...around]) sizes?.observe(el);
		const look = setInterval(place, 500);
		return () => {
			sizes?.disconnect();
			clearInterval(look);
		};
	});
</script>

<svelte:window onresize={place} />

{#if $activeNotice}
	{@const loading = $activeNotice.severity === 'loading'}
	<!-- A double click hides a message until it is raised again. -->
	<div
		bind:this={pill}
		class="notice-banner {$activeNotice.severity}"
		role={loading || $activeNotice.severity === 'hint' ? 'status' : 'alert'}
		data-testid={loading ? 'map-loading' : undefined}
		title={loading ? undefined : 'Double-click to hide'}
		style:left={at ? `${at.x}px` : undefined}
		style:bottom={at ? `${at.bottom}px` : undefined}
		style:max-width={at ? `${at.room - 32}px` : undefined}
		ondblclick={() => !loading && clearNotice($activeNotice.id)}
	>
		{#if loading}<span class="spinner" aria-hidden="true"></span>{/if}
		<span class="message">{$activeNotice.message}</span>
		{#if $activeNotice.action}
			<a class="action" href={$activeNotice.action.href} data-sveltekit-reload>
				{$activeNotice.action.label}
			</a>
		{/if}
	</div>
{/if}

<style>
	/* Placed by place.ts; these values stand until it has measured. */
	.notice-banner {
		position: fixed;
		bottom: calc(56px + 16px + env(safe-area-inset-bottom, 0px));
		left: 50%;
		transform: translateX(-50%);
		z-index: 10000;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 14px;
		padding: 8px 18px;
		border-radius: 6px;
		box-shadow: 0 2px 10px var(--km-shadow-45);
		/* As wide as its words: centred by its middle, it would otherwise wrap at half the window. */
		width: max-content;
		max-width: calc(100vw - 32px);
		box-sizing: border-box;
		font-size: 14px;
		color: var(--km-on-accent);
	}

	.blocking {
		background-color: var(--km-banner-blocking);
	}

	.degraded {
		background-color: var(--km-banner-degraded);
	}

	.local {
		background-color: var(--km-banner-local);
	}

	/* No alarm: the surface's own colours. */
	.hint,
	.loading {
		background-color: var(--km-surface-deep);
		color: var(--km-text);
	}

	.loading {
		gap: 8px;
		pointer-events: none;
	}

	.loading .message {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.spinner {
		flex-shrink: 0;
		width: 12px;
		height: 12px;
		border: 2px solid var(--km-border-strong);
		border-top-color: var(--km-accent);
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.action {
		color: var(--km-on-accent);
		font-weight: 600;
		text-decoration: none;
		border: 1px solid var(--km-on-accent-70);
		border-radius: 4px;
		padding: 3px 12px;
		white-space: nowrap;
	}

	.action:hover {
		background-color: var(--km-on-accent-15);
	}
</style>
