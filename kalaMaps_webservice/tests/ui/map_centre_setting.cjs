#!/usr/bin/env node
// Map centre on /settings/system: one row for the point, not one per key. Saving
// "lat, lon" writes both webservice.map_center_* keys through /api/settings, a bad
// value writes neither, and revert returns both to the default. Ends with the
// setting reverted to its default.
// Usage: node tests/ui/map_centre_setting.cjs [base]
const ui = require('./harness.cjs');

const row = (page) =>
	page.evaluate(() => {
		const r = document.querySelector('[data-testid="map-centre"]');
		return r && { value: r.querySelector('input').value, state: r.querySelector('.state').innerText };
	});
/** The page's own load data, which carries the stored overrides. */
const loadData = (page) =>
	page.evaluate(async () => (await fetch('/settings/system/__data.json')).text());

ui.run(async ({ page, check, base }) => {
	await page.goto(`${base}/settings/system`, { waitUntil: 'networkidle2', timeout: 60000 });
	const shown = (s) => page.evaluate((s) => document.body.innerText.includes(s), s);
	const rows = await page.$$('[data-testid="map-centre"]');
	check(rows.length === 1, 'one map-centre row', `${rows.length}`);
	check(!(await shown('map_center_lat')) && !(await shown('map_center_lon')), 'no per-key rows');

	const start = await row(page);
	check(
		/Using default/.test(start.state) && /^\d+\.\d{5}, \d+\.\d{5}$/.test(start.value),
		'default shown as one point',
		`${start.value} | ${start.state}`
	);

	const typeAndCommit = async (v) => {
		await page.focus('[data-testid="map-centre"] input');
		await page.$eval('[data-testid="map-centre"] input', (i) => i.select());
		await page.type('[data-testid="map-centre"] input', v);
		await page.keyboard.press('Tab');
		await ui.sleep(1200);
	};

	await typeAndCommit('46.94809 7.44744');
	let r = await row(page);
	check(r.value === '46.94809, 7.44744' && /Override/.test(r.state), 'saved: one row, overridden', `${r.value} | ${r.state}`);
	const dump = await loadData(page);
	check(
		dump.includes('webservice.map_center_lat') &&
			dump.includes('46.94809') &&
			dump.includes('webservice.map_center_lon') &&
			dump.includes('7.44744'),
		'both keys carry the new values'
	);

	await typeAndCommit('91, 8');
	r = await row(page);
	const warn = await page.evaluate(() => document.querySelector('.notice.warn')?.innerText ?? '');
	check(/Latitude must be within/.test(warn), 'bad latitude is refused with a message', warn.trim());
	check((await loadData(page)).includes('46.94809'), 'refused value wrote nothing');

	await page.click('[data-testid="map-centre"] .revert');
	await ui.sleep(1200);
	r = await row(page);
	check(/Using default/.test(r.state), 'revert restores the default state', r.state);
	const after = await loadData(page);
	check(!after.includes('46.94809') && !after.includes('7.44744'), 'both keys cleared');
	await page.goto(`${base}/settings/system`, { waitUntil: 'networkidle2', timeout: 60000 });
	const again = await row(page);
	check(again.value === start.value, 'default point shown again after reload', again.value);
});
