<!--
  Temporary tuning for the fog: the heatmap's radius per zoom stop and intensity,
  and the cover's look (fogCover.ts). "Copy values" puts the settings on the
  clipboard as JSON.
-->
<script lang="ts">
	import { FOG_DEFAULTS, type FogSettings } from '$lib/utils/fogLayer';

	let { settings = $bindable() }: { settings: FogSettings } = $props();

	/** [setting, label, min, max, step] */
	const KNOBS = [
		['intensity', 'intensity', 0.1, 5, 0.1],
		['thick', 'thick', 0, 1, 0.05],
		['clearAt', 'clear at', 0.05, 3, 0.05],
		['swell', 'swell', 80, 600, 10],
		['edge', 'edge', 0, 100, 1],
		['lift', 'lift', 0, 1, 0.05]
	] as const;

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
				max="600"
				value={px}
				oninput={(e) => setRadius(i, +e.currentTarget.value)}
			/>
			<b>{px} px</b>
		</label>
	{/each}
	{#each KNOBS as [key, label, min, max, step] (key)}
		<label>
			<span>{label}</span>
			<input type="range" {min} {max} {step} bind:value={settings[key]} />
			<b>{settings[key]}</b>
		</label>
	{/each}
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
