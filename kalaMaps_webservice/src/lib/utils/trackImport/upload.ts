/** A chosen file to the webservice: gzipped in the browser, sent in pieces. */
import { MAX_GZIP_BYTES, PIECE_BYTES } from '$lib/shared/trackImport';

async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
	const res = await fetch(path, init);
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(body.message ?? `${res.status} ${res.statusText}`);
	return body;
}

export const postJson = (path: string, data: unknown) =>
	call(path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(data)
	});

const gzip = (file: Blob): Promise<Blob> =>
	new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).blob();

/**
 * Sends one file for a device. `onShare` hears how much of it is there (0..1). Resolves
 * with `duplicate` when the device has that file already.
 */
export async function uploadFile(
	file: File,
	device: { serverId: string; deviceId: number },
	onShare: (share: number) => void = () => {}
): Promise<{ id: number; duplicate: boolean }> {
	const packed = await gzip(file);
	if (packed.size > MAX_GZIP_BYTES) throw new Error('The file is too large.');
	const { id } = await postJson('/api/devices/import/files', { ...device, name: file.name });
	const path = `/api/devices/import/files/${id}`;
	for (let at = 0; at < packed.size; at += PIECE_BYTES) {
		await call(`${path}?at=${at}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/octet-stream' },
			body: packed.slice(at, at + PIECE_BYTES)
		});
		onShare(Math.min(1, (at + PIECE_BYTES) / packed.size));
	}
	return (await postJson(path, { action: 'finish' })) as { id: number; duplicate: boolean };
}
