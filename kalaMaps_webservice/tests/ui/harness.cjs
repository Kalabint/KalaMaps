// Shared setup for the drive UI checks against a running webservice: a session
// minted straight into km_sessions (deleted again on exit), headless Chrome
// carrying it, one printed line per check, and a non-zero exit on any failure.
// Base URL: argv[2], else http://localhost:27155. Chrome: KM_CHROME, else the
// puppeteer cache path phone_layout.cjs uses.
const { execSync } = require('child_process');
const crypto = require('crypto');

const BASE = process.argv[2] || 'http://localhost:27155';
const CHROME =
	process.env.KM_CHROME ||
	'~/.cache/puppeteer/chrome/linux-150.0.7871.24/chrome-linux64/chrome';
const PSQL =
	'docker compose -f ./docker-compose.yml ' +
	'exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db -tAc';
/** The two devices every drive check runs for: the phone (speed only) and a car (all engine channels). */
const DEVICE_IDS = [1, 30];
const DAY_MS = 86_400_000;

const sql = (q) => execSync(`${PSQL} "${q}"`, { stdio: ['ignore', 'pipe', 'inherit'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `body({ page, check, base, token })` in one browser with one session,
 * then exits 0, or 1 when a check failed or the body threw.
 */
async function run(body, { viewport = { width: 1440, height: 900 } } = {}) {
	const puppeteer = require('puppeteer-core');
	const token = crypto.randomBytes(32).toString('hex');
	const hash = crypto.createHash('sha256').update(token).digest('hex');
	sql(
		`INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ('${hash}', 1, now() + interval '15 minutes')`
	);
	let browser;
	let failed = 0;
	const check = (ok, label, detail = '') => {
		if (!ok) failed++;
		console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  (${detail})` : ''}`);
		return ok;
	};
	try {
		browser = await puppeteer.launch({
			executablePath: CHROME,
			headless: 'new',
			// WebGL through SwiftShader: the map and its deck layers draw.
			args: [
				'--no-sandbox',
				'--disable-dev-shm-usage',
				'--enable-unsafe-swiftshader',
				'--use-angle=swiftshader'
			]
		});
		const page = await browser.newPage();
		await page.setViewport(viewport);
		await page.setCookie({ name: 'km_session', value: token, url: BASE });
		await body({ page, check, base: BASE, token });
	} catch (e) {
		check(false, 'script stopped', e instanceof Error ? e.message : String(e));
	} finally {
		if (browser) await browser.close();
		sql(`DELETE FROM km_sessions WHERE token_hash = '${hash}'`);
	}
	process.exit(failed ? 1 : 0);
}

/** GET a JSON API path from inside the page (its session cookie). */
function api(page, path) {
	return page.evaluate(async (p) => {
		const r = await fetch(p);
		if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
		return r.json();
	}, path);
}

/**
 * The device's newest drive no longer than `maxMs`, from /api/drives over the
 * 7 days ending on its last active day (the Drives page's default range), in
 * the browser's zone. Returns { key, serverId, deviceId, drive } or null.
 */
async function newestDrive(page, deviceId, maxMs = DAY_MS) {
	// Any page of the origin will do for fetch; the JSON route is the lightest.
	if (!page.url().startsWith(BASE)) await page.goto(`${BASE}/api/devices`);
	const devices = await api(page, '/api/devices');
	const dev = devices.find((d) => d.id === deviceId);
	if (!dev) return null;
	const key = `${dev.serverId}:${dev.id}`;
	const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
	const tl = await api(page, `/api/drives/timeline?${new URLSearchParams({ device: key, tz })}`);
	const last = tl.days.length ? tl.days[tl.days.length - 1][0] : tl.today;
	const [from, to] = await page.evaluate(
		(day, dayMs) => {
			const end = new Date(`${day}T00:00:00`).getTime() + dayMs;
			return [new Date(end - 7 * dayMs).toISOString(), new Date(end).toISOString()];
		},
		last,
		DAY_MS
	);
	const { drives } = await api(page, `/api/drives?${new URLSearchParams({ device: key, tz, from, to })}`);
	const drive = drives.find((d) => !d.cut && d.endedAt - d.startedAt <= maxMs);
	return drive ? { key, serverId: dev.serverId, deviceId, drive } : null;
}

/** `?device=&from=&to=` for a drive, as tripHref writes it. */
function tripQuery(d) {
	return new URLSearchParams({
		device: d.key,
		from: new Date(d.drive.startedAt).toISOString(),
		to: new Date(d.drive.endedAt).toISOString()
	}).toString();
}

/**
 * The trip /map opens for a drive (the /extent trip at the window's midpoint):
 * its extent, its track points and the first and last of them, through the same
 * two requests selectPointRoute makes.
 */
async function tripEnds(page, d) {
	const at = new Date((d.drive.startedAt + d.drive.endedAt) / 2).toISOString();
	const server = d.serverId;
	const ext = await api(
		page,
		`/api/trip-replay/${d.deviceId}/extent?${new URLSearchParams({ at, gap_s: '900', server })}`
	);
	if (!ext.extent) return null;
	const from = new Date(Date.parse(ext.extent.from) - 1000).toISOString();
	const to = new Date(Date.parse(ext.extent.to) + 1000).toISOString();
	const track = await api(
		page,
		`/api/trip-replay/${d.deviceId}?${new URLSearchParams({ from, to, zoom: '24', server })}`
	);
	const p = track.positions ?? [];
	return p.length < 2
		? null
		: { extent: ext.extent, points: p, first: p[0], last: p[p.length - 1] };
}

/** Where two lng/lat points land in the map's container, and the container's size. */
function project(page, a, b) {
	return page.evaluate(
		(a, b) => {
			const m = window.__kalaMap;
			const c = m.getContainer().getBoundingClientRect();
			const pa = m.project([a.lng, a.lat]);
			const pb = m.project([b.lng, b.lat]);
			return { w: c.width, h: c.height, top: c.top, a: [pa.x, pa.y], b: [pb.x, pb.y] };
		},
		a,
		b
	);
}

/** Resolves once the map camera has stopped moving for two looks in a row. */
async function cameraSettled(page) {
	await page.waitForFunction(() => window.__kalaMap, { timeout: 30000 });
	for (let still = 0; still < 2; ) {
		await sleep(400);
		still = (await page.evaluate(() => window.__kalaMap.isMoving())) ? 0 : still + 1;
	}
}

/**
 * In the page: from now on every map render records, per watched layer, its
 * opacity as drawn: a style layer's evaluated `<type>-opacity` (MapLibre's
 * transition value, not its target), found as the first style layer whose id
 * starts with `style`, or a deck layer's `opacity` prop, by exact `deck` id;
 * null while it is not there. window.__trace = { t0, s: [[ms, {name: v}]] }.
 */
function traceOpacity(watch) {
	const m = window.__kalaMap;
	const rec = (window.__trace = { t0: performance.now(), s: [] });
	const read = (w) => {
		if (w.style) {
			const l = m.getStyle().layers.find((x) => x.id.startsWith(w.style));
			return l ? m.style._layers[l.id].paint.get(`${l.type}-opacity`) : null;
		}
		const deck = m._controls.find((c) => c._deck)?._deck;
		const l = deck?.props.layers.flat(Infinity).find((x) => x?.id === w.deck);
		return l ? l.props.opacity : null;
	};
	if (window.__traceOff) window.__traceOff();
	const on = () => {
		const v = {};
		for (const w of watch) v[w.name] = read(w);
		rec.s.push([Math.round(performance.now() - rec.t0), v]);
	};
	m.on('render', on);
	window.__traceOff = () => m.off('render', on);
}

/**
 * The trace of one watched layer after a switch-off at trace start: its samples,
 * whether it went down step by step (non-increasing, at least two values strictly
 * between full and 0), the ms (from trace start) of the first frame it was gone
 * in (null if it never went), and the longest gap between two of the fade's frames.
 * `full` is its opacity before the switch.
 */
function fadeOutOf(trace, name, full) {
	const s = trace.s.map(([ms, v]) => [ms, v[name] ?? null]);
	const drawn = s.filter(([, v]) => v !== null);
	const down = drawn.every(([, v], i) => i === 0 || v <= drawn[i - 1][1] + 1e-9);
	const steps = drawn.filter(([, v]) => v > full * 0.02 && v < full * 0.98).length;
	const gone = s.find(([ms, v]) => v === null && ms >= (drawn[0]?.[0] ?? 0));
	// The fade's own frames: from the last one still at full (else the trace start) to the first without it.
	const from = drawn.filter(([, v]) => v >= full * 0.98).at(-1)?.[0] ?? 0;
	const upTo = [from, ...s.map(([ms]) => ms).filter((ms) => ms > from && (!gone || ms <= gone[0]))];
	const maxGap = Math.max(0, ...upTo.slice(1).map((ms, i) => ms - upTo[i]));
	return {
		text: s.map(([ms, v]) => `${ms}:${v === null ? '-' : (+v).toFixed(2)}`).join(' '),
		stepped: down && steps >= 2,
		goneAt: gone ? gone[0] : null,
		maxGap
	};
}

/**
 * Checks a fade-out (fadeOutOf): stepped down, and gone, no earlier than
 * minGone ms after the trace started. Frames further apart than half the fade
 * cannot show its steps (SwiftShader over a dense area draws a frame in 0.5 to
 * 1 s): such a trace prints a skip line with its frame gap instead of a check.
 */
function fadeCheck(check, label, f, fadeMs, minGone = fadeMs * 0.9) {
	if (f.maxGap > fadeMs / 2) {
		console.log(`skip ${label}  (frames up to ${f.maxGap} ms apart, too far for a ${fadeMs} ms fade; ${f.text})`);
		return;
	}
	check(f.stepped && f.goneAt !== null && f.goneAt >= minGone, label, f.text);
}

/**
 * Replay's panel as it stands, unscrolled: [ok, label, detail] for the play
 * button inside the panel and above the bottom menu with nothing scrolled, one
 * scrolling element in the panel, and the device step's line naming `name`.
 */
async function replayPanel(page, name) {
	const m = await page.evaluate(() => {
		const panel = document.querySelector('.sidebar .panel-container');
		if (!panel) return null;
		const box = (e) => (e ? e.getBoundingClientRect().toJSON() : null);
		const menu = [...document.querySelectorAll('.bottom-menu')]
			.map((e) => e.getBoundingClientRect())
			.find((r) => r.height > 0);
		const line = document.querySelector('.device-panel .fold-line');
		const scrollers = [panel, ...panel.querySelectorAll('*')].filter((e) =>
			/auto|scroll/.test(getComputedStyle(e).overflowY)
		);
		return {
			panel: box(panel),
			play: box(document.querySelector('.replay-panel .dock .play-btn')),
			stats: box(document.querySelector('.replay-panel .dock .stats-row')),
			legend: box(document.querySelector('.replay-panel .dock .legend-bar')),
			loadInSteps: !!document.querySelector('.drives-step .load-btn'),
			loadInDock: !!document.querySelector('.dock .load-btn'),
			floor: Math.min(menu ? menu.top : innerHeight, innerHeight),
			line: line
				? { text: line.querySelector('.fl-text').textContent.replace(/\s+/g, ' ').trim(), ...box(line) }
				: null,
			scrollers: scrollers.map((e) => e.className.split(' ')[0] || e.tagName.toLowerCase()),
			scrolled:
				scrollers.reduce((a, e) => a + e.scrollTop, 0) + document.scrollingElement.scrollTop
		};
	});
	if (!m) return [[false, 'Replay panel open', 'no .sidebar .panel-container']];
	const { panel, play, floor, line, stats, legend } = m;
	return [
		[
			!!play && m.scrolled === 0 && play.top >= panel.top && play.bottom <= Math.min(panel.bottom, floor),
			'the play button is in view above the bottom menu, nothing scrolled',
			play
				? `play ${Math.round(play.top)}..${Math.round(play.bottom)}, panel ${Math.round(panel.top)}..${Math.round(panel.bottom)}, menu top ${Math.round(floor)}, scrolled ${m.scrolled} px`
				: 'no play button'
		],
		[
			!!stats && !!legend && stats.top >= panel.top && legend.bottom <= Math.min(panel.bottom, floor),
			'the trip stats and speed legend are in the dock, in view unscrolled',
			stats && legend
				? `stats ${Math.round(stats.top)}..${Math.round(stats.bottom)}, legend to ${Math.round(legend.bottom)}, menu top ${Math.round(floor)}`
				: 'no stats row or legend in the dock'
		],
		[m.loadInSteps && !m.loadInDock, 'Load Trip is in the drives step, not the dock'],
		[m.scrollers.length === 1, 'the panel has one scrolling element', m.scrollers.join(', ')],
		[
			!!line && line.text.includes(name) && line.top >= panel.top && line.bottom <= floor,
			`the device step names ${name}`,
			line ? `"${line.text}" at ${Math.round(line.top)}..${Math.round(line.bottom)}` : 'no device line'
		]
	];
}

module.exports = {
	replayPanel,
	BASE,
	DEVICE_IDS,
	run,
	api,
	sql,
	sleep,
	newestDrive,
	tripQuery,
	tripEnds,
	project,
	cameraSettled,
	traceOpacity,
	fadeOutOf,
	fadeCheck
};
