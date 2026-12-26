#!/usr/bin/env node
// /map's layers against a running webservice. With no tool switched on the
// style holds what map_layers.baseline.json records (layer ids, the full layer
// order with deck's custom layer, source ids); each overlay's row then toggles
// without leaving anything behind. One block per tool as it lands. Switching
// off fades a layer out over FADE.ms before it goes, so an off is read once
// that has happened.
// Usage: node tests/ui/map_layers.cjs [base]            check
//        node tests/ui/map_layers.cjs --record [base]   rewrite the baseline
//        KM_ONLY=legends [KM_SHOTS=dir] node tests/ui/map_layers.cjs [base]   the legend stack alone
const fs = require('fs');
const path = require('path');

const RECORD = process.argv.includes('--record');
// harness.cjs reads the base URL from argv[2].
if (RECORD) process.argv.splice(process.argv.indexOf('--record'), 1);
const { BASE, DEVICE_IDS, run, sql, sleep, newestDrive, tripEnds, tripQuery, cameraSettled, traceOpacity, fadeOutOf, fadeCheck } = require('./harness.cjs');

/** The map's one darkening layer (darkening.ts): both overlays ask it, neither draws its own. */
const DARKEN = 'map-darkening';
/** FADE.ms in src/lib/utils/fade.ts. */
const FADE_MS = 400;
const BASELINE = path.join(__dirname, 'map_layers.baseline.json');
/** The track cloud's deck layer (buildTrackPointsConfig). */
const CLOUD = 'device-tracks-mvt';
const TRACKS_BOX = '.layers-panel [data-layer="tracks"] input';
/**
 * The overlays: their row, the MapLibre layer that marks them on (or the deck
 * layer, for one that draws with deck only), the prefix of their style layers,
 * their controls (none for Fog of war: its tuner is dev-only), and the page each replaced.
 */
const FOG = { name: 'fog', label: 'Fog of war', mark: DARKEN, prefix: [DARKEN, 'fog-'], controls: null, old: '/statistics/fog', fade: [{ name: 'fog heatmap', style: 'fog-' }] };
const HEAT = { name: 'heat', label: 'Heatmap', mark: DARKEN, prefix: [DARKEN, 'trackheat'], controls: '.heat-controls', old: '/statistics/heat', fade: [{ name: 'heat raster', style: 'trackheat' }, { name: 'darkening', style: DARKEN }] };
const TRAFFIC = { name: 'traffic', label: 'Traffic map', deck: 'h3-heatmap', prefix: [], controls: '.traffic-controls', old: '/statistics/heatmap', fade: [{ name: 'cells', deck: 'h3-heatmap' }] };
const OVERLAYS = [FOG, HEAT, TRAFFIC];
/** Travel-time is a mode, not an overlay: its row, its deck layers (cells, origin pin) and the routes it replaced. */
const TRAVEL = { name: 'travel', label: 'Travel-time', cells: 'reachability', origin: 'reachability-origin', controls: '.tt-controls', gone: ['/statistics/travel-time', '/travel-time'] };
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

	// Off: the cloud's opacity steps down over the fade, then it leaves deck's list.
	await page.evaluate(traceOpacity, [{ name: 'cloud', deck: CLOUD }]);
	await page.click(TRACKS_BOX);
	await waitDeck(page, CLOUD, false);
	// The frame without it.
	await sleep(500);
	const f = fadeOutOf(await page.evaluate(() => window.__trace), 'cloud', 1);
	fadeCheck(check, `device ${id}: Tracks off, the cloud fades out over the fade, then goes`, f, FADE_MS);
	await page.click(TRACKS_BOX);
	await waitDeck(page, CLOUD, true);

	let bad = null;
	for (let round = 1; round <= 10 && !bad; round++) {
		for (const on of [false, true]) {
			await page.click(TRACKS_BOX);
			await waitDeck(page, CLOUD, on);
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
		await waitDeck(page, CLOUD, on);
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

/** Resolves once deck's list holds the layer `id` (or no longer does), or after 5 s. */
function waitDeck(page, id, there) {
	return page
		.waitForFunction(
			(v, w) => (window.__kalaMap._controls.find((c) => c._deck)?._deck.props.layers.some((l) => l.id === v) ?? false) === w,
			{ timeout: 5000 },
			id,
			there
		)
		.catch(() => {});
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

/**
 * Switched off, the overlay's layers fade out: each watched layer's opacity per
 * frame steps down from where it was, then the layer goes, and nothing of the
 * overlay is left in the style, its sources or deck.
 */
async function fadeOut(page, check, id, t) {
	const all0 = await (async () => {
		if (!(await openAtDrive(page, check, id))) return null;
		return page.evaluate(readAll);
	})();
	if (!all0) return;
	await openMap(page, `${await page.evaluate(() => location.search.slice(1))}&layers=${t.name},tracks`);
	await cameraSettled(page);
	await openLayersPanel(page);
	await waitMarked(page, t);
	await sleep(2500);
	const full = await page.evaluate((w) => {
		const m = window.__kalaMap;
		const out = {};
		for (const x of w) {
			if (x.deck) {
				const l = m._controls.find((c) => c._deck)._deck.props.layers.find((y) => y.id === x.deck);
				out[x.name] = l ? l.props.opacity ** (1 / 2.2) : null;
			} else {
				const l = m.getStyle().layers.find((y) => y.id.startsWith(x.style));
				out[x.name] = l ? m.style._layers[l.id].paint.get(`${l.type}-opacity`) : null;
			}
		}
		return out;
	}, t.fade);
	await page.evaluate(traceOpacity, t.fade);
	await page.click(boxOf(t));
	await waitMarked(page, t, false);
	await sleep(800);
	const trace = await page.evaluate(() => window.__trace);
	for (const w of t.fade) {
		const label = `device ${id}: ${t.label} off, ${w.name} fades out from ${full[w.name]} over the fade, then goes`;
		if (check(full[w.name] > 0, `${label}: drawn before`, String(full[w.name]))) fadeCheck(check, label, fadeOutOf(trace, w.name, full[w.name]), FADE_MS);
	}
	const all1 = await page.evaluate(readAll);
	check(
		same(all1.styleLayers, all0.styleLayers) && same(all1.sources, all0.sources) && same(all1.deck, all0.deck),
		`device ${id}: ${t.label} off, after the fade the style, sources and deck layers are as with it never on`,
		`${all1.styleLayers.length - all0.styleLayers.length} layers, ${all1.sources.length - all0.sources.length} sources, deck ${all1.deck.join(' ')}`
	);
}

/** Gaps between the clicks of a burst, 0-200 ms. */
const BURST_GAPS = [0, 37, 150, 200, 90, 10, 180, 60, 120, 0];

/** Bursts of on/off clicks 0-200 ms apart that end off leave the style, sources, deck layers and handlers (click too) as before. */
async function bursts(page, check, id, t) {
	if (!(await openAtDrive(page, check, id))) return;
	await openLayersPanel(page);
	const snap = async () => ({ ...(await page.evaluate(readAll)), clicks: await page.evaluate(clickHandlers) });
	const all0 = await snap();
	let bad = null;
	for (let round = 1; round <= 3 && !bad; round++) {
		for (let i = 0; i < BURST_GAPS.length; i++) {
			await page.click(boxOf(t));
			await sleep(BURST_GAPS[(i + round) % BURST_GAPS.length]);
		}
		await sleep(FADE_MS + 1200);
		const all = await snap();
		if (!same(all, all0)) bad = `round ${round}: ${JSON.stringify(all0)} -> ${JSON.stringify(all)}`;
	}
	check(!bad, `device ${id}: ${t.label}, three bursts of ${BURST_GAPS.length} clicks 0-200 ms apart, ending off, leave everything as before`, bad ?? '');
}

/** Whether the overlay is on the map: its deck layer, else its mark among the style layers. */
async function marked(page, t) {
	return t.deck ? (await page.evaluate(deckLayerIds)).includes(t.deck) : (await page.evaluate(toolLayers, t.prefix)).includes(t.mark);
}
const markOf = (t) => t.deck ?? t.mark;

/** Resolves once the overlay is on the map (or, `on` false, gone from it after its fade), or after 15 s. */
function waitMarked(page, t, on = true) {
	return (t.deck
		? page.waitForFunction((v, w) => (window.__kalaMap._controls.find((c) => c._deck)?._deck.props.layers.some((l) => l.id === v) ?? false) === w, { timeout: 15000 }, t.deck, on)
		: page.waitForFunction((v, w) => !!window.__kalaMap.getLayer(v) === w, { timeout: 15000 }, t.mark, on)
	).catch(() => {});
}

/** In the page: the map's style plus the ids of deck's layers and the map's camera handlers. */
function readAll() {
	const m = window.__kalaMap;
	const overlay = m._controls.find((c) => c._deck);
	const style = m.getStyle();
	return {
		styleLayers: style.layers.map((l) => l.id),
		sources: Object.keys(style.sources).sort(),
		deck: overlay ? overlay._deck.props.layers.map((l) => l.id) : [],
		handlers: ['moveend', 'zoomend', 'movestart'].map((e) => (m._listeners[e] ?? []).length)
	};
}

/** An overlay's row: ten rounds leave the style as it was; layers=, reload, and with Tracks on too. */
async function overlayRow(page, check, id, t) {
	const box = boxOf(t);
	if (!(await openAtDrive(page, check, id))) return;
	const cam0 = await page.evaluate(camera);
	const map0 = await page.evaluate(readMap);
	const all0 = await page.evaluate(readAll);
	await openLayersPanel(page);

	let bad = null;
	for (let round = 1; round <= 10 && !bad; round++) {
		for (const on of [true, false]) {
			await page.click(box);
			const t0 = Date.now();
			await waitMarked(page, t, on);
			const there = await marked(page, t);
			if (on && Date.now() - t0 > 2000) console.log(`     ${markOf(t)} took ${Date.now() - t0} ms (round ${round})`);
			const param = await layersParam(page);
			// The key is written sorted.
			if (there !== on || param !== (on ? [t.name, 'tracks'].sort().join(',') : null))
				bad = `round ${round} ${on ? 'on' : 'off'}: ${markOf(t)} ${there ? 'there' : 'gone'}, layers=${param}`;
		}
	}
	check(!bad, `device ${id}: ${t.label}, ten rounds on and off, ${markOf(t)} and layers= follow the row`, bad ?? '');
	await cameraSettled(page);
	check(same(await page.evaluate(readMap), map0), `device ${id}: ${t.label}, layer ids, order and sources as before`);
	const all1 = await page.evaluate(readAll);
	check(
		same(all1.deck, all0.deck) && same(all1.handlers, all0.handlers),
		`device ${id}: ${t.label}, deck layers and the map's moveend/zoomend/movestart handlers as before`,
		`${all0.deck.join(' ')} ${all0.handlers} -> ${all1.deck.join(' ')} ${all1.handlers}`
	);
	const cam1 = await page.evaluate(camera);
	check(
		cam1.every((v, i) => Math.abs(v - cam0[i]) < 1e-6),
		`device ${id}: ${t.label}, camera unmoved`,
		`${cam0.map((v) => v.toFixed(6))} -> ${cam1.map((v) => v.toFixed(6))}`
	);

	// On: its mark and a drawing layer, the controls under the row; the cloud still draws.
	await page.click(box);
	await sleep(3000);
	if (t.deck) {
		await page.waitForFunction(cellCount, { timeout: 30000, polling: 500 }, t.deck).catch(() => {});
		const n = await page.evaluate(cellCount, t.deck);
		check(n > 0, `device ${id}: ${t.label}, ${t.deck} draws cells while on`, `${n} cells in the viewport's tiles`);
	} else {
		const on = await page.evaluate(toolLayers, t.prefix);
		check(on.includes(t.mark) && on.length > 1, `device ${id}: ${t.label}, ${t.mark} and its drawing layer while on`, on.join(' '));
	}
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
	await waitMarked(page, t);
	check(
		(await page.$eval(box, (el) => el.checked)) && (await marked(page, t)),
		`device ${id}: a reload keeps ${t.label} on`,
		`layers=${await layersParam(page)}`
	);
	// Either one off leaves the other.
	await page.click(TRACKS_BOX);
	await waitDeck(page, CLOUD, false);
	check((await marked(page, t)) && !(await page.evaluate(deckLayerIds)).includes(CLOUD), `device ${id}: Tracks off leaves ${t.label}`);
	await page.click(TRACKS_BOX);
	await page.click(box);
	await waitMarked(page, t, false);
	await sleep(300);
	check(
		!(await page.evaluate(toolLayers, t.prefix)).length && !(await marked(page, t)) && (await page.evaluate(deckLayerIds)).includes(CLOUD),
		`device ${id}: ${t.label} off leaves the cloud and nothing of it`
	);
}

/** In the page: the cells the deck layer `id` holds in its selected tiles. */
function cellCount(id) {
	const overlay = window.__kalaMap._controls.find((c) => c._deck);
	const l = overlay?._deck.layerManager.getLayers().find((x) => x.id === id);
	const tiles = l?.state?.tileset?.selectedTiles ?? [];
	return tiles.reduce((n, t) => n + (Array.isArray(t.content) ? t.content.length : 0), 0);
}

/** Heatmap, Fog of war, Traffic map and Tracks on together; each one switched off leaves the others. */
async function allOn(page, check, id) {
	if (!(await openAtDrive(page, check, id, 'fog,heat,tracks,traffic'))) return;
	await openLayersPanel(page);
	await page.waitForFunction((v) => window.__kalaMap.getLayer(v), { timeout: 15000 }, 'trackheat').catch(() => {});
	const state = () =>
		page.evaluate((cloud, dark, cells) => {
			const ls = window.__kalaMap.getStyle().layers.map((l) => l.id);
			const overlay = window.__kalaMap._controls.find((c) => c._deck);
			const deck = overlay ? overlay._deck.props.layers.map((l) => l.id) : [];
			return {
				fog: ls.some((i) => i.startsWith('fog-')),
				heat: ls.includes('trackheat'),
				traffic: deck.includes(cells),
				tracks: deck.includes(cloud),
				darkLayers: ls.filter((i) => i === dark).length,
				level: ls.includes(dark) ? window.__kalaMap.getPaintProperty(dark, 'background-opacity') : null,
				// Deck's order: the cells above the cloud, the live trail above both.
				order: ['device-tracks-mvt', cells, 'live-track-scatterplot-layer'].map((i) => deck.indexOf(i))
			};
		}, CLOUD, DARKEN, TRAFFIC.deck);
	const all = await state();
	const KEYS = ['fog', 'heat', 'traffic', 'tracks'];
	check(KEYS.every((k) => all[k]), `device ${id}: Heatmap, Fog of war, Traffic map and Tracks all draw`, JSON.stringify(all));
	check(all.darkLayers === 1, `device ${id}: all on, the map darkens with one layer`, JSON.stringify(all));
	const [cloudAt, cellsAt, liveAt] = all.order;
	check(cloudAt < cellsAt && cellsAt < liveAt, `device ${id}: deck order cloud < cells < live trail`, all.order.join(' < '));
	const level = all.level;
	for (const [name, sel] of [
		['fog', boxOf(FOG)],
		['heat', boxOf(HEAT)],
		['traffic', boxOf(TRAFFIC)],
		['tracks', TRACKS_BOX]
	]) {
		await page.click(sel);
		await sleep(800);
		// The cloud stays in deck's list, drawn on unpickable, until its fade has ended (a frame can take over a second).
		if (name === 'tracks') await waitDeck(page, CLOUD, false);
		// Fog of war off uncovers the darkening: at 0 for one drawn frame, then to the
		// level, and a frame here can take over a second.
		if (name !== 'tracks')
			await page
				.waitForFunction((d, l) => window.__kalaMap.getLayer(d) && window.__kalaMap.getPaintProperty(d, 'background-opacity') === l, { timeout: 5000 }, DARKEN, level)
				.catch(() => {});
		const s = await state();
		const others = KEYS.filter((k) => k !== name);
		check(!s[name] && others.every((k) => s[k]), `device ${id}: ${name} off leaves the others`, JSON.stringify(s));
		if (name !== 'tracks')
			check(s.darkLayers === 1 && s.level === level, `device ${id}: ${name} off keeps the darkening, one layer at ${level}`, JSON.stringify(s));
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
		scale: !!document.querySelector('[data-legend="heat"] .lg-bar'),
		loading: !!document.querySelector('.heat-controls .status-row'),
		tuning: !!document.querySelector('.lp-ctl .lh')
	}));
	check(ctl.scale && ctl.loading && !ctl.tuning, `device ${id}: Heatmap: colour scale in the map's legend stack, loading line in its controls, no tuning`, JSON.stringify(ctl));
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

/** In the page: a point (page px) over a cell of the deck layer `id`, from a grid clear of the sidebar and the cards, and 60 px from `avoid`; null if none. */
function findCell(id, avoid) {
	const m = window.__kalaMap;
	const deck = m._controls.find((c) => c._deck)._deck;
	const r = m.getContainer().getBoundingClientRect();
	for (let y = 220; y < r.height - 160; y += 30)
		for (let x = 520; x < r.width - 420; x += 30) {
			if (avoid && Math.hypot(x + r.left - avoid.x, y + r.top - avoid.y) < 60) continue;
			const info = deck.pickObject({ x, y, radius: 0, layerIds: [id] });
			if (info?.object?.h3_index) return { x: x + r.left, y: y + r.top, h3: info.object.h3_index };
		}
	return null;
}

const cards = (page) =>
	page.evaluate(() => ({
		pinned: document.querySelectorAll('.cell-card.pinned').length,
		hover: document.querySelectorAll('.cell-card:not(.pinned)').length,
		trip: document.querySelector('.pr-panel') !== null,
		markers: document.querySelectorAll('.maplibregl-marker').length
	}));

/** Traffic map's cells: hover shows a card, a click pins one and opens no trip; with routing on the cells answer nothing and the click is the route's. */
async function cellClick(page, check, id) {
	if (!(await openAtDrive(page, check, id, 'tracks,traffic'))) return;
	await page.waitForFunction(cellCount, { timeout: 30000, polling: 500 }, TRAFFIC.deck).catch(() => {});
	await sleep(1500);
	const at = await page.evaluate(findCell, TRAFFIC.deck);
	if (!check(!!at, `device ${id}: a cell on screen to point at`)) return;
	const trips = [];
	const onRequest = (r) => r.url().includes('/api/trip-replay/') && trips.push(r.url());
	page.on('request', onRequest);

	await page.mouse.move(at.x, at.y);
	await page.waitForSelector('.cell-card', { timeout: 5000 }).catch(() => {});
	check((await cards(page)).hover === 1, `device ${id}: hovering a cell shows its card`, at.h3);
	// Let the card and its windrose settle: under SwiftShader a frame in the press outlasts the 5000 ms tap window.
	await sleep(1500);
	// A press whose frame outlasts the tap window is no click: press again, as a user would (the presses are named).
	let presses = 0;
	while (presses < 3 && !(await page.$('.cell-card.pinned'))) {
		presses++;
		await page.mouse.click(at.x, at.y);
		await page.waitForSelector('.cell-card.pinned', { timeout: 5000 }).catch(() => {});
	}
	await sleep(1500);
	let c = await cards(page);
	check(c.pinned === 1 && !c.trip && trips.length === 0, `device ${id}: a click on a cell pins its card and opens no trip card`, JSON.stringify({ ...c, trips: trips.length, presses }));
	await page.mouse.click(at.x, at.y);
	// Like the pin above: a frame can take over a second under SwiftShader, and the later checks start from this state.
	await page.waitForFunction(() => !document.querySelector('.cell-card.pinned'), { timeout: 5000 }).catch(() => {});
	await sleep(800);
	check((await cards(page)).pinned === 0, `device ${id}: a second click on the cell unpins it`);

	// Routing holds the click: no hover card, no pin, the press is the route's start pin.
	await page.click('[aria-label="Toggle routing"]');
	await sleep(800);
	await page.mouse.move(at.x + 3, at.y + 3);
	await page.mouse.move(at.x, at.y);
	await sleep(1000);
	const before = await cards(page);
	check(before.hover === 0, `device ${id}: routing on, hovering the cell shows no card`, JSON.stringify(before));
	await page.mouse.click(at.x, at.y);
	await sleep(1500);
	c = await cards(page);
	check(c.pinned === 0 && c.markers === before.markers + 1 && !c.trip && trips.length === 0, `device ${id}: routing on, a click on the cell pins nothing and sets the route's start`, JSON.stringify({ before, after: c }));
	// Off again, a cell away from the start pin (a DOM marker that takes its own clicks) pins.
	await page.click('[aria-label="Toggle routing"]');
	await sleep(800);
	const other = await page.evaluate(findCell, TRAFFIC.deck, at);
	if (other) {
		await page.mouse.move(other.x, other.y);
		await sleep(1500);
		await page.mouse.click(other.x, other.y);
		await page.waitForSelector('.cell-card.pinned', { timeout: 5000 }).catch(() => {});
	}
	check(!!other && (await cards(page)).pinned === 1, `device ${id}: routing off again, a click on a cell pins it`);
	page.off('request', onRequest);
}

/** Traffic map's quick toggling leaves the deck layer only on an odd count, and the camera handlers as they were; off, panning asks no cells. */
async function trafficQuick(page, check, id) {
	if (!(await openAtDrive(page, check, id))) return;
	await openLayersPanel(page);
	const all0 = await page.evaluate(readAll);
	for (const n of [8, 9]) {
		for (let i = 0; i < n; i++) {
			await page.click(boxOf(TRAFFIC));
			await sleep(30);
		}
		await sleep(1200);
		const on = await marked(page, TRAFFIC);
		const all = await page.evaluate(readAll);
		// On: its moveend and zoomend prefetch handlers, one each.
		const want = n % 2 ? [all0.handlers[0] + 1, all0.handlers[1] + 1, all0.handlers[2]] : all0.handlers;
		const handlersOk = same(all.handlers, want);
		check(on === (n % 2 === 1) && handlersOk, `device ${id}: Traffic map, ${n} quick clicks leave ${n % 2 ? 'the layer' : 'nothing'}`, `${on} ${all0.handlers} -> ${all.handlers}`);
	}
	await page.click(boxOf(TRAFFIC));
	await sleep(800);
	check(same(await page.evaluate(readAll), all0), `device ${id}: Traffic map off again, style, deck layers and handlers as at the start`);
	const seen = [];
	const onRequest = (r) => r.url().includes('/api/h3-cells') && seen.push(r.url());
	page.on('request', onRequest);
	for (const dx of [600, -600]) {
		await page.evaluate((x) => window.__kalaMap.panBy([x, 0], { duration: 300 }), dx);
		await sleep(1500);
	}
	page.off('request', onRequest);
	check(seen.length === 0, `device ${id}: Traffic map off, panning asks no /api/h3-cells`, `${seen.length} requests`);
}

/** In the page: the map's click handlers (a mode's click is one of them). */
const clickHandlers = () => (window.__kalaMap._listeners.click ?? []).length;

/**
 * In the page: the point nearest the camera centre whose topmost element is the map canvas itself, so a click there is the empty map's:
 * not a live device marker (a phone and a car stand at the centre when their drive is the newest), the sidebar, a card or the legend.
 * Null if the grid has none.
 */
function emptyMapPoint() {
	const m = window.__kalaMap;
	const r = m.getContainer().getBoundingClientRect();
	const c = m.project(m.getCenter());
	let best = null;
	for (let dy = -240; dy <= 240; dy += 20)
		for (let dx = -240; dx <= 240; dx += 20) {
			const x = r.left + c.x + dx;
			const y = r.top + c.y + dy;
			if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
			const hit = document.elementFromPoint(x, y);
			if (!hit || hit.tagName !== 'CANVAS' || !m.getContainer().contains(hit)) continue;
			const d = Math.hypot(dx, dy);
			if (!best || d < best.d) best = { x, y, d };
		}
	return best && { x: best.x, y: best.y };
}

/** In the page: the cells the Travel-time layer holds, 0 when it is not in deck's list. */
const reachCells = (id) => {
	const overlay = window.__kalaMap._controls.find((c) => c._deck);
	const l = overlay?._deck.props.layers.find((x) => x.id === id);
	return l ? l.props.data.length : 0;
};

/** Travel-time: a mode on the map. Its row, a click on the empty map, routing taking the click, ten rounds, quick toggling, a reload. */
async function travelTime(page, check, id) {
	const T = TRAVEL;
	const box = boxOf(T);
	if (!(await openAtDrive(page, check, id))) return;
	const requests = [];
	const onRequest = (r) => r.url().includes('/api/reachability') && requests.push(r.url());
	page.on('request', onRequest);
	const cam0 = await page.evaluate(camera);
	const map0 = await page.evaluate(readMap);
	const all0 = await page.evaluate(readAll);
	const clicks0 = await page.evaluate(clickHandlers);
	await openLayersPanel(page);

	// Ten rounds: the row writes layers=, its controls show and go, the click handler comes and goes.
	let bad = null;
	for (let round = 1; round <= 10 && !bad; round++) {
		for (const on of [true, false]) {
			await page.click(box);
			// Off, its cleanup (the click handler) runs once its layers have faded.
			await sleep(on ? 300 : FADE_MS + 300);
			const ctl = (await page.$(`.layers-panel [data-layer="${T.name}"] ~ .lp-ctl ${T.controls}`)) !== null;
			const param = await layersParam(page);
			const handlers = await page.evaluate(clickHandlers);
			if (ctl !== on || (param ?? '').split(',').includes(T.name) !== on || handlers !== clicks0 + (on ? 1 : 0))
				bad = `round ${round} ${on ? 'on' : 'off'}: controls ${ctl}, layers=${param}, click handlers ${handlers}`;
		}
	}
	check(!bad, `device ${id}: ${T.label}, ten rounds on and off, controls, layers= and the click handler follow the row`, bad ?? '');
	await cameraSettled(page);
	check(same(await page.evaluate(readMap), map0), `device ${id}: ${T.label}, layer ids, order and sources as before`);
	check(same(await page.evaluate(readAll), all0), `device ${id}: ${T.label}, deck layers and the map's moveend/zoomend/movestart handlers as before`);
	const cam1 = await page.evaluate(camera);
	check(
		cam1.every((v, i) => Math.abs(v - cam0[i]) < 1e-6),
		`device ${id}: ${T.label}, camera unmoved`,
		`${cam0.map((v) => v.toFixed(6))} -> ${cam1.map((v) => v.toFixed(6))}`
	);
	check(requests.length === 0, `device ${id}: ${T.label}, on and off alone send no request`, `${requests.length}`);

	// On: a click on the empty map sends one request and draws the cells and the pin.
	await page.click(box);
	await sleep(500);
	const at = await page.evaluate(emptyMapPoint);
	if (!check(!!at, `device ${id}: ${T.label}, an empty map point to click`)) return page.off('request', onRequest);
	const markers0 = (await cards(page)).markers;
	await page.mouse.click(at.x, at.y);
	await page.waitForFunction(reachCells, { timeout: 90000, polling: 500 }, T.cells).catch(() => {});
	const n = await page.evaluate(reachCells, T.cells);
	const pin = (await page.evaluate(deckLayerIds)).includes(T.origin);
	check(requests.length === 1 && n > 0 && pin, `device ${id}: ${T.label}, a click on the empty map sends one request and draws cells and the origin pin`, `${requests.length} request(s), ${n} cells`);
	const c1 = await cards(page);
	check(!c1.trip && c1.markers === markers0, `device ${id}: ${T.label}, the click opens no trip card and sets no route point`);
	const budget = await page.$eval(`${T.controls} input[type=range]`, (el) => el.value);
	check(budget === '20', `device ${id}: ${T.label}, the time budget control reads 20 min`, budget);

	// Routing takes the click: the cells fade out and go, the row is unticked, the click is the route's start.
	// Their own opacity (0.75) is the full one; a fade-in still running is let finish first.
	await sleep(3000);
	const cellsFull = await page.evaluate(
		(v) => (window.__kalaMap._controls.find((c) => c._deck)._deck.props.layers.find((l) => l.id === v)?.props.opacity ?? 0) ** (1 / 2.2),
		T.cells
	);
	await page.evaluate(traceOpacity, [{ name: 'cells', deck: T.cells }]);
	await page.click('[aria-label="Toggle routing"]');
	await waitDeck(page, T.cells, false);
	await sleep(600);
	const fc = fadeOutOf(await page.evaluate(() => window.__trace), 'cells', cellsFull);
	fadeCheck(check, `device ${id}: ${T.label}, its cells fade out from ${cellsFull} over the fade, then go`, fc, FADE_MS);
	const drawn = (await page.evaluate(deckLayerIds)).filter((l) => l === T.cells || l === T.origin);
	// Routing closes the Layers panel.
	await openLayersPanel(page);
	const ticked = await page.$eval(box, (el) => el.checked);
	const param = await layersParam(page);
	check(
		drawn.length === 0 && ticked === false && !(param ?? '').split(',').includes(T.name) && (await page.evaluate(clickHandlers)) === clicks0,
		`device ${id}: ${T.label}, routing on removes the cells and the pin, unticks the row, drops the click handler`,
		`${drawn.join(' ')} ticked=${ticked} layers=${param}`
	);
	requests.length = 0;
	const before = await cards(page);
	await page.mouse.click(at.x, at.y);
	await sleep(1500);
	const after = await cards(page);
	check(after.markers === before.markers + 1 && requests.length === 0, `device ${id}: ${T.label} off, a click sets a route endpoint and asks no flood`, JSON.stringify({ before, after, requests: requests.length }));
	// The other way: Travel-time on turns routing off (the panel is open from the check above).
	await page.click(box);
	await sleep(500);
	const routingActive = await page.$eval('[aria-label="Toggle routing"]', (el) => el.classList.contains('active'));
	check(!routingActive && (await page.$eval(box, (el) => el.checked)), `device ${id}: ${T.label} on turns routing off`);
	await page.click(box);
	await sleep(500);

	// Quick toggling: the handler and the mode are there only on an odd count.
	// The route click above left its own state (a route pin, a map click handler): the baseline is taken here.
	const clicks1 = await page.evaluate(clickHandlers);
	const all1 = await page.evaluate(readAll);
	for (const k of [8, 9]) {
		for (let i = 0; i < k; i++) {
			await page.click(box);
			await sleep(30);
		}
		await sleep(1200);
		const handlers = await page.evaluate(clickHandlers);
		const ctl = (await page.$(T.controls)) !== null;
		check(handlers === clicks1 + (k % 2) && ctl === (k % 2 === 1), `device ${id}: ${T.label}, ${k} quick clicks leave ${k % 2 ? 'the mode on' : 'nothing'}`, `click handlers ${clicks1} -> ${handlers}, controls ${ctl}`);
	}
	await page.click(box);
	await sleep(500);
	check(same(await page.evaluate(readAll), all1) && (await page.evaluate(clickHandlers)) === clicks1, `device ${id}: ${T.label} off again, deck layers and handlers as at the start`);
	// Off, a click on the map sends nothing.
	requests.length = 0;
	await page.mouse.click(at.x, at.y);
	await sleep(1500);
	check(requests.length === 0, `device ${id}: ${T.label} off, a click on the map asks no flood`, `${requests.length}`);

	// A reload keeps it, and the click works there.
	await openMap(page, `longitude=${cam0[0]}&latitude=${cam0[1]}&zoom=13&pitch=0&bearing=0&layers=tracks,${T.name}`);
	await cameraSettled(page);
	requests.length = 0;
	const at2 = await page.evaluate(emptyMapPoint);
	if (check(!!at2, `device ${id}: ${T.label}, after a reload an empty map point to click`)) {
		await page.mouse.click(at2.x, at2.y);
		await page.waitForFunction(reachCells, { timeout: 90000, polling: 500 }, T.cells).catch(() => {});
		check(requests.length === 1 && (await page.evaluate(reachCells, T.cells)) > 0, `device ${id}: ${T.label}, layers= restores the mode: a click draws cells`, `${requests.length} request(s)`);
	}
	page.off('request', onRequest);
}

/** In the page: the legend stack's cards (layer, title text, box) and the bottom menu's top edge. */
function legendState() {
	const menu = [...document.querySelectorAll('.bottom-menu')]
		.map((e) => e.getBoundingClientRect())
		.find((r) => r.height > 0);
	return {
		cards: [...document.querySelectorAll('[data-testid="legend-stack"] .map-legend')].map((e) => ({
			layer: e.dataset.legend,
			labels: e.querySelector('.lg-labels').textContent.replace(/\s+/g, ' ').trim(),
			title: e.querySelector('.lg-title').textContent.replace(/\s+/g, ' ').trim(),
			box: e.getBoundingClientRect().toJSON(),
			events: getComputedStyle(e.parentElement).pointerEvents
		})),
		menuTop: menu ? menu.top : innerHeight
	};
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The map's one legend stack: a titled card per colour scale that is on, none overlapping, above the bottom menu on a phone. */
async function legendStack(page, check, id, where) {
	const tag = `device ${id}, ${where}`;
	const ON = [
		['heat', 'Heatmap', 'Tracks per pixel'],
		['traffic', 'Traffic map', 'Speed P50 (km/h)'],
		['travel', 'Travel-time', 'Travel time (minutes)']
	];
	if (!(await openAtDrive(page, check, id, 'tracks,heat,traffic,travel'))) return;
	await sleep(1500);
	const at = await page.evaluate(emptyMapPoint);
	if (!check(!!at, `${tag}: an empty map point to click for Travel-time`)) return;
	await page.mouse.click(at.x, at.y);
	await page.waitForFunction(reachCells, { timeout: 90000, polling: 500 }, TRAVEL.cells).catch(() => {});
	await page.waitForSelector('[data-legend="travel"]', { timeout: 10000 }).catch(() => {});
	// A card that arrives fades in while the others slide up to make room (MapLegendStack):
	// the boxes are read once that is over.
	await page
		.waitForFunction(() => !document.querySelector('[data-testid="legend-stack"]')?.getAnimations({ subtree: true }).length, { timeout: 30000 })
		.catch(() => {});
	let st = await page.evaluate(legendState);
	check(
		st.cards.map((c) => c.layer).join() === 'heat,traffic,travel',
		`${tag}: one legend per enabled layer, in Layers-panel order`,
		st.cards.map((c) => c.layer).join()
	);
	for (const [name, label, what] of ON) {
		const c = st.cards.find((x) => x.layer === name);
		check(!!c && c.title.includes(label) && c.title.includes(what), `${tag}: ${label} legend is titled with its layer and what it measures`, c?.title ?? 'missing');
	}
	const pairs = [];
	for (let i = 0; i < st.cards.length; i++)
		for (let j = i + 1; j < st.cards.length; j++)
			if (overlaps(st.cards[i].box, st.cards[j].box)) pairs.push(`${st.cards[i].layer}/${st.cards[j].layer}`);
	check(pairs.length === 0, `${tag}: legend boxes do not overlap each other`, pairs.join() || st.cards.map((c) => `${c.layer} ${Math.round(c.box.top)}-${Math.round(c.box.bottom)}`).join(' '));
	check(st.cards.every((c) => c.events === 'none'), `${tag}: the legend stack is click-through`);
	const low = Math.max(...st.cards.map((c) => c.box.bottom));
	// Desktop has no bottom menu: its legends sit 64 px up, clear of the sidebar column (MapShell's rule).
	if (where === 'phone')
		check(low <= st.menuTop, `${tag}: legends end above the bottom menu`, `lowest edge ${Math.round(low)} px, menu top ${Math.round(st.menuTop)} px`);
	if (process.env.KM_SHOTS) await page.screenshot({ path: path.join(process.env.KM_SHOTS, `legends-${where}.png`) });

	// Panel open: the legends stay, and the heat bar is not in its controls any more.
	await openLayersPanel(page);
	await sleep(500);
	const open = await page.evaluate(legendState);
	check(open.cards.length === 3, `${tag}: the legends stay with the Layers panel open`, `${open.cards.length}`);
	// The colour mode renames the Traffic legend.
	const titles = [];
	const maxes = [];
	for (const mode of ['Braking', 'Density']) {
		await page.evaluate((m) => [...document.querySelectorAll('.traffic-controls button')].find((b) => b.textContent.trim() === m)?.click(), mode);
		await sleep(600);
		const c = (await page.evaluate(legendState)).cards.find((x) => x.layer === 'traffic');
		titles.push(c?.title ?? '');
		maxes.push(c?.labels ?? '');
	}
	check(
		titles[0].includes('Traffic map') && titles[0].includes('Braking') && titles[1].includes('Density') && titles[0] !== titles[1],
		`${tag}: switching the Traffic map's colour mode renames its legend`,
		titles.join(' | ')
	);
	check(maxes[0] !== maxes[1] && maxes[1].includes('1000+'), `${tag}: the Traffic legend's labels follow the colour mode`, maxes.join(' | '));

	// Unticking a layer takes its legend off and leaves the others; ticking it brings it back.
	const ids = async () => (await page.evaluate(legendState)).cards.map((c) => c.layer).join();
	for (const [name, label] of [['heat', 'Heatmap'], ['traffic', 'Traffic map'], ['travel', 'Travel-time']]) {
		await page.$eval(boxOf({ name }), (e) => e.scrollIntoView({ block: 'center' }));
		await page.click(boxOf({ name }));
		// The fade runs on frames, and a frame can take over a second here.
		await page.waitForFunction((n) => !document.querySelector(`[data-legend="${n}"]`), { timeout: 8000 }, name).catch(() => {});
		const rest = ['heat', 'traffic', 'travel'].filter((n) => n !== name).join();
		const off = await ids();
		check(off === rest, `${tag}: ${label} unticked, its legend is gone and the others stay`, off);
		await page.$eval(boxOf({ name }), (e) => e.scrollIntoView({ block: 'center' }));
		await page.click(boxOf({ name }));
		await sleep(FADE_MS + 400);
		if (name === 'travel') {
			// Its cells went with the mode: a click on the empty map brings them, and the legend with them.
			// On a phone the open panel covers the map: close it for the click, then open it again.
			const closed = !(await page.evaluate(emptyMapPoint));
			if (closed) await page.click('[aria-label="Toggle layers"]');
			await sleep(600);
			const pt = await page.evaluate(emptyMapPoint);
			if (pt) await page.mouse.click(pt.x, pt.y);
			await page.waitForSelector('[data-legend="travel"]', { timeout: 60000 }).catch(() => {});
			if (closed) await openLayersPanel(page);
		}
		const back = await ids();
		check(back.split(',').includes(name) && back.split(',').length === 3, `${tag}: ${label} ticked again, its legend is back`, back);
	}
}

/** The live trail is the last of deck's layers, over the cloud, a tool's cells and a point route (the standing rule: live on top). */
async function liveOnTop(page, check, id) {
	const d = await newestDrive(page, id);
	if (!check(!!d, `device ${id}: a drive to open as a point route`)) return;
	await openMap(page, `${tripQuery(d)}&layers=tracks,traffic`);
	const ids = () => page.evaluate(deckLayerIds);
	await page.waitForFunction(() => window.__kalaMap._controls.find((c) => c._deck)?._deck.props.layers.some((l) => l.id === 'point-route-core'), { timeout: 60000, polling: 500 }).catch(() => {});
	const deck = await ids();
	const live = 'live-track-scatterplot-layer';
	// The trail is two layers: the drawn points, and over them those still queued.
	const trail = [live, 'live-track-pending-scatterplot-layer'];
	const at = (i) => deck.indexOf(i);
	check(
		[CLOUD, TRAFFIC.deck, 'point-route-core', live].every((i) => at(i) >= 0),
		`device ${id}: Tracks, the Traffic map, a point route and the live trail are all in deck`,
		deck.join(' ')
	);
	check(deck.slice(-trail.length).join() === trail.join(), `device ${id}: the live trail is last in deck`, deck.join(' < '));
	check(at(CLOUD) < at(TRAFFIC.deck) && at(TRAFFIC.deck) < at('point-route-core'), `device ${id}: below it the order stays cloud < cells < point route`, deck.join(' < '));
}

/** A moved tool's old route is gone: 404, and not in the Statistics list. */
async function routeGone(page, check, t) {
	for (const old of t.gone ?? [t.old]) {
		const status = await page.evaluate(async (p) => (await fetch(p)).status, old);
		check(status === 404, `${old} answers 404`, String(status));
	}
	await page.goto(`${BASE}/statistics`, { waitUntil: 'networkidle2', timeout: 60000 });
	const listed = await page.evaluate((l) => document.body.innerText.includes(l), t.label);
	check(!listed, `${t.label} is not in the Statistics list`);
}

/** Desktop, then a phone, the legend stack with all three scales on. */
async function legends(page, check) {
	await legendStack(page, check, DEVICE_IDS[0], 'desktop');
	await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
	await legendStack(page, check, DEVICE_IDS[0], 'phone');
	await page.setViewport({ width: 1440, height: 900 });
}

run(async ({ page, check }) => {
	if (RECORD) return record(page, check);
	if (process.env.KM_ONLY === 'legends') return legends(page, check);
	await baseline(page, check);
	for (const id of DEVICE_IDS) await tracksRow(page, check, id);
	for (const t of OVERLAYS) for (const id of DEVICE_IDS) await overlayRow(page, check, id, t);
	for (const t of [FOG, HEAT]) for (const id of DEVICE_IDS) await veilFade(page, check, id, t);
	for (const t of OVERLAYS) for (const id of DEVICE_IDS) await fadeOut(page, check, id, t);
	for (const t of [...OVERLAYS, TRAVEL]) for (const id of DEVICE_IDS) await bursts(page, check, id, t);
	for (const id of DEVICE_IDS) await allOn(page, check, id);
	for (const id of DEVICE_IDS) await liveOnTop(page, check, id);
	for (const id of DEVICE_IDS) await heatQuietWhenOff(page, check, id);
	for (const id of DEVICE_IDS) await cellClick(page, check, id);
	for (const id of DEVICE_IDS) await trafficQuick(page, check, id);
	for (const id of DEVICE_IDS) await travelTime(page, check, id);
	await legends(page, check);
	await darkness(page, check);
	await disabledNeverSent(page, check);
	for (const t of [...OVERLAYS, TRAVEL]) await routeGone(page, check, t);
	// Far past the harness's default: each block reloads the map, and a loaded machine takes seconds for that.
}, { sessionMinutes: 120 });
