#!/usr/bin/env node
// The docs/screenshots/*.png, rendered from the rows below against the demo stack
// (demo/README.md): made-up people only. A row is a page plus its URL camera, as in
// the /demo beats, and the look of its map: frame a shot in the app and copy
// longitude/latitude/zoom/pitch/bearing from its URL.
// For the photograph only, the map's credit line starts with a mark and FICTIONAL.
// Usage: NODE_PATH=<dir holding puppeteer-core> node tests/ui/doc_shots.cjs [base] [id ...]
// (mints a km_sessions row; puppeteer-core is not a webservice dependency)
const crypto = require('crypto');
const path = require('path');

const args = process.argv.slice(2);
const BASE = args.find((a) => a.startsWith('http')) || 'http://localhost:27195';
const ONLY = args.filter((a) => !a.startsWith('http'));
const { CHROME, psqlFor, sqlWith } = require('./harness.cjs');
const OUT = path.join(__dirname, '../../../docs/screenshots');
const VIEWPORT = { width: 1305, height: 581 };
const FICTIONAL = 'Fictional data';

/** A drive of the Office car, off the motorway into Winterthur. A demo stack started anew has other times. */
const DRIVE = {
	device: 'osmand:53',
	from: '2026-12-16T21:23:05Z',
	to: '2026-12-16T21:44:48Z'
};

// id, route, look, lat, lng, zoom, pitch, bearing, query, then
const SHOTS = [
	['map', '/map', 'dark', 47.522, 8.765, 11.7, 55, -12, {}, everyPoint],
	['heatmap', '/map', 'dark', 47.499, 8.712, 13.2, 60, 25, { layers: 'traffic' }, cellsOnly],
	['replay', '/trip-replay', 'dark', 47.4876, 8.7033, 15, 60, 20, DRIVE, seek('2026-12-16T21:41:00Z')]
];

/** Map: the device panel's All range, so every stored point shows; then the panel closed. */
async function everyPoint(page) {
	await page.waitForSelector('.tr-dates .km-bar button');
	await page.$$eval('.tr-dates .km-bar button', (bs) => bs.find((b) => b.textContent.trim() === 'All').click());
	await page.click('[aria-label="Toggle devices"]');
	return '';
}

/** Traffic map: the overlay alone (layers=traffic, no track cloud), the device panel closed. */
async function cellsOnly(page) {
	await page.waitForSelector('[aria-label="Toggle devices"]');
	await page.click('[aria-label="Toggle devices"]');
	return '';
}

/**
 * Replay: put the playhead at `at` and Follow. Of the row's camera only pitch
 * survives: the trip fit sets centre and zoom, Follow centres the playhead at
 * zoom 15 or more and turns to its course. Then close the controls and open the
 * route strip.
 */
function seek(at) {
	return async (page) => {
		await page.waitForFunction(
			() => document.querySelector('input.slider') && document.querySelector('.stats-row .stat-val')?.textContent !== '0'
		);
		const f = (Date.parse(at) - Date.parse(DRIVE.from)) / (Date.parse(DRIVE.to) - Date.parse(DRIVE.from));
		await page.$eval(
			'input.slider',
			(el, v) => {
				el.value = String(v);
				el.dispatchEvent(new Event('input', { bubbles: true }));
			},
			f
		);
		await sleep(800);
		await page.click('button[title="Enable follow"]');
		const shown = await page.$eval('.pos-time', (el) => el.textContent.trim());
		await page.click('button[title="Trip controls"]');
		// Follow holds the playhead beside the controls panel also once it is closed; a
		// change of the window's width puts it back in the middle of the whole map.
		await page.setViewport({ ...VIEWPORT, width: VIEWPORT.width - 1 });
		await sleep(500);
		await page.setViewport(VIEWPORT);
		await page.click('button[title="Speed statistics"]');
		// The strip is drawn at once; its band follows with the answer.
		await page.waitForSelector('[data-testid="route-strip"] .median', { timeout: 20000 });
		return shown;
	};
}

/**
 * Put the mark in front of the map's credit, in the credit's own font, colour and
 * separator. MapLibre rewrites that line when the map moves, so this is for the
 * moment before the photograph.
 */
async function markCredit(page) {
	await page.$eval(
		'.maplibregl-ctrl-attrib-inner',
		async (credit, words) => {
			const icon = document.createElement('span');
			icon.className = 'material-icons';
			icon.textContent = 'theater_comedy';
			icon.style.fontSize = '14px';
			const mark = document.createElement('span');
			mark.style.cssText = 'display: inline-flex; align-items: center; gap: 5px; vertical-align: top';
			mark.append(icon, words);
			credit.prepend(mark, ' | ');
			await document.fonts.ready;
		},
		FICTIONAL
	);
}

const token = crypto.randomBytes(32).toString('hex');
const hash = crypto.createHash('sha256').update(token).digest('hex');
const sql = sqlWith(psqlFor(BASE));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
	const puppeteer = require('puppeteer-core');
	sql(`INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ('${hash}', 1, now() + interval '10 minutes')`);
	let browser;
	try {
		browser = await puppeteer.launch({
			executablePath: CHROME,
			headless: 'new',
			args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-angle=swiftshader']
		});
		const page = await browser.newPage();
		// Stored data only: no live feed (the /api/live-bridge trail, and a WebSocket
		// that never opens), so the images do not depend on where each device is now.
		const cdp = await page.createCDPSession();
		await cdp.send('Network.enable');
		await cdp.send('Network.setBlockedURLs', { urls: ['*/api/live-bridge*'] });
		await page.evaluateOnNewDocument(() => {
			window.WebSocket = class {
				static CONNECTING = 0;
				static OPEN = 1;
				static CLOSING = 2;
				static CLOSED = 3;
				readyState = 0;
				send() {}
				close() {}
				addEventListener() {}
				removeEventListener() {}
			};
		});
		await page.setViewport(VIEWPORT);
		await page.setCookie({ name: 'km_session', value: token, url: BASE });
		for (const [id, route, look, lat, lng, zoom, pitch, bearing, query = {}, then] of SHOTS) {
			if (ONLY.length && !ONLY.includes(id)) continue;
			const q = new URLSearchParams({
				...query,
				longitude: String(lng),
				latitude: String(lat),
				zoom: String(zoom),
				pitch: String(pitch),
				bearing: String(bearing)
			});
			await page.goto(`${BASE}${route}?${q}`, { waitUntil: 'networkidle2', timeout: 90000 });
			// The page takes its map's look from the user's preference; the row's wins.
			await page.evaluate((l) => (document.documentElement.dataset.map = l), look);
			const note = then ? await then(page) : '';
			// Up to 2 open requests count as idle, as networkidle2 does: a font or a
			// basemap tile from a CDN sometimes never completes.
			await page.waitForNetworkIdle({ idleTime: 1500, concurrency: 2, timeout: 90000 });
			await sleep(2500);
			await markCredit(page);
			await page.screenshot({ path: path.join(OUT, `${id}.png`) });
			console.log(`${id}.png  ${route}${note ? `  ${note}` : ''}`);
		}
	} finally {
		if (browser) await browser.close();
		sql(`DELETE FROM km_sessions WHERE token_hash = '${hash}'`);
	}
})();
