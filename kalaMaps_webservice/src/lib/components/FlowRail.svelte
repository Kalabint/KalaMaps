<!--
  One station on a line: the pipe in, the round node with its sign, the pipe out. The
  System page's pipeline and a track file's way to the map are built of it. The node takes
  --c, the pipes --ok, --warn and --off, its size --mark and the lead in --rail-lead.
-->
<script lang="ts">
	type Pipe = 'ok' | 'warn' | 'off' | 'none';

	let {
		icon,
		into,
		out,
		flowingIn = false,
		flowingOut = false,
		busy = false,
		idle = false,
		chevron = false,
		stack = false
	}: {
		icon: string;
		into: Pipe;
		out: Pipe;
		flowingIn?: boolean;
		flowingOut?: boolean;
		busy?: boolean;
		/** Not reached yet: a hollow grey node. */
		idle?: boolean;
		chevron?: boolean;
		/** The line runs downwards on a narrow screen. */
		stack?: boolean;
	} = $props();
</script>

<span class="rail" class:stack aria-hidden="true">
	<span class="pipe in {into}" class:flowing={flowingIn}></span>
	<span class="mark" class:busy class:idle><span class="material-icons">{icon}</span></span>
	<span class="pipe {out}" class:flowing={flowingOut}>
		{#if chevron}<span class="material-icons">chevron_right</span>{/if}
	</span>
</span>

<style>
	.rail {
		display: flex;
		align-items: center;
		height: var(--mark, 30px);
		align-self: stretch;
	}
	.pipe {
		--p: var(--ok, var(--km-cta));
		flex: 1 1 0;
		height: var(--flow-line);
		position: relative;
		background: var(--p);
	}
	.pipe.in {
		flex: var(--rail-lead, 1 1 0);
	}
	.pipe.warn {
		--p: var(--warn, var(--km-warn-pipe));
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
		flex: 0 0 var(--mark, 30px);
		width: var(--mark, 30px);
		height: var(--mark, 30px);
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
		font-size: calc(var(--mark, 30px) * 16 / 30);
		color: light-dark(var(--km-on-accent), var(--c));
	}
	.mark.idle {
		background: var(--km-surface-sunk);
		border-color: var(--km-border-strong);
		box-shadow: none;
	}
	.mark.idle .material-icons {
		color: var(--km-text-muted);
	}
	.mark.busy .material-icons {
		animation: flow-pulse 1.2s ease-in-out infinite;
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
		.mark.busy .material-icons {
			animation: none;
		}
	}
	@media (max-width: 900px) {
		.rail.stack {
			flex: 0 0 52px;
			flex-direction: column;
			height: auto;
			--rail-lead: 0 0 14px;
		}
		.stack .pipe {
			flex: 1 1 auto;
			width: var(--flow-line);
			height: auto;
			min-height: 12px;
		}
		.stack .pipe.in {
			flex: var(--rail-lead);
		}
		.stack .pipe.off {
			background: repeating-linear-gradient(180deg, var(--p) 0 4px, transparent 4px 8px);
		}
		.stack .pipe.flowing:not(.off):not(.none) {
			background: var(--p);
			animation: none;
		}
		.stack .pipe .material-icons {
			transform: translate(-50%, -50%) rotate(90deg);
		}
	}
</style>
