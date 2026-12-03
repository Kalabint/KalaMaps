<script lang="ts">
	// The data pipeline as one line with its stations: Traccar, then worker and store
	// by turns, each with its live state. `current` marks the worker of the open
	// service page and the store it fills, and limits the footer to that worker.
	// Mounted inside /settings only (colours from settings.css).
	import {
		arrowState,
		buildFlow,
		flowWorker,
		type FlowService,
		type FlowTable,
		type FlowWorker
	} from '$lib/utils/pipelineFlow';
	import { detailRows } from '$lib/utils/workerDetail';

	export let workers: FlowWorker[] = [];
	export let tables: FlowTable[] = [];
	export let current: FlowService | null = null;
	/** Stations link to their pages (administrators). */
	export let links = true;

	const ICON = { source: 'hub', store: 'storage', worker: '' };

	$: nodes = buildFlow(workers, tables);
	$: last = nodes.length - 1;
	$: shown = current ? [flowWorker(workers, current)].filter((w) => w !== null) : workers;
</script>

<div class="flow" aria-label="Data pipeline">
	<div class="line">
		{#each nodes as n, i (n.id)}
			<svelte:element
				this={links && n.href ? 'a' : 'div'}
				href={links && n.href ? n.href : undefined}
				class="st {n.kind} {n.state}"
				class:current={current !== null && n.svc === current}
				class:busy={n.busy}
				aria-current={current !== null && n.svc === current && n.kind === 'worker'
					? 'page'
					: undefined}
			>
				<span class="rail" aria-hidden="true">
					<span class="pipe {i === 0 ? 'none' : arrowState(nodes, i - 1)}"></span>
					<span class="mark">
						{#if n.kind === 'worker'}
							<span class="dot"></span>
						{:else}
							<span class="material-icons">{ICON[n.kind]}</span>
						{/if}
					</span>
					<span class="pipe out {i === last ? 'none' : arrowState(nodes, i)}">
						{#if i < last}<span class="material-icons">chevron_right</span>{/if}
					</span>
				</span>
				<span class="txt">
					<span class="st-title">{n.title}</span>
					<span class="st-value">{n.value}</span>
					{#each n.lines as line (line)}
						<span class="st-line">{line}</span>
					{/each}
					{#if n.internal}<span class="st-int internal">{n.internal}</span>{/if}
					{#if n.feeds}
						<span class="st-feeds">
							<span class="material-icons">subdirectory_arrow_right</span>{n.feeds}
						</span>
					{/if}
				</span>
			</svelte:element>
		{/each}
	</div>
	{#if shown.length}
		<div class="foot">
			{#each shown as w (w.name)}
				<span class="fw">
					<span class="mono">{w.name}</span>
					{w.version ?? ''} · last seen {w.ageS ?? '—'}s ago
					{#each detailRows(w.detail).filter((r) => !r.label) as r (r.key)}
						<span class="internal mono"> · {r.key}: {r.value}</span>
					{/each}
				</span>
			{/each}
		</div>
	{/if}
</div>

<style>
	.flow {
		--ok: var(--km-cta);
		--warn: #f0a020;
		--off: var(--km-danger);
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-md);
		overflow: hidden;
	}
	.line {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
	}
	.st {
		display: flex;
		flex-direction: column;
		padding: 16px 0 14px;
		color: var(--km-text);
		text-decoration: none;
	}
	a.st:hover {
		background: var(--km-surface-raised);
	}
	.st.current,
	a.st.current:hover {
		background: rgba(59, 130, 246, 0.1);
		box-shadow: inset 0 2px 0 var(--km-accent);
	}
	.rail {
		display: flex;
		align-items: center;
		height: 24px;
	}
	.pipe {
		flex: 0 0 14px;
		height: 2px;
		position: relative;
		background: var(--ok);
		opacity: 0.8;
	}
	.pipe.out {
		flex: 1 1 auto;
	}
	.pipe.warn {
		background: var(--warn);
	}
	.pipe.off {
		background: repeating-linear-gradient(
			90deg,
			var(--km-border-strong) 0 4px,
			transparent 4px 8px
		);
	}
	.pipe.none {
		background: none;
	}
	.pipe .material-icons {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		font-size: 18px;
		color: var(--ok);
	}
	.pipe.warn .material-icons {
		color: var(--warn);
	}
	.pipe.off .material-icons {
		color: var(--km-border-strong);
	}
	.mark {
		flex: 0 0 22px;
		width: 22px;
		height: 22px;
		box-sizing: border-box;
		display: grid;
		place-items: center;
		border-radius: 50%;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border-strong);
	}
	.st.store .mark {
		border-radius: 5px;
	}
	.mark .material-icons {
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.st.worker .mark {
		border: 2px solid var(--ok);
	}
	.st.worker.warn .mark {
		border-color: var(--warn);
	}
	.st.worker.off .mark {
		border-color: var(--off);
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--ok);
	}
	.st.warn .dot {
		background: var(--warn);
	}
	.st.off .dot {
		background: var(--off);
	}
	.st.busy .dot {
		animation: flow-pulse 1.2s ease-in-out infinite;
	}
	.txt {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 1px;
		padding: 10px 8px 0 14px;
	}
	.st-title {
		font-size: 12px;
		font-weight: 600;
		line-height: 1.25;
		color: var(--km-text-strong);
		margin-bottom: 5px;
	}
	.st-value {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 14px;
		color: var(--km-text-strong);
	}
	.st.worker.warn .st-value,
	.st.source.warn .st-value {
		color: var(--warn);
	}
	.st.worker.off .st-value {
		color: var(--off);
	}
	.st-line,
	.st-int {
		font-size: 11px;
		line-height: 1.4;
		color: var(--km-text-muted);
	}
	.st-int,
	.mono {
		font-family: ui-monospace, Menlo, monospace;
		overflow-wrap: anywhere;
	}
	.st-feeds {
		margin-top: 8px;
		font-size: 11px;
		line-height: 1.35;
		display: flex;
		gap: 3px;
	}
	.st-feeds .material-icons {
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.foot {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 22px;
		padding: 9px 14px;
		border-top: 1px solid var(--km-divider);
		font-size: 11.5px;
		color: var(--km-text-muted);
	}
	.foot .fw > .mono:first-child {
		color: var(--km-text);
	}
	@keyframes flow-pulse {
		50% {
			opacity: 0.25;
		}
	}
	@media (max-width: 900px) {
		.line {
			grid-template-columns: 1fr;
		}
		.st {
			flex-direction: row;
			padding: 0 14px 0 0;
		}
		.st.current,
		a.st.current:hover {
			box-shadow: inset 2px 0 0 var(--km-accent);
		}
		.rail {
			flex: 0 0 46px;
			flex-direction: column;
			height: auto;
		}
		.pipe {
			flex: 0 0 10px;
			width: 2px;
			height: auto;
		}
		.pipe.out {
			flex: 1 1 10px;
			min-height: 10px;
		}
		.pipe.off {
			background: repeating-linear-gradient(
				180deg,
				var(--km-border-strong) 0 4px,
				transparent 4px 8px
			);
		}
		.pipe .material-icons {
			display: none;
		}
		.txt {
			flex-direction: row;
			flex-wrap: wrap;
			align-items: baseline;
			gap: 2px 10px;
			padding: 10px 0;
		}
		.st-title {
			flex: 1 1 auto;
			font-size: 13px;
			margin: 0;
		}
		.st-int,
		.st-feeds {
			flex: 1 0 100%;
			margin: 0;
		}
	}
</style>
