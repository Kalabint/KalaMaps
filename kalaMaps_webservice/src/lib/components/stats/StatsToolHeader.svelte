<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import type { StatsTool } from './tools';

	export let tool: StatsTool;

	// Both the back arrow and the title/caret re-open the tool menu inline.
	const dispatch = createEventDispatcher();
</script>

<div class="tool-header">
	<button class="back" on:click={() => dispatch('menu')} aria-label="All statistics tools">
		<span class="material-icons">arrow_back</span>
	</button>
	<button class="title" on:click={() => dispatch('menu')}>
		<span class="material-icons icon">{tool.icon}</span>
		<span class="name">{tool.name}</span>
		<span class="material-icons caret">expand_more</span>
	</button>
</div>

<style>
	.tool-header {
		display: flex;
		align-items: center;
		gap: 4px;
		margin: 0 -4px 8px;
		padding-bottom: 8px;
		border-bottom: 1px solid #333;
	}

	button {
		display: flex;
		align-items: center;
		background: none;
		border: none;
		color: #eee;
		cursor: pointer;
		padding: 6px;
		border-radius: 4px;
	}

	button:hover {
		background-color: rgba(255, 255, 255, 0.08);
	}

	.title {
		flex: 1;
		gap: 10px;
		min-width: 0;
	}

	.title .icon {
		font-size: 20px;
		color: #3b82f6;
	}

	.title .name {
		font-size: 15px;
		font-weight: 600;
	}

	.title .caret {
		margin-left: auto;
		font-size: 20px;
		color: #888;
	}

	.back .material-icons {
		font-size: 20px;
	}
</style>
