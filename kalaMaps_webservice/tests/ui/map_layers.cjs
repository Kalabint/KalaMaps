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
const { BASE, DEVICE_IDS, run, sql, sleep, newestDrive, tripEnds, cameraSettled } = require('./harness.cjs');

/** The map's one darkening layer (darkening.ts): both overlays ask it, neither draws its own. */
const DARKEN = 'map-darkening';
/** FADE.ms in src/lib/utils/fade.ts. */
const FADE_MS = 400;
const BASELINE = path.join(__dirname, 'map_layers.baseline.json');
/** The track cloud's deck layer (buildTrackPointsConfig). */
const CLOUD = 'device-tracks-mvt';
const TRACKS_BOX = '.layers-panel [data-layer="tracks"] input';
/**
 * The overlays: their row, the MapLibre layer that marks them on, the prefix
 * of their style layers, their controls (none for Fog of war: its tuner is dev-only),
 * and the page each replaced.
 */
const FOG = { name: 'fog', label: 'Fog of war', mark: DARKEN, prefix: [DARKEN, 'fog-'], controls: null, old: '/statistics/fog' };
const HEAT = { name: 'heat', label: 'Heatmap', mark: DARKEN, prefix: [DARKEN, 'trackheat'], controls: '.heat-controls', old: '/statistics/heat' };
const boxOf = (t) => `.layers-panel [data-layer="${t.name}"] input`;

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
		// deck moves its group on the next styledata, which needs a render frame:
		// under load that is 0.2 s to over 1 s. Poll until it has moved.
		const read = () => (typeof m.getLayersOrder === 'function' ? m.getLayersOrder() : [...m.style._order]);
		for (let i = 0; i < 100 && read().at(-1) !== 'deck-layer-group-last'; i++)
			await new Promise((r) => setTimeout(r, 100));
		const order = read();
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

/** In the page: the ids of the style layers whose id starts with prefix. */
const toolLayers = (prefixes) =>
	window.__kalaMap
		.getStyle()
		.layers.filter((l) => prefixes.some((p) => l.id.startsWith(p)))
		.map((l) => l.id);

/** Opens /map at the device's newest drive's start, zoom 13, flat, once the camera rests; false without a drive. */
async function openAtDrive(page, check, id, layers) {
	const d = await newestDrive(page, id);
	const ends = d && (await tripEnds(page, d));
	if (!check(!!ends, `device ${id}: a drive to stand on`)) return false;
	const at = ends.first;
	const q = `longitude=${at.lng}&latitude=${at.lat}&zoom=13&pitch=0&bearing=0`;
	await openMap(page, layers ? `${q}&layers=${layers}` : q);
	await cameraSettled(page);
	return true;
}

async function openLayersPanel(page) {
	await page.click('[aria-label="Toggle layers"]');
	await page.waitForSelector(TRACKS_BOX);
}

/** In the page: records the mark layer's evaluated background-opacity on every render (maplibre's own transition value, not its target). */
function recordVeil(mark) {
	const m = window.__kalaMap;
	const rec = (window.__veil = { t0: performance.now(), s: [] });
	m.on('render', () => {
		const l = m.style._layers[mark];
		if (!l) return;
		rec.s.push([Math.round(performance.now() - rec.t0), l.paint.get('background-opacity')]);
	});
}

/** The veil/dim fades in when its row goes on: the opacity per frame rises over FADE.ms instead of starting at its target. */
async function veilFade(page, check, id, t) {
	if (!(await openAtDrive(page, check, id))) return;
	await openLayersPanel(page);
	await page.evaluate(recordVeil, t.mark);
	await page.evaluate(() => (window.__veil.t0 = performance.now()));
	await page.click(boxOf(t));
	await page.waitForFunction((v) => window.__kalaMap.getLayer(v), { timeout: 15000 }, t.mark);
	const target = await page.evaluate((v) => window.__kalaMap.getPaintProperty(v, 'background-opacity'), t.mark);
	// Frames are slow under SwiftShader (hundreds of ms each), so wait for the last one rather than for a time.
	await page
		.waitForFunction((v) => window.__veil.s.length && window.__veil.s.at(-1)[1] === v, { timeout: 10000 }, target)
		.catch(() => {});
	const s = await page.evaluate(() => window.__veil.s);
	const first = s[0];
	const full = s.find(([, o]) => o === target);
	const ups = s.every(([, o], i) => i === 0 || o >= s[i - 1][1]);
	check(
		first && first[1] < target * 0.05 && full && ups,
		`device ${id}: ${t.label}, ${t.mark} starts at 0 and rises to ${target}, not at its target at once`,
		s.map(([ms, o]) => `${ms}ms:${(+o).toFixed(3)}`).join(' ')
	);
	check(
		full && first && full[0] - first[0] >= FADE_MS * 0.75,
		`device ${id}: ${t.label}, from first frame to full opacity takes the fade (>= ${FADE_MS * 0.75} ms)`,
		full && first ? `${full[0] - first[0]} ms` : '-'
	);
}

/** An overlay's row: ten rounds leave the style as it was; layers=, reload, and with Tracks on too. */
async function overlayRow(page, check, id, t) {
	const box = boxOf(t);
	if (!(await openAtDrive(page, check, id))) return;
	const cam0 = await page.evaluate(camera);
	const map0 = await page.evaluate(readMap);
	await openLayersPanel(page);

	let bad = null;
	for (let round = 1; round <= 10 && !bad; round++) {
		for (const on of [true, false]) {
			await page.click(box);
			const t0 = Date.now();
			if (on) await page.waitForFunction((v) => window.__kalaMap.getLayer(v), { timeout: 15000 }, t.mark).catch(() => {});
			else await sleep(500);
			const marked = (await page.evaluate(toolLayers, t.prefix)).includes(t.mark);
			if (on && Date.now() - t0 > 2000) console.log(`     ${t.mark} took ${Date.now() - t0} ms (round ${round})`);
			const param = await layersParam(page);
			if (marked !== on || param !== (on ? `${t.name},tracks` : null))
				bad = `round ${round} ${on ? 'on' : 'off'}: ${t.mark} ${marked ? 'there' : 'gone'}, layers=${param}`;
		}
	}
	check(!bad, `device ${id}: ${t.label}, ten rounds on and off, ${t.mark} and layers= follow the row`, bad ?? '');
	await cameraSettled(page);
	check(same(await page.evaluate(readMap), map0), `device ${id}: ${t.label}, layer ids, order and sources as before`);
	const cam1 = await page.evaluate(camera);
	check(
		cam1.every((v, i) => Math.abs(v - cam0[i]) < 1e-6),
		`device ${id}: ${t.label}, camera unmoved`,
		`${cam0.map((v) => v.toFixed(6))} -> ${cam1.map((v) => v.toFixed(6))}`
	);

	// On: its mark and a drawing layer, the controls under the row; the cloud still draws.
	await page.click(box);
	await sleep(3000);
	const on = await page.evaluate(toolLayers, t.prefix);
	check(on.includes(t.mark) && on.length > 1, `device ${id}: ${t.label}, ${t.mark} and its drawing layer while on`, on.join(' '));
	if (t.controls)
		check(
			(await page.$(`.layers-panel [data-layer="${t.name}"] ~ .lp-ctl ${t.controls}`)) !== null,
			`device ${id}: ${t.label}, the controls sit under the row`
		);
	else
		check(
			(await page.$('.lp-ctl .fog-tuner')) === null && (await page.$(`.layers-panel [data-layer="${t.name}"] ~ .lp-ctl`)) === null,
			`device ${id}: ${t.label}, nothing under the row (no tuning in production)`
		);
	check((await page.evaluate(deckLayerIds)).includes(CLOUD), `device ${id}: Tracks and ${t.label} both draw`);
	// A reload keeps it.
	await openMap(page);
	await openLayersPanel(page);
	check(
		(await page.$eval(box, (el) => el.checked)) && (await page.evaluate(toolLayers, t.prefix)).includes(t.mark),
		`device ${id}: a reload keeps ${t.label} on`,
		`layers=${await layersParam(page)}`
	);
	// Either one off leaves the other.
	await page.click(TRACKS_BOX);
	await sleep(500);
	check(
		(await page.evaluate(toolLayers, t.prefix)).includes(t.mark) && !(await page.evaluate(deckLayerIds)).includes(CLOUD),
		`device ${id}: Tracks off leaves ${t.label}`
	);
	await page.click(TRACKS_BOX);
	await page.click(box);
	await sleep(500);
	check(
		!(await page.evaluate(toolLayers, t.prefix)).length && (await page.evaluate(deckLayerIds)).includes(CLOUD),
		`device ${id}: ${t.label} off leaves the cloud and nothing of it`
	);
}

/** Heatmap, Fog of war and Tracks on together; each one switched off leaves the other two. */
async function threeOn(page, check, id) {
	if (!(await openAtDrive(page, check, id, 'fog,heat,tracks'))) return;
	await openLayersPanel(page);
	await page.waitForFunction((v) => window.__kalaMap.getLayer(v), { timeout: 15000 }, 'trackheat').catch(() => {});
	const state = () =>
		page.evaluate((cloud, dark) => {
			const ls = window.__kalaMap.getStyle().layers.map((l) => l.id);
			const overlay = window.__kalaMap._controls.find((c) => c._deck);
			const deck = overlay ? overlay._deck.props.layers.map((l) => l.id) : [];
			return {
				fog: ls.some((i) => i.startsWith('fog-')),
				heat: ls.includes('trackheat'),
				tracks: deck.includes(cloud),
				darkLayers: ls.filter((i) => i === dark).length,
				level: ls.includes(dark) ? window.__kalaMap.getPaintProperty(dark, 'background-opacity') : null
			};
		}, CLOUD, DARKEN);
	const all = await state();
	check(all.fog && all.heat && all.tracks, `device ${id}: Heatmap, Fog of war and Tracks all draw`, JSON.stringify(all));
	check(all.darkLayers === 1, `device ${id}: Fog of war and Heatmap together darken with one layer`, JSON.stringify(all));
	const level = all.level;
	for (const [name, sel] of [
		['fog', boxOf(FOG)],
		['heat', boxOf(HEAT)],
		['tracks', TRACKS_BOX]
	]) {
		await page.click(sel);
		await sleep(800);
		const s = await state();
		const others = ['fog', 'heat', 'tracks'].filter((k) => k !== name);
		check(
			!s[name] && others.every((k) => s[k]),
			`device ${id}: ${name} off leaves the other two`,
			JSON.stringify(s)
		);
		if (name !== 'tracks')
			check(
				s.darkLayers === 1 && s.level === level,
				`device ${id}: ${name} off keeps the other's darkening, one layer at ${level}`,
				JSON.stringify(s)
			);
		await page.click(sel);
		await sleep(800);
	}
}

/** In the page: the sum of r, g, b of the canvas pixel at (x, y) CSS px, read in a render (the drawing buffer is valid only there). */
function readPixel(x, y) {
	const m = window.__kalaMap;
	return new Promise((resolve) => {
		m.once('render', () => {
			const gl = m.painter.context.gl;
			const d = window.devicePixelRatio;
			const px = new Uint8Array(4);
			gl.readPixels(Math.round(x * d), gl.drawingBufferHeight - 1 - Math.round(y * d), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
			resolve(px[0] + px[1] + px[2]);
		});
		m.triggerRepaint();
	});
}

/** Open sea, no track in sight: the darkening alone, once per layers= set, as the brightness of one canvas pixel. */
async function seaBrightness(page, layers) {
	await openMap(page, `longitude=-30&latitude=30&zoom=5&pitch=0&bearing=0&layers=${layers}`);
	await cameraSettled(page);
	await sleep(2500);
	return page.evaluate(readPixel, 600, 400);
}

/** Fog and Heatmap together darken as much as the darker one alone, not twice; fast toggling leaves one layer or none. */
async function darkness(page, check) {
	const off = await seaBrightness(page, 'tracks');
	const fog = await seaBrightness(page, 'fog');
	const heat = await seaBrightness(page, 'heat');
	const both = await seaBrightness(page, 'fog,heat');
	const summary = `none ${off}, fog ${fog}, heat ${heat}, both ${both}`;
	check(fog < off && heat < off, 'each overlay alone darkens the sea', summary);
	check(Math.abs(both - Math.min(fog, heat)) <= 6, 'Fog of war and Heatmap together: the darker one alone, not twice', summary);

	await openMap(page, 'longitude=-30&latitude=30&zoom=5&pitch=0&bearing=0&layers=tracks');
	await openLayersPanel(page);
	const count = () => page.evaluate((d) => window.__kalaMap.getStyle().layers.filter((l) => l.id === d).length, DARKEN);
	for (const t of [FOG, HEAT]) {
		for (const n of [8, 9]) {
			for (let i = 0; i < n; i++) {
				await page.click(boxOf(t));
				await sleep(30);
			}
			await sleep(1200);
			check((await count()) === (n % 2), `${t.label}: ${n} quick clicks leave ${n % 2 ? 'one darkening layer' : 'none'}`, `${await count()}`);
		}
		await page.click(boxOf(t));
		await sleep(600);
		check((await count()) === 0, `${t.label}: off again leaves no darkening layer`);
	}
}

/** After Heatmap is switched off, panning sends no /api/heat request; while on, it does. */
async function heatQuietWhenOff(page, check, id) {
	if (!(await openAtDrive(page, check, id, 'heat,tracks'))) return;
	await openLayersPanel(page);
	const seen = [];
	const onRequest = (r) => r.url().includes('/api/heat') && seen.push(r.url());
	page.on('request', onRequest);
	const pan = async () => {
		for (const dx of [600, -600, 0, 0]) {
			await page.evaluate((x, y) => window.__kalaMap.panBy([x, y], { duration: 300 }), dx, dx ? 0 : 500);
			await sleep(1500);
		}
	};
	await pan();
	const whileOn = seen.length;
	check(whileOn > 0, `device ${id}: panning with Heatmap on asks /api/heat`, `${whileOn} requests`);
	await page.click(boxOf(HEAT));
	await sleep(1000);
	seen.length = 0;
	await pan();
	await page.evaluate(() => window.__kalaMap.panBy([0, -1000], { duration: 300 }));
	await sleep(2000);
	page.off('request', onRequest);
	check(seen.length === 0, `device ${id}: Heatmap off, panning sends no /api/heat request`, `${seen.length} requests`);
	// The tuning panel is dev-only and not there; the colour scale and loading line are.
	await page.click(boxOf(HEAT));
	await page.waitForSelector('.heat-controls');
	const ctl = await page.evaluate(() => ({
		scale: !!document.querySelector('.heat-controls .legend-bar'),
		loading: !!document.querySelector('.heat-controls .status-row'),
		tuning: !!document.querySelector('.lp-ctl .lh')
	}));
	check(ctl.scale && ctl.loading && !ctl.tuning, `device ${id}: Heatmap controls: colour scale and loading line, no tuning`, JSON.stringify(ctl));
}

/** A coverage-off device is sent by no overlay and no tile request, shown or not; select-none leaves no device in any URL. */
async function disabledNeverSent(page, check) {
	const off = new Set(
		sql('SELECT server_id, device_id FROM km_devices WHERE disabled')
			.toString()
			.split('\n')
			.filter(Boolean)
			.map((l) => l.replace('|', ':'))
	);
	if (!check(off.size > 0, 'a coverage-off device exists', [...off].join(' '))) return;
	const sent = [];
	const onRequest = (r) => {
		const u = r.url();
		if (!u.includes('/api/heat') && !u.includes('/api/v1/mvt')) return;
		const ids = new URL(u).searchParams.get('device_ids');
		if (ids) sent.push({ t: Date.now(), ids: ids.split(',') });
	};
	page.on('request', onRequest);
	const leaked = (from) => [...new Set(sent.filter((s) => s.t >= from).flatMap((s) => s.ids).filter((k) => off.has(k)))];
	const MASTER = '[aria-label="Tick or untick all devices shown"]';
	const cloudUrl = () => {
		const overlay = window.__kalaMap._controls.find((c) => c._deck);
		const l = overlay?._deck.props.layers.find((x) => x.id === 'device-tracks-mvt');
		return l ? String(l.props.data ?? '') : '';
	};

	await openMap(page, 'layers=heat,tracks');
	await page.waitForSelector(MASTER);
	check(sent.length > 0, 'default selection: overlays and tiles send device_ids', `${sent.length} requests`);
	check(leaked(0).length === 0, 'default selection: no coverage-off device in any request', leaked(0).join(' '));

	// Show the coverage-off devices if the viewer's pref hides them; their rows then list but cannot be ticked.
	const showAll = await page.$('.show-disabled input');
	if (showAll) await showAll.click();
	await sleep(1000);
	const rows = await page.$$eval('.device-item.coverage-off input[type=checkbox]', (els) => els.map((e) => e.disabled));
	check(rows.length > 0 && rows.every(Boolean), 'shown coverage-off rows have an unticked, disabled box', `${rows.length} rows`);

	// Master box: untick all, then tick all; neither sends a coverage-off device.
	let t = Date.now();
	for (const want of ['none', 'all']) {
		const checked = await page.$eval(MASTER, (el) => el.checked);
		if (want === 'none' && !checked) await page.click(MASTER); // indeterminate/none -> all, then none
		await page.click(MASTER);
		await sleep(2500);
		if (want === 'none') {
			const url = await page.evaluate(cloudUrl);
			check(!url.includes('device_ids='), 'select-none: no device in the tile URL', url.slice(0, 120));
			const left = await page.$$eval('.device-item .form-checkbox', (els) => els.filter((e) => e.checked).length);
			check(left === 0, 'select-none: every row unticked', `${left} ticked`);
		} else {
			const url = await page.evaluate(cloudUrl);
			const ids = (new URL(url.replace('{z}/{x}/{y}', '0/0/0')).searchParams.get('device_ids') ?? '').split(',');
			check(!ids.some((k) => off.has(k)), 'select-all: no coverage-off device in the tile URL', ids.join(','));
		}
		check(leaked(t).length === 0, `select-${want}: no coverage-off device in any request`, leaked(t).join(' '));
		t = Date.now();
	}
	page.off('request', onRequest);
}

/** A moved tool's old route is gone: 404, and not in the Statistics list. */
async function routeGone(page, check, t) {
	const status = await page.evaluate(async (p) => (await fetch(p)).status, t.old);
	check(status === 404, `${t.old} answers 404`, String(status));
	await page.goto(`${BASE}/statistics`, { waitUntil: 'networkidle2', timeout: 60000 });
	const listed = await page.evaluate((l) => document.body.innerText.includes(l), t.label);
	check(!listed, `${t.label} is not in the Statistics list`);
}

run(async ({ page, check }) => {
	if (RECORD) return record(page, check);
	await baseline(page, check);
	for (const id of DEVICE_IDS) await tracksRow(page, check, id);
	for (const t of [FOG, HEAT]) for (const id of DEVICE_IDS) await overlayRow(page, check, id, t);
	for (const t of [FOG, HEAT]) for (const id of DEVICE_IDS) await veilFade(page, check, id, t);
	for (const id of DEVICE_IDS) await threeOn(page, check, id);
	for (const id of DEVICE_IDS) await heatQuietWhenOff(page, check, id);
	await darkness(page, check);
	await disabledNeverSent(page, check);
	for (const t of [FOG, HEAT]) await routeGone(page, check, t);
});
