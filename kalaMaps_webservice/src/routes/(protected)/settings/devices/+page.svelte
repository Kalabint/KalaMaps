<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import BackfillBar from '$lib/components/BackfillBar.svelte';

	export let data;

	let errorMsg = '';
	let busy = false;

	// Live backfill progress, polled (not server-rendered) from the same JSON API
	// the System page uses — so the page paints instantly and the bars fill in.
	interface DeviceProgress {
		serverId: string;
		deviceId: number;
		hasData: boolean;
		earliest: string | null;
		loadedTo: string | null;
		prunedTo: string | null;
		loadedFrac: number;
		prunedFrac: number;
		loaderDone: boolean;
		prunerDone: boolean;
		h3: 'off' | 'behind' | 'fresh';
		mobista: 'off' | 'behind' | 'fresh';
	}
	// device_id is unique only WITHIN a server, so progress is keyed by "serverId:deviceId".
	let progress: Record<string, DeviceProgress> = {};
	const POLL_MS = 5000;
	const pkey = (serverId: string, deviceId: number) => `${serverId}:${deviceId}`;

	async function refreshProgress() {
		if (typeof document !== 'undefined' && document.hidden) return;
		try {
			const r = await fetch('/api/status/progress').then((res) => res.json());
			const next: Record<string, DeviceProgress> = {};
			for (const d of r.devices as DeviceProgress[]) next[pkey(d.serverId, d.deviceId)] = d;
			progress = next;
		} catch {
			// transient — keep last good values
		}
	}

	type Dev = (typeof data.devices)[number];
	// Group devices by server so the table shows a section header per Traccar when there is
	// more than one — and so the duplicate device_ids across servers never collapse together.
	$: groups = (() => {
		const m = new Map<string, Dev[]>();
		for (const d of data.devices) {
			if (!m.has(d.serverId)) m.set(d.serverId, []);
			m.get(d.serverId)!.push(d);
		}
		return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
	})();
	$: showSections = groups.length > 1;

	onMount(() => {
		refreshProgress();
		const id = setInterval(refreshProgress, POLL_MS);
		return () => clearInterval(id);
	});

	async function api(method: string, path: string, body?: unknown) {
		busy = true;
		errorMsg = '';
		const res = await fetch(path, {
			method,
			headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
			body: body !== undefined ? JSON.stringify(body) : undefined
		});
		busy = false;
		if (!res.ok) {
			const e = await res.json().catch(() => null);
			errorMsg = e?.message ?? e?.error ?? `${res.status}`;
		}
		await invalidateAll();
	}

	// Opt-out purges the device's derived data, so it gets a 5s regret countdown with
	// Undo (the regret window lives here, not server-side); opt-in commits immediately.
	let pendingOptOut: Record<string, { secs: number; timer: ReturnType<typeof setInterval> }> = {};
	const gateKey = (d: Dev, gate: string) => `${d.serverId}:${d.id}:${gate}`;

	async function commitGate(d: Dev, gate: 'h3' | 'mobista', next: boolean) {
		await api('PUT', `/api/devices/${d.id}/processing`, { [gate]: next, serverId: d.serverId });
	}

	function toggleGate(d: Dev, gate: 'h3' | 'mobista', current: boolean) {
		if (!current) {
			commitGate(d, gate, true); // opt-in: no regret needed
			return;
		}
		const key = gateKey(d, gate);
		if (pendingOptOut[key]) return; // already counting down
		const entry = { secs: 5, timer: 0 as unknown as ReturnType<typeof setInterval> };
		entry.timer = setInterval(() => {
			entry.secs -= 1;
			if (entry.secs <= 0) {
				clearInterval(entry.timer);
				delete pendingOptOut[key];
				pendingOptOut = pendingOptOut;
				commitGate(d, gate, false);
			} else {
				pendingOptOut = pendingOptOut;
			}
		}, 1000);
		pendingOptOut[key] = entry;
		pendingOptOut = pendingOptOut;
	}

	function cancelOptOut(d: Dev, gate: 'h3' | 'mobista') {
		const e = pendingOptOut[gateKey(d, gate)];
		if (e) {
			clearInterval(e.timer);
			delete pendingOptOut[gateKey(d, gate)];
			pendingOptOut = pendingOptOut;
		}
	}

	// Admin-only: the global opt-in gate lives in the column header (one
	// km_settings key per service, not per-device)
	async function toggleGlobalGate(gate: 'h3' | 'mobista') {
		const key = gate === 'h3' ? 'fuposta.opt_in_allowed' : 'mobista.opt_in_allowed';
		await api('PUT', `/api/settings/${encodeURIComponent(key)}`, {
			value: !data.optInAllowed[gate]
		});
	}

	// Coverage = the device's demand: all history / rolling 6-month window / off. PUT
	// to the API (sets coverage_window) — never poke km_devices directly. Window is a
	// fixed 6 months, set server-side; no per-device length.
	async function setCoverage(d: Dev, mode: string) {
		await api('PUT', `/api/devices/${d.id}/coverage`, { mode, serverId: d.serverId });
	}
</script>

<svelte:head>
	<title>KalaMaps - Devices</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Devices</h3>
		{#if data.isAdmin}
			<span class="admin-chip"><span class="material-icons">lock</span>Admin</span>
		{/if}
	</div>
	<p class="ch-sub">
		Identity (name, ID) is owned by Traccar and shown read-only. What KalaMaps owns is data policy —
		which pipelines each device flows into. Admin decides if a gate is even allowed (the data-heavy
		ingestor especially); users opt their own devices in among what's allowed. Switching a gate off
		purges that device's data for it. Workers honour the policy at run start (snapshot rule).
	</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<!-- Roster + policy matrix -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Devices</h4>
				<span class="src">synced from Traccar on OIDC login · policy editable here</span>
			</div>
			<span class="rhs"><span>{data.devices.length} devices</span></span>
		</div>
		<table class="dtable">
			<thead>
				<tr>
					<th>Device</th>
					<th class="gate-th"
						><span class="gname">Coverage</span><span class="gdef">demand · history</span></th
					>
					<th class="gate-th"
						><span class="gname">Backfill</span><span class="gdef">loaded / pruned</span></th
					>
					<th class="gate-th">
						<span class="gname">Ingestor → h3</span><span class="gdef">fuposta · opt-in</span>
						{#if data.isAdmin}
							<button
								class="lockbtn"
								class:open={data.optInAllowed.h3}
								class:closed={!data.optInAllowed.h3}
								title={data.optInAllowed.h3
									? 'Allowed — click to forbid opt-in'
									: 'Forbidden — click to allow opt-in'}
								on:click={() => toggleGlobalGate('h3')}
							>
								<span class="material-icons">{data.optInAllowed.h3 ? 'lock_open' : 'lock'}</span>
							</button>
						{/if}
					</th>
					{#if data.mobistaEnabled}
						<th class="gate-th">
							<span class="gname">Mobista</span><span class="gdef">mobility · opt-in</span>
							{#if data.isAdmin}
								<button
									class="lockbtn"
									class:open={data.optInAllowed.mobista}
									class:closed={!data.optInAllowed.mobista}
									title={data.optInAllowed.mobista
										? 'Allowed — click to forbid opt-in'
										: 'Forbidden — click to allow opt-in'}
									on:click={() => toggleGlobalGate('mobista')}
								>
									<span class="material-icons"
										>{data.optInAllowed.mobista ? 'lock_open' : 'lock'}</span
									>
								</button>
							{/if}
						</th>
					{/if}
				</tr>
			</thead>
			<tbody>
				{#each groups as [serverId, devices] (serverId)}
					{#if showSections}
						<tr class="server-row">
							<td colspan={data.mobistaEnabled ? 5 : 4}>
								<span class="material-icons">hub</span>
								{#if data.serverNames[serverId]}<span class="server-name"
										>{data.serverNames[serverId]}</span
									>{/if}
								<code class="server-id">{serverId}</code>
								<span class="server-count">{devices.length}</span>
							</td>
						</tr>
					{/if}
					{#each devices as d (d.serverId + ':' + d.id)}
						{@const p = progress[d.serverId + ':' + d.id]}
						<tr>
							<td><span class="dev-name">{d.name}</span><span class="dev-id">#{d.id}</span></td>
							<td class="cov-cell">
								<div class="seg" role="group" aria-label="Coverage">
									<button
										type="button"
										class="seg-btn"
										class:active={d.coverage === 'all'}
										disabled={busy || !data.isAdmin}
										title="Load full history"
										on:click={() => setCoverage(d, 'all')}>All</button
									><button
										type="button"
										class="seg-btn"
										class:active={d.coverage === 'window'}
										disabled={busy || !data.isAdmin}
										title="Load the fixed rolling window (loader.coverage_window_days)"
										on:click={() => setCoverage(d, 'window')}>Window</button
									><button
										type="button"
										class="seg-btn off"
										class:active={d.coverage === 'disabled'}
										disabled={busy || !data.isAdmin}
										title="Stop loading this device"
										on:click={() => setCoverage(d, 'disabled')}>Off</button
									>
								</div>
							</td>
							<td class="bf-cell"><BackfillBar {...p ?? { hasData: false }} /></td>
							<td class="pol-cell">
								{#if pendingOptOut[gateKey(d, 'h3')]}
									<button class="undo-optout" on:click={() => cancelOptOut(d, 'h3')}>
										Off in {pendingOptOut[gateKey(d, 'h3')].secs}s · Undo
									</button>
								{:else}
									<label
										class="toggle sm"
										class:behind={(p?.h3 ?? 'off') === 'behind'}
										class:fresh={(p?.h3 ?? 'off') === 'fresh'}
										class:dis={!d.h3 && !data.optInAllowed.h3 && !data.isAdmin}
										title="h3 ingest: {p?.h3 ?? 'off'}"
									>
										<input
											type="checkbox"
											checked={d.h3}
											disabled={busy || (!d.h3 && !data.optInAllowed.h3 && !data.isAdmin)}
											on:change={() => toggleGate(d, 'h3', d.h3)}
										/>
										<span class="track"></span><span class="thumb"></span>
									</label>
								{/if}
							</td>
							{#if data.mobistaEnabled}
								<td class="pol-cell">
									{#if pendingOptOut[gateKey(d, 'mobista')]}
										<button class="undo-optout" on:click={() => cancelOptOut(d, 'mobista')}>
											Off in {pendingOptOut[gateKey(d, 'mobista')].secs}s · Undo
										</button>
									{:else}
										<label
											class="toggle sm"
											class:behind={(p?.mobista ?? 'off') === 'behind'}
											class:fresh={(p?.mobista ?? 'off') === 'fresh'}
											class:dis={!d.mobista && !data.optInAllowed.mobista && !data.isAdmin}
											title="mobista: {p?.mobista ?? 'off'}"
										>
											<input
												type="checkbox"
												checked={d.mobista}
												disabled={busy ||
													(!d.mobista && !data.optInAllowed.mobista && !data.isAdmin)}
												on:change={() => toggleGate(d, 'mobista', d.mobista)}
											/>
											<span class="track"></span><span class="thumb"></span>
										</label>
									{/if}
								</td>
							{/if}
						</tr>
					{/each}
				{/each}
				{#if data.devices.length === 0}
					<tr
						><td colspan={data.mobistaEnabled ? 5 : 4} style="color:var(--km-text-dim)"
							>No devices yet — they are imported on OIDC login.</td
						></tr
					>
				{/if}
			</tbody>
		</table>
		<div class="legend">
			<span class="legend-item"
				><span class="material-icons" style="color:#3fb56a">toggle_on</span>Opted in · fresh</span
			>
			<span class="legend-item"
				><span class="material-icons" style="color:#e0922f">toggle_on</span>Opted in · catching up</span
			>
			<span class="legend-item"
				><span class="material-icons">toggle_off</span>Allowed · not opted in</span
			>
			<span class="legend-item"
				><span class="material-icons lk-red">lock</span>Opt-in forbidden by admin</span
			>
			{#if data.isAdmin}
				<span class="legend-item"
					><span class="material-icons">lock_open</span>Allow / forbid (header lock, global per
					service)</span
				>
			{/if}
		</div>
		<div class="notice warn">
			<span class="material-icons">delete_sweep</span>
			<span>
				Toggling a gate <b>off purges</b> that device's data for that pipeline — a
				<code>purge_device</code> job is enqueued. Re-opting-in rebuilds from raw. The admin forbidding
				opt-in stops new opt-ins but does not auto-purge existing data.
			</span>
		</div>
	</div>
</div>

<style>
	/* Coverage: a 3-state segmented control (All / Window / Off) — one click each,
	   no native <select> popup (which rendered white-on-white). */
	.seg {
		display: inline-flex;
		border: 1px solid var(--km-border);
		border-radius: 6px;
		overflow: hidden;
		vertical-align: middle;
	}
	.server-row td {
		padding: 0.5rem 0.5rem 0.3rem;
		font-size: 0.78rem;
		font-weight: 600;
		color: var(--km-text-dim);
		border-bottom: 1px solid var(--km-border);
	}
	.server-row .material-icons {
		font-size: 0.95rem;
		vertical-align: -2px;
		margin-right: 0.3rem;
		opacity: 0.7;
	}
	.server-row .server-name {
		font-weight: 600;
		margin-right: 0.4rem;
	}
	.server-row .server-id {
		font-family: monospace;
		font-weight: 400;
		font-size: 0.72rem;
		opacity: 0.6;
	}
	.server-row .server-count {
		margin-left: 0.4rem;
		padding: 0 0.4rem;
		border-radius: 999px;
		background: var(--km-surface-raised);
		font-weight: 500;
	}
	.seg-btn {
		appearance: none;
		border: 0;
		border-left: 1px solid var(--km-border);
		background: var(--km-surface-raised);
		color: var(--km-text-dim);
		padding: 0.25rem 0.6rem;
		font-size: 0.8rem;
		line-height: 1.2;
		cursor: pointer;
		transition:
			background 0.12s,
			color 0.12s;
	}
	.seg-btn:first-child {
		border-left: 0;
	}
	.seg-btn:hover:not(:disabled):not(.active) {
		background: var(--km-surface);
		color: var(--km-text);
	}
	.seg-btn.active {
		background: var(--km-cta);
		color: #fff;
	}
	.seg-btn.off.active {
		background: var(--km-border-strong);
		color: var(--km-text);
	}
	.seg-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	/* The opt-in toggle doubles as the aggregate-freshness indicator (h3) —
	   the old standalone dot folded in. A checked (opted-in) toggle is coloured by
	   freshness: orange = catching up, green = within a day of the device's last point.
	   Off (not opted in) keeps the default grey toggle. A lagging aggregate isn't a
	   defect — just a freshness glance. */
	.toggle.behind input:checked + .track {
		background: #e0922f;
		border-color: #e0922f;
	}
	.toggle.fresh input:checked + .track {
		background: #3fb56a;
		border-color: #3fb56a;
	}
</style>
