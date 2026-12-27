// What visibleWindow's reads get back from a list of fixes, for tests of its callers.
// The SQL itself is tested in shareHidden.db.test.ts.
import { inCircles } from '../../../src/lib/shared/shareRules';

export function fakeShareRows<F extends { ts: number; lat: number; lng: number }>(
	fixes: F[],
	sql: string,
	params: unknown[]
): F[] {
	const [a, b] = params.slice(2, 4).map((p) => Date.parse(p as string));
	let rows = fixes.filter((p) =>
		/fixtime < \$3/.test(sql)
			? p.ts < a
			: /fixtime > \$3/.test(sql)
				? p.ts > a
				: p.ts >= a && p.ts <= b
	);
	// The read for what lies outside the areas also hands them over.
	if (params.length === 7) {
		const [lats, lngs, ms] = params.slice(4) as number[][];
		const areas = lats.map((lat, i) => ({ lat, lng: lngs[i], m: ms[i] }));
		rows = rows.filter((p) => !inCircles(p, areas));
	}
	if (/DESC/.test(sql)) rows.reverse();
	return /LIMIT 1\s*$/.test(sql) ? rows.slice(0, 1) : rows;
}
