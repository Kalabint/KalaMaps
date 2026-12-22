<!--
  Temporary tuning for the fog layer: radius per zoom stop, intensity, veil and
  the density where it clears. "Copy values" puts the settings on the clipboard
  as JSON.
-->
<script lang="ts">
	import { FOG_DEFAULTS, type FogSettings } from '$lib/utils/fogLayer';

	let { settings = $bindable() }: { settings: FogSettings } = $props();

	let copied = $state(false);

	function setRadius(i: number, px: number): void {
		settings = { ...settings, radius: settings.radius.map((s, k) => (k === i ? [s[0], px] : s)) };
	}

	async function copy(): Promise<void> {
		await navigator.clipboard.writeText(JSON.stringify(settings));
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}
</script>

<div class="fog-tuner">
	<div class="ft-title">Tuning</div>
	{#each settings.radius as [z, px], i (z)}
		<label>
			<span>radius z{z}</span>
			<input
				type="range"
				min="1"
				max="300"
				value={px}
				oninput={(e) => setRadius(i, +e.currentTarget.value)}
			/>
			<b>{px} px</b>
		</label>
	{/each}
	<label>
		<span>intensity</span>
		<input type="range" min="0.1" max="5" step="0.1" bind:value={settings.intensity} />
		<b>{settings.intensity}</b>
	</label>
	<label>
		<span>veil</span>
		<input type="range" min="0" max="1" step="0.05" bind:value={settings.veil} />
		<b>{settings.veil}</b>
	</label>
	<label>
		<span>clear at</span>
		<input type="range" min="0.01" max="0.9" step="0.01" bind:value={settings.clearAt} />
		<b>{settings.clearAt}</b>
	</label>
	<div class="ft-actions">
		<button onclick={copy}>{copied ? 'Copied' : 'Copy values'}</button>
		<button onclick={() => (settings = structuredClone(FOG_DEFAULTS))}>Reset</button>
	</div>
</div>

<style>
	.fog-tuner {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 14px;
		border-top: 1px solid var(--km-border-field);
		color: var(--km-text-2);
		font-size: 12px;
	}
	.ft-title {
		color: var(--km-text-muted);
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	label {
		display: grid;
		grid-template-columns: 70px 1fr 48px;
		align-items: center;
		gap: 8px;
	}
	b {
		color: var(--km-text-strong);
		font-weight: 600;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.ft-actions {
		display: flex;
		gap: 6px;
		margin-top: 4px;
	}
	.ft-actions button {
		flex: 1 1 0;
		padding: 4px 6px;
		background: transparent;
		border: 1px solid var(--km-border-loud);
		border-radius: 4px;
		color: var(--km-text-strong);
		font-size: 12px;
		cursor: pointer;
	}
	.ft-actions button:hover {
		background: var(--km-surface-strong);
	}
</style>
