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

module.exports = {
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
	cameraSettled
};
