// A page takes the app's shared parts (docs/development.md, "Shared parts"). One
// rule per part, so that its owner is let off that rule alone.

const report = (context, message) => (node) => context.report({ node, message });

/** A rule that reports whatever one of the selectors matches. */
const forbid = (message, selectors) => ({
	meta: { type: 'problem', schema: [] },
	create: (context) =>
		Object.fromEntries(selectors.map((selector) => [selector, report(context, message)]))
});

// `devices`, `group.devices`, `devices.filter(...)`, `deviceList`; not `deviceFields`.
const DEVICES =
	':matches([expression.name=/(devices|deviceList)$/i], [expression.property.name=/(devices|deviceList)$/i], [expression.callee.object.name=/(devices|deviceList)$/i])';
const PRESET = '/^\\s*(Today|Yesterday)\\s*$/';
const MAP_MOVE =
	'CallExpression[callee.property.name="on"][arguments.0.value=/^(move|zoom|moveend|zoomend)$/]';
const TILE_SIZE = ':matches([left.value=256], [left.value=512])';

/** The name `x` of a statement that is `clearTimeout(x)`, with or without an `if`. */
function cleared(source, node) {
	if (node.type === 'IfStatement') {
		if (node.alternate) return null;
		const then = node.consequent;
		if (then.type !== 'BlockStatement') return cleared(source, then);
		return then.body.length === 1 ? cleared(source, then.body[0]) : null;
	}
	const call = node.type === 'ExpressionStatement' ? node.expression : null;
	return call?.type === 'CallExpression' && call.callee.name === 'clearTimeout' && call.arguments[0]
		? source.getText(call.arguments[0])
		: null;
}

/** clearTimeout(x) and, later in the same block, x = setTimeout(...). */
const debounce = {
	meta: { type: 'problem', schema: [] },
	create(context) {
		const source = context.sourceCode;
		const check = (statements) => {
			const names = new Set();
			for (const statement of statements) {
				const name = cleared(source, statement);
				if (name) names.add(name);
				const set = statement.type === 'ExpressionStatement' ? statement.expression : null;
				if (
					set?.type === 'AssignmentExpression' &&
					set.right.type === 'CallExpression' &&
					set.right.callee.name === 'setTimeout' &&
					names.has(source.getText(set.left))
				)
					context.report({
						node: statement,
						message:
							'A timer restarted by hand is a debounce: take createBurstDebounce from $lib/utils/follow/refineScheduler (maxWaitMs Infinity for a plain one).'
					});
			}
		};
		return {
			BlockStatement: (node) => check(node.body),
			SvelteScriptElement: (node) => check(node.body)
		};
	}
};

export const sharedParts = {
	rules: {
		'device-list': forbid(
			'A device selection of its own: take DevicePanel from $lib/components/map/DevicePanel.svelte (onpick, picked), or DeviceMultiSelect in a settings form.',
			[
				`SvelteElement[name.name="select"] SvelteEachBlock${DEVICES}`,
				`SvelteEachBlock${DEVICES} SvelteElement[name.name=/^(option|button)$/]`,
				`SvelteEachBlock${DEVICES} SvelteElement[name.name="input"] SvelteAttribute[key.name="type"] > SvelteLiteral[value=/^(radio|checkbox)$/]`
			]
		),
		'date-field': forbid(
			'A native date field: take TrackRange from $lib/components/insights/TrackRange.svelte for a track range, or KmDateInput for one date in a form.',
			[
				'SvelteElement[name.name="input"] > SvelteStartTag > SvelteAttribute[key.name="type"] > SvelteLiteral[value=/^(date|datetime-local|month|week)$/]'
			]
		),
		'date-panel': forbid(
			'DatePanel is opened by TrackRange: take $lib/components/insights/TrackRange.svelte.',
			[
				'ImportDeclaration[source.value=/DatePanel\\.svelte$/] > ImportDefaultSpecifier',
				'ImportExpression[source.value=/DatePanel\\.svelte$/]'
			]
		),
		'range-preset': forbid(
			'Date range presets of its own: take TrackRange, whose presets are in $lib/utils/trackRangePreset.ts.',
			[
				`Property[key.name="label"][value.value=${PRESET}]`,
				`SvelteElement[name.name="button"] > SvelteText[value=${PRESET}]`
			]
		),
		'zoom-refetch': forbid(
			'Loading by map movement built by hand: take LodTrackLoader and zoomBracket from $lib/utils/follow/trackLod, with createBurstDebounce from $lib/utils/follow/refineScheduler.',
			[`${MAP_MOVE} CallExpression[callee.name=/^(fetch|setTimeout)$/]`]
		),
		'metres-per-pixel': forbid(
			'Metres per pixel worked out by hand: pick the level of detail with zoomBracket and LodTrackLoader from $lib/utils/follow/trackLod.',
			[
				'Literal[value>40070000][value<40080000]',
				'Literal[value>156543][value<156544]',
				`BinaryExpression[operator="*"]${TILE_SIZE}[right.operator="**"][right.left.value=2]:not([right.right.type="Literal"])`
			]
		),
		debounce,
		haversine: forbid(
			'A haversine of its own: take haversineM or haversineKm from $lib/utils/routeGeometry.',
			[
				'CallExpression[callee.object.name="Math"][callee.property.name=/^(asin|atan2)$/]:has(CallExpression[callee.object.name="Math"][callee.property.name="sqrt"])'
			]
		),
		'date-label': forbid(
			'A date written by hand: take the forms of $lib/utils/dateLabels (a YYYY-MM-DD key is isoDate in $lib/utils/pulseWindow).',
			[
				'CallExpression[callee.property.name=/^toLocale(Date|Time)String$/]',
				'CallExpression[callee.property.name="toLocaleString"][callee.object.callee.name="Date"]'
			]
		),
		dialog: forbid(
			'A dialog of its own: take $lib/components/Sheet.svelte for a sheet, or askConfirm from $lib/confirm/store for a question.',
			['SvelteElement[name.name="dialog"]']
		)
	}
};

// Who may build a part, by path under src, and why.
const REVIEW = [
	'lib/components/insights/ReviewMap.svelte',
	'lib/picture/reviewTrack.ts',
	'lib/server/storage/review.ts',
	'routes/(protected)/insights/review/+page.svelte'
];
const OWNERS = {
	// DevicePanel is the selection itself.
	'device-list': [
		'lib/components/map/DevicePanel.svelte',
		// The table of what is stored per device, with its ticks and row actions: not a selection.
		'routes/(protected)/settings/data/+page.svelte'
	],
	// TrackRange is the one place that opens DatePanel.
	'date-panel': ['lib/components/insights/TrackRange.svelte'],
	// The presets of TrackRange's line and of the date panel it opens.
	'range-preset': ['lib/utils/trackRangePreset.ts', 'lib/components/map/DatePanel.svelte'],
	// Review's own zoom code, until improve/review-range is merged.
	'zoom-refetch': REVIEW,
	'metres-per-pixel': [
		...REVIEW,
		// Projection geometry, no level of detail: a picture's ground, the heat grid,
		// arrow spacing, the camera's dead band and leash, the flow particles' pace.
		'lib/picture/model.ts',
		'lib/utils/heatGrid.ts',
		'lib/utils/trackChevrons.ts',
		'lib/utils/viewport/ViewportManager.ts',
		'lib/utils/viewport/cameraRecenter.ts',
		'lib/utils/flow/flowLayer.ts'
	],
	// The one haversine.
	haversine: ['lib/utils/routeGeometry.ts'],
	// The forms of dates themselves.
	'date-label': ['lib/utils/dateLabels.ts'],
	// The shared sheet and the app's confirmation.
	dialog: ['lib/components/Sheet.svelte', 'lib/confirm/ConfirmDialog.svelte']
};

// The rule for the bulk bar and its ticks in Settings belongs here once that
// component is in the tree.

/** The config blocks: every rule over src, then each owner let off its own. */
export default [
	{
		files: ['src/**/*.{js,ts,svelte}'],
		plugins: { shared: sharedParts },
		ignores: ['src/**/*.test.ts'],
		rules: {
			...Object.fromEntries(Object.keys(sharedParts.rules).map((n) => [`shared/${n}`, 'error'])),
			// A component's or a page's own timer; the layers and stores under lib keep theirs.
			'shared/debounce': 'off',
			// The browser's own boxes; askConfirm is the app's.
			'no-restricted-globals': [
				'error',
				...['confirm', 'alert'].map((name) => ({
					name,
					message: `The browser's ${name} box: take askConfirm from $lib/confirm/store.`
				}))
			],
			'no-restricted-properties': [
				'error',
				...['confirm', 'alert'].map((property) => ({
					object: 'window',
					property,
					message: `The browser's ${property} box: take askConfirm from $lib/confirm/store.`
				}))
			]
		}
	},
	{
		files: ['src/**/*.svelte', 'src/**/*.svelte.{js,ts}'],
		rules: { 'shared/debounce': 'error' }
	},
	...Object.entries(OWNERS).map(([name, paths]) => ({
		// A literal path: brackets and parentheses of a route folder are not patterns.
		files: paths.map((p) => `src/${p}`.replace(/[()[\]]/g, '\\$&')),
		rules: { [`shared/${name}`]: 'off' }
	}))
];
