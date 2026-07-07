import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Chokepoint guard. Every server route that reads GPS positions/tracks must pass
 * through the device-authz chokepoint (`authorizeDevices` for the multi-device
 * tile/track endpoints, or `requireDeviceAccess` for the single-device path).
 *
 * This is a SOURCE scan, not an execution test: a route that queries a position
 * table but never references either authz function could silently serve another
 * user's tracks. We derive the route list by scanning (no hardcoded path), so a
 * NEW position route added without authz is caught the moment it lands.
 */

const ROUTES_DIR = path.resolve(__dirname, '../../../src/routes');

// The position/track source tables. A route that selects from any of these is a
// position-read route and must be guarded.
const POSITION_TABLES = ['km_positions', 'km_pruned', 'tc_positions'];

// The two entry points of the device-authz chokepoint.
const AUTHZ_FNS = ['authorizeDevices', 'requireDeviceAccess'];

// Walk for SvelteKit server endpoints. The position-data endpoints are all
// `+server.ts` handlers (that is the layer that issues DB queries); page/UI
// files (`+page.svelte`, `+page.server.ts`) are device-admin surfaces that name
// these tables only in labels/config, not as query sources, so they are not
// position-read routes and are intentionally out of scope.
function findServerEndpoints(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...findServerEndpoints(full));
		} else if (entry.name === '+server.ts') {
			out.push(full);
		}
	}
	return out;
}

// True if the source references a position table in a way that reads it as a
// data source. We strip line/block comments first so a "never serve tc_positions"
// note does not, on its own, mark a file as a position route.
function stripComments(src: string): string {
	return src
		.replace(/\/\*[\s\S]*?\*\//g, ' ') // block comments
		.replace(/(^|[^:])\/\/[^\n]*/g, '$1 '); // line comments (avoid eating http://)
}

function referencesPositionTable(src: string): string[] {
	const code = stripComments(src);
	return POSITION_TABLES.filter((t) => code.includes(t));
}

function referencesAuthz(src: string): boolean {
	return AUTHZ_FNS.some((fn) => src.includes(fn));
}

describe('position-read routes go through the device-authz chokepoint', () => {
	const endpoints = findServerEndpoints(ROUTES_DIR);

	it('scan finds the known position routes (guard is actually looking at something)', () => {
		// Sanity floor: if the scan returns nothing, the test silently passes for
		// the wrong reason. We expect at least the MVT and trip-replay routes
		// (the dev-sim route was removed with the sim vertical).
		const positionRoutes = endpoints.filter((f) => referencesPositionTable(readFileSync(f, 'utf8')).length > 0);
		expect(positionRoutes.length).toBeGreaterThanOrEqual(2);

		const rel = positionRoutes.map((f) => path.relative(ROUTES_DIR, f));
		expect(rel.some((p) => p.includes('mvt'))).toBe(true);
		expect(rel.some((p) => p.includes('trip-replay'))).toBe(true);
	});

	it('every route that queries a position table references authorizeDevices or requireDeviceAccess', () => {
		const offenders: string[] = [];

		for (const file of endpoints) {
			const src = readFileSync(file, 'utf8');
			const tables = referencesPositionTable(src);
			if (tables.length === 0) continue; // not a position route
			if (!referencesAuthz(src)) {
				offenders.push(`${path.relative(ROUTES_DIR, file)} (reads ${tables.join(', ')}, no authz)`);
			}
		}

		// If this fails, each listed file is a position route that bypasses the
		// chokepoint — that filename IS the finding.
		expect(offenders, `position routes missing device authz:\n${offenders.join('\n')}`).toEqual([]);
	});
});
