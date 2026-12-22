#!/usr/bin/env node
// Photographs and measures the pages and states of the web app, for comparing
// two runs with theme_compare.cjs. Per state: <state>.png and <state>.json
// (computed colours per element signature, contrast, svelte classes on screen).
// Read only towards the app: every non-GET request is blocked except READ_POSTS,
// and a state that needs a POST's answer gets a made-up one that never reaches
// the server. The live relay is replaced (liveShim), so live states replay a
// recorded drive. Opening a public share counts as a visit on that link.
// Usage: NODE_PATH=<dir holding puppeteer-core> node tests/ui/theme_snapshot.cjs <base> <outdir>
//          [--theme dark|bright|auto-light|auto-dark] [--only <state>[*][,..]] [--shard i/n]
//          [--fixtures <dir>]   API answers: recorded there when missing, served from there after,
//                               so two runs see the same data (the server-rendered part stays live).
//                               The page's clock starts at the recording's time (clock.json), so
//                               what depends on a fix's age looks the same days later
//        node tests/ui/theme_snapshot.cjs --coverage <outdir>   components seen over all states there
// KM_CSS=<rules> adds a style to every page: a changed colour the comparison must report.
// The share's track and the tables' newest fixes are fixed answers: live ones differ per run.
// (mints a km_sessions row as harness.cjs does; at most three shards at once)
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const flag = (name) => {
	const i = argv.indexOf(name);
	return i < 0 ? null : argv.splice(i, 2)[1];
};
const theme = flag('--theme');
const fixtures = flag('--fixtures');
const only = flag('--only')?.split(',');
const [shard, shards] = (flag('--shard') ?? '1/1').split('/').map(Number);
const coverageOnly = argv[0] === '--coverage';
const OUT = argv[1];
if (!OUT) {
	console.error('usage: theme_snapshot.cjs <base> <outdir> [options] | --coverage <outdir>');
	process.exit(2);
}

/** POSTs that only read: the pages need their answers. */
const READ_POSTS = ['/api/route-stats', '/api/route-eta', '/api/route-cells', '/api/groove'];
const DESKTOP = { width: 1600, height: 900 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const SRC = path.join(__dirname, '../../src');

// ── Coverage ────────────────────────────────────────────────────────────────

/** svelte's own class hash: of the file's path from the project root (compiler cssHash). */
function svelteHash(str) {
	let h = 5381;
	for (let i = str.length; i--; ) h = ((h << 5) - h) ^ str.charCodeAt(i);
	return `svelte-${(h >>> 0).toString(36)}`;
}

/** Components without a style block carry no class: a selector of their own markup proves them. */
const MARKERS = {
	'lib/components/BottomDock.svelte': '.bottom-dock',
	'lib/components/DeviceMultiSelect.svelte': '.dms',
	'lib/components/map/DatePanel.svelte': '.date-panel',
	'lib/components/map/DevicePanel.svelte': '.device-panel',
	'lib/components/map/MapShell.svelte': '.map-container',
	'lib/components/stats/StatsMenuSheet.svelte': '.menu-sheet .menu-head',
	'lib/components/stats/DeviceTag.svelte': '.tag .dot',
	'lib/components/pulse/widgets/Vehicle.svelte': '.vp',
	'routes/(protected)/settings/CardRow.svelte': 'tr.km-card-row',
	'routes/(protected)/settings/+layout.svelte': '.settings-shell',
	'routes/(protected)/settings/services/[svc]/+page.svelte': '.act-row',
	// Elements built in script carry no svelte class.
	'lib/components/map/LiveDeviceMarkers.svelte': '.ldm',
	'routes/+layout.svelte': '.min-h-dvh'
};

function components() {
	return fs
		.readdirSync(SRC, { recursive: true })
		.map(String)
		.filter((f) => f.endsWith('.svelte'))
		.sort()
		.map((file) => {
			const text = fs.readFileSync(path.join(SRC, file), 'utf8');
			return {
				file,
				hash: /<style[\s>]/.test(text) ? svelteHash(`src/${file}`) : null,
				marker: MARKERS[file] ?? null
			};
		});
}

function coverage(out) {
	const seen = new Set();
	for (const f of fs.readdirSync(out).filter((f) => f.endsWith('.json'))) {
		const j = JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'));
		for (const c of j.seen ?? []) seen.add(c);
	}
	const all = components();
	const missing = all.filter((c) => !seen.has(c.file));
	console.log(`components seen ${all.length - missing.length} of ${all.length}`);
	for (const c of missing)
		console.log(
			`  not seen: ${c.file}${c.hash || c.marker ? '' : '  (no style block, no marker: counts through its parent)'}`
		);
}

if (coverageOnly) {
	coverage(OUT);
	process.exit(0);
}

const harness = require('./harness.cjs');
const { BASE, run, sleep, recordedDrive, liveShim, LIVE_DRIVES } = harness;

// ── In the page ─────────────────────────────────────────────────────────────

/** Computed colours of every visible element, open shadow roots included. */
function measure(comps) {
	const clean = (e) => {
		const cls = [...e.classList]
			.filter((c) => !/^svelte-[a-z0-9]+$/.test(c) && !/^(s-)[\w-]{8,}$/.test(c))
			.sort();
		return e.localName + cls.map((c) => `.${c}`).join('');
	};
	const up = (e) => e.parentElement ?? e.getRootNode().host ?? null;
	const chain = (e) => {
		const out = [];
		for (let x = e; x && out.length < 4; x = up(x)) out.unshift(clean(x));
		return out.join('>');
	};
	const sigs = {};
	const add = (sig, props, text) => {
		const s = (sigs[sig] ??= { text: false, p: {} });
		s.text ||= text;
		for (const [k, v] of Object.entries(props)) {
			const set = (s.p[k] ??= []);
			if (!set.includes(v)) set.push(v);
		}
	};
	const read = (e, cs, pseudo) => {
		const p = {
			color: cs.color,
			'background-color': cs.backgroundColor,
			'color-scheme': cs.colorScheme
		};
		if (cs.backgroundImage.includes('gradient')) p['background-image'] = cs.backgroundImage;
		for (const side of ['top', 'right', 'bottom', 'left'])
			if (parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0 && cs.getPropertyValue(`border-${side}-style`) !== 'none')
				p[`border-${side}-color`] = cs.getPropertyValue(`border-${side}-color`);
		if (cs.outlineStyle !== 'none') p['outline-color'] = cs.outlineColor;
		if (e instanceof SVGElement) {
			p.fill = cs.fill;
			p.stroke = cs.stroke;
		}
		if (cs.boxShadow !== 'none') p['box-shadow'] = cs.boxShadow;
		if (cs.textDecorationLine !== 'none') p['text-decoration-color'] = cs.textDecorationColor;
		if (!pseudo && /^(input|textarea|select|progress)$/.test(e.localName)) {
			p['caret-color'] = cs.caretColor;
			p['accent-color'] = cs.accentColor;
		}
		return p;
	};
	const mapRects = [...document.querySelectorAll('canvas.maplibregl-canvas')].map((c) => c.getBoundingClientRect());
	const texts = [];
	const seen = new Set();
	const walk = (root) => {
		for (const e of root.querySelectorAll('*')) {
			if (e.shadowRoot) walk(e.shadowRoot);
			if (/^(head|meta|title|style|script|link|noscript)$/.test(e.localName)) continue;
			if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
			const r = e.getBoundingClientRect();
			if (!(r.width > 0 && r.height > 0) && !(e instanceof SVGElement)) continue;
			const sig = chain(e);
			const cs = getComputedStyle(e);
			const text = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
			add(sig, read(e, cs, false), text);
			for (const c of comps)
				if ((c.hash && e.classList.contains(c.hash)) || (c.marker && e.matches(c.marker))) seen.add(c.file);
			for (const pseudo of ['::before', '::after']) {
				const ps = getComputedStyle(e, pseudo);
				if (ps.content !== 'none' && ps.content !== 'normal') add(`${sig}${pseudo}`, read(e, ps, true), false);
			}
			if (e.placeholder) add(`${sig}::placeholder`, { color: getComputedStyle(e, '::placeholder').color }, false);
			if (e.localName === 'dialog' && e.open)
				add(`${sig}::backdrop`, { 'background-color': getComputedStyle(e, '::backdrop').backgroundColor }, false);
			if (text && !(e instanceof SVGElement) && !e.closest('.material-icons') && r.width > 2 && r.height > 2) {
				const bgs = [];
				let image = false;
				let opaque = false;
				for (let x = e; x && !opaque; x = up(x)) {
					// Past the map's own box, what lies under the text is the map, not an ancestor.
					if (x.querySelector?.('canvas.maplibregl-canvas')) break;
					const s = getComputedStyle(x);
					if (s.backgroundImage !== 'none') image = true;
					const c = s.backgroundColor;
					if (c === 'rgba(0, 0, 0, 0)' || c === 'transparent') continue;
					bgs.push(c);
					opaque = !/^rgba|\/ *0?\.\d+\)/.test(c);
				}
				const onMap =
					!opaque && mapRects.some((m) => r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top);
				texts.push({
					sig,
					fg: cs.color,
					bgs,
					skip: onMap ? 'map' : image && !opaque ? 'image' : null,
					size: parseFloat(cs.fontSize),
					bold: +cs.fontWeight >= 700
				});
			}
		}
	};
	walk(document);
	const root = getComputedStyle(document.documentElement).colorScheme;
	const dark = /dark/.test(root) && (!/light/.test(root) || matchMedia('(prefers-color-scheme: dark)').matches);
	return { sigs, texts, seen: [...seen], canvas: dark ? 'dark' : 'light' };
}

/** In the page before its scripts: hold the theme on the root element. */
function forceTheme(t) {
	const set = () => {
		const el = document.documentElement;
		if (el && el.dataset.theme !== t) el.dataset.theme = t;
	};
	document.addEventListener('DOMContentLoaded', () => {
		set();
		new MutationObserver(set).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
	});
}

/** In the page before its scripts: its clock starts at `at` and runs from there. */
function setClock(at) {
	const Real = Date;
	const shift = at - Real.now();
	window.Date = class extends Real {
		constructor(...args) {
			super(...(args.length ? args : [Real.now() + shift]));
		}
		static now() {
			return Real.now() + shift;
		}
	};
}

// ── States ──────────────────────────────────────────────────────────────────

const states = [];
/** A state: a name, a path (or a function of the context), and steps that bring it up. */
const state = (name, url, opts = {}) => states.push({ name, url, ...opts });
/** The same state on the phone as well. */
const both = (name, url, opts = {}) => {
	state(name, url, opts);
	state(`phone-${name}`, url, { ...opts, vp: PHONE, steps: opts.phoneSteps ?? opts.steps });
};

const click = (sel) => (s) => s.click(sel);
const seq = (...fns) => async (s) => {
	for (const f of fns) await f(s);
};
const q = (o) => `?${new URLSearchParams(o)}`;
const car = (c) => q({ device: c.car });
const trip = (c) => q({ device: c.car, from: c.from, to: c.to });
/** The device list: open already on the desktop. */
const devices = (s) => s.devices();
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
/** Requests of this path never answer (a loading state) or answer as given. */
const hang = (part) => ({ part, hang: true });
const answer = (part, body, status) => ({ part, res: json(body, status) });

// Signed out, errors and public share
both('login', '/', { anon: true });
state('login-error', '/?error=Sign-in%20failed', { anon: true });
state('login-filled-hover', '/', {
	anon: true,
	steps: seq((s) => s.type('.login-form input:not([type="hidden"])', 'name'), (s) => s.hover('.login-button'))
});
state('error-signed-out', '/no-such-page', { anon: true });
both('error-404', '/no-such-page');
state('share-bad-link', '/tripshare/not-a-link', { anon: true });
both('share', (c) => c.share, { anon: true, needs: 'share', ready: '.timeline' });
// A track that ends now: the live marks, and the follow camera the page engages after its intro.
state('share-live', (c) => c.share, { anon: true, needs: 'share', fresh: true, ready: '.followbtn.live' });
state('share-graph', (c) => c.share, {
	anon: true,
	needs: 'share',
	ready: '.timeline',
	steps: seq((s) => s.wait('.timeline', 30000), click('.graphtoggle'), (s) => s.wait('.graphpanel'))
});

// Map
both('map', '/map', { map: true });
both('map-account-menu', '/map', { map: true, steps: seq(click('[aria-label="Account"]'), (s) => s.wait('.account-menu'), (s) => s.pause(800)) });
both('map-devices', (c) => `/map${car(c)}`, { map: true, steps: devices });
state('map-panel-closed', '/map', { map: true, steps: seq(devices, click('[aria-label="Toggle devices"]')) });
state('map-devices-dates', (c) => `/map${car(c)}`, {
	map: true,
	steps: seq(devices, click('.tr-dates .fold-line'), (s) => s.hover('.date-panel .btn-panel'))
});
state('map-devices-datepicker', (c) => `/map${car(c)}`, {
	map: true,
	steps: seq(devices, click('.tr-dates .fold-line'), click('.date-panel .km-date input'))
});
state('map-devices-no-match', '/map', {
	map: true,
	steps: seq(devices, (s) => s.type('[aria-label="Search devices"]', 'zzzz'))
});
state('map-devices-hover', '/map', {
	map: true,
	steps: seq(devices, (s) => s.hover('.device-item:not(.selected):not(.followed)'))
});
state('map-no-devices', '/map', {
	map: true,
	mocks: [answer('/api/devices', [])],
	steps: devices
});
both('map-device-card', (c) => `/map${car(c)}`, {
	map: true,
	live: true,
	steps: seq(devices, (s) => s.follow(), (s) => s.wait('.dc'), (s) => s.feed()),
	phoneSteps: seq(devices, (s) => s.follow(), click('[aria-label="Toggle devices"]'), (s) => s.feed())
});
/** Speed statistics for the device's place: fixed, so they are there on every run. */
const speeds = answer('/api/fuposta', { stats: { p05: 10, p25: 30, p50: 50, p75: 70, p95: 90, n: 200 } });
state('map-fuposta', (c) => `/map${car(c)}`, {
	map: true,
	live: true,
	steps: seq(devices, (s) => s.feed(), (s) => s.follow(), (s) => s.wait('.api-data')),
	mocks: [speeds]
});
both('map-layers', '/map', { map: true, steps: click('[aria-label="Toggle layers"]') });
for (const l of ['fog', 'heat', 'traffic', 'travel'])
	both(`map-layer-${l}`, (c) => `/map${q({ device: c.car, layers: `${l},tracks` })}`, {
		map: true,
		steps: seq(click('[aria-label="Toggle layers"]'), (s) => s.pause(1500))
	});
for (const mode of ['24h avg', 'All'])
	state(`map-traffic-${mode === 'All' ? 'all' : 'day'}`, '/map?layers=traffic,tracks', {
		map: true,
		steps: seq(click('[aria-label="Toggle layers"]'), (s) => s.text('.traffic-controls button', mode))
	});
state('map-traffic-brake-cell', `/map${q({ layers: 'traffic,tracks' })}`, {
	map: true,
	steps: seq(
		click('[aria-label="Toggle layers"]'),
		(s) => s.text('.traffic-controls button', 'All'),
		(s) => s.text('.traffic-controls button', 'Braking'),
		(s) => s.jump(14),
		(s) => s.clickUntil('.cell-card.pinned')
	)
});
state('map-travel-result', '/map?layers=travel,tracks', {
	map: true,
	steps: seq(click('[aria-label="Toggle layers"]'), (s) => s.jump(13), (s) => s.mapClick(), (s) => s.wait('.tt-controls .status-ok'))
});
state('map-heat-loading', '/map?layers=heat,tracks', {
	map: true,
	noIdle: true,
	mocks: [hang('/api/heat'), hang('.mvt')],
	steps: seq(click('[aria-label="Toggle layers"]'), (s) => s.pause(2500))
});
both('map-passes', (c) => `/map${q({ device: c.car, layers: 'passes,tracks' })}`, { map: true });
state('map-passes-result', (c) => `/map${q({ device: c.car, layers: 'passes,tracks' })}`, {
	map: true,
	steps: seq(
		(s) => s.text('.km-bar button', 'All'),
		(s) => s.jump(15),
		(s) => s.pause(1500),
		(s) => s.mapClick(),
		(s) => s.wait('.passes .rows .row'),
		(s) => s.hover('.passes .rows .row')
	)
});
const route = seq(
	click('[aria-label="Toggle routing"]'),
	(s) => s.jump(13),
	(s) => s.mapClick(-150, -60),
	(s) => s.pause(400),
	(s) => s.mapClick(150, 60),
	(s) => s.wait('.route-panel, .route-chip'),
	(s) => s.pause(2000)
);
both('map-routing', '/map', { map: true, steps: route });
state('map-routing-settings', '/map', {
	map: true,
	steps: seq(route, click('.chevron-btn'), click('.toggle-btn'), click('.ep-edit-btn'), (s) => s.hover('.profile-btn:not(.active)'))
});
state('map-routing-minimised', '/map', { map: true, steps: seq(route, click('.minimize-btn')) });
state('map-routing-offline', '/map', {
	map: true,
	mocks: [{ part: '/route/v1/', abort: true }],
	steps: seq(click('[aria-label="Toggle routing"]'), (s) => s.jump(13), (s) => s.mapClick(-150, -60), (s) => s.pause(400), (s) => s.mapClick(150, 60), (s) => s.wait('.notice-banner'))
});
state('map-routing-live-eta', (c) => `/map${car(c)}`, {
	map: true,
	live: true,
	steps: seq(
		devices,
		(s) => s.follow(),
		(s) => s.feed(),
		click('[aria-label="Toggle devices"]'),
		route,
		(s) => s.feed(2),
		(s) => s.wait('.eta-overlay', 30000)
	),
	optional: true
});
both('map-trip', (c) => `/map${trip(c)}`, { map: true, ready: '.pr-panel' });
state('map-trip-detail', (c) => `/map${trip(c)}`, {
	map: true,
	ready: '.pr-panel',
	steps: seq((s) => s.wait('.pr-act'), click('.pr-act'), (s) => s.hover('.pr-panel .trip-links a'))
});
state('map-point-route-error', (c) => `/map${trip(c)}`, {
	map: true,
	mocks: [answer('/extent', { message: 'no data' }, 500)],
	steps: (s) => s.wait('.pr-error, .pr-panel')
});
state('map-session-expired', '/map', {
	map: true,
	mocks: [answer('/api/', { error: 'session_expired' }, 401)],
	steps: (s) => s.wait('.notice-banner')
});

// Statistics: dashboard
const pulse = (c) => `/statistics${car(c)}`;
both('stats', pulse, { tall: true, ready: '.widgets .slot' });
state('stats-range-long', pulse, { tall: true, ready: '.widgets .slot', steps: (s) => s.last('.range-seg button') });
state('stats-hover', pulse, { ready: '.widgets .slot', steps: (s) => s.hover('.bars .bar-col:nth-last-child(3)') });
state('stats-edit', pulse, { tall: true, ready: '.widgets .slot', steps: seq(click('.edit-btn'), (s) => s.wait('.edit-panel')) });
state('stats-all-widgets', pulse, {
	tall: true,
	ready: '.widgets .slot',
	steps: seq(
		(s) => s.last('.range-seg button'),
		click('.edit-btn'),
		(s) => s.wait('.edit-panel'),
		(s) => s.all('.edit-panel .row.add'),
		(s) => s.pause(1500)
	)
});
for (const tab of ['Fuel', 'Battery', 'Engine'])
	state(`stats-vehicle-${tab.toLowerCase()}`, pulse, {
		tall: true,
		ready: '.widgets .slot',
		steps: seq(
			(s) => s.last('.range-seg button'),
			click('.edit-btn'),
			(s) => s.all('.edit-panel .row.add'),
			(s) => s.wait('.vp'),
			(s) => s.text('.vp [role="tablist"] button', tab),
			(s) => s.hover('.vp .cw')
		)
	});
state('stats-places-full', pulse, {
	ready: '.widgets .slot',
	steps: seq(
		click('.edit-btn'),
		(s) => s.all('.edit-panel .row.add'),
		(s) => s.text('button', 'Cancel'),
		(s) => s.wait('.pm'),
		click('.pm .card-head button.txt'),
		(s) => s.pause(1500)
	),
	optional: true
});
both('stats-fleet', pulse, {
	tall: true,
	ready: '.widgets .slot',
	steps: (s) => s.text('.seg button', 'All devices')
});
state('stats-error', pulse, { mocks: [answer('/api/pulse', { message: 'Statistics could not be read' }, 500)] });
state('stats-loading', pulse, { noIdle: true, mocks: [hang('/api/pulse')] });
state('phone-stats-menu', pulse, {
	vp: PHONE,
	ready: '.widgets .slot',
	steps: seq(click('.menu-item[aria-label="Statistics"]'), (s) => s.wait('.menu-sheet'))
});

// Statistics: drives
const drives = (c) => `/statistics/drives${car(c)}`;
both('drives', drives, { ready: '.drive-list .rows .row' });
both('drives-open', drives, {
	tall: true,
	ready: '.drive-list .rows .row',
	steps: seq(click('.drive-list .rows .row'), (s) => s.wait('.detail .dc'), (s) => s.hover('.detail .dc'))
});
state('drives-marked', drives, {
	ready: '.drive-list .rows .row',
	steps: seq(click('.drive-list .day.pick'), (s) => s.wait('.sel'))
});
state('drives-dates', drives, {
	ready: '.drive-list .rows .row',
	steps: seq(click('.tr-dates .fold-line'), click('.date-panel .km-date input'))
});
state('drives-empty', drives, { mocks: [answer('/api/drives?', { drives: [], next: null })] });

// Statistics: route analysis
const analysis = (c) => `/statistics/route-analysis${trip(c)}`;
both('analysis-empty', '/statistics/route-analysis');
both('analysis', analysis, { ready: '.dock-bar', steps: (s) => s.pause(2500) });
for (const [label, name] of [['Speed', 'speed'], ['Week', 'week'], ['24h', 'day']])
	state(`analysis-${name}`, analysis, {
		ready: '.dock-bar',
		steps: seq((s) => s.wait('.dock-status .status-ok'), (s) => s.text('.dock-bar button', label), (s) => s.pause(2000), (s) => s.hover('.flyby, .chart-wrap')),
		optional: label !== 'Speed'
	});
state('analysis-route', '/statistics/route-analysis?src=route', {
	ready: '.dock-bar, .fhint',
	steps: seq((s) => s.jump(13), (s) => s.mapClick(-150, -60), (s) => s.pause(400), (s) => s.mapClick(150, 60), (s) => s.wait('.route-panel'), (s) => s.pause(2500))
});
state('analysis-live', (c) => `/statistics/route-analysis${car(c)}`, {
	live: true,
	ready: '.device-item',
	steps: seq((s) => s.follow(), (s) => s.feed(), (s) => s.pause(3000))
});

// Statistics: live delta
const delta = (c) => `/statistics/live-delta${car(c)}`;
both('live-delta-waiting', delta, { live: true, ready: '.ld' });
both('live-delta', delta, {
	live: true,
	ready: '.ld',
	steps: seq((s) => s.follow(), (s) => s.feed(), (s) => s.pause(3000), (s) => s.hover('.ldc .plot'))
});

state('live-delta-starting', delta, {
	live: true,
	ready: '.ld',
	steps: seq((s) => s.follow(), (s) => s.feed(0), (s) => s.wait('.track-progress'))
});

// Replay
both('replay-empty', '/trip-replay', { ready: '.replay-panel' });
both('replay-device', (c) => `/trip-replay${car(c)}`, { ready: '.drives .rows .row' });
both('replay-trip', (c) => `/trip-replay${trip(c)}`, { ready: '.dock .play-btn', steps: (s) => s.pause(1500) });
state('replay-trip-controls', (c) => `/trip-replay${trip(c)}`, {
	ready: '.dock .play-btn',
	steps: seq((s) => s.pause(1500), click('.play-btn[title$="follow"]'), click('.gap-toggle input'), (s) => s.hover('.play-btn[title="Rewind"]'))
});
state('replay-fuposta', (c) => `/trip-replay${trip(c)}`, {
	ready: '.dock .play-btn',
	mocks: [speeds],
	steps: seq(click('.panel-btn[title="Speed statistics"]'), (s) => s.wait('.api-data'))
});
state('replay-devices-open', (c) => `/trip-replay${trip(c)}`, {
	ready: '.dock .play-btn',
	steps: seq(click('.device-panel .fold-line'), (s) => s.pause(800))
});
state('replay-two-devices', (c) => `/trip-replay${q({ device: c.phone })}`, {
	ready: '.drives .rows .row',
	steps: seq((s) => s.select(), (s) => s.wait('.merged .rows .row', 20000))
});
state('replay-load-error', (c) => `/trip-replay${car(c)}`, {
	ready: '.load-btn',
	mocks: [answer('/api/trip-replay/', { message: 'Trip could not be read' }, 500)],
	steps: seq(click('.load-btn'), (s) => s.wait('.replay-panel .error')),
	optional: true
});

// Settings
both('settings-system', '/settings/system', { tall: true, ready: '.st-table' });
state('settings-system-details', '/settings/system', { tall: true, ready: '.st-table', steps: seq((s) => s.text('.st-ctl button', 'Details'), (s) => s.wait('.settings-content .dtable td.mono', 30000), (s) => s.all('.settings-content details:not([open]) > summary', 4)) });
state('settings-system-no-data', '/settings/system', { noIdle: true, mocks: [hang('/api/status')] });
state('phone-settings-menu', '/settings/system', {
	vp: PHONE,
	steps: seq(click('.settings-phone-menu .menu-item[aria-label="Settings"]'), (s) => s.wait('.menu-sheet'))
});
state('settings-rail-mini', '/settings/preferences', { steps: click('.settings-rail [aria-label="Hide the menu"]') });
both('settings-devices', '/settings/devices', { tall: true, ready: '.dtable', steps: (s) => s.all('details:not([open]) > summary', 4) });
state('settings-devices-hover', '/settings/devices', { ready: '.dtable', steps: (s) => s.hover('.dtable .seg-btn:not(.active)') });
state('settings-devices-no-match', '/settings/devices', { ready: '.dtable', steps: (s) => s.type('[aria-label="Search devices"]', 'zzzz') });
both('settings-devices-delete', '/settings/devices', { ready: '.dtable', steps: seq(click('.dev-delete'), (s) => s.wait('dialog[open]')) });
state('settings-devices-phone-edit', '/settings/devices', { ready: '.dtable', steps: seq(click('.dev-edit'), (s) => s.wait('.phone-card')), optional: true });
both('settings-connections', '/settings/connections', { tall: true, ready: '#phone' });
both('settings-connections-edit', '/settings/connections', {
	tall: true,
	ready: '#phone',
	steps: seq((s) => s.text('.conns .abtn', 'Edit'), (s) => s.all('details.advanced:not([open]) > summary', 2))
});
state('settings-connections-add', '/settings/connections', {
	tall: true,
	ready: '#phone',
	steps: seq((s) => s.text('button', 'Add by form'), (s) => s.all('details.advanced:not([open]) > summary', 2))
});
for (const ok of [true, false])
	state(`settings-connections-token-${ok ? 'ok' : 'bad'}`, '/settings/connections', {
		tall: true,
		ready: '#phone',
		action: {
			tokenTest: ok
				? { ok: true, expiresAt: '2030-01-01T00:00:00Z', user: { name: 'admin', administrator: false } }
				: { ok: false, error: 'Traccar rejected the token.', expiresAt: null }
		},
		steps: seq((s) => s.text('.conns .abtn', 'Edit'), click('.token-test button'), (s) => s.wait('.token-result'))
	});
state('settings-connections-guide', '/settings/connections?guide=1', { ready: '.guide' });
state('settings-connections-guide-error', '/settings/connections?guide=1', {
	ready: '.guide',
	action: { traccarCheck: { ok: false, base: '', error: 'No Traccar answers at this address.' } },
	steps: seq((s) => s.type('.guide input:not([type="hidden"])', 'http://traccar.invalid'), click('.guide .acts .btn-accent'), (s) => s.wait('.guide .msg.err'))
});
const guideOk = {
	traccarCheck: { ok: true, base: 'http://traccar.invalid', version: '6.0' },
	tokenTest: { ok: true, expiresAt: '2030-01-01T00:00:00Z', user: { name: 'admin', administrator: true } }
};
const guide2 = seq((s) => s.type('.guide input:not([type="hidden"])', 'http://traccar.invalid'), click('.guide .acts .btn-accent'), (s) => s.text('.guide .acts button', 'Next'));
state('settings-connections-guide-2', '/settings/connections?guide=1', { ready: '.guide', action: guideOk, steps: guide2 });
const guide3 = seq(guide2, click('.guide .acts .btn-accent'), (s) => s.type('.guide input:not([type="hidden"])', 'token'), click('.guide .acts .btn-accent'), (s) => s.wait('.token-result'));
state('settings-connections-guide-3', '/settings/connections?guide=1', { ready: '.guide', action: guideOk, steps: guide3 });
state('settings-connections-guide-4', '/settings/connections?guide=1', { ready: '.guide', action: guideOk, steps: seq(guide3, click('.guide .acts .btn-accent'), (s) => s.pause(500)) });
both('settings-phone-add', '/settings/connections?guide=phone', { tall: true, ready: '.phone-card' });
state('settings-phone-setup', '/settings/connections', {
	tall: true,
	ready: '#phone',
	steps: seq((s) => s.text('.phones .abtn', 'Set'), (s) => s.wait('.phone-card'), (s) => s.all('details.manual:not([open]) > summary', 2)),
	optional: true
});
state('settings-phone-edit', '/settings/connections', {
	tall: true,
	ready: '#phone',
	steps: seq((s) => s.text('.phones .abtn', 'Edit'), (s) => s.wait('.phone-card')),
	optional: true
});
state('settings-qr', '/settings/connections', {
	tall: true,
	ready: '#phone',
	steps: seq((s) => s.text('button', 'QR settings'), (s) => s.wait('.qr-settings'))
});
both('settings-preferences', '/settings/preferences', { tall: true });
state('settings-preferences-rows', '/settings/preferences', { steps: seq(click('.rows-row .set-ctl .dms .field, .rows-row .set-ctl button, .rows-row .set-ctl [class*="field"]'), (s) => s.pause(300)) });
state('settings-preferences-password', '/settings/preferences', {
	tall: true,
	steps: seq(
		(s) => s.type('[aria-label="Current password"]', 'aaaaaaaaaaaa'),
		(s) => s.type('[aria-label="New password"]', 'bbbbbbbbbbbb'),
		(s) => s.type('[aria-label="Repeat new password"]', 'cccccccccccc'),
		click('.pw-form button'),
		(s) => s.wait('.pw-result')
	),
	optional: true
});
both('settings-users', '/settings/users', { tall: true });
state('settings-users-new', '/settings/users', { tall: true, steps: (s) => s.text('.toolbar button', 'New user') });
state('settings-users-edit', '/settings/users', { tall: true, steps: seq(click('.iconbtn[title="Edit account"]'), (s) => s.wait('.edit-row'), click('.edit-row .km-date input')) });
state('settings-users-devices', '/settings/users', {
	tall: true,
	steps: seq(click('td .link-button'), (s) => s.wait('.devices-fieldset'), click('.devices-fieldset .field, .devices-fieldset [class*="field"]')),
	optional: true
});
state('settings-users-delete', '/settings/users', { steps: seq(click('.iconbtn.danger:not([disabled])'), (s) => s.wait('dialog[open]')), optional: true });
both('settings-shares', '/settings/shares', { tall: true });
state('settings-shares-devices', '/settings/shares', { steps: seq(click('.dev-pick input'), (s) => s.wait('.dev-list'), (s) => s.hover('.dev-list li:nth-child(2)')) });
state('settings-shares-date', '/settings/shares', { steps: seq(click('.create-section .km-date input'), (s) => s.pause(400)) });
state('settings-shares-until', '/settings/shares', { tall: true, steps: (s) => s.choose('select[name="ttlSeconds"]', 'date') });
state('settings-shares-edit', '/settings/shares', {
	tall: true,
	steps: seq(click('td.window .cell-edit'), click('td:not(.window) > .cell-edit'), (s) => s.text('.actions button', 'ecret')),
	optional: true
});
state('settings-shares-all', '/settings/shares', { tall: true, steps: (s) => s.text('.only-active', ''), optional: true });
for (const svc of ['loader', 'pruner', 'fuposta'])
	both(`settings-service-${svc}`, `/settings/services/${svc}`, { tall: true, ready: '.act-row' });
state('settings-service-loader-devices', '/settings/services/loader', { ready: '.act-row', steps: seq(click('.pdevices .field, .pdevices [class*="field"]'), (s) => s.pause(300)) });
state('settings-service-loader-date', '/settings/services/loader', { ready: '.act-row', steps: seq(click('.act-params .km-date input'), (s) => s.pause(300)) });
state('settings-service-pruner-dirty', '/settings/services/pruner', { tall: true, ready: '.add-row-btn', steps: seq(click('.add-row-btn'), (s) => s.wait('.set-footer')) });
state('settings-service-pruner-rebuild', '/settings/services/pruner', { ready: '.btn-danger-ghost', steps: seq(click('.btn-danger-ghost'), (s) => s.pause(500)) });

// ── Running them ────────────────────────────────────────────────────────────

/** What the states share: device keys, a recorded drive, the public share if one is open. */
async function context(page, sqlOne) {
	await page.goto(`${BASE}/api/devices`);
	const devices = await page.evaluate(() => fetch('/api/devices').then((r) => r.json()));
	const [carDrive] = LIVE_DRIVES;
	const dev = devices.find((d) => d.id === carDrive.deviceId);
	const phone = devices.find((d) => d.id === LIVE_DRIVES[1].deviceId);
	const fixes = recordedDrive(dev.serverId, carDrive.deviceId, carDrive.from, carDrive.to);
	const token = sqlOne(
		'SELECT token FROM km_share_tokens WHERE token IS NOT NULL AND revoked_at IS NULL AND secret_hash IS NULL ' +
			'AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC LIMIT 1'
	);
	return {
		car: `${dev.serverId}:${dev.id}`,
		phone: `${phone.serverId}:${phone.id}`,
		serverId: dev.serverId,
		carName: dev.name,
		from: carDrive.from,
		to: carDrive.to,
		fixes,
		mid: fixes[Math.floor(fixes.length / 2)],
		share: token ? `/tripshare/${token}` : null
	};
}

/** The verbs a state's steps use. */
function verbs(page, ctx, isMobile) {
	const visible = async (sel, timeout = 12000) => page.waitForSelector(sel, { visible: true, timeout });
	const s = {
		wait: (sel, timeout) => visible(sel, timeout),
		devices: async () => {
			await visible('[aria-label="Toggle devices"]');
			if (!(await page.$('.device-panel'))) await s.click('[aria-label="Toggle devices"]');
			await visible('.device-item, .first-run, .device-panel .italic');
		},
		pause: sleep,
		click: async (sel) => {
			const el = await visible(sel);
			await el.evaluate((e) => e.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
			await el.evaluate((e) => e.click());
			await sleep(300);
		},
		hover: async (sel) => {
			const el = await visible(sel);
			await el.evaluate((e) => e.scrollIntoView({ block: 'nearest' }));
			await el.hover();
			await sleep(300);
		},
		type: async (sel, text) => {
			const el = await visible(sel);
			await el.click({ clickCount: 3 });
			await el.type(text);
			await sleep(200);
		},
		choose: async (sel, value) => {
			await visible(sel);
			await page.select(sel, value);
			await sleep(300);
		},
		/** The first element of `sel` whose text holds `text`. */
		text: async (sel, text) => {
			await visible(sel);
			await page.waitForFunction(
				(sel, text) => {
					const el = [...document.querySelectorAll(sel)].find(
						(e) => e.textContent.includes(text) && e.checkVisibility() && !e.disabled
					);
					el?.click();
					return !!el;
				},
				{ timeout: 12000 },
				sel,
				text
			);
			await sleep(400);
		},
		last: async (sel) => {
			await visible(sel);
			await page.$$eval(sel, (els) => els.at(-1).click());
			await sleep(1200);
		},
		/** Clicks every match, one at a time, as each click may redraw the list. */
		all: async (sel, max = 20) => {
			for (let i = 0; i < max; i++) {
				const hit = await page.evaluate((sel) => {
					const el = document.querySelector(sel);
					el?.click();
					return !!el;
				}, sel);
				if (!hit) break;
				await sleep(150);
			}
		},
		/** Follows the device of the URL: its row in the list. */
		follow: async () => {
			// On the phone a page may keep its device list closed: the URL's device is all there is then.
			if (!(await page.waitForSelector('.device-item', { timeout: isMobile ? 3000 : 12000 }).catch((e) => (isMobile ? null : Promise.reject(e))))) return;
			await page.evaluate((name) => {
				const row = [...document.querySelectorAll('.device-item')].find(
					(r) => r.querySelector('.device-name')?.textContent.trim() === name
				);
				if (!row) throw new Error('no row of the car');
				if (!row.classList.contains('followed')) row.click();
			}, ctx.carName);
			await sleep(600);
		},
		/** Ticks a second device next to the selected one. */
		select: async () => {
			await page.evaluate(() => {
				const fold = document.querySelector('.device-panel .fold-line:not(.open)');
				fold?.click();
			});
			await sleep(300);
			await s.click('.device-item:not(.selected) input[type="checkbox"]');
		},
		/** Feeds the recorded drive to the replaced relay, without waiting between fixes. */
		feed: async (part = 1) => {
			const all = ctx.fixes;
			const half = Math.floor(all.length / 2);
			const send = part === 0 ? all.slice(0, 4) : part === 1 ? all.slice(0, half) : all.slice(half, half + 40);
			const step = Math.max(1, Math.floor(send.length / 60));
			const some = send.filter((_, i) => i % step === 0 || i === send.length - 1);
			for (const f of some) {
				await page.evaluate((p) => window.__liveFeed({ serverId: p.serverId, positions: [p] }), f);
				await sleep(60);
			}
			await sleep(1200);
		},
		jump: async (zoom) => {
			await page.waitForFunction(() => window.__kalaMap, { timeout: 30000 });
			await sleep(500);
			await page.evaluate(
				(f, z) => window.__kalaMap.jumpTo({ center: [f.longitude, f.latitude], zoom: z, pitch: 0, bearing: 0 }),
				ctx.mid,
				zoom
			);
			await sleep(1500);
		},
		/** Clicks the map's middle fix until `sel` shows: its layer may still be loading. */
		clickUntil: async (sel) => {
			for (let i = 0; i < 12 && !(await page.$(sel)); i++) {
				await sleep(2000);
				await s.mapClick();
			}
			await visible(sel, 3000);
		},
		/** A click on the map at the recorded drive's middle fix, offset in pixels. */
		mapClick: async (dx = 0, dy = 0) => {
			const at = await page.evaluate((f) => {
				const m = window.__kalaMap;
				const r = m.getCanvas().getBoundingClientRect();
				const p = m.project([f.longitude, f.latitude]);
				return { x: r.left + p.x, y: r.top + p.y };
			}, ctx.mid);
			const k = isMobile ? 0.5 : 1;
			await page.mouse.click(at.x + dx * k, at.y + dy * k);
			await sleep(800);
		}
	};
	return s;
}

/** Waits until no request to the app is open for a moment and the DOM keeps its size. */
async function settle(page, open, noIdle) {
	const end = Date.now() + (noIdle ? 3000 : 40000);
	let last = -1;
	let still = 0;
	while (Date.now() < end && still < 3) {
		await sleep(250);
		const n = await page.evaluate(() => document.getElementsByTagName('*').length);
		still = n === last && (noIdle || open.size === 0) ? still + 1 : 0;
		last = n;
	}
}

/** The build's files, kept per process: interception switches the browser's cache off. */
const assets = new Map();

/** The file a read's answer is recorded in, or null for what is not recorded (map tiles). */
function fixtureFile(req, url) {
	if (!fixtures || !/^\/(api\/|tripshare\/[^/]+\/track)/.test(url.pathname)) return null;
	if (/\.mvt$|^\/api\/heat/.test(url.pathname)) return null;
	// Times move with the clock: the day is what tells two questions apart.
	// The clicked route's points differ by fractions between runs: one ETA answer serves them.
	const asked = url.pathname === '/api/route-eta' ? '' : (req.postData() ?? '');
	const what = `${req.method()} ${url.pathname}${url.search} ${asked}`
		.replace(/(\d{4}-\d\d-\d\d)T\d\d(%3A|:)\d\d(%3A|:)[\d.]+Z/g, '$1')
		.replace(/\b1[6-9]\d{11}\b/g, 'ms');
	return path.join(fixtures, `${require('crypto').createHash('sha1').update(what).digest('hex')}.json`);
}

async function record(res) {
	const req = res.request();
	const url = new URL(req.url());
	if (url.host !== new URL(BASE).host) return;
	const kept = url.pathname.startsWith('/_app/immutable/');
	const file = fixtureFile(req, url);
	if (!kept && !file) return;
	const body = await res.buffer();
	const contentType = res.headers()['content-type'] ?? 'application/octet-stream';
	if (kept) return void assets.set(url.pathname, { status: res.status(), contentType, body });
	if ((res.status() === 200 || res.status() === 404) && !fs.existsSync(file))
		fs.writeFileSync(file, JSON.stringify({ status: res.status(), contentType, body: body.toString('base64') }));
}

/** Sends a non-GET nowhere and counts it; answers a state's mocks. */
function intercept(page, st, records, ctx, blocked, devalue) {
	const open = new Set();
	const host = new URL(BASE).host;
	page.on('request', (req) => {
		const url = new URL(req.url());
		const own = url.host === host;
		const mock = st.mocks?.find((m) => req.url().includes(m.part));
		if (mock?.hang) return;
		if (mock?.abort) return void req.abort();
		if (req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') {
			const reads = own && req.method() === 'POST' && READ_POSTS.includes(url.pathname);
			if (!reads) {
				const key = `${req.method()} ${own ? url.pathname : url.host}`;
				blocked[key] = (blocked[key] ?? 0) + 1;
				// A form action's made-up result: the server never sees the post.
				if (st.action && req.headers()['x-sveltekit-action'])
					return void req.respond(json({ type: 'success', status: 200, data: devalue.stringify(st.action) }));
				return void req.abort();
			}
		}
		if (mock) return void req.respond(mock.res);
		if (own && assets.has(url.pathname)) return void req.respond(assets.get(url.pathname));
		const file = own && fixtureFile(req, url);
		if (file && fs.existsSync(file)) {
			const f = JSON.parse(fs.readFileSync(file, 'utf8'));
			return void req.respond({ ...f, body: Buffer.from(f.body, 'base64') });
		}
		// Fonts and images may never report an end; no state waits on them.
		if (own && !/^(font|image|media|websocket)$/.test(req.resourceType())) open.add(req);
		void req.continue();
	});
	page.on('response', (res) => {
		if (records) record(res).catch(() => {});
	});
	page.on('requestfinished', (r) => open.delete(r));
	page.on('requestfailed', (r) => open.delete(r));
	return open;
}

/** The newest fix per table: one fresh, one stale, so both pills are on screen. */
const tables = (ctx) =>
	answer('/api/status/tables', {
		tables: [
			['km_positions', ctx.clock ?? Date.now()],
			['km_pruned', 0],
			['km_h3_agg', 0]
		].map(([name, at]) => ({ name, rows: 1000, latestFixtime: new Date(at).toISOString(), written: null }))
	});

/** The share's track: the recorded drive, not the owner's live one; `fresh` moves its end to now. */
const shareTrack = (ctx, fresh) => {
	const shift = fresh ? (ctx.clock ?? Date.now()) - Date.parse(ctx.fixes.at(-1).fixTime) : 0;
	return answer('/track', {
		detail: 'raw',
		positions: ctx.fixes.map((f) => ({
			ts: Date.parse(f.fixTime) + shift,
			lat: f.latitude,
			lng: f.longitude,
			speed: f.speed * 1.852,
			course: f.course,
			alt: f.altitude
		}))
	});
};

async function take(browser, st, ctx, token, comps, devalue) {
	const bc = await browser.createBrowserContext();
	const t0 = Date.now();
	try {
		const page = await bc.newPage();
		const vp = st.vp ?? DESKTOP;
		await page.setViewport(vp);
		if (!st.anon) await page.setCookie({ name: 'km_session', value: token, url: BASE });
		await page.setRequestInterception(true);
		const blocked = {};
		const fixed = [tables(ctx), ...(st.needs === 'share' ? [shareTrack(ctx, st.fresh)] : [])];
		const open = intercept(page, { ...st, mocks: [...(st.mocks ?? []), ...fixed] }, !st.mocks, ctx, blocked, devalue);
		page.setDefaultTimeout(30000);
		if (theme) {
			const [value, scheme] = theme.split('-');
			if (scheme) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
			await page.evaluateOnNewDocument(forceTheme, value);
		}
		await page.evaluateOnNewDocument(liveShim);
		if (ctx.clock) await page.evaluateOnNewDocument(setClock, ctx.clock);
		const url = typeof st.url === 'function' ? st.url(ctx) : st.url;
		await page.goto(`${BASE}${url}`, { waitUntil: 'load', timeout: 45000 });
		// Transitions off: a colour read halfway through one is no state of the app.
		await page.addStyleTag({
			content: '*, *::before, *::after { transition: none !important; animation: none !important; caret-shape: auto; }'
		});
		if (process.env.KM_CSS) await page.addStyleTag({ content: process.env.KM_CSS });
		if (theme) {
			const now = await page.evaluate(() => document.documentElement.dataset.theme);
			if (now !== theme.split('-')[0]) throw new Error(`data-theme is ${now}, not ${theme}`);
		}
		const s = verbs(page, ctx, !!vp.isMobile);
		await settle(page, open, st.noIdle);
		let failed = null;
		try {
			if (st.map) await page.waitForFunction(() => window.__kalaMap?.style?._loaded, { timeout: 30000, polling: 300 });
			if (st.ready) await s.wait(st.ready, 25000);
			if (st.steps) await st.steps(s);
		} catch (e) {
			failed = e.message.split('\n')[0];
		}
		await settle(page, open, st.noIdle);
		if (st.map && !st.noIdle)
			await page
				.waitForFunction(() => window.__kalaMap?.areTilesLoaded(), { timeout: 8000, polling: 500 })
				.catch(() => {});
		if (st.tall) {
			const extra = await page.evaluate(() =>
				Math.max(
					0,
					...[...document.querySelectorAll('*')]
						.filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY))
						.map((e) => e.scrollHeight - e.clientHeight)
				)
			);
			if (extra > 0) {
				await page.setViewport({ ...vp, height: Math.min(4000, vp.height + extra) });
				await sleep(800);
			}
		}
		// MapLibre folds its attribution when it likes: held open, so it is there on every run.
		await page.evaluate(() => {
			for (const a of document.querySelectorAll('.maplibregl-ctrl-attrib.maplibregl-compact')) {
				a.classList.add('maplibregl-compact-show');
				a.setAttribute('open', '');
			}
		});
		const m = await page.evaluate(measure, comps);
		await page.screenshot({ path: path.join(OUT, `${st.name}.png`) });
		fs.writeFileSync(
			path.join(OUT, `${st.name}.json`),
			JSON.stringify({ state: st.name, theme, failed, blocked, seen: m.seen, canvas: m.canvas, texts: m.texts, sigs: m.sigs })
		);
		return { failed, blocked, ms: Date.now() - t0 };
	} finally {
		await bc.close();
	}
}

const wanted = (name) =>
	!only || only.some((o) => (o.endsWith('*') ? name.startsWith(o.slice(0, -1)) : name === o));

fs.mkdirSync(OUT, { recursive: true });
if (fixtures) fs.mkdirSync(fixtures, { recursive: true });
run(async ({ page, check, token }) => {
	const devalue = await import('devalue');
	const psql = harness.sqlWith(harness.psqlFor(BASE));
	const ctx = await context(page, (s) => psql(s).toString().trim());
	if (fixtures) {
		const file = path.join(fixtures, 'clock.json');
		if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(Date.now()));
		ctx.clock = JSON.parse(fs.readFileSync(file, 'utf8'));
	}
	const comps = components();
	const t0 = Date.now();
	const mine = states.filter((s) => wanted(s.name)).filter((_, i) => i % shards === shard - 1);
	const blocked = {};
	for (const st of mine) {
		if (st.needs === 'share' && !ctx.share) {
			console.log(`skip ${st.name}  (no open public share exists)`);
			continue;
		}
		try {
			let r = await take(page.browser(), st, ctx, token, comps, devalue);
			// Once more: on a busy machine a page can be slower than any wait.
			if (r.failed) r = await take(page.browser(), st, ctx, token, comps, devalue);
			for (const [k, n] of Object.entries(r.blocked)) blocked[k] = (blocked[k] ?? 0) + n;
			if (r.failed && st.optional) console.log(`part ${st.name}  (${r.failed})`);
			else check(!r.failed, st.name, r.failed ?? `${(r.ms / 1000).toFixed(1)} s`);
		} catch (e) {
			check(false, st.name, e.message.split('\n')[0]);
		}
	}
	console.log(`blocked requests: ${JSON.stringify(blocked)}`);
	console.log(`shard ${shard}/${shards}: ${mine.length} states in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}, { viewport: DESKTOP });
