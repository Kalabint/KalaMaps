#!/usr/bin/env node
// /map's layers against a running webservice. With no tool switched on the
// style holds what map_layers.baseline.json records (layer ids, the full layer
// order with deck's custom layer, source ids); each overlay's row then toggles
// without leaving anything behind. One block per tool as it lands.
// Usage: node tests/ui/map_layers.cjs [base]            check
//        node tests/ui/map_layers.cjs --record [base]   rewrite the baseline
const fs = require('fs');
const path = require('path');

const RECORD = process.argv.includes('--record');
// harness.cjs reads the base URL from argv[2].
if (RECORD) process.argv.splice(process.argv.indexOf('--record'), 1);
const { BASE, DEVICE_IDS, run, sleep, newestDrive, tripEnds, cameraSettled } = require('./harness.cjs');

const BASELINE = path.join(__dirname, 'map_layers.baseline.json');
/** The track cloud's deck layer (buildTrackPointsConfig). */
const CLOUD = 'device-tracks-mvt';
const TRACKS_BOX = '.layers-panel [data-layer="tracks"] input';
const FOG_BOX = '.layers-panel [data-layer="fog"] input';
/** Fog of war's MapLibre veil (fogLayer.ts VEIL). */
const VEIL = 'fog-veil';

/** In the page: the map's layers and sources. */
function readMap() {
	const m = window.__kalaMap;
	const style = m.getStyle();
	return {
		styleLayers: style.layers.map((l) => l.id),
		layerOrder: typeof m.getLayersOrder === 'function' ? m.getLayersOrder() : [...m.style._order],
		sources: Object.keys(style.sources).sort()
	};
}

/** In the page: the ids of the layers deck draws (MapboxOverlay is a map control). */
function deckLayerIds() {
	const overlay = window.__kalaMap._controls.find((c) => c._deck);
	return overlay ? overlay._deck.props.layers.map((l) => l.id) : [];
}

function camera() {
	const m = window.__kalaMap;
	const c = m.getCenter();
	return [c.lng, c.lat, m.getZoom(), m.getPitch(), m.getBearing()];
}

const layersParam = (page) =>
	page.evaluate(() => new URLSearchParams(location.search).get('layers'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Loads (or reloads) /map and waits for the style, then for deck and the first tiles. */
async function openMap(page, query) {
	if (query === undefined) await page.reload({ waitUntil: 'networkidle2', timeout: 60000 });
	else await page.goto(`${BASE}/map${query ? `?${query}` : ''}`, { waitUntil: 'networkidle2', timeout: 60000 });
	await page.waitForFunction(() => window.__kalaMap?.isStyleLoaded(), { timeout: 60000, polling: 500 });
	await sleep(3000);
}

async function record(page, check) {
	await openMap(page, '');
	const rec = await page.evaluate(readMap);
	fs.writeFileSync(BASELINE, JSON.stringify(rec, null, '\t') + '\n');
	check(
		true,
		`recorded ${BASELINE}`,
		`${rec.styleLayers.length} style layers, ${rec.layerOrder.length} in order, ${rec.sources.length} sources`
	);
}

/** No tool on: the record, the order rule, and the chrome D16 to D18 leave. */
async function baseline(page, check) {
	const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
	await openMap(page, '');
	const now = await page.evaluate(readMap);
	check(same(now.styleLayers, base.styleLayers), 'baseline: style layer ids', `${now.styleLayers.length}`);
	check(same(now.layerOrder, base.layerOrder), 'baseline: layer order', `ends ${now.layerOrder.at(-1)}`);
	check(same(now.sources, base.sources), 'baseline: source ids', now.sources.join(' '));

	// A tool adds its MapLibre layers plainly; deck moves its own group back to
	// the end on the next style change, so the tool's layer ends up below it.
	const tail = await page.evaluate(async () => {
		const m = window.__kalaMap;
		m.addLayer({ id: 'km-test-tool', type: 'background', paint: { 'background-opacity': 0 } });
		await new Promise((r) => setTimeout(r, 1000));
		const order = typeof m.getLayersOrder === 'function' ? m.getLayersOrder() : [...m.style._order];
		m.removeLayer('km-test-tool');
		return order.slice(-2);
	});
	check(
		same(tail, ['km-test-tool', 'deck-layer-group-last']),
		'a MapLibre layer added after deck lands below its group',
		tail.join(' < ')
	);

	const chrome = await page.evaluate(() => {
		const range = document.querySelector('.panel-container .tr-dates');
		const list = document.querySelector('.panel-container .device-panel');
		return {
			topInput: document.querySelector('.top-bar input') !== null,
			dates: document.querySelector('[aria-label="Toggle dates"]') !== null,
			layers: document.querySelector('[aria-label="Toggle layers"]') !== null,
			search: list?.querySelector('input[type="search"]') != null,
			rangeAbove: !!range && !!list && !!(range.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)
		};
	});
	check(!chrome.topInput && !chrome.dates, 'top bar: no search field, no dates button');
	check(chrome.layers, 'top bar: a Layers button');
	check(chrome.search && chrome.rangeAbove, 'device panel: searchable, the date range above the list');
}

/** The Tracks row, on the device's newest drive: ten rounds, then a reload each way. */
async function tracksRow(page, check, id) {
	const d = await newestDrive(page, id);
	const ends = d && (await tripEnds(page, d));
	if (!check(!!ends, `device ${id}: a drive to stand on`)) return;
	const at = ends.first;
	await openMap(page, `longitude=${at.lng}&latitude=${at.lat}&zoom=13&pitch=0&bearing=0`);
	await cameraSettled(page);
	const cam0 = await page.evaluate(camera);
	const map0 = await page.evaluate(readMap);
	await page.click('[aria-label="Toggle layers"]');
	await page.waitForSelector(TRACKS_BOX);

	let bad = null;
	for (let round = 1; round <= 10 && !bad; round++) {
		for (const on of [false, true]) {
			await page.click(TRACKS_BOX);
			await sleep(300);
			const drawn = (await page.evaluate(deckLayerIds)).includes(CLOUD);
			const param = await layersParam(page);
			// On is the default, which leaves no key; off is an empty value.
			if (drawn !== on || param !== (on ? null : ''))
				bad = `round ${round} ${on ? 'on' : 'off'}: cloud ${drawn ? 'drawn' : 'gone'}, layers=${param}`;
		}
	}
	check(!bad, `device ${id}: ten rounds off and on, the cloud and layers= follow the row`, bad ?? '');
	await cameraSettled(page);
	check(same(await page.evaluate(readMap), map0), `device ${id}: layer ids, order and sources as before`);
	const cam1 = await page.evaluate(camera);
	check(
		cam1.every((v, i) => Math.abs(v - cam0[i]) < 1e-6),
		`device ${id}: camera unmoved`,
		`${cam0.map((v) => v.toFixed(6))} -> ${cam1.map((v) => v.toFixed(6))}`
	);

	for (const on of [false, true]) {
		await page.click(TRACKS_BOX);
		await sleep(300);
		await openMap(page);
		await page.click('[aria-label="Toggle layers"]');
		await page.waitForSelector(TRACKS_BOX);
		const box = await page.$eval(TRACKS_BOX, (el) => el.checked);
		const drawn = (await page.evaluate(deckLayerIds)).includes(CLOUD);
		check(
			box === on && drawn === on,
			`device ${id}: a reload keeps the cloud ${on ? 'on' : 'off'}`,
			`layers=${await layersParam(page)}`
		);
	}
}

const fogLayers = () =>
	window.__kalaMap.getStyle().layers.filter((l) => l.id.startsWith('fog-')).map((l) => l.id);

/** Fog of war row: ten rounds leave the style as it was; layers=, reload, and with Tracks on too. */
async function fogRow(page, check, id) {
	const d = await newestDrive(page, id);
	const ends = d && (await tripEnds(page, d));
	if (!check(!!ends, `device ${id}: a drive to stand on`)) return;
	const at = ends.first;
	await openMap(page, `longitude=${at.lng}&latitude=${at.lat}&zoom=13&pitch=0&bearing=0`);
	await cameraSettled(page);
	const cam0 = await page.evaluate(camera);
	const map0 = await page.evaluate(readMap);
	await page.click('[aria-label="Toggle layers"]');
	await page.waitForSelector(FOG_BOX);

	let bad = null;
	for (let round = 1; round <= 10 && !bad; round++) {
		for (const on of [true, false]) {
			await page.click(FOG_BOX);
			const t0 = Date.now();
			if (on) await page.waitForFunction((v) => window.__kalaMap.getLayer(v), { timeout: 15000 }, VEIL).catch(() => {});
			else await sleep(500);
			const veil = (await page.evaluate(fogLayers)).includes(VEIL);
			if (on && Date.now() - t0 > 2000) console.log(`     veil took ${Date.now() - t0} ms (round ${round})`);
			const param = await layersParam(page);
			if (veil !== on || param !== (on ? 'fog,tracks' : null))
				bad = `round ${round} ${on ? 'on' : 'off'}: veil ${veil ? 'there' : 'gone'}, layers=${param}`;
		}
	}
	check(!bad, `device ${id}: ten rounds on and off, the veil and layers= follow the row`, bad ?? '');
	await cameraSettled(page);
	check(same(await page.evaluate(readMap), map0), `device ${id}: layer ids, order and sources as before`);
	const cam1 = await page.evaluate(camera);
	check(
		cam1.every((v, i) => Math.abs(v - cam0[i]) < 1e-6),
		`device ${id}: camera unmoved`,
		`${cam0.map((v) => v.toFixed(6))} -> ${cam1.map((v) => v.toFixed(6))}`
	);

	// On: the veil, a fog heatmap layer and the tuning under the row; the cloud still draws.
	await page.click(FOG_BOX);
	await sleep(3000);
	const on = await page.evaluate(fogLayers);
	check(on.includes(VEIL) && on.length > 1, `device ${id}: veil and heatmap layer while on`, on.join(' '));
	check(
		(await page.$('.layers-panel [data-layer="fog"] ~ .lp-ctl .fog-tuner')) !== null,
		`device ${id}: the tuning sits under the row`
	);
	check((await page.evaluate(deckLayerIds)).includes(CLOUD), `device ${id}: Tracks and Fog of war both draw`);
	// A reload keeps it.
	await openMap(page);
	await page.click('[aria-label="Toggle layers"]');
	await page.waitForSelector(FOG_BOX);
	check(
		(await page.$eval(FOG_BOX, (el) => el.checked)) && (await page.evaluate(fogLayers)).includes(VEIL),
		`device ${id}: a reload keeps Fog of war on`,
		`layers=${await layersParam(page)}`
	);
	// Either one off leaves the other.
	await page.click(TRACKS_BOX);
	await sleep(500);
	check(
		(await page.evaluate(fogLayers)).includes(VEIL) && !(await page.evaluate(deckLayerIds)).includes(CLOUD),
		`device ${id}: Tracks off leaves the fog`
	);
	await page.click(TRACKS_BOX);
	await page.click(FOG_BOX);
	await sleep(500);
	check(
		!(await page.evaluate(fogLayers)).length && (await page.evaluate(deckLayerIds)).includes(CLOUD),
		`device ${id}: Fog of war off leaves the cloud and nothing of the fog`
	);
}

/** The old route is gone: 404, and not in the Statistics list. */
async function fogRouteGone(page, check) {
	const status = await page.evaluate(async () => (await fetch('/statistics/fog')).status);
	check(status === 404, '/statistics/fog answers 404', String(status));
	await page.goto(`${BASE}/statistics`, { waitUntil: 'networkidle2', timeout: 60000 });
	const listed = await page.evaluate(() => document.body.innerText.includes('Fog of war'));
	check(!listed, 'Fog of war is not in the Statistics list');
}

run(async ({ page, check }) => {
	if (RECORD) return record(page, check);
	await baseline(page, check);
	for (const id of DEVICE_IDS) await tracksRow(page, check, id);
	for (const id of DEVICE_IDS) await fogRow(page, check, id);
	await fogRouteGone(page, check);
});
