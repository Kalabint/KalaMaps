<script module lang="ts">
	/** Asked at the press; what it returns runs once the demo devices are added. */
	type Framer = () => (() => void) | undefined;
	let framer: Framer | null = null;

	/** A map page says how to bring the demo's places into view; returns the undo. */
	export function frameDemoWith(frame: Framer): () => void {
		framer = frame;
		return () => {
			if (framer === frame) framer = null;
		};
	}
</script>

<!--
  The demo data (/api/demo), for administrators: `offer` where there is no device yet,
  `line` above a device list and `add` in the step that adds a real device. The last two
  show only while demo devices are listed, so a host needs no test of its own.
-->
<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { page } from '$app/stores';
	import { invalidateAll } from '$app/navigation';
	import { askConfirm } from '$lib/confirm/store';
	import { deviceRefKey } from '$lib/deviceRef';
	import { isDemoId, type DemoState } from '$lib/shared/demo';
	import { selectedDevices } from '$lib/stores/devices';
	import { LiveData } from '$lib/stores/shared';
	import { resyncTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { tileRevision } from '$lib/utils/trackTiles';

	let {
		kind,
		onchange = () => {}
	}: {
		kind: 'offer' | 'line' | 'add';
		/** The demo data was added or removed, or more of it is in. */
		onchange?: () => void;
	} = $props();

	/** While the loader is at it. */
	const POLL_MS = 1000;

	let busy = $state(false);
	let error = $state('');
	let status = $state.raw<DemoState | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let gone = false;

	const admin = $derived(!!$page.data?.user?.isAdmin);
	const demo = $derived(
		(
			($page.data?.everyDevice ?? $page.data?.authorizedDevices ?? []) as {
				serverId: string;
				id: number;
				uniqueId?: string;
			}[]
		).filter((d) => isDemoId(d.uniqueId))
	);
	const present = $derived(demo.length > 0);

	/** false: refused or lost; `error` says why. */
	async function call(method: string): Promise<boolean> {
		busy = true;
		error = '';
		try {
			const res = await fetch('/api/demo', { method });
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				error = body.message ?? `${res.status} ${res.statusText}`;
			}
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
		busy = false;
		return !error;
	}

	async function load() {
		// taken before the request: a move the user makes meanwhile keeps the camera
		const frame = framer?.();
		if (await call('POST')) frame?.();
		await invalidateAll();
		onchange();
	}

	async function remove() {
		const ok = await askConfirm({
			title: 'Remove demo data?',
			body: 'The simulated people and taxis, their drives, places and speed statistics are deleted.',
			confirm: 'Remove',
			danger: true
		});
		if (!ok) return;
		const keys = new Set(demo.map((d) => deviceRefKey({ serverId: d.serverId, deviceId: d.id })));
		const report = onchange;
		if (!(await call('DELETE'))) return;
		// their last fixes would stay on the map until the next load of the page
		selectedDevices.setAll(get(selectedDevices).filter((r) => !keys.has(deviceRefKey(r))));
		LiveData.update((live) => {
			const without = <T,>(all: Record<string, T> | undefined) =>
				Object.fromEntries(Object.entries(all ?? {}).filter(([k]) => !keys.has(k)));
			return { ...live, devices: without(live.devices), positions: without(live.positions) };
		});
		await invalidateAll();
		report();
	}

	/** More of the history is in: the tracks are asked for again, and at the end, when the
	 *  newest fixes are written, those too. */
	async function redraw(ended: boolean) {
		await invalidateAll();
		tileRevision.update((n) => n + 1);
		if (ended) resyncTRCWebSocket();
		onchange();
	}

	async function poll() {
		clearTimeout(timer);
		try {
			const res = await fetch('/api/demo');
			if (res.ok) {
				const next: DemoState = await res.json();
				// after the first week, and at the end
				const moved = next.loading ? next.pct > 0 && !status?.pct : status?.loading === true;
				status = next;
				if (moved) await redraw(!next.loading);
			}
		} catch {
			// asked again below
		}
		if (!gone && (status === null || status.loading)) timer = setTimeout(poll, POLL_MS);
	}

	$effect(() => {
		if (kind !== 'line' || !admin || !present) return;
		untrack(() => {
			status = null;
			void poll();
		});
		return () => clearTimeout(timer);
	});
	onDestroy(() => {
		gone = true;
		clearTimeout(timer);
	});
</script>

{#if kind === 'offer'}
	{#if admin}
		<div class="offer">
			<button type="button" class="demo-btn" disabled={busy} onclick={load}>
				Try it with demo data
			</button>
			<p class="what">
				Fictional data, based on travel statistics. Any resemblance to real people is coincidental.
			</p>
		</div>
	{/if}
{:else if present}
	<div class="line" class:note={kind === 'add'}>
		<span class="text">
			{kind === 'add'
				? 'Demo data is loaded. Speed statistics count all devices together.'
				: 'Demo data: simulated people'}
			{#if status?.loading}
				<span class="state">Loading {status.pct} %</span>
			{:else if status?.failed}
				<span class="state">Loading failed, see Settings &gt; Stored data</span>
			{/if}
		</span>
		{#if admin}
			<button type="button" class="demo-btn" disabled={busy} onclick={remove}>
				Remove demo data
			</button>
		{/if}
	</div>
{/if}
{#if error}
	<p class="error" role="alert">{error}</p>
{/if}

<style>
	.offer {
		margin-top: 1rem;
		padding-top: 1rem;
		border-top: 1px solid var(--km-divider);
		text-align: center;
	}
	.what {
		margin: 0.75rem 0 0;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
		text-wrap: balance;
	}
	.line {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.5rem 0.75rem;
		border-bottom: 1px solid var(--km-line-faint);
		font-size: 0.8125rem;
		color: var(--km-text-2);
		text-align: left;
	}
	.line.note {
		margin: 0.5rem 0 0.75rem;
		border: 1px solid var(--km-divider);
		border-radius: 6px;
	}
	.text {
		min-width: 0;
	}
	.state {
		display: block;
		color: var(--km-text-muted);
	}
	.demo-btn {
		flex: none;
		padding: 0.45rem 0.9rem;
		border: 1px solid var(--km-divider);
		border-radius: 6px;
		background: transparent;
		color: var(--km-text);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.line .demo-btn {
		padding: 0.35rem 0.65rem;
		font-size: 0.8125rem;
	}
	.demo-btn:hover:not(:disabled) {
		background: var(--km-tint-10);
	}
	.demo-btn:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.error {
		margin: 0.5rem 0.75rem;
		font-size: 0.8125rem;
		color: var(--km-danger);
	}
</style>
