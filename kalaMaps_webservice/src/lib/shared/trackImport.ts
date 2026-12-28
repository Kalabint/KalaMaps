/** What the import of track files shows and what its requests and the loader agree on. */

/** One request's share of a gzipped file, under adapter-node's 512 KB BODY_SIZE_LIMIT. */
export const PIECE_BYTES = 384 * 1024;
/** The gzipped file as stored. */
export const MAX_GZIP_BYTES = 200 * 1024 * 1024;
/** The file itself: what a gzip may unpack to. */
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;

/**
 * km_devices.unique_id of a device made by an import: bookkeeping, not an identifier to
 * show (isImportId).
 */
export const importDeviceId = (key: string): string => `imported:${key}`;
export const isImportId = (uniqueId: string): boolean => /^imported:[0-9a-f]{16}$/.test(uniqueId);

export type FileStatus =
	| 'uploading'
	| 'stored'
	| 'checking'
	| 'checked'
	| 'go'
	| 'loading'
	| 'loaded'
	| 'remove'
	| 'removing'
	| 'removed'
	| 'failed';

/** The statuses that change without the user: the list asks again while one is there. */
export const WORKING: readonly FileStatus[] = [
	'stored',
	'checking',
	'go',
	'loading',
	'remove',
	'removing'
];

export type FileAction = 'go' | 'retry' | 'remove' | 'discard';

/** Two neighbours in time, one from the file and one from the device. */
export interface Seam {
	/** Time of the file's fix. */
	ms: number;
	meters: number;
	seconds: number;
	kmh: number;
}

/** What the loader found in a file (km_file_import.content). */
export interface FileContent {
	format?: string;
	/** Tracks the file names (GPX); null: the format names none. */
	tracks?: number | null;
	points?: number;
	first?: number | null;
	last?: number | null;
	km?: number;
	bounds?: [number, number, number, number] | null;
	derived?: number;
	/** Left out of the file itself, by reason. */
	skipped?: Record<string, number>;
	/** Against the device's own positions: new, there already, only archived there. */
	added?: number;
	present?: number;
	archived?: number;
	farthest?: Seam | null;
	fastest?: Seam | null;
	/** Seams too long and fast to be a journey. */
	jumps?: number;
	removed?: number;
}

export interface ImportFile {
	id: number;
	serverId: string;
	deviceId: number;
	deviceName: string;
	name: string;
	kind: string | null;
	size: number;
	storedSize: number;
	status: FileStatus;
	progress: number;
	error: string | null;
	content: FileContent;
	/** It has rows in km_positions that can be taken out. */
	loaded: boolean;
	createdAt: number;
	startedAt: number | null;
	finishedAt: number | null;
	uploadedBy: string | null;
}
