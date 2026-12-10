<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { visibleStatsTools } from './tools';
	import { statsAccess } from '$lib/stores/statsAccess';

	/** href of the tool page hosting the menu — picking it just closes the menu. */
	export let current: string;

	const dispatch = createEventDispatcher();

	function onPick(e: MouseEvent, href: string) {
		if (href === current) {
			e.preventDefault();
			dispatch('close');
		}
	}
</script>

<div class="menu-head">
	<span class="material-icons">bar_chart</span>
	<span>Statistics</span>
</div>
<p class="menu-sub">Pick a tool — opens over the current map.</p>

{#each visibleStatsTools($statsAccess) as t (t.href)}
	<a class="tool-row" href={t.href} on:click={(e) => onPick(e, t.href)}>
		<span class="material-icons icon">{t.icon}</span>
		<span class="txt">
			<span class="name">{t.name}</span>
			<span class="desc">{t.desc}</span>
		</span>
		<span class="material-icons chev">chevron_right</span>
	</a>
{/each}

<style>
	.menu-head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 0 2px;
		color: #eee;
		font-size: 16px;
		font-weight: 600;
	}

	.menu-head .material-icons {
		font-size: 20px;
		color: #3b82f6;
	}

	.menu-sub {
		margin: 0 0 12px;
		color: #888;
		font-size: 12.5px;
	}

	.tool-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px 14px;
		margin-bottom: 10px;
		background-color: #2a2a2a;
		border: 1px solid #333;
		border-radius: 6px;
		text-decoration: none;
	}

	.tool-row:hover {
		border-color: #3b82f6;
	}

	.tool-row .icon {
		font-size: 22px;
		color: #3b82f6;
	}

	.txt {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.txt .name {
		color: #eee;
		font-size: 14px;
		font-weight: 600;
	}

	.txt .desc {
		color: #9e9e9e;
		font-size: 12.5px;
	}

	.chev {
		margin-left: auto;
		color: #666;
		font-size: 20px;
	}
</style>
