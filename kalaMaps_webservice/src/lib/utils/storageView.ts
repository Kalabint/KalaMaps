export type StorageView = 'summary' | 'details';
export const STORAGE_VIEW_KEY = 'km_storage_view';

/** The stored choice; anything unknown or missing falls back to the Summary. */
export const parseStorageView = (raw: string | null): StorageView =>
	raw === 'details' ? 'details' : 'summary';
