<!--
  Settings > Devices: the devices to look after, each line leading to the device's
  page. What is stored of them is on Settings > Stored data.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate, invalidateAll } from '$app/navigation';
	import { apiFetch } from '$lib/utils/settingsPage';
	import { searchDevices } from '$lib/utils/deviceSearch';
	import { serverSections, severalServers } from '$lib/utils/deviceSections';
	import { deviceRefKey } from '$lib/deviceRef';
	import { deviceCss, setDeviceOrder, setOwnColors } from '$lib/utils/deviceColor';
	import { categoryIcon, withLook, type DeviceLooks } from '$lib/utils/deviceLooks';
	import { deviceState } from '$lib/utils/deviceStatus';
	import { deviceInfo, loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { askConfirm } from '$lib/confirm/store';
	import PhoneCard, { type CardState } from '../PhoneCard.svelte';
	import CardRow from '../CardRow.svelte';
	import DeviceFrame from './DeviceFrame.svelte';
	import DeviceName from './DeviceName.svelte';
	import ServerRow from './ServerRow.svelte';
	import NoDevices from './NoDevices.svelte';

	export let data;

	type Dev = (typeof data.devices)[number];
	const refOf = (d: Dev) => ({ serverId: d.serverId, deviceId: d.id });
	const keyOf = (d: Dev) => deviceRefKey(refOf(d));

	let query = '';
	$: shown = searchDevices(data.devices, query);
	$: showSections = severalServers(data.devices);
	// Hidden ones end their section. By the stored looks: no line moves under a tap.
	const lastOf = (list: Dev[], stored: DeviceLooks) =>
		[...list].sort((a, b) => +!!stored[keyOf(a)]?.hidden - +!!stored[keyOf(b)]?.hidden);

	let errorMsg = '';
	let busy = false;
	async function api(method: string, path: string, body?: unknown) {
		busy = true;
		const r = await apiFetch(method, path, body);
		busy = false;
		errorMsg = r.message;
	}

	// ── The user's own look of the devices ──
	/** Switched and not yet read back, so that a second tap builds on the first. */
	let draft: DeviceLooks | null = null;
	$: looks = draft ?? data.looks;
	$: colours = (() => {
		setDeviceOrder(data.devices.map(refOf));
		setOwnColors(looks);
		return Object.fromEntries(data.devices.map((d) => [keyOf(d), deviceCss(refOf(d))]));
	})();

	let unsaved = 0;
	let saving = Promise.resolve();
	/** One write however many are ticked at once, and one at a time in the order tapped. */
	function setAtStart(list: Dev[], on: boolean) {
		const next = list.reduce(
			(all, d) => withLook(all, keyOf(d), { atStart: on ? undefined : false }),
			looks
		);
		draft = next;
		unsaved++;
		saving = saving.then(async () => {
			try {
				await api('PUT', '/api/user/prefs', { deviceLooks: next });
			} catch {
				// Not stored: the ticks go back to what is.
				errorMsg = 'Could not reach the server.';
				busy = false;
			}
			if (--unsaved === 0) draft = null;
		});
	}

	// The tick in the search row: every device shown that has one to set.
	$: tickable = shown.filter((d) => !pending(d));
	$: ticked = tickable.filter((d) => looks[keyOf(d)]?.atStart !== false).length;
	$: allTicked = tickable.length > 0 && ticked === tickable.length;

	// ── Online, or since when silent ──
	let now = Date.now();
	onMount(() => {
		void loadDeviceDetails();
		const id = setInterval(() => (now = Date.now()), 60_000);
		return () => clearInterval(id);
	});

	// ── Phones (admin) ──
	/** A pending phone registered itself or is switched off, and never sent a fix. */
	const pending = (d: Dev) => data.isAdmin && d.dismissable;

	const accept = (d: Dev) =>
		api('PUT', `/api/devices/${d.id}/coverage`, { mode: 'window', serverId: d.serverId });

	// The server checks again that no position rows exist.
	async function dismiss(d: Dev) {
		const ok = await askConfirm({
			title: `Dismiss “${d.name}”?`,
			body: 'The pending phone is removed. It can register or be added again later.',
			confirm: 'Dismiss',
			danger: true
		});
		if (ok) await api('POST', `/api/devices/${d.id}/dismiss`, { serverId: d.serverId });
	}

	// A phone's card under its line: its button opens it, a second click closes it.
	let card: CardState | null = null;
	let cardBusy = false;
	let qrParams = data.qrParams;
	/** A phone just added has no id yet: its identifier finds its line. */
	const isRow = (c: CardState | null, d: Dev) =>
		c?.kind === 'setup' && c.id === undefined
			? d.source === 'osmand' && d.uniqueId === c.uniqueId
			: !!c && 'id' in c && c.id === d.id && c.serverId === d.serverId;
	// The add form, and any card whose line the list does not show, stands above the list.
	$: loose = card && !shown.some((d) => isRow(card, d)) ? card : null;
	const changeCard = (from: CardState, to: CardState | null) => {
		if (card === from) card = to;
	};
	const add = () => (card = { kind: 'add' });
	// ?add=1: the links elsewhere that lead to adding a device. The router takes the focus
	// after this, so the form opens a turn later.
	afterNavigate((nav) => {
		if (data.isAdmin && nav.to?.url.searchParams.has('add')) setTimeout(add);
	});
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
</script>

<svelte:head>
	<title>KalaMaps - Devices</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Devices</h3>
		{#if data.isAdmin}
			<button type="button" class="btn btn-accent add" disabled={cardBusy} on:click={add}>
				<span class="material-icons">add</span>Add device
			</button>
		{/if}
	</div>
	<p class="ch-sub">Tap a device to open its settings.</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	{#if loose}
		<div class="loose">
			<PhoneCard
				card={loose}
				origin={window.location.origin}
				{qrParams}
				onchange={changeCard}
				onsaved={() => invalidateAll()}
				onbusy={(b) => (cardBusy = b)}
				onqrsaved={(p) => (qrParams = p)}
			/>
		</div>
	{/if}

	<DeviceFrame
		bind:query
		search={data.devices.length > 0}
		checked={allTicked}
		indeterminate={ticked > 0 && !allTicked}
		disabled={tickable.length === 0}
		ontoggle={() => setAtStart(tickable, !allTicked)}
	>
		{#if data.devices.length === 0}
			<NoDevices isAdmin={data.isAdmin} />
		{:else}
			<table class="dtable">
				<thead>
					<tr>
						<th>Show tracks when the map opens</th>
					</tr>
				</thead>
				<tbody>
					{#each serverSections(shown) as [serverId, devices] (serverId)}
						{#if showSections}
							<ServerRow {serverId} name={data.serverNames[serverId]} count={devices.length} />
						{/if}
						{#each lastOf(devices, data.looks) as d (keyOf(d))}
							{@const key = keyOf(d)}
							{@const info = $deviceInfo.byDevice[key]}
							{@const state = deviceState(info, d, now)}
							{@const hidden = !!data.looks[key]?.hidden}
							<!-- not the class "hidden": Tailwind's takes a line off the page -->
							<tr class="dev-line" class:put-away={hidden} class:km-open={isRow(card, d)}>
								<td>
									<div class="line">
										<label class="tick">
											<input
												type="checkbox"
												class="form-checkbox h-5 w-5 shrink-0 rounded border-[color:var(--km-text-2)]"
												aria-label={`Show tracks of ${d.name} when the map opens`}
												title="Show tracks when the map opens"
												disabled={pending(d)}
												checked={!pending(d) && looks[key]?.atStart !== false}
												on:change={(e) => setAtStart([d], e.currentTarget.checked)}
											/>
										</label>
										<a class="lead" href={`/settings/devices/${key}`}>
											<span
												class="material-icons icon"
												style:color={colours[key]}
												aria-hidden="true">{categoryIcon(d.category)}</span
											>
											<DeviceName name={d.name}>
												<svelte:fragment slot="mark"
													>{#if data.mainDevice === key}<span
															class="material-icons star"
															title="Main device"
															aria-label="Main device">star</span
														>{/if}</svelte:fragment
												>
												{#if hidden}
													<span
														><span class="material-icons off" aria-hidden="true"
															>visibility_off</span
														>Hidden</span
													>
												{:else if pending(d)}
													<span>Waiting to be accepted</span>
												{:else}
													<span class={state.kind}>{state.text}</span>
												{/if}
											</DeviceName>
										</a>
										{#if pending(d)}
											<button
												type="button"
												class="accept"
												disabled={busy}
												on:click={() => accept(d)}>Accept</button
											>
											<button
												type="button"
												class="act"
												disabled={busy}
												title="Dismiss: remove this pending phone; it never stored a fix"
												aria-label={`Dismiss ${d.name}`}
												on:click={() => dismiss(d)}
												><span class="material-icons">phonelink_erase</span></button
											>
										{:else if data.isAdmin && d.source === 'osmand'}
											{#if d.uniqueId}
												<button
													type="button"
													class="act"
													disabled={cardBusy}
													aria-expanded={card?.kind === 'setup' && isRow(card, d)}
													title="Set up this phone: QR code and addresses"
													aria-label={`Set up ${d.name}`}
													on:click={() => openCard('setup', d)}
													><span class="material-icons">qr_code_2</span></button
												>
											{/if}
											<button
												type="button"
												class="act"
												disabled={cardBusy}
												aria-expanded={card?.kind === 'edit' && isRow(card, d)}
												title="Edit name and identifier"
												aria-label={`Edit ${d.name}`}
												on:click={() => openCard('edit', d)}
												><span class="material-icons">edit</span></button
											>
										{/if}
										<span class="material-icons chevron" aria-hidden="true">chevron_right</span>
									</div>
								</td>
							</tr>
							{#if card && isRow(card, d)}
								<CardRow colspan={1}>
									<PhoneCard
										{card}
										origin={window.location.origin}
										{qrParams}
										onchange={changeCard}
										onsaved={() => invalidateAll()}
										onbusy={(b) => (cardBusy = b)}
										onqrsaved={(p) => (qrParams = p)}
									/>
								</CardRow>
							{/if}
						{/each}
					{/each}
					{#if shown.length === 0}
						<tr><td class="none">No device matches “{query.trim()}”.</td></tr>
					{/if}
				</tbody>
			</table>
		{/if}
	</DeviceFrame>
</div>

<style>
	.add {
		margin-left: auto;
	}
	.loose {
		margin-bottom: 16px;
	}
	.dtable :is(th, td) {
		padding-inline: 12px;
	}
	.dev-line td {
		position: relative;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 40px;
	}
	/* where the search row's tick stands, with the same target */
	.tick {
		display: flex;
		margin: -5px;
		padding: 5px;
		cursor: pointer;
	}
	.lead {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 12px;
		min-width: 0;
		color: inherit;
		text-decoration: none;
	}
	/* the whole line is the link; the tick and the buttons lie over it */
	.lead::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.lead :global(.dev-who) {
		min-width: 0;
	}
	.line :is(button, label) {
		position: relative;
		z-index: 1;
		flex: none;
	}
	.icon {
		flex: none;
	}
	/* muted, the line still leads to the device's page */
	.put-away .lead {
		opacity: 0.55;
	}
	.off {
		margin-right: 3px;
		font-size: 13px;
		vertical-align: -2px;
	}
	.star {
		margin-left: 4px;
		font-size: 14px;
		vertical-align: -2px;
		color: var(--km-warn-dot);
	}
	.online {
		color: var(--km-ok-mid);
	}
	.chevron {
		flex: none;
		width: 20px;
		font-size: 20px;
		color: var(--km-text-faint);
	}
	.act {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 34px;
		height: 40px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: transparent;
		color: var(--km-text-muted);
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
	.accept {
		min-height: 34px;
		padding: 0 0.8rem;
		border: 1px solid var(--km-border);
		border-radius: 999px;
		background: transparent;
		color: var(--km-text-strong);
		cursor: pointer;
	}
	.accept:hover:not(:disabled) {
		border-color: var(--km-accent);
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.none {
		color: var(--km-text-muted);
	}
	@media (max-width: 1023px) {
		.tick {
			margin: -12px;
			padding: 12px;
		}
	}
</style>
