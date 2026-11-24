#!/usr/bin/env node
// TrackRange marks what its range IS: the matching preset is aria-pressed (and
// .active); a range matching none marks the range line (.custom). On /map's
// device panel and on Replay's panel, at a phone size. Usage:
// node tests/ui/track_range_preset.cjs [base]
const ui = require('./harness.cjs');

const LABELS = ['Today', 'Yesterday', '7 days', 'Month', 'All'];

/** Labels of the pressed presets and whether the range line is marked custom. */
const state = (page) =>
	page.evaluate(() => ({
		pressed: [...document.querySelectorAll('.tr-dates .km-bar button')]
			.filter((b) => b.getAttribute('aria-pressed') === 'true')
			.map((b) => b.textContent.trim()),
		unpressed: [...document.querySelectorAll('.tr-dates .km-bar button')].filter(
			(b) => b.getAttribute('aria-pressed') === 'false'
		).length,
		custom: !!document.querySelector('.tr-dates .fold-line.active'),
		line: document.querySelector('.tr-dates .fold-line')?.textContent.replace(/\s+/g, ' ').trim()
	}));

const clickPreset = (page, label) =>
	page.evaluate((l) => {
		[...document.querySelectorAll('.tr-dates .km-bar button')]
			.find((b) => b.textContent.trim() === l)
			?.click();
	}, label);

const PAGES = [
	{
		name: '/map device panel',
		url: '/map',
		open: async (page) => {
			await page.waitForSelector('[aria-label="Toggle devices"]', { timeout: 30000 });
			await page.click('[aria-label="Toggle devices"]');
		}
	},
	{
		name: '/trip-replay panel',
		url: '/trip-replay',
		open: async (page) => {
			await page.waitForSelector('.replay-header .panel-btn, .tr-dates .km-bar', { timeout: 30000 });
			if (!(await page.$('.tr-dates .km-bar'))) await page.click('.replay-header .panel-btn');
		}
	}
];

ui.run(
	async ({ page, check, base }) => {
		for (const pg of PAGES) {
			await page.goto(base + pg.url, { waitUntil: 'networkidle2' });
			await pg.open(page);
			await page.waitForSelector('.tr-dates .km-bar button', { timeout: 30000 });
			for (const label of LABELS) {
				await clickPreset(page, label);
				await ui.sleep(200);
				const s = await state(page);
				check(
					s.pressed.join() === label && s.unpressed === LABELS.length - 1 && !s.custom,
					`${pg.name}: ${label} is the one pressed preset, the line is not marked`,
					JSON.stringify(s)
				);
			}
			// A shifted range matches no preset: none pressed, the line marked.
			await clickPreset(page, '7 days');
			await page.click('.tr-dates .fold-line');
			await page.waitForSelector('.tr-panel .split-button.right', { timeout: 10000 });
			// The last unit is the year: moved out of the hour that counts as "now".
			await page.$$eval('.tr-panel .split-button.left', (bs) => bs[bs.length - 1].click());
			await ui.sleep(200);
			await page.click('.tr-dates .fold-line');
			await ui.sleep(200);
			let s = await state(page);
			check(
				s.pressed.length === 0 && s.custom,
				`${pg.name}: a range shifted a year back presses no preset and marks the line`,
				JSON.stringify(s)
			);
			// The date panel's own Today button lands on the Today preset again.
			await page.click('.tr-dates .fold-line');
			await page.evaluate(() =>
				[...document.querySelectorAll('.tr-panel button')]
					.find((b) => b.textContent.trim() === 'Today')
					?.click()
			);
			await ui.sleep(200);
			await page.click('.tr-dates .fold-line');
			await ui.sleep(200);
			s = await state(page);
			check(
				s.pressed.join() === 'Today' && !s.custom,
				`${pg.name}: Today picked in the date panel presses Today`,
				JSON.stringify(s)
			);
		}
	},
	{ viewport: { width: 390, height: 844 } }
);
