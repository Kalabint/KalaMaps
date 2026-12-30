<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { ago, apiFetch } from '$lib/utils/settingsPage';
	import BackfillBar from '$lib/components/BackfillBar.svelte';
	import { pointsLabel, type DevicePoints } from '$lib/utils/pointCount';
	import { exportText } from '$lib/utils/exportFigures';
	import { dateText, minuteStamp } from '$lib/utils/dateLabels';
	import PhoneCard, { type CardState } from '../PhoneCard.svelte';
	import CardRow from '../CardRow.svelte';
	import TrackImport from './TrackImport.svelte';
	import DemoData from '$lib/components/DemoData.svelte';
	import FileList from './FileList.svelte';
	import { searchDevices } from '$lib/utils/deviceSearch';
	import DeviceSearchRow from '$lib/components/DeviceSearchRow.svelte';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { urlSlice } from '$lib/utils/urlState';
	import { askConfirm } from '$lib/confirm/store';
	import { shouldSetCoverage, windowChoice } from '$lib/utils/coverageWindowLabel';
	import {
		canUndoMarker,
		markerLabel,
		markerStateLabel,
		type DeletedMarkerLike
	} from '$lib/utils/deletedDevices';

	export let data;

	let errorMsg = '';
	let busy = false;
	// null: closed; a device key: opened on that device; '': opened for any.
	let importing: string | null = null;
	let fileList: ReturnType<typeof FileList> | undefined;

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
		points?: DevicePoints;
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

	// ── Ticked rows (admin) ──
	const keyOf = (d: Dev) => deviceRefKey({ serverId: d.serverId, deviceId: d.id });
	let ticked = new Set<string>();
	// A tick the search hides, or of a device that is gone, is not acted on.
	$: tickedShown = shown.filter((d) => ticked.has(keyOf(d)));
	// What the line above the table speaks of, and what all its buttons act on.
	$: acted = tickedShown.length ? tickedShown : shown;

	function setTicked(list: Dev[], on: boolean) {
		for (const d of list) {
			if (on) ticked.add(keyOf(d));
			else ticked.delete(keyOf(d));
		}
		ticked = ticked;
	}

	// ── A phone's card under its row: its button opens it, a second click closes it ──
	let card: CardState | null = null;
	let saving = false;
	let qrParams = data.qrParams;
	const isRow = (c: CardState | null, d: Dev) =>
		!!c && 'id' in c && c.id === d.id && c.serverId === d.serverId;
	function openCard(kind: 'edit' | 'setup', d: Dev) {
		card =
			card?.kind === kind && isRow(card, d)
				? null
				: {
						kind,
						serverId: d.serverId,
						id: d.id,
						name: d.name,
						uniqueId: d.uniqueId ?? ''
					};
	}

	// The device a link asked for (?device=, the trip slice's key): its row is marked
	// and brought into view once. An unlisted or foreign key matches no row.
	let asked: string | null = null;
	onMount(() => {
		const ref = parseDeviceRefKey(
			urlSlice('trip').read(new URL(window.location.href)).device ?? ''
		);
		const key = ref && deviceRefKey(ref);
		if (key && data.devices.some((d) => keyOf(d) === key)) {
			asked = key;
			// Centred, so the row clears the page's edges, the phone's bottom bar included.
			tick().then(() => document.querySelector('tr.asked')?.scrollIntoView({ block: 'center' }));
		}
		refreshProgress();
		const id = setInterval(refreshProgress, POLL_MS);
		return () => clearInterval(id);
	});

	// Returns the API result so callers that need to know (the delete, for its
	// background-purge note) can; the others ignore it.
	async function api(method: string, path: string, body?: unknown) {
		busy = true;
		const r = await apiFetch(method, path, body);
		busy = false;
		errorMsg = r.message;
		return r;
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
	// Off and the window ask first, as for several devices: one tap stops the loading
	// or deletes.
	async function setCoverage(d: Dev, mode: 'all' | 'window' | 'disabled') {
		if (mode !== 'all' && !(await askCoverage(mode, `“${d.name}”`, [d], d))) return;
		await api('PUT', `/api/devices/${d.id}/coverage`, { mode, serverId: d.serverId });
	}

	async function importInto(d: Dev) {
		importing = keyOf(d);
		await tick();
		document.querySelector('.imp')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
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

	// ── For several devices at once: the ticked ones, else every one shown ──
	const plural = (n: number) => `${n} device${n === 1 ? '' : 's'}`;

	/** One request per device, one reload at the end. A refusal stops the run and is shown;
	 *  returns the devices done. */
	async function forEachShown(
		what: string,
		list: Dev[],
		path: (d: Dev) => string,
		body: (d: Dev) => unknown,
		method = 'PUT'
	) {
		busy = true;
		errorMsg = '';
		let done = 0;
		for (const d of list) {
			const res = await fetch(path(d), {
				method,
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
		return list.slice(0, done);
	}

	/** The History question and the bulk ones: the dialog blocks its confirm this long. */
	const BULK_HOLD_S = 5;

	/**
	 * What History does to `list`, named `whom`; `one` where it is a single device. Only Traccar
	 * can be read again: what a phone sent to KalaMaps itself has no second copy
	 * (the loader trims it to the window like any other, and a disabled one is
	 * refused at /api/osmand).
	 */
	function askCoverage(mode: 'all' | 'window' | 'disabled', whom: string, list: Dev[], one?: Dev) {
		const days = data.windowDays;
		const label = { all: 'Everything', window: `Last ${days} days`, disabled: 'Off' }[mode];
		const fromTraccar = list.some((d) => d.source === 'traccar');
		// Said once for several; a single device has its own text.
		const others = !one && list.some((d) => d.source !== 'traccar');
		const phone = one?.source === 'osmand';
		const trimmed =
			`Positions older than ${days} days are deleted from ${one ? 'its' : 'their'} input ` +
			`cache once they are pruned. The map keeps ${one ? 'its' : 'their'} positions.`;
		const body = {
			all: ['Their full history is loaded from Traccar.'],
			window: [
				trimmed,
				fromTraccar
					? 'Switching back to “Everything” loads them again from Traccar.'
					: phone
						? 'This phone sends straight to KalaMaps: its raw positions are stored nowhere ' +
							'else and cannot be loaded again.'
						: one && 'This device does not come from Traccar: nothing loads them again.',
				others &&
					'What phones sent straight to KalaMaps, and what was imported, cannot be loaded again.'
			],
			disabled: [
				'Loading stops. What is stored stays.',
				fromTraccar && 'Switched on again, what is missing is loaded from Traccar.',
				phone &&
					'While it is off, KalaMaps refuses what the phone sends: only what the phone still ' +
						'holds can arrive later.',
				others && 'KalaMaps refuses what a phone sends meanwhile.'
			]
		}[mode]
			.filter(Boolean)
			.join(' ');
		return askConfirm({
			title: `Set History to “${label}” for ${whom}?`,
			body,
			confirm: 'Set History',
			danger: mode !== 'all',
			holdSeconds: BULK_HOLD_S
		});
	}

	async function setCoverageShown(mode: 'all' | 'window' | 'disabled') {
		const list = acted.filter((d) => d.coverage !== mode);
		if (list.length === 0) return;
		if (!(await askCoverage(mode, plural(list.length), list))) return;
		await forEachShown(
			'History',
			list,
			(d) => `/api/devices/${d.id}/coverage`,
			(d) => ({ mode, serverId: d.serverId })
		);
	}

	// ── Delete a device (admin) ──
	// Destructive and irreversible, so the same hold-to-confirm the services page's
	// statistics rebuild uses. The export comes first: export, then
	// delete all. The delete itself is one short request; the loader removes the
	// device's positions afterwards, so the note says they are going in the background.
	const DELETE_HOLD_S = 5;

	// The inline note after a delete, until it is dismissed or replaced.
	let purgeNote = '';
	// Per-marker inline errors from Undo, e.g. the 409 while the purge still runs.
	let undoError: Record<string, string> = {};
	const mkey = (m: DeletedMarkerLike) => `${m.serverId}:${m.deviceId}`;

	const exportUrl = (d: Dev, what: string, query: string) =>
		`/api/devices/${d.id}/export${what}?serverId=${encodeURIComponent(d.serverId)}${query}`;
	const exportLinks = (d: Dev) => [
		{ label: 'All positions', href: exportUrl(d, '', '&points=all') },
		{ label: 'Thinned', href: exportUrl(d, '', '&points=thinned') }
	];
	// How much each holds; nothing when that cannot be told, the links work all the same.
	async function exportNote(d: Dev): Promise<string> {
		try {
			const res = await fetch(exportUrl(d, '/figures', ''));
			return res.ok ? exportText(await res.json(), fmtDay) : '';
		} catch {
			return '';
		}
	}

	const purging = (name: string) =>
		`“${name}” is deleted. Its positions are being removed in the background.`;

	async function removeDevice(d: Dev) {
		const ok = await askConfirm({
			title: `Delete “${d.name}”?`,
			body:
				'All its positions are removed, including the thinned positions. This cannot be undone.' +
				(d.source === 'traccar'
					? ' The device stays out of the sync until the marker under Deleted devices is lifted.'
					: ''),
			confirm: 'Delete',
			danger: true,
			holdSeconds: DELETE_HOLD_S,
			linksTitle: 'Export',
			links: exportLinks(d),
			note: exportNote(d)
		});
		if (!ok) return;
		const r = await api('DELETE', `/api/devices/${d.id}`, { serverId: d.serverId });
		if (r.ok) purgeNote = purging(d.name);
	}

	async function removeTicked() {
		const list = tickedShown;
		const many = list.length > 1;
		const ok = await askConfirm({
			title: `Delete ${plural(list.length)}?`,
			linksTitle: 'Export before deleting',
			items: list.map((d) => ({ label: d.name, links: exportLinks(d), note: exportNote(d) })),
			body:
				`All ${many ? 'their' : 'its'} positions are removed, including the thinned positions. This cannot be undone.` +
				(list.some((d) => d.source === 'traccar')
					? ' A device from Traccar stays out of the sync until its marker under Deleted devices is lifted.'
					: ''),
			confirm: 'Delete',
			danger: true,
			holdSeconds: DELETE_HOLD_S
		});
		if (!ok) return;
		const gone = await forEachShown(
			'Delete',
			list,
			(d) => `/api/devices/${d.id}`,
			(d) => ({ serverId: d.serverId }),
			'DELETE'
		);
		// what failed, and what the run did not reach, stays ticked
		setTicked(gone, false);
		if (gone.length > 1) {
			purgeNote = `${gone.length} devices are deleted. Their positions are being removed in the background.`;
		} else if (gone.length) {
			purgeNote = purging(gone[0].name);
		}
	}

	// Lift a deleted-device marker. The 409 text (the purge still running) shows on
	// the marker's own row; a lifted marker leaves the list on the reload apiFetch does.
	async function undoDelete(m: DeletedMarkerLike) {
		const key = mkey(m);
		busy = true;
		const r = await apiFetch(
			'DELETE',
			`/api/devices/deleted/${encodeURIComponent(m.serverId)}/${m.deviceId}`
		);
		busy = false;
		if (r.ok) {
			const next = { ...undoError };
			delete next[key];
			undoError = next;
		} else {
			undoError = { ...undoError, [key]: r.message };
		}
	}

	const fmtWhen = (iso: string) => minuteStamp(new Date(iso));
	const fmtDay = (iso: string) => dateText(new Date(iso));

	// No 5 s undo after the run, as a single device has: the blocked dialog before it
	// is the regret window.
	async function setStatisticsShown(next: boolean) {
		const list = acted.filter((d) => d.h3 !== next);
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

<div class="settings-content">
	<div class="ch">
		<h3>Devices</h3>
	</div>
	<p class="ch-sub">
		Which devices KalaMaps loads, how much of their history, and whether they take part in the
		traffic statistics. Names come from Traccar; a phone is added under Connections and renamed
		here, an import is named when it is made.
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

	{#if purgeNote}
		<div class="notice">
			<span class="material-icons">info</span>
			<span>{purgeNote}</span>
			<button
				type="button"
				class="note-close"
				aria-label="Hide the note"
				on:click={() => (purgeNote = '')}
			>
				<span class="material-icons">close</span>
			</button>
		</div>
	{/if}

	{#if bootstrapping}
		<div class="notice warn">
			<span class="material-icons">hourglass_top</span>
			<span>KalaMaps is starting for the first time. Progress appears once the workers are up.</span
			>
		</div>
	{/if}

	{#if data.isAdmin}
		{#if importing !== null}
			{#key importing}
				<TrackImport
					devices={data.devices}
					serverNames={data.serverNames}
					preset={importing || null}
					onsent={() => fileList?.refresh()}
					onchange={() => invalidateAll()}
					onclose={() => (importing = null)}
				/>
			{/key}
		{:else}
			<button type="button" class="btn btn-ghost import-open" on:click={() => (importing = '')}>
				<span class="material-icons">upload_file</span>Import tracks
			</button>
		{/if}
		<FileList
			bind:this={fileList}
			only={importing || null}
			serverNames={data.serverNames}
			onchange={() => invalidateAll()}
		/>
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
		<div class="dev-frame">
			<DemoData kind="line" onchange={() => fileList?.refresh()} />
			{#if data.devices.length === 0 && data.isAdmin}
				<div class="no-devices">
					<p>No devices yet.</p>
					<DemoData kind="offer" onchange={() => fileList?.refresh()} />
				</div>
			{/if}
			{#if data.devices.length > 0}
				<DeviceSearchRow
					bind:query
					checked={shown.length > 0 && tickedShown.length === shown.length}
					indeterminate={tickedShown.length > 0 && tickedShown.length < shown.length}
					disabled={busy || shown.length === 0}
					ontoggle={data.isAdmin ? () => setTicked(shown, tickedShown.length < shown.length) : null}
				/>
			{/if}
			{#if shown.length > 1 || tickedShown.length}
				<div class="bulk">
					<span class="bulk-what"
						>{tickedShown.length
							? `${plural(tickedShown.length)} ticked`
							: query.trim()
								? `The ${shown.length} devices found`
								: `All ${shown.length} devices`}</span
					>
					{#if data.isAdmin}
						<span class="bulk-group" role="group" aria-label="History for several devices">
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
						<span class="bulk-group" role="group" aria-label="Statistics for several devices">
							<span class="bulk-name">Statistics</span>
							<button type="button" disabled={busy} on:click={() => setStatisticsShown(true)}
								>On</button
							>
							<button type="button" disabled={busy} on:click={() => setStatisticsShown(false)}
								>Off</button
							>
						</span>
					{/if}
					{#if tickedShown.length}
						<button type="button" class="bulk-delete" disabled={busy} on:click={removeTicked}
							>Delete</button
						>
					{/if}
				</div>
			{/if}
			<div class="tscroll km-scroll">
				<table class="dtable">
					<thead>
						<tr>
							<th class:ticked={data.isAdmin}><span class="gname">Device</span></th>
							<th><span class="gname">History</span><span class="gdef">what is loaded</span></th>
							<th>
								<span class="gname">Progress</span><span class="gdef halves"
									><span
										><span class="material-icons loaded" aria-hidden="true">download</span
										>loaded</span
									><span
										><span class="material-icons pruned" aria-hidden="true">content_cut</span
										>pruned</span
									></span
								>
							</th>
							<th>
								<span class="gtitle">
									<span class="gname">Statistics</span>
									{#if data.isAdmin}
										<button
											class="lockbtn"
											class:open={data.optInAllowed.h3}
											class:closed={!data.optInAllowed.h3}
											title={data.optInAllowed.h3
												? 'Users switch statistics for their own devices; click to make it admin-only'
												: 'Admin-only; click to let users switch it for their own devices'}
											on:click={() => toggleGlobalGate('h3')}
										>
											<span class="material-icons"
												>{data.optInAllowed.h3 ? 'lock_open' : 'lock'}</span
											>
										</button>
									{/if}
								</span>
								<span class="gdef" title="Takes part in the traffic statistics"
									>counts for traffic</span
								>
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
								{@const pts = pointsLabel(
									p?.points,
									d.coverage === 'window'
										? windowChoice(d.coverage, d.coverageDays, data.windowDays).label
										: null
								)}
								<tr class:asked={keyOf(d) === asked} class:km-open={isRow(card, d)}>
									<td>
										<div class="dev-row">
											{#if data.isAdmin}
												<label class="tick">
													<input
														type="checkbox"
														class="form-checkbox h-5 w-5 shrink-0 rounded border-[color:var(--km-text-2)]"
														aria-label={`Tick ${d.name}`}
														checked={ticked.has(keyOf(d))}
														disabled={busy}
														on:change={(e) => setTicked([d], e.currentTarget.checked)}
													/>
												</label>
											{/if}
											<div class="dev-cell">
												<div class="dev-who">
													<span class="dev-name">{d.name}</span>
													<span class="dev-meta">
														<span>#{d.id}</span>
														{#if d.uniqueId}<span
																class="dev-uid"
																title={d.source === 'traccar'
																	? 'Identifier in Traccar'
																	: d.source === 'osmand'
																		? 'Identifier the phone sends'
																		: 'Identifier'}>{d.uniqueId}</span
															>{/if}
														<span class="dev-fix"
															>{d.lastFixtime
																? `${d.source === 'traccar' ? 'seen' : 'last fix'} ${ago(d.lastFixtime)}`
																: 'no fix yet'}</span
														>
													</span>
												</div>
												<div class="dev-acts" role="group" aria-label={`Actions for ${d.name}`}>
													{#if d.source === 'traccar'}
														<a
															class="act"
															href={`/settings/services/loader?fetch=${d.id}#fetch`}
															title="Load positions from Traccar again: a period, or the whole history to find positions added to Traccar later"
															aria-label={`Load a period again for ${d.name}`}
															><span class="material-icons">history</span></a
														>
													{:else if d.source === 'osmand' && data.isAdmin}
														{#if d.uniqueId}
															<button
																type="button"
																class="act"
																disabled={saving}
																aria-expanded={card?.kind === 'setup' && isRow(card, d)}
																title="Set up this phone: QR code and addresses"
																aria-label={`Set up ${d.name}`}
																on:click={() => openCard('setup', d)}
																><span class="material-icons">qr_code_2</span></button
															>
														{/if}
														<button
															type="button"
															class="act dev-edit"
															disabled={saving}
															aria-expanded={card?.kind === 'edit' && isRow(card, d)}
															title="Edit name and identifier"
															aria-label={`Edit ${d.name}`}
															on:click={() => openCard('edit', d)}
															><span class="material-icons">edit</span></button
														>
													{/if}
													{#if data.isAdmin}
														<button
															type="button"
															class="act"
															title="Import tracks into this device"
															aria-label={`Import tracks into ${d.name}`}
															on:click={() => importInto(d)}
															><span class="material-icons">upload_file</span></button
														>
														{#if d.dismissable}
															<button
																type="button"
																class="act dev-dismiss"
																disabled={busy}
																title="Dismiss: remove this pending phone; it never stored a fix"
																aria-label={`Dismiss ${d.name}`}
																on:click={() => dismiss(d)}
																><span class="material-icons">phonelink_erase</span></button
															>
														{/if}
														<button
															type="button"
															class="act dev-delete"
															disabled={busy}
															title="Delete this device and all its positions"
															aria-label={`Delete ${d.name}`}
															on:click={() => removeDevice(d)}
															><span class="material-icons">delete</span></button
														>
													{/if}
												</div>
											</div>
										</div>
									</td>
									<td class="cov-cell" data-l="History">
										<div class="seg" role="group" aria-label="History">
											<button
												type="button"
												class="seg-btn"
												class:active={d.coverage === 'all'}
												disabled={busy || !data.isAdmin}
												title="Load the whole history"
												on:click={() =>
													shouldSetCoverage(d.coverage, 'all') && setCoverage(d, 'all')}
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
									<td class="bf-cell" data-l="Progress">
										<BackfillBar {...p ?? { hasData: false }} counts={pts} />
									</td>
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
								{#if card && isRow(card, d)}
									<CardRow colspan={4}>
										<PhoneCard
											{card}
											origin={window.location.origin}
											{qrParams}
											onchange={(from, to) => {
												if (card === from) card = to;
											}}
											onsaved={() => invalidateAll()}
											onbusy={(b) => (saving = b)}
											onqrsaved={(p) => (qrParams = p)}
										/>
									</CardRow>
								{/if}
							{/each}
						{/each}
						{#if data.devices.length > 0 && shown.length === 0}
							<tr
								><td colspan={4} style="color:var(--km-text-muted)"
									>No device matches “{query.trim()}”.</td
								></tr
							>
						{/if}
						{#if data.devices.length === 0}
							<tr
								><td colspan={4} style="color:var(--km-text-muted)"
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
		</div>
		<div class="legend">
			<span class="legend-item"
				><span class="material-icons" style="color:var(--km-ok-mid)">toggle_on</span>On · up to date</span
			>
			<span class="legend-item"
				><span class="material-icons" style="color:var(--km-warn-dot)">toggle_on</span>On · catching
				up</span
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
	{#if data.isAdmin && data.deleted.length > 0}
		<div class="blk">
			<details class="deleted-blk">
				<summary>Deleted devices · {data.deleted.length}</summary>
				<p class="deleted-help">
					Undo lifts the marker: the next sync may bring the device back, as a new disabled one.
				</p>
				<ul class="deleted-list">
					{#each data.deleted as m (m.serverId + ':' + m.deviceId)}
						<li>
							<span class="dev-name">{markerLabel(m)}</span>
							<span class="del-when"
								>Deleted {fmtWhen(m.deletedAt)}{m.deletedBy ? ` by ${m.deletedBy}` : ''}</span
							>
							<span class="del-state" class:removing={m.purgedAt === null}>
								{markerStateLabel(m)}
							</span>
							<button
								type="button"
								class="undo-del"
								disabled={busy || !canUndoMarker(m)}
								title={canUndoMarker(m)
									? 'Lift the marker: the next sync may bring the device back'
									: 'Undo is available once the positions are removed'}
								on:click={() => undoDelete(m)}>Undo</button
							>
							{#if undoError[mkey(m)]}<span class="del-err">{undoError[mkey(m)]}</span>{/if}
						</li>
					{/each}
				</ul>
			</details>
		</div>
	{/if}
</div>

<style>
	.no-devices {
		padding: 1.25rem 1rem;
		text-align: center;
		color: var(--km-text-2);
	}
	.import-open {
		margin-bottom: 1rem;
	}
	/* One frame: the map's search row, the line that acts on several, the table. */
	.dev-frame {
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		overflow: hidden;
	}
	.dev-frame .dtable {
		border: 0;
		border-radius: 0;
	}
	/* high enough for a finger; its 12 px side padding is the rows' as well */
	.dev-frame :global(.search-row) {
		height: 44px;
		gap: 12px;
	}
	.dev-frame :global(.search-row input[type='search']) {
		align-self: stretch;
	}
	/* What applies to every device shown: one line between the search and the table. */
	.bulk {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.25rem;
		padding: 0.625rem 12px;
		background: var(--km-surface-sunk);
		border-bottom: 1px solid var(--km-line-faint);
		font-size: 0.8125rem;
		color: var(--km-text-muted);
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
	.bulk .bulk-delete {
		color: var(--km-danger);
		border-color: var(--km-danger-line);
	}
	.bulk .bulk-delete:hover:not(:disabled) {
		color: var(--km-danger);
		border-color: var(--km-danger);
		background: var(--km-danger-wash);
	}
	/* A tick: the label around the box is the target and takes no room of its own. */
	.tick,
	.dev-frame :global(.search-tick) {
		display: flex;
		flex: none;
		margin: -5px;
		padding: 5px;
		cursor: pointer;
	}
	.dev-row {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.dev-row .dev-cell {
		flex: 1;
		min-width: 0;
	}
	@media (min-width: 1024px) {
		.dev-frame .dtable :is(th, td) {
			padding-inline: 12px;
		}
		.dev-frame .dtable thead th.ticked {
			padding-left: calc(12px + 20px + 12px);
		}
	}
	/* The heads: one style, names on one line and small lines on one line. */
	.dtable thead th {
		padding-block: 10px;
		vertical-align: top;
		white-space: nowrap;
	}
	/* "Device" starts where the names do: past the cell's padding, a tick and its gap */
	.dtable thead th.ticked {
		padding-left: calc(12px + 20px + 12px);
	}
	.dtable thead .gname {
		display: block;
		font-size: 11px;
		line-height: 14px;
		color: var(--km-text-strong);
	}
	.dtable thead .gdef {
		display: block;
		margin-top: 2px;
		font-size: 9.5px;
		font-weight: 400;
		line-height: 13px;
		text-transform: none;
		letter-spacing: 0;
	}
	.gtitle {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		height: 14px;
	}
	/* 24 px to click, without making the name's line taller or its column wider */
	.dtable thead .lockbtn {
		margin: -5px;
		padding: 0;
	}
	/* the Progress legend, on the halves of the rows' line (BackfillBar) */
	.dtable thead .gdef.halves {
		display: grid;
		grid-template-columns: 1fr 1fr;
		column-gap: 12px;
	}
	.halves .material-icons {
		margin-right: 3px;
		font-size: 13px;
		vertical-align: -2px;
	}
	.halves .loaded {
		color: var(--km-accent);
	}
	.halves .pruned {
		color: var(--km-ok-dot);
	}
	/* the small switch is scaled down: from its left, so it starts where its head does */
	.pol-cell :global(.toggle.sm) {
		transform-origin: left center;
	}
	/* The row a link asked for (?device=). */
	.dtable tbody tr.asked {
		background: var(--km-surface-raised);
		box-shadow: inset 3px 0 0 var(--km-accent);
	}
	/* Name over number, identifier and last fix; the actions beside them (under them on
	   the phone), one group that never breaks. */
	.dev-cell {
		display: flex;
		align-items: center;
		gap: 0.25rem 0.75rem;
	}
	.dev-who {
		flex: 1;
		/* fits a 15 digit identifier */
		min-width: 7rem;
		overflow-wrap: anywhere;
	}
	.dev-meta {
		display: flex;
		flex-wrap: wrap;
		column-gap: 0.75rem;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	/* The identifier the search also reads, so a row found by it shows why. */
	.dev-uid {
		font-family: var(--km-mono, ui-monospace, monospace);
	}
	.dev-fix {
		white-space: nowrap;
	}
	.dev-acts {
		display: flex;
	}
	.act {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		min-height: 0;
		height: 30px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: transparent;
		color: var(--km-text-muted);
		text-decoration: none;
		cursor: pointer;
	}
	.act .material-icons {
		font-size: 18px;
	}
	.act:hover:not(:disabled),
	.act[aria-expanded='true'] {
		background: var(--km-tint-05);
		color: var(--km-text-strong);
	}
	.act:disabled {
		opacity: 0.5;
		cursor: default;
	}
	/* Delete is red because it is final. */
	.dev-delete {
		color: var(--km-danger-soft);
	}
	.dev-delete:hover:not(:disabled) {
		background: var(--km-danger-wash);
		color: var(--km-danger);
	}
	/* The close button of the inline note after a delete. */
	.note-close {
		margin-left: auto;
		padding: 0;
		border: none;
		background: transparent;
		color: var(--km-text-muted);
		cursor: pointer;
		line-height: 0;
	}
	.note-close .material-icons {
		font-size: 14px;
	}
	.note-close:hover {
		color: var(--km-text-strong);
	}
	/* Deleted devices: the collapsed list of markers that keep deleted devices out
	   of the sync. Each row: identifier, when and by whom, state, Undo. */
	.deleted-blk > summary {
		cursor: pointer;
		font-size: 13px;
		font-weight: 600;
		color: var(--km-text-strong);
		margin-bottom: 8px;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--km-divider);
	}
	.deleted-help {
		margin: 0 0 10px;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.deleted-list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.deleted-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 1rem;
		padding: 0.45rem 0;
		border-bottom: 1px solid var(--km-divider-soft);
		font-size: 0.8125rem;
	}
	.deleted-list li:last-child {
		border-bottom: none;
	}
	.del-when {
		color: var(--km-text-muted);
	}
	.del-state.removing {
		color: var(--km-warn-dot);
	}
	.undo-del {
		margin-left: auto;
		padding: 0.15rem 0.6rem;
		font-size: 11px;
		background: transparent;
		border: 1px solid var(--km-border);
		border-radius: 999px;
		color: inherit;
		cursor: pointer;
	}
	.undo-del:hover:not(:disabled) {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}
	.undo-del:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.del-err {
		flex-basis: 100%;
		font-size: 11.5px;
		color: var(--km-danger);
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
		color: var(--km-text-muted);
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
		color: var(--km-text-muted);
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
		color: var(--km-on-accent);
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
		background: var(--km-warn-dot);
		border-color: var(--km-warn-dot);
	}
	.toggle.fresh input:checked + .track {
		background: var(--km-ok-mid);
		border-color: var(--km-ok-mid);
	}

	@media (max-width: 1023px) {
		/* tap targets ≥ ~34px */
		.act {
			width: 40px;
			height: 40px;
		}
		.bulk button {
			min-height: 44px;
			min-width: 44px;
			padding: 0 0.8rem;
		}
		.dev-frame :global(.search-row) {
			height: 48px;
		}
		.tick,
		.dev-frame :global(.search-tick) {
			margin: -12px;
			padding: 12px;
		}
		/* the box beside the name */
		.dev-row {
			align-items: flex-start;
		}
		.dev-cell {
			flex-direction: column;
			align-items: stretch;
		}
		/* the first icon stands under the name */
		.dev-acts {
			margin-left: -11px;
		}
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
			background: var(--km-surface-sunk);
		}
		.dtable thead th:not(:last-child),
		.dtable thead .gdef {
			display: none;
		}
		/* The one head left spans the row, so its line runs across. */
		.dtable thead th {
			flex: 1;
			display: flex;
			justify-content: flex-end;
			align-items: center;
			padding-block: 9px;
		}
		.gtitle {
			height: auto;
		}
		.dtable thead .lockbtn {
			margin: 0;
		}
		.dtable tbody tr {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas: 'dev dev' 'cov cov' 'bf pol';
			gap: 0.6rem 1rem;
			padding: 0.75rem;
			border-bottom: 1px solid var(--km-divider-soft);
		}
		.dtable tbody tr:last-child {
			border-bottom: none;
		}
		/* a server's heading is one line, not a device's three */
		.dtable tbody tr.server-row {
			display: block;
		}
		.dtable tbody td {
			display: block;
			padding: 0;
			border: 0;
		}
		.dtable tbody td:first-child {
			grid-area: dev;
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
