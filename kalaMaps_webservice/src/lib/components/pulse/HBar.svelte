<script lang="ts">
	/**
	 * One flat horizontal bar: label on the left, the value just past the bar's end,
	 * an optional small note in a fixed column on the right. `f` is the bar length as
	 * a 0..1 share of the track; null draws an empty track.
	 */
	let {
		label = '',
		f,
		text,
		sub = '',
		tone = 'var(--km-primary)',
		labelW = 44,
		valueW = 52,
		subW = 0
	}: {
		label?: string;
		f: number | null;
		text: string | number;
		sub?: string;
		tone?: string;
		labelW?: number;
		/** Room kept free past the longest bar for the value text. */
		valueW?: number;
		subW?: number;
	} = $props();

	const share = $derived(f === null || !(f > 0) ? 0 : Math.min(1, f));
</script>

<div class="hbar" style:--lw="{labelW}px" style:--sw="{subW}px">
	<span class="lab">{label}</span>
	<div class="track">
		<i
			class="fill"
			style:width="calc((100% - {valueW}px) * {share})"
			style:min-width={share > 0 ? '2px' : '0'}
			style:background={tone}
		></i>
		<span class="val" class:none={f === null}>{text}</span>
	</div>
	{#if subW}<span class="sub">{sub}</span>{/if}
</div>

<style>
	.hbar {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		font-size: 10.5px;
		font-variant-numeric: tabular-nums;
	}
	.lab {
		flex: none;
		width: var(--lw);
		color: var(--km-text-muted);
		white-space: nowrap;
	}
	.track {
		display: flex;
		align-items: center;
		flex: 1;
		gap: 5px;
		min-width: 0;
		height: 12px;
		background: var(--km-surface);
		overflow: hidden;
	}
	.fill {
		flex: none;
		height: 100%;
	}
	.val {
		flex: none;
		color: var(--km-text-2);
		white-space: nowrap;
	}
	.val.none {
		margin-left: 4px;
		color: var(--km-text-faint-2);
	}
	.sub {
		flex: none;
		width: var(--sw);
		color: var(--km-text-faint-2);
		text-align: right;
		white-space: nowrap;
	}
</style>
