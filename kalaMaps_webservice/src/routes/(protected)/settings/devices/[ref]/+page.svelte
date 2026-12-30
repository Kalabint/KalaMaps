<!--
  The settings of one device: its head, the user's look of it and the values it sends.
  Each part is a component that takes its data from here.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import { LiveData, followDevice } from '$lib/stores/shared';
	import { cardOpen, isMapPath } from '$lib/stores/cardDismissed';
	import { deviceInfo, loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import { parseDeviceRefKey } from '$lib/deviceRef';
	import { apiFetch, agoSeconds } from '$lib/utils/settingsPage';
	import { deviceCss, setOwnColors, swatches } from '$lib/utils/deviceColor';
	import { categoryIcon, withLook, type DeviceLook } from '$lib/utils/deviceLooks';
	import { DEFAULT_POSITION_ITEMS, deviceCardKeys, type UserPrefs } from '$lib/userPrefs';
	import {
		buildCardRows,
		mergeKnown,
		readValue,
		OWN_KEYS,
		type CardSource,
		type Known
	} from '$lib/utils/deviceCardRows';
	import { statusText } from '$lib/utils/deviceStatus';
	import { watchParked } from '$lib/utils/parkedState.svelte';
	import DeviceDetails from '$lib/components/devices/DeviceDetails.svelte';
	import DeviceHead from './DeviceHead.svelte';
	import DeviceLookPart from './DeviceLookPart.svelte';
	import DeviceValues from './DeviceValues.svelte';

	let { data } = $props();

	let ref = $derived(data.ref);
	let target = $derived(parseDeviceRefKey(ref)!);
	let now = $state(Date.now());

	// ── Saving: what is chosen and not yet read back, so that a second tap builds on the first ──
	type Patch = Partial<Pick<UserPrefs, 'deviceLooks' | 'mainDevice' | 'positionItems'>>;
	let draft = $state.raw<Patch>({});
	let errorMsg = $state('');
	let mine = $derived({ ...data.prefs, ...draft });
	let look = $derived(mine.deviceLooks[ref] ?? {});
	let unsaved = 0;
	let saving = Promise.resolve();
	/** One write at a time, in the order tapped; apiFetch reads the page's data again. */
	function save(patch: Patch): void {
		draft = { ...draft, ...patch };
		unsaved++;
		saving = saving.then(async () => {
			try {
				errorMsg = (await apiFetch('PUT', '/api/user/prefs', patch)).message;
			} catch {
				// Not stored: the switch goes back to what is.
				errorMsg = 'Could not reach the server.';
			}
			if (--unsaved === 0) draft = {};
		});
	}
	const setLook = (change: Partial<DeviceLook>) =>
		save({ deviceLooks: withLook(mine.deviceLooks, ref, change) });

	// ── The device ──
	let listed = $derived(
		(data.authorizedDevices ?? []).find(
			(d) => d.serverId === target.serverId && d.id === target.deviceId
		)
	);
	let name = $derived(listed?.name ?? `Device ${target.deviceId}`);
	let position = $derived($LiveData.positions[ref]);
	let info = $derived($deviceInfo.byDevice[ref] ?? null);
	let status = $derived(
		info
			? statusText(info, now)
			: listed?.lastFixtime
				? `Last fix ${agoSeconds((now - Date.parse(listed.lastFixtime)) / 1000)}`
				: ''
	);

	let autoIcon = $derived(categoryIcon(listed?.category));
	// The automatic colour follows the order of the whole list, as on the map.
	let dot = $derived.by(() => {
		listDevices(data.authorizedDevices ?? [], data.prefs, true);
		setOwnColors(mine.deviceLooks);
		return { css: deviceCss(target), choices: swatches(target, look.color) };
	});

	// ── Its values ──
	const parked = watchParked(
		() => ref,
		() => position,
		() => now
	);
	let since = $derived(parked.stand ? (parked.stand.parked?.since ?? null) : undefined);
	let seen: { ref: string; known: Known } | null = null;
	/** What it has sent: the stored fixes of late, then each live position. */
	let known = $derived.by(() => {
		const at = seen?.ref === ref ? seen : (seen = { ref, known: data.values });
		if (position) at.known = mergeKnown(at.known, position.fixes ?? [position]);
		return at.known;
	});
	let shownKeys = $derived(deviceCardKeys(mine, ref));
	let commonKeys = $derived(deviceCardKeys(mine, null));
	let own = $derived(look.positionItems !== undefined);
	/** A value the newest fix does not have carries its age. */
	let reports = $derived.by(() => {
		const entries = Object.entries(known);
		const source: CardSource = {
			position: { attributes: Object.fromEntries(entries.map(([k, v]) => [k, v.value])) },
			info,
			parked: since,
			now
		};
		const has = new Map(Object.entries(source.position!.attributes!));
		const newest = Math.max(0, ...entries.map(([, v]) => v.at));
		const keys = [...new Set([...OWN_KEYS, ...entries.map(([k]) => k)])];
		return new Map(
			keys.map((key) => {
				const r = readValue(key, has, source);
				if (!r) return [key, ''];
				const at = r.at ?? (known[key]?.at < newest ? known[key].at : undefined);
				return [key, at === undefined ? r.value : `${r.value} (${agoSeconds((now - at) / 1000)})`];
			})
		);
	});
	let rows = $derived(buildCardRows(shownKeys, { position, info, parked: since, now }));

	function choose(keys: string[]): void {
		const positionItems = keys.join(',');
		if (own) setLook({ positionItems });
		else save({ positionItems });
	}

	// ── The way to the map: with this device chosen, and the view as it was left ──
	let mapHref = $state('/map');
	afterNavigate(({ from }) => {
		if (from?.url && isMapPath(from.url.pathname)) mapHref = from.url.pathname + from.url.search;
	});
	let toMap = false;
	const choosing = () => (toMap = true);
	beforeNavigate((nav) => {
		if (nav.type === 'popstate') toMap = true;
	});
	onDestroy(() => {
		if (typeof window === 'undefined' || !toMap || !isMapPath(window.location.pathname)) return;
		followDevice.set(ref);
		cardOpen.show();
	});

	onMount(() => {
		openTRCWebSocket();
		void loadDeviceDetails();
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
</script>

<svelte:head>
	<title>KalaMaps - {name}</title>
</svelte:head>

<div class="settings-content">
	<DeviceHead
		{name}
		colour={dot.css}
		icon={look.icon ?? autoIcon}
		{status}
		{mapHref}
		onmap={choosing}
	/>

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<DeviceLookPart
		{look}
		choices={dot.choices}
		{autoIcon}
		main={mine.mainDevice === ref}
		onlook={setLook}
		onmain={() => save({ mainDevice: mine.mainDevice === ref ? null : ref })}
	/>
	{#key ref}
		<DeviceValues
			chosen={shownKeys}
			common={commonKeys}
			{reports}
			{rows}
			{own}
			isDefault={commonKeys.join() === DEFAULT_POSITION_ITEMS}
			onchoose={choose}
			onscope={(mineOnly) =>
				mineOnly !== own && setLook({ positionItems: mineOnly ? shownKeys.join(',') : undefined })}
			ondefault={() => save({ positionItems: '' })}
		/>
	{/key}
	<div class="blk" data-testid="device-details">
		<div class="blk-head">
			<div class="lhs"><h4>Details</h4></div>
		</div>
		{#key ref}
			<DeviceDetails
				serverId={target.serverId}
				deviceId={target.deviceId}
				values={data.details.values}
				edited={data.details.edited}
				synced={data.details.source === 'traccar'}
				canEdit={data.canEdit}
			/>
		{/key}
	</div>
</div>
