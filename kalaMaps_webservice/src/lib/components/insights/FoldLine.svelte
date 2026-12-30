<!--
  One step of a stepped panel as a line: its icon, what the step holds, and a
  chevron; a tap opens or folds the step. The one fold row of the app: TrackRange's range line, DevicePanel's devices,
  Replay's drives. `active` fills the row with the app's selection fill (--km-selected).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		icon,
		open,
		active = false,
		title,
		onclick,
		onkeydown,
		children
	}: {
		/** Material icon name. */
		icon: string;
		open: boolean;
		/** Fill the row with the selection fill (a non-default state, e.g. a custom range). */
		active?: boolean;
		title?: string;
		onclick: () => void;
		onkeydown?: (e: KeyboardEvent) => void;
		children: Snippet;
	} = $props();
</script>

<button
	class="fold-line"
	class:open
	class:active
	{title}
	aria-expanded={open}
	{onclick}
	{onkeydown}
>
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
		border-top: 1px solid var(--km-border-field);
		color: var(--km-text);
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}
	.fold-line .material-icons {
		flex: 0 0 auto;
		font-size: 18px;
		color: var(--km-text-muted);
	}
	.fl-text {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.fold-line.active {
		background: var(--km-selected);
	}
	.fold-line.active,
	.fold-line.active .material-icons,
	.fold-line:hover,
	.fold-line:hover .material-icons {
		color: var(--km-text-strong);
	}
</style>
