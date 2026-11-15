<!--
  One step of a stepped panel as a line: its icon, what the step holds, and a
  chevron; a tap opens or folds the step. TrackRange's range line, as a part
  (DevicePanel's devices, Replay's drives).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		icon,
		open,
		title,
		onclick,
		children
	}: {
		/** Material icon name. */
		icon: string;
		open: boolean;
		title?: string;
		onclick: () => void;
		children: Snippet;
	} = $props();
</script>

<button class="fold-line" class:open {title} aria-expanded={open} {onclick}>
	<span class="material-icons">{icon}</span>
	<span class="fl-text">{@render children()}</span>
	<span class="material-icons">{open ? 'expand_less' : 'expand_more'}</span>
</button>

<style>
	/* TrackRange's .tr-dates row and .tr-range line. */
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
	.fold-line:hover,
	.fold-line:hover .material-icons {
		color: #fff;
	}
</style>
