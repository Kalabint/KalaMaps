<!--
  One step of a stepped panel as a line: its icon, what the step holds, and a
  chevron; a tap opens or folds the step. The one fold row of the app: TrackRange's range line, DevicePanel's devices,
  Replay's drives. `active` marks it as the app's active look (.seg .on).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		icon,
		open,
		active = false,
		title,
		onclick,
		children
	}: {
		/** Material icon name. */
		icon: string;
		open: boolean;
		/** Highlight as a pill (a non-default state, e.g. a custom range). */
		active?: boolean;
		title?: string;
		onclick: () => void;
		children: Snippet;
	} = $props();
</script>

<button class="fold-line" class:open class:active {title} aria-expanded={open} {onclick}>
	<span class="material-icons">{icon}</span>
	<span class="fl-text">{@render children()}</span>
	<span class="material-icons">{open ? 'expand_less' : 'expand_more'}</span>
</button>

<style>
	.fold-line {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 10px 14px;
		background: none;
		border: none;
		border-top: 1px solid #525252;
		color: #eee;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
		position: relative;
		isolation: isolate;
	}
	.fold-line .material-icons {
		flex: 0 0 auto;
		font-size: 18px;
		color: #999;
	}
	.fl-text {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	/* The pill is inset from the row, as .seg .on in app.css. */
	.fold-line.active::before {
		content: '';
		position: absolute;
		inset: 6px 8px;
		z-index: -1;
		border-radius: 4px;
		background: #3b82f6;
	}
	.fold-line.active,
	.fold-line.active .material-icons,
	.fold-line:hover,
	.fold-line:hover .material-icons {
		color: #fff;
	}
</style>
