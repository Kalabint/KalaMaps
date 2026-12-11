<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { apiFetch } from '$lib/utils/settingsPage';
	import { parsePositionItems, type DeviceSecondaryField } from '$lib/userPrefs';
	import { KNOWN_POSITION_ITEMS } from '$lib/utils/deviceCardRows';

	export let data;

	let busy = false;
	let errorMsg = '';

	async function save(patch: Record<string, unknown>) {
		busy = true;
		const r = await apiFetch('PUT', '/api/user/prefs', patch);
		busy = false;
		errorMsg = r.message;
	}

	let positionItems = data.prefs.positionItems as string;
	/** Appends a known key to the field and saves, unless the list has it already. */
	function addItem(key: string) {
		if (parsePositionItems(positionItems).includes(key) && positionItems.trim()) return;
		positionItems = positionItems.trim() ? `${positionItems.trim()},${key}` : key;
		void save({ positionItems });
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
					class="pref-select"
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

		<div class="set-row">
			<div class="set-info">
				<div class="keyline"><span class="kkey">Device card rows</span></div>
				<div class="desc">
					Rows of the card that opens when a device is selected on the map, comma-separated, in
					order. A row shows only when the device reports it; any other key is read as a position
					field or attribute and shown raw. Empty restores the default.
				</div>
			</div>
			<div class="set-ctl">
				<input
					class="pw-input"
					type="text"
					aria-label="Device card rows"
					disabled={busy}
					bind:value={positionItems}
					on:change={() => save({ positionItems: positionItems.trim() })}
				/>
				<div class="chips">
					{#each KNOWN_POSITION_ITEMS as k (k.key)}
						<button type="button" class="chip" title={k.label} on:click={() => addItem(k.key)}
							>{k.key}</button
						>
					{/each}
				</div>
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
	.pref-select {
		width: 100%;
		background: rgba(255, 255, 255, 0.04);
		color: var(--km-text-strong);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		padding: 7px 9px;
		font-size: 13px;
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
		color: var(--km-text-dim);
	}

	.pw-result.bad {
		color: #d9be7e;
	}

	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 6px;
	}
	.chip {
		background: rgba(255, 255, 255, 0.04);
		color: var(--km-text-dim);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		padding: 2px 7px;
		font-size: 11px;
		cursor: pointer;
	}
	.chip:hover {
		color: var(--km-text-strong);
	}

	.pref-select:disabled {
		opacity: 0.6;
	}

	/* The native options popup does NOT inherit the control's translucent
	   backdrop — it renders on the UA default (white), which turned the light
	   text invisible. Options must carry their own solid colours. */
	.pref-select option {
		background: #1e1e1e;
		color: #eee;
	}
</style>
