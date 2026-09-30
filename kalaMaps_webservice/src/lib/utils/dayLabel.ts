/** dd.mm.yyyy, local. */
export function dayLabel(d: Date): string {
	const p = (n: number) => String(n).padStart(2, '0');
	return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}
