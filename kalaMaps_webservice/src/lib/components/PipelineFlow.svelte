<script lang="ts">
	// The data pipeline as one strip: Traccar, then worker and store by turns, each
	// with its live state. `current` marks the worker of the open service page and
	// the store it fills. Mounted inside /settings only (colours from settings.css).
	import {
		arrowState,
		buildFlow,
		type FlowService,
		type FlowTable,
		type FlowWorker
	} from '$lib/utils/pipelineFlow';

	export let workers: FlowWorker[] = [];
	export let tables: FlowTable[] = [];
	export let current: FlowService | null = null;
	/** Stations link to their pages (administrators). */
	export let links = true;

	const ICON = { source: 'hub', store: 'storage', worker: '' };

	$: nodes = buildFlow(workers, tables);
</script>

<div class="flow" aria-label="Data pipeline">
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
			<span class="st-head">
				{#if n.kind === 'worker'}
					<span class="dot"></span>
				{:else}
					<span class="material-icons">{ICON[n.kind]}</span>
				{/if}
				<span class="st-title">{n.title}</span>
			</span>
			<span class="st-body">
				<span class="st-value">{n.value}</span>
				{#each n.lines as line (line)}
					<span class="st-line">{line}</span>
				{/each}
			</span>
			{#if n.internal}<span class="st-int internal">{n.internal}</span>{/if}
			{#if n.feeds}
				<span class="st-feeds"
					><span class="material-icons">subdirectory_arrow_right</span>{n.feeds}</span
				>
			{/if}
		</svelte:element>
		{#if i < nodes.length - 1}
			<span class="arrow {arrowState(nodes, i)}" aria-hidden="true">
				<span class="material-icons">arrow_forward</span>
			</span>
		{/if}
	{/each}
</div>

<style>
	.flow {
		display: flex;
		align-items: stretch;
		gap: 2px;
		margin: 4px 0 26px;
	}
	.st {
		flex: 1 1 0;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 10px 9px;
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-md);
		color: var(--km-text);
		text-decoration: none;
	}
	a.st:hover {
		border-color: var(--km-border-strong);
		background: var(--km-surface-raised);
	}
	.st.store {
		background: var(--km-surface-sunk);
		border-style: dashed;
	}
	.st.current {
		border-color: var(--km-accent);
		border-style: solid;
	}
	.st-head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 30px;
	}
	.st-head .material-icons {
		font-size: 14px;
		color: var(--km-text-muted);
	}
	.st-title {
		font-size: 12px;
		font-weight: 600;
		line-height: 1.2;
		color: var(--km-text-strong);
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		flex-shrink: 0;
		background: var(--km-text-dim);
	}
	.st.ok .dot {
		background: var(--km-cta);
	}
	.st.warn .dot {
		background: #f0a020;
	}
	.st.off .dot {
		background: var(--km-danger);
	}
	.st.busy .dot {
		animation: flow-pulse 1.2s ease-in-out infinite;
	}
	.st-body {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}
	.st-value {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 14px;
		color: var(--km-text-strong);
	}
	.st.worker.warn .st-value,
	.st.source.warn .st-value {
		color: #f0a020;
	}
	.st.worker.off .st-value {
		color: var(--km-danger);
	}
	.st-line,
	.st-int {
		font-size: 11px;
		line-height: 1.35;
		color: var(--km-text-muted);
	}
	.st-int {
		font-family: ui-monospace, Menlo, monospace;
		overflow-wrap: anywhere;
	}
	.st-feeds {
		margin-top: auto;
		padding-top: 6px;
		border-top: 1px solid var(--km-divider);
		font-size: 11px;
		line-height: 1.35;
		color: var(--km-text);
		display: flex;
		gap: 3px;
	}
	.st-feeds .material-icons {
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.arrow {
		flex: 0 0 16px;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--km-text-dim);
	}
	.arrow .material-icons {
		font-size: 16px;
	}
	.arrow.ok {
		color: var(--km-cta);
	}
	.arrow.warn {
		color: #f0a020;
	}
	.arrow.off {
		color: var(--km-border-strong);
	}
	@keyframes flow-pulse {
		50% {
			opacity: 0.25;
		}
	}
	@media (max-width: 900px) {
		.flow {
			flex-direction: column;
			gap: 0;
		}
		.st {
			flex: none;
			flex-direction: row;
			flex-wrap: wrap;
			align-items: center;
			gap: 4px 12px;
			padding: 9px 12px;
		}
		.st-head {
			flex: 1 1 auto;
			min-height: 0;
		}
		.st-title {
			font-size: 13px;
		}
		.st-body {
			flex-direction: row;
			align-items: baseline;
			gap: 8px;
		}
		.st-int,
		.st-feeds {
			flex: 1 0 100%;
			margin-top: 0;
		}
		.arrow {
			flex: 0 0 18px;
		}
		.arrow .material-icons {
			transform: rotate(90deg);
		}
	}
</style>
