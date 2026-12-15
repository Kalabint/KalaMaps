<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { apiFetch } from '$lib/utils/settingsPage';
	import BackfillBar from '$lib/components/BackfillBar.svelte';
	import { searchDevices } from '$lib/utils/deviceSearch';
	import { askConfirm } from '$lib/confirm/store';
	import { shouldSetCoverage, windowChoice } from '$lib/utils/coverageWindowLabel';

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
	}
	// device_id is unique only WITHIN a server, so progress is keyed by "serverId:deviceId".
	let progress: Record<string, DeviceProgress> = {};
	// Fresh volume: worker tables not created yet (pruner/fuposta still bootstrapping).
	let bootstrapping = false;
	const POLL_MS = 5000;
	const pkey = (serverId: string, deviceId: number) => `${serverId}:${deviceId}`;

	async function refreshProgress() {
		if (typeof document !== 'undefined' && document.hidden) return;
		try {
			const r = await fetch('/api/status/progress').then((res) => res.json());
			bootstrapping = r.bootstrapping === true;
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
	// The search of the map's device list (name or identifier), over this table's rows.
	let query = '';
	$: shown = searchDevices(data.devices, query);
	$: groups = (() => {
		const m = new Map<string, Dev[]>();
		for (const d of shown) {
			if (!m.has(d.serverId)) m.set(d.serverId, []);
			m.get(d.serverId)!.push(d);
		}
		return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
	})();
	// A heading per server whenever the list spans several, whatever the search leaves:
	// a found row keeps saying which server it is on.
	$: showSections = new Set(data.devices.map((d) => d.serverId)).size > 1;

	onMount(() => {
		refreshProgress();
		const id = setInterval(refreshProgress, POLL_MS);
		return () => clearInterval(id);
	});

	async function api(method: string, path: string, body?: unknown) {
		busy = true;
		const r = await apiFetch(method, path, body);
		busy = false;
		errorMsg = r.message;
	}

	// Opt-out purges the device's derived data, so it gets a 5s regret countdown with
	// Undo (the regret window lives here, not server-side); opt-in commits immediately.
	let pendingOptOut: Record<string, { secs: number; timer: ReturnType<typeof setInterval> }> = {};
	const gateKey = (d: Dev, gate: string) => `${d.serverId}:${d.id}:${gate}`;

	async function commitGate(d: Dev, gate: 'h3', next: boolean) {
		await api('PUT', `/api/devices/${d.id}/processing`, { [gate]: next, serverId: d.serverId });
	}

	function toggleGate(d: Dev, gate: 'h3', current: boolean) {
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

	function cancelOptOut(d: Dev, gate: 'h3') {
		const e = pendingOptOut[gateKey(d, gate)];
		if (e) {
			clearInterval(e.timer);
			delete pendingOptOut[gateKey(d, gate)];
			pendingOptOut = pendingOptOut;
		}
	}

	// Admin-only: the global opt-in gate lives in the column header (one
	// km_settings key per service, not per-device)
	async function toggleGlobalGate(gate: 'h3') {
		const key = 'fuposta.opt_in_allowed';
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

	// A pending OsmAnd device that never stored data: remove its row. The server checks
	// again that no position rows exist.
	async function dismiss(d: Dev) {
		const ok = await askConfirm({
			title: `Dismiss “${d.name}”?`,
			body: 'The pending phone is removed. It can register or be added again later.',
			confirm: 'Dismiss',
			danger: true
		});
		if (!ok) return;
		await api('POST', `/api/devices/${d.id}/dismiss`, { serverId: d.serverId });
	}

	// ── For every device shown: what the map's tick-all box is to its list ──
	const plural = (n: number) => `${n} device${n === 1 ? '' : 's'}`;

	/** One request per device, one reload at the end. A refusal stops the run and is shown. */
	async function forEachShown(
		what: string,
		list: Dev[],
		path: (d: Dev) => string,
		body: (d: Dev) => unknown
	) {
		busy = true;
		errorMsg = '';
		let done = 0;
		for (const d of list) {
			const res = await fetch(path(d), {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body(d))
			});
			if (!res.ok) {
				const why = await res
					.json()
					.then((e) => e?.message ?? e?.error)
					.catch(() => null);
				errorMsg = `${what} stopped at “${d.name}” after ${done} of ${list.length}: ${why ?? `${res.status} ${res.statusText}`}`;
				break;
			}
			done++;
		}
		await invalidateAll();
		busy = false;
	}

	/** The bulk buttons act on many devices at once: the dialog blocks its confirm this long. */
	const BULK_HOLD_S = 5;

	async function setCoverageShown(mode: 'all' | 'window' | 'disabled') {
		const list = shown.filter((d) => d.coverage !== mode);
		if (list.length === 0) return;
		const days = data.windowDays;
		const label = { all: 'Everything', window: `Last ${days} days`, disabled: 'Off' }[mode];
		const body = {
			all: 'Their full history is loaded from Traccar.',
			window:
				`Positions older than ${days} days are deleted from their input cache once they are pruned. ` +
				'The map keeps its positions. Switching back to “Everything” loads them again from Traccar.',
			disabled:
				'Loading stops and their input cache is deleted. The map keeps its positions. ' +
				'Switching History back on loads them again from Traccar.'
		}[mode];
		const ok = await askConfirm({
			title: `Set History to “${label}” for ${plural(list.length)}?`,
			body,
			confirm: 'Set History',
			danger: mode !== 'all',
			holdSeconds: BULK_HOLD_S
		});
		if (!ok) return;
		await forEachShown(
			'History',
			list,
			(d) => `/api/devices/${d.id}/coverage`,
			(d) => ({ mode, serverId: d.serverId })
		);
	}

	// No 5 s undo after the run, as a single device has: the blocked dialog before it
	// is the regret window.
	async function setStatisticsShown(next: boolean) {
		const list = shown.filter((d) => d.h3 !== next);
		if (list.length === 0) return;
		const ok = await askConfirm({
			title: `Switch Statistics ${next ? 'on' : 'off'} for ${plural(list.length)}?`,
			body: next
				? 'The H3 ingestor processes their positions into the traffic statistics.'
				: 'Their traffic statistics are deleted. Switching Statistics back on builds them again from their positions.',
			confirm: next ? 'Switch on' : 'Switch off',
			danger: !next,
			holdSeconds: BULK_HOLD_S
		});
		if (!ok) return;
		await forEachShown(
			'Statistics',
			list,
			(d) => `/api/devices/${d.id}/processing`,
			(d) => ({ h3: next, serverId: d.serverId })
		);
	}
</script>

<svelte:head>
	<title>KalaMaps - Devices</title>
</svelte:head>

<div class="settings-content wide">
	<div class="ch">
		<h3>Devices</h3>
	</div>
	<p class="ch-sub">
		Which devices KalaMaps loads, how much of their history, and whether they take part in the
		traffic statistics. Names come from Traccar; a phone's name is set under Connections.
		<span class="internal"
			>A locked gate is admin-only: users can move it in neither direction. Switching a gate off
			purges that device's data for it. Workers honour the policy at run start (snapshot rule).</span
		>
	</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	{#if bootstrapping}
		<div class="notice warn">
			<span class="material-icons">hourglass_top</span>
			<span>KalaMaps is starting for the first time. Progress appears once the workers are up.</span
			>
		</div>
	{/if}

	<!-- Roster + policy matrix -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Devices</h4>
				<span class="src">synced from Traccar · policy editable here</span>
			</div>
			<span class="rhs"
				><span
					>{query.trim() ? `${shown.length} of ` : ''}{data.devices.length} device{data.devices
						.length === 1
						? ''
						: 's'}</span
				></span
			>
		</div>
		{#if data.devices.length > 0}
			<label class="dev-search">
				<span class="material-icons">search</span>
				<input
					type="search"
					placeholder="Search devices"
					aria-label="Search devices"
					autocomplete="off"
					bind:value={query}
				/>
			</label>
		{/if}
		{#if shown.length > 1}
			<div class="bulk">
				<span class="bulk-what"
					>{query.trim()
						? `The ${shown.length} devices found`
						: `All ${shown.length} devices`}</span
				>
				{#if data.isAdmin}
					<span class="bulk-group" role="group" aria-label="History for the devices shown">
						<span class="bulk-name">History</span>
						<button type="button" disabled={busy} on:click={() => setCoverageShown('all')}
							>Everything</button
						>
						<button type="button" disabled={busy} on:click={() => setCoverageShown('window')}
							>Last {data.windowDays} days</button
						>
						<button type="button" disabled={busy} on:click={() => setCoverageShown('disabled')}
							>Off</button
						>
					</span>
				{/if}
				{#if data.isAdmin || data.optInAllowed.h3}
					<span class="bulk-group" role="group" aria-label="Statistics for the devices shown">
						<span class="bulk-name">Statistics</span>
						<button type="button" disabled={busy} on:click={() => setStatisticsShown(true)}
							>On</button
						>
						<button type="button" disabled={busy} on:click={() => setStatisticsShown(false)}
							>Off</button
						>
					</span>
				{/if}
			</div>
		{/if}
		<div class="tscroll km-scroll">
			<table class="dtable">
				<thead>
					<tr>
						<th>Device</th>
						<th class="gate-th"
							><span class="gname">History</span><span class="gdef">what is loaded</span></th
						>
						<th class="gate-th"
							><span class="gname">Progress</span><span class="gdef">loaded / pruned</span></th
						>
						<th class="gate-th">
							<span class="gname">Statistics</span><span class="gdef"
								>takes part in traffic statistics</span
							>
							{#if data.isAdmin}
								<button
									class="lockbtn"
									class:open={data.optInAllowed.h3}
									class:closed={!data.optInAllowed.h3}
									title={data.optInAllowed.h3
										? 'Users switch statistics for their own devices — click to make it admin-only'
										: 'Admin-only — click to let users switch it for their own devices'}
									on:click={() => toggleGlobalGate('h3')}
								>
									<span class="material-icons">{data.optInAllowed.h3 ? 'lock_open' : 'lock'}</span>
								</button>
							{/if}
						</th>
					</tr>
				</thead>
				<tbody>
					{#each groups as [serverId, devices] (serverId)}
						{#if showSections}
							<tr class="server-row">
								<td colspan={4}>
									<span class="material-icons">hub</span>
									{#if data.serverNames[serverId]}<span class="server-name"
											>{data.serverNames[serverId]}</span
										>{/if}
									<code class="server-id" class:internal={!!data.serverNames[serverId]}
										>{serverId}</code
									>
									<span class="server-count">{devices.length}</span>
								</td>
							</tr>
						{/if}
						{#each devices as d (d.serverId + ':' + d.id)}
							{@const p = progress[d.serverId + ':' + d.id]}
							<tr>
								<td
									><span class="dev-name">{d.name}</span><span class="dev-id">#{d.id}</span
									>{#if d.uniqueId}<span
											class="dev-uid"
											title={d.source === 'traccar'
												? 'Identifier in Traccar'
												: d.source === 'osmand'
													? 'Identifier the phone sends'
													: 'Identifier'}>{d.uniqueId}</span
										>{/if}{#if d.source === 'traccar'}<a
											class="dev-load"
											href={`/settings/services/loader?fetch=${d.id}#fetch`}
											title="Load positions from Traccar again: a period, or the whole history to find positions added to Traccar later"
											aria-label={`Load a period again for ${d.name}`}
											><span class="material-icons">history</span></a
										>{:else if d.source === 'osmand' && data.isAdmin}<a
											class="dev-load dev-edit"
											href={`/settings/connections?edit=${d.id}#phone`}
											title="Edit name and identifier"
											aria-label={`Edit ${d.name}`}><span class="material-icons">edit</span></a
										>{/if}{#if data.isAdmin && d.dismissable}<button
											type="button"
											class="dev-dismiss"
											disabled={busy}
											title="Remove this pending phone; it never stored a fix"
											on:click={() => dismiss(d)}>Dismiss</button
										>{/if}</td
								>
								<td class="cov-cell" data-l="History">
									<div class="seg" role="group" aria-label="History">
										<button
											type="button"
											class="seg-btn"
											class:active={d.coverage === 'all'}
											disabled={busy || !data.isAdmin}
											title="Load the whole history"
											on:click={() => shouldSetCoverage(d.coverage, 'all') && setCoverage(d, 'all')}
											>Everything</button
										><button
											type="button"
											class="seg-btn"
											class:active={d.coverage === 'window'}
											disabled={busy || !data.isAdmin}
											title={windowChoice(d.coverage, d.coverageDays, data.windowDays).title}
											on:click={() =>
												shouldSetCoverage(d.coverage, 'window') && setCoverage(d, 'window')}
											>{windowChoice(d.coverage, d.coverageDays, data.windowDays).label}</button
										><button
											type="button"
											class="seg-btn off"
											class:active={d.coverage === 'disabled'}
											disabled={busy || !data.isAdmin}
											title="Stop loading this device"
											on:click={() =>
												shouldSetCoverage(d.coverage, 'disabled') && setCoverage(d, 'disabled')}
											>Off</button
										>
									</div>
								</td>
								<td class="bf-cell" data-l="Progress"
									><BackfillBar {...p ?? { hasData: false }} /></td
								>
								<td class="pol-cell" data-l="Statistics">
									{#if pendingOptOut[gateKey(d, 'h3')]}
										<button class="undo-optout" on:click={() => cancelOptOut(d, 'h3')}>
											Off in {pendingOptOut[gateKey(d, 'h3')].secs}s · Undo
										</button>
									{:else}
										<label
											class="toggle sm"
											class:behind={(p?.h3 ?? 'off') === 'behind'}
											class:fresh={(p?.h3 ?? 'off') === 'fresh'}
											class:dis={!data.optInAllowed.h3 && !data.isAdmin}
											title={!data.optInAllowed.h3 && !data.isAdmin
												? 'Admin-locked — ask an admin to change it'
												: `Statistics: ${{ fresh: 'on, up to date', behind: 'on, catching up', off: 'off' }[p?.h3 ?? 'off'] ?? p?.h3}`}
										>
											<input
												type="checkbox"
												checked={d.h3}
												disabled={busy || (!data.optInAllowed.h3 && !data.isAdmin)}
												on:change={() => toggleGate(d, 'h3', d.h3)}
											/>
											<span class="track"></span><span class="thumb"></span>
										</label>
									{/if}
								</td>
							</tr>
						{/each}
					{/each}
					{#if data.devices.length > 0 && shown.length === 0}
						<tr
							><td colspan={4} style="color:var(--km-text-dim)"
								>No device matches “{query.trim()}”.</td
							></tr
						>
					{/if}
					{#if data.devices.length === 0}
						<tr
							><td colspan={4} style="color:var(--km-text-dim)"
								>No devices yet.
								{#if data.isAdmin}
									<a href="/settings/connections?guide=1">Connect Traccar</a>, run Sync under
									<a href="/settings/connections">Connections</a>, or
									<a href="/settings/connections?guide=phone">add a phone</a>.
								{:else}
									An administrator has to connect Traccar or add a phone.
								{/if}</td
							></tr
						>
					{/if}
				</tbody>
			</table>
		</div>
		<div class="legend">
			<span class="legend-item"
				><span class="material-icons" style="color:#3fb56a">toggle_on</span>On · up to date</span
			>
			<span class="legend-item"
				><span class="material-icons" style="color:#e0922f">toggle_on</span>On · catching up</span
			>
			<span class="legend-item"><span class="material-icons">toggle_off</span>Off</span>
			<span class="legend-item"
				><span class="material-icons lk-red">lock</span>Locked by an administrator</span
			>
			{#if data.isAdmin}
				<span class="legend-item"
					><span class="material-icons">lock_open</span>The lock in the column head: users switch it
					themselves, or not</span
				>
			{/if}
		</div>
		<div class="notice warn">
			<span class="material-icons">delete_sweep</span>
			<span>
				Switching Statistics <b>off deletes</b> that device's statistics after 5 seconds. Switching
				it on again rebuilds them from the thinned positions.
				<span class="internal"
					>A <code>purge_device</code> job is enqueued. Locking the gate freezes it where it stands and
					purges nothing.</span
				>
			</span>
		</div>
	</div>
</div>

<style>
	/* The map's device search, in this page's colours. */
	.dev-search {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 0.75rem;
		padding: 0 0.625rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		background: var(--km-surface-sunk);
	}
	.dev-search:focus-within {
		border-color: var(--km-accent);
	}
	.dev-search .material-icons {
		font-size: 18px;
		color: var(--km-text-dim);
	}
	.dev-search input {
		flex: 1;
		min-width: 0;
		padding: 0.5rem 0;
		border: none;
		outline: none;
		background: transparent;
		font-size: 0.875rem;
		color: var(--km-text-strong);
	}
	/* What applies to every device shown: one line between the search and the table. */
	.bulk {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.25rem;
		margin-bottom: 0.75rem;
		font-size: 0.8125rem;
		color: var(--km-text-dim);
	}
	.bulk-group {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}
	.bulk-name {
		margin-right: 0.15rem;
		color: var(--km-text-strong);
	}
	.bulk button {
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		border: 1px solid var(--km-border);
		background: transparent;
		color: inherit;
		font-size: inherit;
		cursor: pointer;
	}
	.bulk button:hover:not(:disabled) {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}
	.bulk button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	/* The identifier the search also reads, so a row found by it shows why. */
	.dev-uid {
		margin-left: 0.6rem;
		font-family: var(--km-mono, ui-monospace, monospace);
		font-size: 11px;
		color: var(--km-text-dim);
		white-space: nowrap;
	}
	/* To the loader's "Fetch positions", with this device chosen. */
	.dev-load {
		margin-left: 0.4rem;
		vertical-align: -3px;
		color: var(--km-text-dim);
		text-decoration: none;
	}
	.dev-load .material-icons {
		font-size: 16px;
	}
	.dev-dismiss {
		width: auto;
		margin: 0 0 0 0.6rem;
		padding: 0.1rem 0.5rem;
		font-size: 11px;
	}
	.dev-load:hover {
		color: var(--km-text-strong);
	}
	.dev-search input::placeholder {
		color: var(--km-text-dim);
	}
	/* Coverage: a 3-state segmented control (All / Window / Off) — one click each,
	   no native <select> popup (which rendered white-on-white). */
	:global(.settings-shell) .seg {
		border-radius: 6px;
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
		white-space: nowrap;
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

	@media (max-width: 1023px) {
		/* tap targets ≥ ~34px */
		.seg-btn {
			padding: 0.55rem 0.7rem;
		}
		.undo-optout {
			min-height: 34px;
		}
		/* Each device is a block, with no sideways scroll: name, number and identifier;
		   the History choices across the width; progress and the Statistics switch. The
		   column heads become small labels in each block; for an admin the Statistics head
		   stays as a line of its own, since it carries the lock. */
		.dtable,
		.dtable thead,
		.dtable tbody {
			display: block;
		}
		.dtable thead:not(:has(.lockbtn)) {
			display: none;
		}
		.dtable thead tr {
			display: flex;
			justify-content: flex-end;
			background: var(--km-surface-sunk);
		}
		.dtable thead th:not(:last-child),
		.dtable thead .gdef {
			display: none;
		}
		.dtable thead th {
			display: flex;
			align-items: center;
			gap: 0.4rem;
		}
		.dtable thead .lockbtn {
			margin-top: 0;
		}
		.dtable tbody tr {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'dev dev' 'cov cov' 'bf pol';
			gap: 0.6rem 1rem;
			padding: 0.75rem 0.875rem;
			border-bottom: 1px solid var(--km-divider-soft);
		}
		.dtable tbody tr:last-child {
			border-bottom: none;
		}
		.dtable tbody td {
			display: block;
			padding: 0;
			border: 0;
		}
		.dtable tbody td:first-child {
			grid-area: dev;
			overflow-wrap: anywhere;
		}
		.dev-uid {
			white-space: normal;
		}
		.cov-cell {
			grid-area: cov;
		}
		.cov-cell .seg {
			display: flex;
		}
		.cov-cell .seg-btn {
			flex: 1 1 0;
		}
		.bf-cell {
			grid-area: bf;
		}
		.pol-cell {
			grid-area: pol;
			text-align: right;
		}
		.dtable td[data-l]::before {
			content: attr(data-l);
			display: block;
			margin-bottom: 0.3rem;
			font-size: 9.5px;
			font-weight: 700;
			letter-spacing: 0.7px;
			text-transform: uppercase;
			color: var(--km-text-muted);
		}
	}
</style>
