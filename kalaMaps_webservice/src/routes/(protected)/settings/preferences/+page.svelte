<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { apiFetch } from '$lib/utils/settingsPage';
	import MultiSelect, { type Item } from '$lib/components/MultiSelect.svelte';
	import PlaceList from '$lib/components/PlaceList.svelte';
	import PrivacyCircle from '$lib/components/PrivacyCircle.svelte';
	import RuleList from '$lib/components/RuleList.svelte';
	import {
		DEFAULT_POSITION_ITEMS,
		MAP_LOOKS,
		parsePositionItems,
		THEMES,
		type DeviceSecondaryField,
		type MapLook,
		type Theme
	} from '$lib/userPrefs';
	import { KNOWN_POSITION_ITEMS } from '$lib/utils/deviceCardRows';
	import { parseSpeedMarks, SPEED_MARKS_RULE } from '$lib/shared/speedMarks';

	export let data;

	let busy = false;
	let errorMsg = '';

	/** True when the server stored the patch. */
	async function save(patch: Record<string, unknown>): Promise<boolean> {
		busy = true;
		try {
			const r = await apiFetch('PUT', '/api/user/prefs', patch);
			errorMsg = r.message;
			return r.ok;
		} catch {
			// A dropped request must not leave every control on the page disabled.
			errorMsg = 'Could not reach the server.';
			return false;
		} finally {
			busy = false;
		}
	}

	let theme = data.prefs.theme as Theme;

	async function setTheme(t: Theme) {
		const stored = theme;
		theme = t;
		// apiFetch refreshes the data, from which the root layout switches the page.
		if (!(await save({ theme: t }))) theme = stored;
	}

	let mapLook = data.prefs.mapLook as MapLook;

	async function setMapLook(m: MapLook) {
		const stored = mapLook;
		mapLook = m;
		if (!(await save({ mapLook: m }))) mapLook = stored;
	}

	// The stored value is one comma-separated string; the picker holds the keys in that
	// order, and a newly ticked key goes to the end. Empty saves '' (the default).
	let rowKeys = parsePositionItems(data.prefs.positionItems as string);
	const LABELS = new Map(KNOWN_POSITION_ITEMS.map((k) => [k.key, k.label]));
	// The known keys, then any other key in use (read as a position field or attribute).
	$: rowItems = [
		...KNOWN_POSITION_ITEMS.map(
			(k): Item => ({ id: k.key, label: k.label, hint: k.key, hintInternal: true })
		),
		...rowKeys.filter((k) => !LABELS.has(k)).map((k): Item => ({ id: k, label: k }))
	];
	// Traccar's rule for a key typed in: word characters, dots and dashes (userPrefs.ts).
	const asKey = (t: string) => (/^[\w.-]+$/.test(t) ? t : null);
	const DEFAULT_LABEL = DEFAULT_POSITION_ITEMS.split(',')
		.map((k) => LABELS.get(k) ?? k)
		.join(', ');
	function onRowsChange(e: CustomEvent<(string | number)[]>) {
		rowKeys = e.detail.map(String);
		void save({ positionItems: rowKeys.join(',') });
	}

	// null = the server's list; an emptied field is an own list of no marks.
	$: ownMarks = data.prefs.speedMarks as number[] | null;
	$: marksText = (ownMarks ?? data.serverSpeedMarks).join(', ');
	$: serverMarksText = data.serverSpeedMarks.join(', ') || 'none';
	async function setMarks(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const marks = parseSpeedMarks(input.value);
		if (marks === null) {
			errorMsg = SPEED_MARKS_RULE;
			return;
		}
		if (await save({ speedMarks: marks })) input.value = marks.join(', ');
	}

	const PASSWORD_MIN = 8;
	let currentPassword = '';
	let newPassword = '';
	let repeatPassword = '';
	let pwBusy = false;
	let pwResult: { ok: boolean; text: string } | null = null;

	async function changePassword() {
		if (newPassword.length < PASSWORD_MIN) {
			pwResult = { ok: false, text: `Password must be at least ${PASSWORD_MIN} characters` };
			return;
		}
		if (newPassword !== repeatPassword) {
			pwResult = { ok: false, text: 'The new passwords do not match.' };
			return;
		}
		pwBusy = true;
		const r = await apiFetch('PUT', '/api/user/password', { currentPassword, newPassword });
		pwBusy = false;
		if (r.ok) {
			currentPassword = newPassword = repeatPassword = '';
			pwResult = { ok: true, text: 'Password changed. Your other sessions are signed out.' };
		} else {
			pwResult = { ok: false, text: r.message };
		}
	}
</script>

<svelte:head>
	<title>KalaMaps - Preferences</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Preferences</h3>
	</div>
	<p class="ch-sub">Your own view settings, stored with your account.</p>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Appearance</h4>
				<span class="src">km_users.prefs</span>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Colours</span></div>
				<div class="desc">Auto follows the system. Data colours stay the same.</div>
			</div>
			<div class="set-ctl">
				<div class="seg" role="group" aria-label="Colours">
					{#each THEMES as t (t.value)}
						<button
							type="button"
							class:on={theme === t.value}
							aria-pressed={theme === t.value}
							title={t.label}
							disabled={busy}
							on:click={() => setTheme(t.value)}
						>
							{t.label.split(' ')[0]}
						</button>
					{/each}
				</div>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Map</span></div>
			</div>
			<div class="set-ctl">
				<div class="seg" role="group" aria-label="Map">
					{#each MAP_LOOKS as m (m.value)}
						<button
							type="button"
							class:on={mapLook === m.value}
							aria-pressed={mapLook === m.value}
							disabled={busy}
							on:click={() => setMapLook(m.value)}
						>
							{m.label}
						</button>
					{/each}
				</div>
			</div>
		</div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Places</h4>
				<span class="src">km_places</span>
			</div>
		</div>
		<div class="set-row"><div class="set-info"><PlaceList /></div></div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Privacy circle</h4>
				<span class="src">km_users.prefs</span>
			</div>
		</div>
		<div class="set-row">
			<div class="set-info">
				<PrivacyCircle circle={data.prefs.privacyCircle} fallback={data.mapDefaults} {save} />
			</div>
		</div>
	</div>

	<div class="blk" id="messages">
		<div class="blk-head">
			<div class="lhs">
				<h4>Messages</h4>
				<span class="src">km_msg_rules</span>
			</div>
		</div>
		<div class="set-row"><div class="set-info"><RuleList /></div></div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Map sidebar</h4>
				<span class="src">km_users.prefs</span>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Device detail</span></div>
				<div class="desc">Second line of each device row, shown before the connection status.</div>
			</div>
			<div class="set-ctl">
				<select
					class="km-select"
					disabled={busy}
					value={data.prefs.deviceSecondary}
					on:change={(e) =>
						save({ deviceSecondary: e.currentTarget.value as DeviceSecondaryField })}
				>
					{#each data.deviceSecondaryFields as f (f.value)}
						<option value={f.value}>{f.label}</option>
					{/each}
				</select>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Hide disabled devices</span></div>
				<div class="desc">
					Leave devices disabled in Traccar out of the sidebar list and the live map layer. Off
					shows them like any other device.
				</div>
			</div>
			<div class="set-ctl">
				<label class="toggle">
					<input
						type="checkbox"
						checked={data.prefs.hideDisabledDevices}
						disabled={busy}
						on:change={(e) => save({ hideDisabledDevices: e.currentTarget.checked })}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Charge reading</span></div>
				<div class="desc">
					Show the number under the battery icon — percent for a phone, supply voltage for a
					hardwired vehicle tracker. Off leaves the icon alone.
				</div>
			</div>
			<div class="set-ctl">
				<label class="toggle">
					<input
						type="checkbox"
						checked={data.prefs.deviceBatteryText}
						disabled={busy}
						on:change={(e) => save({ deviceBatteryText: e.currentTarget.checked })}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
		</div>

		<div class="set-row rows-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Device card rows</span></div>
				<div class="desc">
					Rows of the card that opens when a device is selected on the map, in the order picked. A
					row shows only when the device reports it; a typed key that is not in the list is read as
					a position field or attribute and shown raw. Empty restores the default.
				</div>
			</div>
			<div class="set-ctl">
				<MultiSelect
					items={rowItems}
					selected={rowKeys}
					disabled={busy}
					custom={asKey}
					noun="row"
					filterPlaceholder="Filter by name or key, or type a key"
					placeholder={`Empty: default (${DEFAULT_LABEL})`}
					on:change={onRowsChange}
				/>
			</div>
		</div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Speed charts</h4>
				<span class="src">km_users.prefs</span>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Speed marks</span></div>
				<div class="desc">
					Lines at these speeds (km/h) in Route analysis and the drive chart, up to five. Empty: no
					lines.
				</div>
			</div>
			<div class="set-ctl">
				<input
					class="pw-input"
					type="text"
					inputmode="text"
					aria-label="Speed marks, km/h"
					data-testid="speed-marks"
					value={marksText}
					disabled={busy}
					on:change={setMarks}
				/>
				<span class="state">
					{#if ownMarks !== null}
						<span class="override">Your own</span> ·
						<button type="button" class="revert" on:click={() => save({ speedMarks: null })}>
							use the server's ({serverMarksText})
						</button>
					{:else}
						The server's list
					{/if}
				</span>
			</div>
		</div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Settings pages</h4>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Show internal names</span></div>
				<div class="desc">
					Setting keys, table names, job names and the technical descriptions, beside the plain
					labels.
				</div>
			</div>
			<div class="set-ctl">
				<label class="toggle">
					<input
						type="checkbox"
						checked={data.prefs.showInternalNames}
						disabled={busy}
						on:change={async (e) => {
							await save({ showInternalNames: e.currentTarget.checked });
							// The settings layout reads the preference: take it up at once.
							await invalidateAll();
						}}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
		</div>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Account</h4>
				<span class="src">km_users.password_hash, km_users.readonly</span>
			</div>
		</div>

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Password</span></div>
				{#if data.passwordState === 'allowed'}
					<div class="desc">At least {PASSWORD_MIN} characters.</div>
				{:else if data.passwordState === 'forbidden'}
					<div class="desc">An administrator changes this password.</div>
				{:else}
					<div class="desc">This password is changed in Traccar.</div>
				{/if}
			</div>
			{#if data.passwordState === 'allowed'}
				<form class="set-ctl pw-form" on:submit|preventDefault={changePassword}>
					<!-- lets a password manager file the new password under this account -->
					<input
						type="text"
						name="username"
						autocomplete="username"
						value={data.username}
						hidden
						readonly
					/>
					<input
						class="pw-input"
						type="password"
						autocomplete="current-password"
						placeholder="Current password"
						aria-label="Current password"
						required
						bind:value={currentPassword}
					/>
					<input
						class="pw-input"
						type="password"
						autocomplete="new-password"
						placeholder="New password"
						aria-label="New password"
						required
						bind:value={newPassword}
					/>
					<input
						class="pw-input"
						type="password"
						autocomplete="new-password"
						placeholder="Repeat new password"
						aria-label="Repeat new password"
						required
						bind:value={repeatPassword}
					/>
					<button class="btn btn-run" type="submit" disabled={pwBusy}>Change password</button>
					{#if pwResult}
						<div class="pw-result" class:bad={!pwResult.ok} role="status">{pwResult.text}</div>
					{/if}
				</form>
			{/if}
		</div>
	</div>
</div>

<style>
	/* The rows picker needs more than the 220px control column: it holds chips. */
	@media (min-width: 1024px) {
		.set-row.rows-row {
			grid-template-columns: 1fr minmax(220px, 26rem);
		}
	}
	/* The settings control column is a fixed width: the row's controls fill it. */
	.set-ctl .km-select {
		width: 100%;
	}
	.km-select:disabled {
		opacity: 0.6;
	}

	.pw-input {
		width: 100%;
		box-sizing: border-box;
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		padding: 7px 9px;
		font-size: 13px;
	}

	.pw-input:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.pw-result {
		font-size: 12px;
		color: var(--km-text-muted);
	}

	.pw-result.bad {
		color: var(--km-warn-soft);
	}
</style>
