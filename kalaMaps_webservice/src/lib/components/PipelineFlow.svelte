<script lang="ts">
	// The data pipeline as one line, source to sinks: Traccar, then each worker with
	// the store it fills. Polls its own status feed; `status` can be bound by a page
	// that shows more of it. `current` marks the station of the open service page.
	// Mounted inside /settings only (colours from settings.css).
	import { onMount } from 'svelte';
	import {
		buildFlow,
		linkState,
		pushSample,
		type FlowSample,
		type FlowService,
		type PipelineStatus
	} from '$lib/utils/pipelineFlow';
	import { technicalRows } from '$lib/utils/workerDetail';
	import { workerLabel } from '$lib/settingsNav';

	export let current: FlowService | null = null;
	/** Station titles link to their pages (administrators). */
	export let links = true;
	export let status: PipelineStatus | null = null;

	const POLL_MS = 5000;
	/** No service has a logo of its own: one sign each from the icon font. */
	const ICON = { traccar: 'hub', loader: 'download', pruner: 'content_cut', fuposta: 'hexagon' };
	let samples: FlowSample[] = [];

	async function refresh() {
		if (document.hidden) return;
		try {
			const s: PipelineStatus = await fetch('/api/status/pipeline').then((r) => r.json());
			samples = pushSample(samples, s.tables, Date.now(), s.h3?.queue ?? null);
			status = s;
		} catch {
			/* keep the last-known status on a transient fetch error */
		}
	}

	onMount(() => {
		refresh();
		const id = setInterval(refresh, POLL_MS);
		return () => clearInterval(id);
	});

	$: stations = status ? buildFlow(status, samples) : [];
	$: technical = (status?.workers ?? [])
		.map((w) => ({ name: w.name, rows: technicalRows(w.detail) }))
		.filter((w) => w.rows.length);
</script>

{#if !status}
	<div class="notice">
		<span class="material-icons">hourglass_empty</span>
		<span>Loading status…</span>
	</div>
{:else}
	<div class="flow" aria-label="Data pipeline">
		<div class="line">
			{#each stations as s, i (s.id)}
				<section class="st {s.state}" class:current={s.id === current} class:busy={s.busy}>
					<span class="rail" aria-hidden="true">
						<span
							class="pipe in {i === 0 ? 'none' : linkState(stations[i - 1], s)}"
							class:flowing={s.flowing}
						></span>
						<span class="mark"><span class="material-icons">{ICON[s.id]}</span></span>
						<span
							class="pipe {i === stations.length - 1 ? 'none' : linkState(s, stations[i + 1])}"
							class:flowing={stations[i + 1]?.flowing}
						>
							{#if i < stations.length - 1}<span class="material-icons">chevron_right</span>{/if}
						</span>
					</span>
					<div class="body">
						<h5>
							{#if links}<a href={s.href} aria-current={s.id === current ? 'page' : undefined}
									>{s.title}</a
								>{:else}{s.title}{/if}
							{#if s.word}<span class="word">{s.word}</span>{/if}
						</h5>
						<div class="int internal">{s.internal || '\u00a0'}</div>
						<dl>
							{#each s.rows as r, i (i)}
								<dt class:empty={!r.label}>
									{r.label || '\u00a0'}{#if r.internal}<span class="int internal">
											{r.internal}</span
										>{/if}
								</dt>
								<dd class={r.tone ?? ''} class:empty={!r.label} title={r.title}>
									{r.value || '\u00a0'}
								</dd>
							{/each}
						</dl>
						{#if s.feeds}
							<div class="feeds">
								<span class="material-icons">subdirectory_arrow_right</span>{s.feeds}
							</div>
						{/if}
					</div>
				</section>
			{/each}
		</div>
		{#if technical.length}
			<div class="foot internal">
				{#each technical as w (w.name)}
					<span>
						{workerLabel(w.name)}:
						{#each w.rows as r, i (r.key)}{i ? ', ' : ''}{r.key} {r.value}{/each}
					</span>
				{/each}
			</div>
		{/if}
	</div>
{/if}

<style>
	.flow {
		--ok: var(--km-cta);
		--warn: var(--km-warn-pipe);
		--off: var(--km-danger);
		background: linear-gradient(180deg, var(--km-card-top) -60%, var(--km-surface) 55%);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-md);
		box-shadow:
			0 1px 2px var(--km-card-shadow),
			0 4px 14px var(--km-card-shadow-wide);
		overflow: hidden;
	}
	/* One set of row tracks for all stations (subgrid): rail, title, internal name, the
	   nine row slots (pipelineFlow.ts) and the feeds line. A row that grows in one
	   station, a wrapped title or name, grows that line in all, so the same label stays
	   at the same height everywhere. */
	.line {
		display: grid;
		grid-template-columns: minmax(0, 0.6fr) repeat(3, minmax(0, 1fr));
		grid-template-rows: repeat(13, auto);
	}
	.st {
		--c: var(--ok);
		padding: 18px 0 16px;
		grid-row: 1 / -1;
		display: grid;
		grid-template-rows: subgrid;
		row-gap: 0;
	}
	.st.warn {
		--c: var(--warn);
	}
	.st.off {
		--c: var(--off);
	}
	.st.current {
		background: linear-gradient(180deg, var(--km-wash-blue-15), var(--km-wash-blue-03));
		box-shadow: inset 0 2px 0 var(--km-accent);
	}

	/* the line and its stations */
	.rail {
		display: flex;
		align-items: center;
		height: 30px;
		grid-row: 1;
	}
	.pipe {
		--p: var(--ok);
		flex: 1 1 auto;
		height: var(--flow-line);
		position: relative;
		background: var(--p);
	}
	.pipe.in {
		flex: 0 0 16px;
	}
	.pipe.warn {
		--p: var(--warn);
	}
	.pipe.off {
		--p: var(--km-border-strong);
		background: repeating-linear-gradient(90deg, var(--p) 0 4px, transparent 4px 8px);
	}
	.pipe.none {
		background: none;
	}
	.pipe.flowing:not(.off):not(.none) {
		background: linear-gradient(90deg, var(--p) 0 40%, var(--km-on-accent) 50%, var(--p) 60% 100%) 0
			0 / 300% 100%;
		animation: flow-run 1.8s linear infinite;
	}
	.pipe .material-icons {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		font-size: 18px;
		color: var(--p);
	}
	.mark {
		flex: 0 0 30px;
		width: 30px;
		height: 30px;
		box-sizing: border-box;
		display: grid;
		place-items: center;
		border-radius: 50%;
		/* filled in the state's colour in bright, a ring around the panel in dark */
		background: light-dark(var(--c), var(--km-surface-sunk));
		border: 2px solid var(--c);
		box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 16%, transparent);
	}
	.mark .material-icons {
		font-size: 16px;
		color: light-dark(var(--km-on-accent), var(--c));
	}
	.st.busy .mark .material-icons {
		animation: flow-pulse 1.2s ease-in-out infinite;
	}

	/* what each station says */
	.body {
		padding: 12px 14px 0 16px;
		grid-row: 2 / -1;
		display: grid;
		grid-template-rows: subgrid;
		row-gap: 0;
	}
	h5 {
		margin: 0 0 8px;
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 8px;
		font-size: 14px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	h5 a {
		color: inherit;
		text-decoration: none;
	}
	h5 a:hover {
		text-decoration: underline;
	}
	.word {
		font-size: 12px;
		font-weight: 400;
		color: var(--c);
	}
	.int {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 11px;
		color: var(--km-text-muted);
		overflow-wrap: anywhere;
	}
	h5 + .int {
		margin: -4px 0 8px;
	}
	dt .int {
		margin-left: 0.4em;
	}
	dl {
		margin: 0;
		grid-row: 3 / span 9;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		grid-template-rows: subgrid;
		gap: 4px 12px;
		font-size: 12px;
		line-height: 1.35;
	}
	dt {
		color: var(--km-text-muted);
	}
	dd {
		margin: 0;
		text-align: right;
		font-variant-numeric: tabular-nums;
		color: var(--km-text-strong);
	}
	dd.warn {
		color: var(--warn);
	}
	dd.off {
		color: var(--off);
	}
	.feeds {
		grid-row: 12;
		align-self: start;
		margin-top: 10px;
		padding-top: 8px;
		border-top: 1px solid var(--km-divider);
		display: flex;
		gap: 4px;
		font-size: 12px;
		line-height: 1.35;
	}
	.feeds .material-icons {
		font-size: 14px;
		color: var(--km-text-muted);
	}
	.foot {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 22px;
		padding: 9px 16px;
		background: var(--km-card-foot);
		border-top: 1px solid var(--km-divider);
		font-family: ui-monospace, Menlo, monospace;
		font-size: 11px;
		color: var(--km-text-muted);
	}

	@keyframes flow-run {
		from {
			background-position: 100% 0;
		}
		to {
			background-position: 0 0;
		}
	}
	@keyframes flow-pulse {
		50% {
			opacity: 0.25;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.pipe.flowing:not(.off):not(.none),
		.st.busy .mark .material-icons {
			animation: none;
		}
	}
	@media (max-width: 900px) {
		.line {
			grid-template-columns: 1fr;
			grid-template-rows: none;
		}
		.st {
			grid-row: auto;
			display: flex;
			padding: 0;
		}
		.body,
		dl {
			grid-row: auto;
			grid-template-rows: none;
		}
		.body {
			display: block;
		}
		.st.current {
			box-shadow: inset 2px 0 0 var(--km-accent);
		}
		.rail {
			flex: 0 0 52px;
			flex-direction: column;
			height: auto;
		}
		.pipe {
			width: var(--flow-line);
			height: auto;
			min-height: 12px;
		}
		.pipe.in {
			flex: 0 0 14px;
		}
		.pipe.off {
			background: repeating-linear-gradient(180deg, var(--p) 0 4px, transparent 4px 8px);
		}
		.pipe.flowing:not(.off):not(.none) {
			background: var(--p);
			animation: none;
		}
		.pipe .material-icons {
			transform: translate(-50%, -50%) rotate(90deg);
		}
		.body {
			flex: 1;
			min-width: 0;
			padding: 14px 16px 14px 0;
		}
		/* stacked, no neighbour to line up with: an empty slot is only a gap */
		.empty {
			display: none;
		}
	}
</style>
