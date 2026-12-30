<!-- The user's own look of one device: colour, icon, main device, ticked as the map opens. -->
<script lang="ts">
	import { DEVICE_ICONS, type DeviceLook } from '$lib/utils/deviceLooks';
	import type { Swatch } from '$lib/utils/deviceColor';

	let {
		look,
		choices,
		autoIcon,
		main,
		onlook,
		onmain
	}: {
		look: DeviceLook;
		choices: Swatch[];
		/** The icon the device has without a choice. */
		autoIcon: string;
		main: boolean;
		onlook: (change: Partial<DeviceLook>) => void;
		onmain: () => void;
	} = $props();

	const chosen = (s: Swatch) => (look.color === undefined ? s.auto : s.slot === look.color);
	let icon = $derived(look.icon ?? autoIcon);
	/** The row of icons scrolls: it opens with the chosen one in view. */
	function showChosen(node: HTMLElement) {
		const at = node.querySelector<HTMLElement>('[aria-checked=true]');
		if (at) node.scrollLeft = at.offsetLeft - (node.clientWidth - at.offsetWidth) / 2;
	}

	let switches = $derived([
		{ label: 'Main device', title: undefined, on: main, flip: onmain },
		{
			label: 'Show tracks when the map opens',
			title: 'Ticks this device in the list when the map opens',
			on: look.atStart !== false,
			flip: () => onlook({ atStart: look.atStart === false ? undefined : false })
		}
	]);
</script>

<div class="blk" data-testid="device-look">
	<div class="blk-head">
		<div class="lhs"><h4>Look</h4></div>
	</div>
	<div class="set-row dl-pick">
		<div class="dl-swatches" role="radiogroup" aria-label="Colour">
			{#each choices as s, i (i)}
				<button
					type="button"
					role="radio"
					aria-checked={chosen(s)}
					aria-label={s.auto ? 'Automatic colour' : `Colour ${i + 1}`}
					data-colour={s.auto ? 'auto' : s.slot}
					onclick={() => onlook({ color: s.auto ? undefined : s.slot! })}
				>
					<span class="dl-swatch" style:background={s.css}>
						{#if chosen(s)}<span class="material-icons">check</span>{/if}
					</span>
					<span class="dl-auto">{s.auto ? 'auto' : ''}</span>
				</button>
			{/each}
		</div>
		<div class="dl-icons km-scroll" role="radiogroup" aria-label="Icon" use:showChosen>
			{#each DEVICE_ICONS as g (g)}
				<button
					type="button"
					role="radio"
					aria-checked={g === icon}
					aria-label={g.replaceAll('_', ' ')}
					data-icon={g}
					onclick={() => onlook({ icon: g === autoIcon ? undefined : g })}
				>
					<span class="material-icons">{g}</span>
				</button>
			{/each}
		</div>
	</div>
	{#each switches as s (s.label)}
		<div class="set-row dl-switch" title={s.title}>
			<div class="set-info">{s.label}</div>
			<label class="toggle">
				<input type="checkbox" aria-label={s.label} checked={s.on} onchange={s.flip} />
				<span class="track"></span><span class="thumb"></span>
			</label>
		</div>
	{/each}
</div>

<style>
	.dl-pick {
		display: block;
	}
	.set-row + .dl-switch {
		margin-top: 8px;
	}
	/* One line on a phone too: the label, then its switch. */
	.set-row.dl-switch {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font-size: 13px;
	}
	.dl-switch .toggle {
		flex: none;
	}
	.dl-swatches {
		display: flex;
		justify-content: space-between;
		max-width: 420px;
	}
	button {
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.dl-swatches button {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		min-width: 0;
		padding: 2px 0 0;
	}
	.dl-swatch {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		border-radius: 50%;
	}
	[aria-checked='true'] > .dl-swatch {
		box-shadow:
			0 0 0 2px var(--km-surface),
			0 0 0 4px var(--km-text-strong);
	}
	.dl-swatch .material-icons {
		font-size: 18px;
		/* theme-lint: data colour (the tick on a device's colour) */
		color: #111;
	}
	.dl-auto {
		height: 15px;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.dl-icons {
		display: flex;
		position: relative;
		overflow-x: auto;
		gap: 4px;
		padding: 4px 0;
	}
	.dl-icons button {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		/* Narrow enough that the next icon peeks in on a phone: the row scrolls. */
		width: 34px;
		height: 36px;
		border: 1px solid transparent;
		border-radius: 6px;
		color: var(--km-text-4);
	}
	.dl-icons button[aria-checked='true'] {
		border-color: var(--km-accent);
		background: var(--km-tint-10);
		color: var(--km-text-strong);
	}
	.dl-icons .material-icons {
		font-size: 20px;
	}
</style>
