<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';

	const dispatch = createEventDispatcher();

	/** The device list is open: the button shows the map icon. */
	export let devicesOpen = false;
	/** null hides the button; boolean renders it with active state (map only) */
	export let routing: boolean | null = null;
	/** null hides the button; boolean renders it with active state (map only) */
	export let pointRoute: boolean | null = null;
	/** null hides the button; boolean renders it with active state (map only, only while following) */
	export let fuposta: boolean | null = null;
	/** The Layers panel is open. */
	export let layersOpen = false;
	/** Tab tools (MapTool.tab): a button each, active while its panel is open. */
	export let tabs: { name: string; label: string; icon: string; open: boolean }[] = [];

	let isMobileView = false;

	onMount(() => {
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => (isMobileView = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});
</script>

<div class="top-bar" class:mobile={isMobileView}>
	<button
		class="icon-button"
		aria-label="Toggle devices"
		title={devicesOpen ? 'Close device list' : 'Devices and dates'}
		on:click={() => dispatch('toggleDevices')}
	>
		<span class="material-icons">{devicesOpen ? 'map' : 'groups'}</span>
	</button>

	<!-- The free middle: whatever the page has to say there. -->
	<div class="spacer"><slot /></div>

	{#if pointRoute !== null}
		<button
			class="icon-button"
			class:active={pointRoute}
			aria-label="Toggle point route"
			title="Click a track point to show only its trip"
			on:click={() => dispatch('togglePointRoute')}
		>
			<span class="material-icons">route</span>
		</button>
	{/if}

	{#if routing !== null}
		<button
			class="icon-button"
			class:active={routing}
			aria-label="Toggle routing"
			title="Plan a route"
			on:click={() => dispatch('toggleRouting')}
		>
			<span class="material-icons">directions</span>
		</button>
	{/if}

	{#each tabs as t (t.name)}
		<button
			class="icon-button"
			class:active={t.open}
			aria-label="Toggle {t.label}"
			title={t.label}
			on:click={() => dispatch('toggleTab', t.name)}
		>
			<span class="material-icons">{t.icon}</span>
		</button>
	{/each}

	{#if fuposta !== null}
		<button
			class="icon-button"
			class:active={fuposta}
			aria-label="Toggle speed statistics"
			title="Speed statistics"
			on:click={() => dispatch('toggleFuposta')}
		>
			<span class="material-icons">query_stats</span>
		</button>
	{/if}

	<button
		class="icon-button"
		class:active={layersOpen}
		aria-label="Toggle layers"
		title="Layers"
		on:click={() => dispatch('toggleLayers')}
	>
		<span class="material-icons">layers</span>
	</button>
</div>

<style>
	.top-bar {
		display: flex;
		align-items: center;
		height: 56px;
		width: 100%;
		background-color: var(--km-surface);
		color: var(--km-text);
		padding: 0 16px;
		box-sizing: border-box;
		gap: 8px;
	}

	.spacer {
		flex: 1;
		display: flex;
		align-items: center;
		min-width: 0;
		overflow: hidden;
	}

	.icon-button {
		background: none;
		border: none;
		color: var(--km-text);
		padding: 8px;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		border-radius: 4px;
		flex-shrink: 0;
	}

	.icon-button .material-icons {
		font-size: 24px;
	}

	/* Mobile styles */
	.top-bar.mobile {
		padding: 0 4px;
	}
	.icon-button.active {
		color: var(--km-accent);
	}
</style>
