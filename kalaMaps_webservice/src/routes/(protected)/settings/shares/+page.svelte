<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { confirmSubmit, keepPage, lostSubmit } from '$lib/utils/forms';
	import { deviceRefKey } from '$lib/deviceRef';
	import { searchDevices } from '$lib/utils/deviceSearch';
	import KmDateInput from '$lib/components/KmDateInput.svelte';
	import { DATE_CEILING, dateFromIso } from '$lib/utils/dateField';

	export let data: PageData;
	export let form: ActionData;

	type Share = PageData['shares'][number];

	// Day-first date/time; the row values are ISO strings from the server load.
	const dt = new Intl.DateTimeFormat('en-GB', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
	function fmt(iso: string | null): string {
		if (!iso) return '–';
		const d = new Date(iso);
		return isNaN(d.getTime()) ? '–' : dt.format(d);
	}

	// A server's display name (its id when it has none).
	const serverLabel = (id: string | null) => (id ? data.serverNames[id] || id : '');

	function statusOf(s: Share): 'revoked' | 'expired' | 'active' {
		if (s.revoked) return 'revoked';
		return s.expired ? 'expired' : 'active';
	}

	// Which row's window / validity is being edited (tokenHash), or null. Both editors
	// reveal on demand — click the displayed value — instead of sitting in every row, so
	// the table stays compact.
	let editWindow: string | null = null;
	// The open row editor's window (one at a time), prefilled from the stored instants.
	let editFrom: Date | null = null;
	let editTo: Date | null = null;
	function openWindow(s: Share) {
		editFrom = dateFromIso(s.viewFrom);
		editTo = dateFromIso(s.viewTo);
		editWindow = s.tokenHash;
	}
	let editValidity: string | null = null;
	let editSecret: string | null = null;
	// Close the relevant editor once its submit succeeds (data reloads with the new value).
	$: if (form && 'windowSet' in form && form.windowSet) editWindow = null;
	$: if (form && 'validitySet' in form && form.validitySet) editValidity = null;
	$: if (form && ('secretSet' in form || 'secretCleared' in form)) editSecret = null;

	// The just-created link (null unless the last create action succeeded).
	$: created = form && 'created' in form && form.created ? form : null;

	// The create form's From: now, set in the browser (its clock and zone, not the server's).
	let viewFrom: Date | null = null;
	let viewTo: Date | null = null;
	let expiresAt: Date | null = null;
	// The field works to the minute, so a preset's seconds are dropped.
	const setFrom = (d: Date) => {
		const m = new Date(d);
		m.setSeconds(0, 0);
		viewFrom = m;
	};
	const startOfToday = () => {
		const d = new Date();
		d.setHours(0, 0, 0, 0);
		return d;
	};
	// "Show place names" for the next link: off at first, then as last chosen.
	const PLACES_KEY = 'km_share_places';
	let showPlaces = false;
	onMount(() => {
		setFrom(new Date());
		showPlaces = localStorage.getItem(PLACES_KEY) === '1';
	});
	const rememberPlaces = () => localStorage.setItem(PLACES_KEY, showPlaces ? '1' : '0');

	// Validity mode of the create form: '' = unlimited, a number = preset ttl (s),
	// 'date' = a specific expiry date (reveals the datetime field).
	let validity = '604800';

	// The device choice of the create form: the map's device search (name or
	// identifier) over every server's devices. The pick is posted as "serverId:deviceId";
	// the search box itself is required and stays invalid until a device is picked, so
	// the form cannot be sent without one.
	type Dev = PageData['devices'][number];
	const devKey = (d: Dev) => deviceRefKey({ serverId: d.serverId, deviceId: d.id });
	let devQuery = '';
	let picked: Dev | null = null;
	let devOpen = false;
	let devActive = 0;
	let devInput: HTMLInputElement;
	// With a device picked and its name still in the box, the list offers every device.
	$: devFound = searchDevices(data.devices, picked && devQuery === picked.name ? '' : devQuery);
	$: if (devActive >= devFound.length) devActive = Math.max(0, devFound.length - 1);
	$: devInput?.setCustomValidity(picked ? '' : 'Select a device.');

	function pickDevice(d: Dev) {
		picked = d;
		devQuery = d.name;
		devOpen = false;
	}
	function onDevInput() {
		// Typing again drops the earlier pick until a device is chosen.
		if (picked && devQuery !== picked.name) picked = null;
		devOpen = true;
		devActive = 0;
	}
	function onDevKey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			if (!devOpen) {
				devOpen = true;
				return;
			}
			const n = devFound.length;
			if (n) devActive = (devActive + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
			document.getElementById(`dev-opt-${devActive}`)?.scrollIntoView({ block: 'nearest' });
		} else if (e.key === 'Enter' && devOpen) {
			// Enter picks the highlighted device instead of sending the form.
			e.preventDefault();
			if (devFound[devActive]) pickDevice(devFound[devActive]);
		} else if (e.key === 'Escape' && devOpen) {
			e.preventDefault();
			devOpen = false;
		}
	}

	// "Active only": a client-side view of the list, off by default.
	let activeOnly = false;
	$: shown = activeOnly ? data.shares.filter((s) => statusOf(s) === 'active') : data.shares;

	// Per-item "copied" flash, keyed by tokenHash (or 'new' for the fresh link).
	let copied: string | null = null;
	async function copyText(text: string | null | undefined, key: string) {
		if (!text) return;
		try {
			await navigator.clipboard.writeText(text);
			copied = key;
			setTimeout(() => (copied = copied === key ? null : copied), 1500);
		} catch {
			/* clipboard blocked — the link stays clickable/selectable anyway */
		}
	}
</script>

<svelte:head>
	<title>KalaMaps - Share links</title>
</svelte:head>

<div class="settings-content shares-page">
	<div class="ch">
		<h3>Share links</h3>
	</div>
	<p class="ch-sub">
		A link shows one device on its own map for a time window, without a login. A revoked link can be
		reactivated.
	</p>

	<section class="create-section">
		<h2>Create a new link</h2>

		{#if created}
			<div class="created-box">
				<span class="created-label">
					Link created — {created.createdExpiresAt
						? `valid until ${fmt(created.createdExpiresAt)}`
						: 'valid indefinitely'}:
				</span>
				<a href={created.createdUrl} target="_blank" rel="noopener noreferrer" class="share-url"
					>{created.createdUrl}</a
				>
				<button
					type="button"
					class="copy-btn"
					on:click={() => copyText(created?.createdUrl, 'new')}
				>
					{copied === 'new' ? 'Copied' : 'Copy'}
				</button>
			</div>
		{/if}

		<form
			method="POST"
			action="?/create"
			use:enhance={() => {
				return async ({ result, update }) => {
					if (lostSubmit(result)) return;
					// The form is reset by update; the switch keeps its choice.
					await update();
					showPlaces = localStorage.getItem(PLACES_KEY) === '1';
					setFrom(new Date());
					if (result.type === 'success') {
						picked = null;
						devQuery = '';
						viewTo = null;
						expiresAt = null;
					}
				};
			}}
		>
			<div class="field-row">
				<div class="fld dev-fld">
					<label for="share-device">Device</label>
					<div class="dev-pick">
						<div class="dev-search">
							<span class="material-icons" aria-hidden="true">search</span>
							<input
								id="share-device"
								bind:this={devInput}
								type="search"
								placeholder="Search devices"
								autocomplete="off"
								required
								role="combobox"
								aria-autocomplete="list"
								aria-expanded={devOpen}
								aria-controls="share-device-list"
								aria-activedescendant={devOpen && devFound.length
									? `dev-opt-${devActive}`
									: undefined}
								bind:value={devQuery}
								on:input={onDevInput}
								on:focus={() => (devOpen = true)}
								on:click={() => (devOpen = true)}
								on:blur={() => (devOpen = false)}
								on:keydown={onDevKey}
							/>
						</div>
						<input type="hidden" name="device" value={picked ? devKey(picked) : ''} />
						{#if devOpen}
							<ul id="share-device-list" class="dev-list km-scroll" role="listbox">
								{#each devFound as d, i (devKey(d))}
									<!-- Picked on mousedown so the search box keeps its focus. -->
									<li
										id="dev-opt-{i}"
										role="option"
										aria-selected={picked !== null && devKey(picked) === devKey(d)}
										class:active={i === devActive}
										on:mousedown|preventDefault={() => pickDevice(d)}
									>
										<span class="opt-name">{d.name}</span>
										<span class="dev-id internal">#{d.id}</span>
										{#if d.uniqueId}<span class="opt-uid">{d.uniqueId}</span>{/if}
										{#if data.multiServer}<span class="opt-server">{serverLabel(d.serverId)}</span
											>{/if}
									</li>
								{:else}
									<li class="opt-none" role="presentation">No device found.</li>
								{/each}
							</ul>
						{/if}
					</div>
				</div>
				<label class="fld">
					<span>From</span>
					<KmDateInput name="viewFrom" required bind:value={viewFrom} max={DATE_CEILING} />
				</label>
				<label class="fld">
					<span>To <em>(empty = live)</em></span>
					<KmDateInput name="viewTo" bind:value={viewTo} max={DATE_CEILING} />
				</label>
				<label class="fld">
					<span>Validity</span>
					<select class="km-select" name="ttlSeconds" bind:value={validity}>
						<option value="">unlimited</option>
						<option value="86400">1 day</option>
						<option value="604800">7 days (default)</option>
						<option value="2592000">30 days</option>
						<option value="7776000">90 days</option>
						<option value="31536000">365 days</option>
						<option value="date">specific date…</option>
					</select>
				</label>
				{#if validity === 'date'}
					<label class="fld">
						<span>Expiry date</span>
						<KmDateInput name="expiresAt" required bind:value={expiresAt} max={DATE_CEILING} />
					</label>
				{/if}
				<label class="fld">
					<span>Secret <em>(optional)</em></span>
					<input name="secret" type="text" autocomplete="off" placeholder="open link" />
				</label>
				<label class="fld places-fld">
					<span>Show place names</span>
					<input
						type="checkbox"
						name="places"
						bind:checked={showPlaces}
						on:change={rememberPlaces}
					/>
				</label>
				<button type="submit" class="create-btn">Create</button>
			</div>
			<p class="quick">
				From:
				<button type="button" on:click={() => setFrom(new Date())}>now</button>
				<button type="button" on:click={() => setFrom(startOfToday())}>start of today</button>
				<button type="button" on:click={() => setFrom(new Date(Date.now() - 86_400_000))}
					>last 24 hours</button
				>
			</p>
			{#if form && 'createError' in form && form.createError}
				<p class="form-error">{form.createError}</p>
			{/if}
			{#if data.devices.length === 0}
				<p class="hint">
					No devices yet. <a href="/settings/connections?guide=1">Connect Traccar</a> first.
				</p>
			{/if}
		</form>
	</section>

	{#if form && 'revokeError' in form && form.revokeError}
		<p class="form-error">{form.revokeError}</p>
	{/if}
	{#if form && 'revoked' in form && form.revoked}
		<p class="form-ok">Link revoked.</p>
	{/if}
	{#if form && 'reactivated' in form && form.reactivated}
		<p class="form-ok">Link reactivated.</p>
	{/if}
	{#if form && 'windowError' in form && form.windowError}
		<p class="form-error">{form.windowError}</p>
	{/if}
	{#if form && 'windowSet' in form && form.windowSet}
		<p class="form-ok">Window updated.</p>
	{/if}
	{#if form && 'validityError' in form && form.validityError}
		<p class="form-error">{form.validityError}</p>
	{/if}
	{#if form && 'validitySet' in form && form.validitySet}
		<p class="form-ok">Validity updated.</p>
	{/if}
	{#if form && 'secretError' in form && form.secretError}
		<p class="form-error">{form.secretError}</p>
	{/if}
	{#if form && 'secretSet' in form && form.secretSet}
		<p class="form-ok">Secret set. Viewers of that link have to enter it again.</p>
	{/if}
	{#if form && 'placesError' in form && form.placesError}
		<p class="form-error">{form.placesError}</p>
	{/if}
	{#if form && 'secretCleared' in form && form.secretCleared}
		<p class="form-ok">Secret removed.</p>
	{/if}
	{#if form && 'deleteError' in form && form.deleteError}
		<p class="form-error">{form.deleteError}</p>
	{/if}
	{#if form && 'deleted' in form && form.deleted}
		<p class="form-ok">Link deleted.</p>
	{/if}

	{#if data.shares.length === 0}
		<p class="empty">No share links issued yet.</p>
	{:else}
		<div class="list-head">
			<label class="only-active">
				<span class="toggle sm">
					<input type="checkbox" bind:checked={activeOnly} />
					<span class="track"></span><span class="thumb"></span>
				</span>
				Active only
			</label>
			<span class="list-count"
				>{activeOnly ? `${shown.length} of ` : ''}{data.shares.length} link{data.shares.length === 1
					? ''
					: 's'}</span
			>
		</div>
	{/if}
	{#if data.shares.length > 0 && shown.length === 0}
		<p class="empty">No active links.</p>
	{:else if data.shares.length > 0}
		<!-- Five columns, not seven: the status tag rides in the device cell, the last
		     visit is a tooltip on the visit count, and the link is a Copy/Open pair
		     rather than a 280px URL. The full URL is still one click away (Open) and one
		     click into the clipboard (Copy) — printing it in the row bought nothing and
		     pushed the whole table out of its column. -->
		<div class="tscroll km-scroll">
			<table>
				<thead>
					<tr>
						<th>Device</th>
						<th>Window</th>
						<th>Valid until</th>
						<th class="num">Visits</th>
						<th>Actions</th>
					</tr>
				</thead>
				<tbody>
					{#each shown as s (s.tokenHash)}
						<tr class:expired-row={s.expired && !s.revoked} class:revoked-row={s.revoked}>
							<td>
								<span class="dev-name">{s.deviceName ?? 'Unknown device'}</span>
								<span class="dev-id internal">#{s.deviceId}</span>
								<span class="tag {statusOf(s)}">{statusOf(s)}</span>
								{#if s.protected}<span class="tag protected">secret</span>{/if}
								{#if s.madeBy}<span class="dev-id">by {s.madeBy}</span>{/if}
								{#if data.multiServer && s.serverId}
									<span class="dev-server">{serverLabel(s.serverId)}</span>
								{/if}
								{#if s.problem}
									<span class="dev-problem">{s.problem}</span>
								{/if}
							</td>

							<td class="window">
								{#if editWindow === s.tokenHash}
									<form
										method="POST"
										action="?/setWindow"
										use:enhance={keepPage}
										class="window-edit"
									>
										<input type="hidden" name="tokenHash" value={s.tokenHash} />
										<label>
											<span>From</span>
											<KmDateInput
												name="viewFrom"
												required
												bind:value={editFrom}
												max={DATE_CEILING}
											/>
										</label>
										<label>
											<span>To <em>(empty = live)</em></span>
											<KmDateInput name="viewTo" bind:value={editTo} max={DATE_CEILING} />
										</label>
										<div class="window-actions">
											<button type="submit" class="setvalidity">Save</button>
											<button
												type="button"
												class="setvalidity"
												on:click={() => (editWindow = null)}
											>
												Cancel
											</button>
										</div>
									</form>
								{:else}
									<button
										type="button"
										class="cell-edit"
										title="Click to edit the window"
										on:click={() => openWindow(s)}
									>
										<span>{fmt(s.viewFrom)}</span>
										<span class="win-to">– {s.viewTo ? fmt(s.viewTo) : 'live'}</span>
									</button>
								{/if}
							</td>

							<td>
								{#if editValidity === s.tokenHash}
									<form
										method="POST"
										action="?/setValidity"
										use:enhance={keepPage}
										class="validity-edit"
									>
										<input type="hidden" name="tokenHash" value={s.tokenHash} />
										<select name="ttlSeconds" aria-label="Change validity" required>
											<option value="" disabled selected>– choose –</option>
											<option value="unlimited">unlimited</option>
											<option value="86400">1 day</option>
											<option value="604800">7 days</option>
											<option value="2592000">30 days</option>
											<option value="7776000">90 days</option>
											<option value="31536000">365 days</option>
										</select>
										<button type="submit" class="setvalidity">Set</button>
										<button type="button" class="setvalidity" on:click={() => (editValidity = null)}
											>Cancel</button
										>
									</form>
								{:else}
									<button
										type="button"
										class="cell-edit"
										title="Click to change validity"
										on:click={() => (editValidity = s.tokenHash)}
									>
										{#if s.expiresAt}
											{fmt(s.expiresAt)}
										{:else}
											<span class="eternal">unlimited</span>
										{/if}
									</button>
								{/if}
							</td>

							<td class="num">
								<span
									class="count"
									title={s.lastVisitAt ? `Last visit ${fmt(s.lastVisitAt)}` : 'Never visited'}
									>{s.visitCount}</span
								>
							</td>

							<td>
								<!-- Flex lives on this wrapper, not the <td>: display:flex on a table cell
								     drops its table-cell box and the row borders stop lining up. -->
								<div class="actions">
									<form method="POST" action="?/setPlaces" use:enhance={keepPage}>
										<input type="hidden" name="tokenHash" value={s.tokenHash} />
										<label
											class="places-switch"
											title={s.places === 'other'
												? "Another account's place names are shown"
												: 'Show your place names on this link'}
										>
											<input
												type="checkbox"
												name="places"
												checked={s.places !== null}
												on:change={(e) => e.currentTarget.form?.requestSubmit()}
											/>
											Show place names
										</label>
									</form>
									{#if s.url}
										<a href={s.url} target="_blank" rel="noopener noreferrer" class="abtn">Open</a>
										<button
											type="button"
											class="abtn"
											on:click={() => copyText(s.url, s.tokenHash)}
										>
											{copied === s.tokenHash ? 'Copied' : 'Copy'}
										</button>
									{:else}
										<span class="nolink" title="Issued before links were stored in plain text"
											>no link</span
										>
									{/if}
									{#if editSecret === s.tokenHash}
										<form
											method="POST"
											action="?/setSecret"
											use:enhance={keepPage}
											class="validity-edit"
										>
											<input type="hidden" name="tokenHash" value={s.tokenHash} />
											<input
												type="text"
												name="secret"
												autocomplete="off"
												placeholder="New secret"
												aria-label="New secret"
												required
											/>
											<button type="submit" class="setvalidity">Set</button>
											<button type="button" class="setvalidity" on:click={() => (editSecret = null)}
												>Cancel</button
											>
										</form>
										{#if s.protected}
											<form method="POST" action="?/clearSecret" use:enhance={keepPage}>
												<input type="hidden" name="tokenHash" value={s.tokenHash} />
												<button type="submit" class="setvalidity">Remove secret</button>
											</form>
										{/if}
									{:else}
										<button type="button" class="abtn" on:click={() => (editSecret = s.tokenHash)}>
											Secret
										</button>
									{/if}
									{#if s.revoked}
										<form method="POST" action="?/reactivate" use:enhance={keepPage}>
											<input type="hidden" name="tokenHash" value={s.tokenHash} />
											<button type="submit" class="abtn reactivate">Reactivate</button>
										</form>
									{:else}
										<form
											method="POST"
											action="?/revoke"
											use:enhance={confirmSubmit({
												title: 'Revoke this share link?',
												body: 'It stops working immediately and can be reactivated.',
												confirm: 'Revoke',
												danger: true
											})}
										>
											<input type="hidden" name="tokenHash" value={s.tokenHash} />
											<button type="submit" class="abtn danger">Revoke</button>
										</form>
									{/if}
									{#if statusOf(s) !== 'active'}
										<form
											method="POST"
											action="?/delete"
											use:enhance={confirmSubmit({
												title: 'Delete this share link for good?',
												body: 'This cannot be undone.',
												confirm: 'Delete',
												danger: true
											})}
										>
											<input type="hidden" name="tokenHash" value={s.tokenHash} />
											<button type="submit" class="abtn danger">Delete</button>
										</form>
									{/if}
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	/* Same --km-* tokens as the rest of /settings (defined on .settings-layout).
	   Width, centring and edge padding come from .settings-content (settings.css). */
	.shares-page {
		color: var(--km-text);
	}

	h2 {
		font-size: 1.125rem;
		margin: 0 0 0.75rem;
		color: var(--km-text-strong);
	}

	.empty {
		color: var(--km-text-muted);
		font-style: italic;
	}

	/* ===== Create form ===== */
	.create-section {
		margin-bottom: 2rem;
		padding: 1rem;
		background: var(--km-surface);
		color: var(--km-text);
		border: 1px solid var(--km-border);
		border-radius: 0.375rem;
	}

	.field-row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		align-items: flex-end;
	}

	.quick {
		margin: 0.5rem 0 0;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}
	.quick button {
		margin-left: 0.35rem;
		padding: 0.15rem 0.5rem;
		border-radius: 999px;
		border: 1px solid var(--km-grey-40);
		background: transparent;
		color: inherit;
		font-size: inherit;
		cursor: pointer;
	}
	.fld {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}

	.fld > label {
		color: var(--km-text-muted);
	}

	/* ===== Device choice: the Devices page's search, with a list under it ===== */
	.dev-fld {
		flex: 1 1 18rem;
		min-width: 14rem;
	}
	.dev-pick {
		position: relative;
	}
	.dev-search {
		display: flex;
		align-items: center;
		gap: 0.5rem;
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
		color: var(--km-text-muted);
	}
	.fld .dev-search input {
		flex: 1;
		min-width: 0;
		padding: 0.5rem 0;
		border: none;
		outline: none;
		background: transparent;
		font-size: 0.875rem;
		color: var(--km-text-strong);
	}
	.dev-search input::placeholder {
		color: var(--km-text-muted);
	}
	.dev-list {
		position: absolute;
		z-index: 20;
		top: calc(100% + 2px);
		left: 0;
		right: 0;
		max-height: 16rem;
		overflow-y: auto;
		margin: 0;
		padding: 0.25rem 0;
		list-style: none;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		box-shadow: 0 6px 18px var(--km-shadow-35);
	}
	.dev-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.15rem 0.6rem;
		padding: 0.45rem 0.625rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		cursor: pointer;
	}
	.dev-list li.active {
		background: var(--km-surface-raised);
	}
	.dev-list li[aria-selected='true'] .opt-name {
		color: var(--km-accent);
	}
	.dev-list .opt-uid {
		font-family: var(--km-mono, ui-monospace, monospace);
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.dev-list .opt-server {
		margin-left: auto;
		font-size: 0.78rem;
		color: var(--km-text-muted);
	}
	.dev-list .opt-none {
		color: var(--km-text-muted);
		cursor: default;
	}

	.fld > span em {
		color: var(--km-text-muted);
		font-style: normal;
		font-size: 0.75rem;
	}

	/* The form's fields (the datetime inputs); the Validity select wears the
	   shared .km-select (app.css) instead. */
	.fld input {
		padding: 0.5rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		background: var(--km-surface-sunk);
	}

	.fld input:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.create-btn {
		padding: 0.5rem 1rem;
		background: var(--km-accent);
		color: var(--km-on-accent);
		border: 1px solid transparent;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		cursor: pointer;
	}

	.create-btn:hover {
		background: var(--km-accent-hover);
	}

	.created-box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 1rem;
		padding: 0.6rem 0.75rem;
		background: var(--km-wash-green-11);
		border: 1px solid var(--km-wash-green-35);
		border-radius: 0.25rem;
	}

	.created-label {
		font-size: 0.8125rem;
		color: var(--km-ok-pale);
	}

	.share-url {
		display: inline-block;
		max-width: 32rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: bottom;
		color: var(--km-accent);
		font-family: ui-monospace, Menlo, monospace;
		font-size: 0.78rem;
	}

	.share-url:hover {
		text-decoration: underline;
	}

	.copy-btn {
		padding: 0.2rem 0.5rem;
		border-radius: 0.25rem;
		border: 1px solid var(--km-border);
		background: transparent;
		color: inherit;
		font-size: 0.75rem;
		cursor: pointer;
	}

	.copy-btn:hover {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}

	.hint {
		font-size: 0.8125rem;
		color: var(--km-text-muted);
		margin: 0.5rem 0 0;
	}

	/* ===== Messages ===== */
	.form-error {
		color: var(--km-danger);
		font-size: 0.875rem;
		margin: 0.5rem 0 1rem;
	}

	.form-ok {
		color: var(--km-ok-pale);
		font-size: 0.875rem;
		margin: 0 0 1rem;
	}

	/* ===== List filter: the Devices page's search line ===== */
	.list-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 0.75rem;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}

	.only-active {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--km-text-strong);
		cursor: pointer;
	}

	.only-active input:focus-visible + .track {
		outline: 1px solid var(--km-accent);
		outline-offset: 2px;
	}

	.list-count {
		font-variant-numeric: tabular-nums;
	}

	/* ===== Table ===== */
	table {
		width: 100%;
		border-collapse: collapse;
		background: var(--km-surface);
		color: var(--km-text);
		border: 1px solid var(--km-border);
		border-radius: 0.375rem;
		overflow: hidden;
	}

	th,
	td {
		text-align: left;
		padding: 0.625rem 0.75rem;
		font-size: 0.875rem;
		border-bottom: 1px solid var(--km-divider-soft);
		vertical-align: top;
	}

	th {
		color: var(--km-text-muted);
		font-weight: 500;
		background: var(--km-surface-sunk);
		white-space: nowrap;
	}

	td {
		color: var(--km-text-strong);
	}

	.num {
		text-align: right;
	}

	.expired-row td,
	.revoked-row td {
		color: var(--km-text-muted);
	}

	.dev-name {
		display: block;
		color: var(--km-text-strong);
	}

	/* The gap sits on the id, so a hidden id leaves no indent before the status. */
	.dev-id {
		margin-right: 0.35rem;
		font-family: ui-monospace, Menlo, monospace;
		font-size: 0.78rem;
		color: var(--km-text-muted);
	}

	.dev-server {
		display: block;
		font-size: 0.78rem;
		color: var(--km-text-muted);
	}

	.dev-problem {
		display: block;
		margin-top: 0.2rem;
		font-size: 0.78rem;
		color: var(--km-danger);
	}

	/* The window is two lines rather than one nowrap line — as a single line it was
	   the widest column in the table and forced the whole thing out of its column. */
	.window span {
		display: block;
		white-space: nowrap;
	}
	.win-to {
		color: var(--km-text-muted);
	}

	.eternal {
		color: var(--km-text-muted);
	}

	.validity-edit {
		display: flex;
		gap: 0.3rem;
		align-items: center;
		margin-top: 0.35rem;
	}

	/* Click-to-edit: the displayed value IS the trigger (window + validity), so no extra
	   button eats a row. Looks like text; a dotted underline + hover marks it editable. */
	.cell-edit {
		display: inline-block;
		max-width: 100%;
		padding: 0.1rem 0.2rem;
		margin: -0.1rem -0.2rem;
		border: none;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
		border-radius: 4px;
		text-decoration: underline dotted var(--km-text-muted);
		text-underline-offset: 3px;
	}
	.cell-edit:hover {
		background: var(--km-surface-sunk);
		text-decoration-color: var(--km-accent);
	}
	.cell-edit:focus-visible {
		outline: 1px solid var(--km-accent);
		outline-offset: 1px;
	}
	.window-edit {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.window-edit label {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		font-size: 0.68rem;
		color: var(--km-text-muted);
	}
	.window-edit label em {
		font-style: normal;
		color: var(--km-text-muted);
	}
	.window-edit input {
		padding: 0.2rem 0.3rem;
		font-size: 0.72rem;
		border: 1px solid var(--km-border);
		border-radius: 6px;
		color: var(--km-text-strong);
		background: var(--km-surface-sunk);
	}
	.window-actions {
		display: flex;
		gap: 0.3rem;
		margin-top: 0.1rem;
	}
	.validity-edit select {
		font-size: 0.72rem;
		padding: 0.1rem 0.25rem;
		border: 1px solid var(--km-border);
		border-radius: 6px;
		color: var(--km-text-strong);
		background: var(--km-surface-sunk);
	}
	/* The native option popup rendered white-on-white — only the row under the cursor
	   was legible. `color-scheme: dark` on the select alone did NOT fix it: the popup
	   kept the light system background while the option text inherited the dark
	   theme's near-white. Paint the options themselves. */
	.validity-edit select option {
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
	}

	button.setvalidity {
		font-size: 0.72rem;
		padding: 0.12rem 0.5rem;
		border: 1px solid var(--km-border);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	button.setvalidity:hover {
		background: var(--km-grey-15);
	}

	.tag {
		display: inline-block;
		font-size: 0.7rem;
		padding: 0.1rem 0.45rem;
		border-radius: 999px;
		white-space: nowrap;
	}

	.tag.active {
		color: var(--km-ok-text);
		background: var(--km-wash-green-15);
	}

	.tag.protected {
		color: var(--km-text-muted);
		background: var(--km-grey-15);
	}

	.tag.expired,
	.tag.revoked {
		color: var(--km-danger);
		background: var(--km-wash-red-15);
	}

	.count {
		font-variant-numeric: tabular-nums;
		cursor: help; /* the last visit is the tooltip */
	}

	.nolink {
		color: var(--km-text-muted);
		font-size: 0.8rem;
	}

	/* ===== Row actions ===== */
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
	}

	.abtn {
		display: inline-block;
		padding: 0.25rem 0.55rem;
		border-radius: 0.25rem;
		border: 1px solid var(--km-border);
		background: transparent;
		color: inherit;
		font-size: 0.78rem;
		line-height: 1.3;
		text-decoration: none;
		white-space: nowrap;
		cursor: pointer;
	}

	.abtn:hover {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}

	.abtn.danger {
		border-color: var(--km-danger-line);
		color: var(--km-danger-soft);
	}

	.abtn.danger:hover {
		background: var(--km-danger-wash);
		border-color: var(--km-wash-red-60);
		color: var(--km-danger);
	}

	.abtn.reactivate {
		border-color: var(--km-wash-green-40);
		color: var(--km-ok-text);
	}

	.abtn.reactivate:hover {
		background: var(--km-wash-green-11);
		border-color: var(--km-wash-green-60);
		color: var(--km-ok-hover);
	}

	@media (max-width: 1023px) {
		.fld {
			flex: 1 1 100%;
			min-width: 0;
		}
		.fld select,
		.fld input {
			width: 100%;
			box-sizing: border-box;
		}
		.abtn,
		.copy-btn,
		.create-btn {
			min-height: 34px;
		}
	}
	.places-fld input {
		width: 20px;
		height: 20px;
		accent-color: var(--km-primary);
	}
	.places-switch {
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: 12px;
		white-space: nowrap;
		cursor: pointer;
	}
</style>
