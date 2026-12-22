<!--
  The foot of a list that pages itself: it loads the next page once it scrolls
  into view, or within `ahead` scroller heights of it (loadOnVisible), shows a spinner while that runs or the error that
  stopped it, else the fallback button (`label`, a click loads too) or the
  caller's closing note (`children`).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { loadOnVisible } from '$lib/utils/loadOnVisible';

	let {
		load,
		allowed,
		loading,
		err,
		label = null,
		ahead,
		children
	}: {
		load: () => void;
		/** Whether a page may load now (more to load, nothing loading, no error). */
		allowed: boolean;
		loading: boolean;
		err: string | null;
		/** The fallback button's text; null: no button. */
		label?: string | null;
		/** Scroller heights to load ahead of the foot; 0 opts out. Default: loadOnVisible's. */
		ahead?: number;
		children?: Snippet;
	} = $props();
</script>

<div class="sentinel" use:loadOnVisible={{ load, allowed, ahead }}>
	{#if loading}<span class="spinner"></span>{:else if err}<span class="err">{err}</span>
	{:else if label}<button class="more" onclick={load}>{label}</button>
	{:else}{@render children?.()}{/if}
</div>

<style>
	.err {
		color: var(--km-danger-text);
		font-size: 12px;
	}
	.spinner {
		width: 14px;
		height: 14px;
		border: 2px solid var(--km-border-strong);
		border-top-color: var(--km-primary);
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.sentinel {
		display: flex;
		justify-content: center;
		padding: 10px 0 2px;
		min-height: 20px;
	}
	.more {
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-line-soft);
		border-radius: 8px;
		color: var(--km-text-3);
		padding: 6px 12px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
</style>
