// Shared setup for the drive UI checks against a running webservice: a session
// minted straight into km_sessions (deleted again on exit), headless Chrome
// carrying it, one printed line per check, and a non-zero exit on any failure.
// Base URL: argv[2], else http://localhost:27155. Chrome: KM_CHROME, else the
// newest build in the puppeteer cache. Database: KM_PSQL (a psql command ending
// in -tAc), else psql in the postgis container the tested webservice talks to.
const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = process.argv[2] || 'http://localhost:27155';

function findChrome() {
	if (process.env.KM_CHROME) return process.env.KM_CHROME;
	const dir = path.join(os.homedir(), '.cache/puppeteer/chrome');
	const builds = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
	return path.join(dir, builds.at(-1), 'chrome-linux64/chrome');
}
const CHROME = findChrome();
/**
 * Launch flags: WebGL through SwiftShader, as doc_shots.cjs, so the map and its
 * deck layers draw. Without WebGL the map's mount throws and the page's own
 * mount work (its phone media query among it) does not run.
 */
const CHROME_ARGS = [
	'--no-sandbox',
	'--disable-dev-shm-usage',
	'--enable-unsafe-swiftshader',
	'--use-angle=swiftshader'
];

/**
 * The psql command for the database behind the webservice at `base`: the
 * container publishing that port, then the postgis service on one of its
 * networks. So the session lands in the database that server reads, whichever
 * compose project and folder it runs from.
 */
function psqlFor(base) {
	if (process.env.KM_PSQL) return process.env.KM_PSQL;
	const docker = (args) => execSync(`docker ${args}`).toString().trim().split(/\s+/).filter(Boolean);
	const port = new URL(base).port || '80';
	const [web] = docker(`ps -q --filter publish=${port}`);
	if (!web) throw new Error(`no container publishes port ${port}: set KM_PSQL`);
	const nets = docker(`inspect ${web} --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'`);
	for (const net of nets) {
		const [db] = docker(`ps -q --filter network=${net} --filter label=com.docker.compose.service=kalamaps_postgis`);
		if (db) return `docker exec -i ${db} psql -U ${docker(`exec ${db} printenv POSTGRES_USER`)[0]} -d kalamaps_db -tAc`;
	}
	throw new Error(`no postgis container on the networks of ${web}: set KM_PSQL`);
}
/** The two devices every drive check runs for: the phone (speed only) and a car (all engine channels). */
const DEVICE_IDS = [1, 30];
const DAY_MS = 86_400_000;
/** pulse.ts TRIP_GAP_S: a drive whose last fix is younger than this may still get more. */
const TRIP_GAP_MS = 15 * 60_000;

/** A statement run with `psql` (default: the tested webservice's database, looked up once). */
const sqlWith = (psql) => (q) => execSync(`${psql} "${q}"`, { stdio: ['ignore', 'pipe', 'inherit'] });
let ownSql;
const sql = (q) => (ownSql ??= sqlWith(psqlFor(BASE)))(q);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `body({ page, check, base, token })` in one browser with one session,
 * then exits 0, or 1 when a check failed or the body threw. The session lasts
 * `sessionMinutes`: a check that outlives it gets 401 from the API.
 */
async function run(body, { viewport = { width: 1440, height: 900 }, sessionMinutes = 15 } = {}) {
	const puppeteer = require('puppeteer-core');
	const token = crypto.randomBytes(32).toString('hex');
	const hash = crypto.createHash('sha256').update(token).digest('hex');
	sql(
		`INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ('${hash}', 1, now() + interval '${Number(sessionMinutes)} minutes')`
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
			args: CHROME_ARGS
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
 * the browser's zone, skipping one that may still be growing. Returns { key, serverId, deviceId, drive } or null.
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
	// A drive that ended within one trip gap (15 min) may still be growing: its row label would change under the check.
	const drive = drives.find((d) => !d.cut && d.endedAt - d.startedAt <= maxMs && Date.now() - d.endedAt > TRIP_GAP_MS);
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
 * starts with `style`, or a deck layer's opacity by exact `deck` id (the alpha
 * its shader gets: deck draws `opacity` ** (1 / 2.2));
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
		return l ? l.props.opacity ** (1 / 2.2) : null;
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
		frames: drawn.length,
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
	// One drawn frame and none after it: the fade ran between two frames, no gap is measurable.
	if (f.goneAt === null && f.frames < 2) {
		console.log(`skip ${label}  (${f.frames} frame(s) drawn, none after; ${f.text})`);
		return;
	}
	check(f.stepped && f.goneAt !== null && f.goneAt >= minGone, label, f.text);
}

/**
 * Replay's panel as it stands, unscrolled: [ok, label, detail] for the play
 * button inside the sidebar column and above the bottom menu with nothing scrolled, one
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
			side: box(document.querySelector('.sidebar')),
			play: box(document.querySelector('.dock .play-btn')),
			stats: box(document.querySelector('.dock .stats-row')),
			legend: box(document.querySelector('.dock .legend-bar')),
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
	const { panel, side, play, floor, line, stats, legend } = m;
	return [
		[
			!!play && m.scrolled === 0 && play.top >= side.top && play.bottom <= Math.min(side.bottom, floor),
			'the play button is in view above the bottom menu, nothing scrolled',
			play
				? `play ${Math.round(play.top)}..${Math.round(play.bottom)}, sidebar ${Math.round(side.top)}..${Math.round(side.bottom)}, menu top ${Math.round(floor)}, scrolled ${m.scrolled} px`
				: 'no play button'
		],
		[
			!!stats && !!legend && stats.top >= side.top && legend.bottom <= Math.min(side.bottom, floor),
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

/**
 * In the page, before its scripts (page.evaluateOnNewDocument): the Traccar
 * relay socket (/ws/traccar) becomes one this script feeds, and /api/live-bridge
 * answers empty, so the only fixes the page sees are the ones fed. Every other
 * socket and fetch is untouched. window.__liveFeed(frame) delivers one relay
 * frame ({ positions: [...] }) to every open relay socket, through the same
 * onmessage traccar_ws.ts reads a real one with.
 */
function liveShim() {
	const Real = window.WebSocket;
	const socks = [];
	function Relay(url, protocols) {
		if (!String(url).includes('/ws/traccar')) return new Real(url, protocols);
		const ws = { url: String(url), readyState: 0, send() {}, close() {} };
		ws.close = () => {
			ws.readyState = 3;
		};
		socks.push(ws);
		setTimeout(() => {
			ws.readyState = 1;
			if (ws.onopen) ws.onopen({});
		}, 0);
		return ws;
	}
	Object.assign(Relay, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
	window.WebSocket = Relay;
	window.__liveFeed = (frame) => {
		const data = JSON.stringify(frame);
		for (const ws of socks) if (ws.readyState === 1 && ws.onmessage) ws.onmessage({ data });
		return socks.filter((s) => s.readyState === 1).length;
	};
	const realFetch = window.fetch.bind(window);
	window.fetch = (input, init) => {
		const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (u.includes('/api/live-bridge'))
			return Promise.resolve(
				new Response(JSON.stringify({ positions: [], categories: {} }), {
					headers: { 'Content-Type': 'application/json' }
				})
			);
		return realFetch(input, init);
	};
}

/**
 * Recorded drives the live checks feed: moving, about ten minutes, the phone
 * and a car. Fixed windows, so a run is repeatable; picked from km_positions
 * recordings.
 */
const LIVE_DRIVES = [
	{ deviceId: 30, from: '2026-11-14T08:17:24Z', to: '2026-11-14T08:28:06Z' },
	{ deviceId: 1, from: '2026-11-15T20:30:00Z', to: '2026-11-15T20:40:00Z' }
];

/**
 * A recorded drive's raw fixes from km_positions, oldest first, shaped as the
 * relay sends them (speed in knots), each with its serverId: feedLive tags the frame with it, as the relay does. Bounded by device and fixtime, as every read
 * of the archive is. `from`/`to` are ISO strings in UTC.
 */
function recordedDrive(serverId, deviceId, from, to) {
	const q =
		"SELECT json_agg(json_build_object('id', id, 'serverId', server_id, 'deviceId', deviceid, 'latitude', lat, " +
		"'longitude', lon, 'altitude', altitude, 'speed', speed, 'course', course, 'fixTime', " +
		`to_char(fixtime, 'YYYY-MM-DD\\"T\\"HH24:MI:SS.MS\\"Z\\"')) ORDER BY fixtime) ` +
		`FROM km_positions WHERE server_id = '${serverId}' AND deviceid = ${Number(deviceId)} ` +
		`AND fixtime >= '${from}' AND fixtime <= '${to}' AND is_spike IS NOT TRUE`;
	return JSON.parse(sql(q).toString().trim() || '[]') ?? [];
}

/**
 * Feeds fixes to the page's relay socket at `speedup` times their own pace (the
 * gaps between fix times, divided). The fix times stay as recorded. Stops after
 * `untilMs` of recorded time when given. Returns the number fed.
 */
async function feedLive(page, fixes, { speedup = 10, untilMs = Infinity } = {}) {
	const t0 = Date.parse(fixes[0]?.fixTime ?? 0);
	let fed = 0;
	for (let i = 0; i < fixes.length; i++) {
		const t = Date.parse(fixes[i].fixTime);
		if (t - t0 > untilMs) break;
		const open = await page.evaluate((p) => window.__liveFeed({ serverId: p.serverId, positions: [p] }), fixes[i]);
		if (!open) throw new Error('no relay socket open to feed');
		fed++;
		const next = fixes[i + 1] ? Date.parse(fixes[i + 1].fixTime) : t;
		await sleep(Math.min(2000, Math.max(0, (next - t) / speedup)));
	}
	return fed;
}

module.exports = {
	CHROME,
	CHROME_ARGS,
	psqlFor,
	sqlWith,
	LIVE_DRIVES,
	liveShim,
	recordedDrive,
	feedLive,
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
