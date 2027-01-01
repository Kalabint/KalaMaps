#!/usr/bin/env node
// The docs/screenshots/*.png, rendered from the rows below against the demo stack
// (demo/README.md): simulated people only. A row is a page plus its URL camera, as in
// the /demo beats: frame a shot in the app and copy longitude/latitude/zoom/pitch/
// bearing from its URL. Each row is photographed in both looks, page and map alike:
// <id>.png dark, <id>-bright.png bright.
// For the photograph only, the map's credit line starts with a mark and FICTIONAL.
// Usage: NODE_PATH=<dir holding puppeteer-core> node tests/ui/doc_shots.cjs [base] [row ...]
// A row is named as its pictures are (map, live); none named means all. lint_shots.py
// refuses a commit with one look of a row alone.
// `live` follows a device that is driving at that moment (LIVE): give it a base whose
// stack has one, `doc_shots.cjs http://localhost:<port> live`.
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

/** A drive with engine values, in town and on the motorway. A demo stack started anew has other times. */
const OBD_DRIVE = {
	device: 'osmand:54',
	from: '2026-11-26T14:14:33Z',
	to: '2026-11-26T14:43:18Z'
};

/** A whole month of one person, in the browser's zone (this machine's). */
const MONTH = {
	device: 'osmand:53',
	period: `${new Date(2026, 7, 1).toISOString()}/${new Date(2026, 7, 31, 23, 59, 59, 999).toISOString()}`
};

/** A device that is on the road whenever the stack runs. */
const LIVE = 'Taxi 1';

// id, route, lat, lng, zoom, pitch, bearing, query, then, { height, crop, live }
// `height`: the window's; `crop`: how much of it the picture keeps.
const SHOTS = [
	['map', '/map', 47.522, 8.765, 11.7, 55, -12, {}, everyPoint],
	['heatmap', '/map', 47.499, 8.712, 13.2, 60, 25, { layers: 'traffic' }, cellsOnly],
	['replay', '/trip-replay', 47.4876, 8.7033, 15, 60, 20, DRIVE, seek('2026-12-16T21:41:00Z')],
	['drive', '/insights/route-analysis', 47.5, 8.7, 11, 0, 0, OBD_DRIVE, driveChart, { height: 800 }],
	['review', '/insights/review', 47.5, 8.7, 11, 0, 0, MONTH, month, { height: 800, crop: 746 }],
	['live', '/map', 47.5, 8.72, 14, 55, 0, {}, follow(LIVE), { live: true }]
];

const ROWS = SHOTS.map((row) => row[0]);
const unknown = ONLY.filter((a) => !ROWS.includes(a));
if (unknown.length) {
	console.error(`no such row: ${unknown.join(', ')}. The rows: ${ROWS.join(', ')}`);
	process.exit(1);
}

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
 * Route analysis with a drive linked: its Drive view, the map over the chart. The
 * device's other tracks off and the chart pulled up so that the engine rows are in view.
 */
async function driveChart(page) {
	const press = (words) =>
		page
			.waitForFunction(
				(w) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === w),
				{ timeout: 60000 },
				words
			)
			.then((b) => b.click());
	await press('Drive');
	await page.waitForFunction(() => document.querySelector('.dc .chart')?.textContent.includes('rpm'), {
		timeout: 60000
	});
	await page.$$eval('.device-item', (rows) =>
		rows.find((r) => r.querySelector('input:checked'))?.querySelector('input').click()
	);
	await sleep(500);
	const grip = await (await page.$('.dock-resize')).boundingBox();
	const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y - 112, { steps: 8 });
	await page.mouse.up();
	// The whole drive in the map left over.
	await page.evaluate(async (drive) => {
		const q = new URLSearchParams({ from: drive.from, to: drive.to, zoom: '24', server: 'osmand' });
		const res = await fetch(`/api/trip-replay/${drive.device.split(':')[1]}?${q}`);
		const { positions } = await res.json();
		const lngs = positions.map((p) => p.lng);
		const lats = positions.map((p) => p.lat);
		window.__kalaMap.fitBounds(
			[
				[Math.min(...lngs), Math.min(...lats)],
				[Math.max(...lngs), Math.max(...lats)]
			],
			{ padding: 40, duration: 0 }
		);
	}, OBD_DRIVE);
	await page.mouse.move(0, 0);
	return '';
}

/** Review: wait for the figures and the month's lines on the map over them. */
async function month(page) {
	await page.waitForSelector('.tiles .tile');
	await page.waitForSelector('.card .month .day');
	await page.waitForSelector('.rm .maplibregl-canvas');
	return '';
}

/**
 * Live: a click on the device's row follows it; then close the panel and the card,
 * which would cover the vehicle, and wait until the way ahead has been answered and
 * the gauge shows motion.
 */
function follow(name) {
	return async (page) => {
		await page.waitForSelector('.device-item .device-name');
		const ahead = page.waitForResponse((r) => r.url().includes('/api/predict-path') && r.ok(), {
			timeout: 60000
		});
		await page.$$eval(
			'.device-item',
			(rows, wanted) => rows.find((r) => r.querySelector('.device-name').textContent.trim() === wanted).click(),
			name
		);
		await ahead;
		await page.click('[aria-label="Toggle devices"]');
		await page.click('[aria-label="Close the card"]');
		await page.waitForFunction(() => parseFloat(document.querySelector('#speed-gauge')?.textContent) > 20, {
			timeout: 120000
		});
		return name;
	};
}

/**
 * In the page before its scripts: hold the root's mode and map look, which the server
 * and the layout fill from the user's preferences (theme.ts reads both). The layout's
 * own write is dropped on the way in: a map made straight after it (Review's) reads
 * the look before an observer can put it back.
 */
function holdLook(look) {
	let held = null;
	const set = () => {
		const root = document.documentElement;
		if (!root) return;
		if (held !== root) {
			held = root;
			const data = root.dataset;
			const kept = new Proxy(data, {
				get: (t, k) => t[k],
				set: (t, k, v) => {
					t[k] = k === 'theme' || k === 'map' ? look : v;
					return true;
				}
			});
			Object.defineProperty(root, 'dataset', { get: () => kept });
		}
		const data = root.dataset;
		if (data.theme !== look) data.theme = look;
		if (data.map !== look) data.map = look;
	};
	new MutationObserver(set).observe(document, {
		subtree: true,
		childList: true,
		attributeFilter: ['data-theme', 'data-map']
	});
}

/** In the page before its scripts: a WebSocket that never opens. */
function muteSocket() {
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
}

/**
 * Put the mark in front of the map's credit, in the credit's own font, colour and
 * separator. MapLibre rewrites that line when the map moves, so this is for the
 * moment before the photograph. Review's map has a credit line of its own.
 */
async function markCredit(page) {
	await page.$eval(
		'.maplibregl-ctrl-attrib-inner, .rm .credit',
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
		const cdp = await page.createCDPSession();
		await cdp.send('Network.enable');
		await page.setCookie({ name: 'km_session', value: token, url: BASE });
		const pictures = SHOTS.filter((row) => !ONLY.length || ONLY.includes(row[0])).flatMap((row) => [
			[row[0], 'dark', ...row.slice(1)],
			[`${row[0]}-bright`, 'bright', ...row.slice(1)]
		]);
		for (const [name, look, route, lat, lng, zoom, pitch, bearing, query = {}, then, opts = {}] of pictures) {
			// Stored data only, but for a live row: no live feed (the /api/live-bridge
			// trail, and a WebSocket that never opens), so the images do not depend on
			// where each device is now.
			await cdp.send('Network.setBlockedURLs', { urls: opts.live ? [] : ['*/api/live-bridge*'] });
			const muted = opts.live ? null : await page.evaluateOnNewDocument(muteSocket);
			await page.setViewport({ ...VIEWPORT, height: opts.height ?? VIEWPORT.height });
			const q = new URLSearchParams({
				...query,
				longitude: String(lng),
				latitude: String(lat),
				zoom: String(zoom),
				pitch: String(pitch),
				bearing: String(bearing)
			});
			const held = await page.evaluateOnNewDocument(holdLook, look);
			await page.goto(`${BASE}${route}?${q}`, { waitUntil: 'networkidle2', timeout: 90000 });
			const note = then ? await then(page) : '';
			// Up to 2 open requests count as idle, as networkidle2 does: a font or a
			// basemap tile from a CDN sometimes never completes.
			await page.waitForNetworkIdle({ idleTime: 1500, concurrency: 2, timeout: 90000 });
			await sleep(2500);
			await markCredit(page);
			const { width, height } = page.viewport();
			await page.screenshot({
				path: path.join(OUT, `${name}.png`),
				clip: { x: 0, y: 0, width, height: opts.crop ?? height }
			});
			await page.removeScriptToEvaluateOnNewDocument(held.identifier);
			if (muted) await page.removeScriptToEvaluateOnNewDocument(muted.identifier);
			console.log(`${name}.png  ${route}${note ? `  ${note}` : ''}`);
		}
	} finally {
		if (browser) await browser.close();
		sql(`DELETE FROM km_sessions WHERE token_hash = '${hash}'`);
	}
})();
