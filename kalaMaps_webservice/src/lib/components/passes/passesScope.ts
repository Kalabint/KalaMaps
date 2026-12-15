/**
 * The Passes query's device scope: the shared selection (the same selectedDevices
 * store Replay and Route analysis use) as a `device_ids` CSV. Ticking the
 * DevicePanel's checkboxes arrives as a burst of one-device changes, so each
 * change is pushed and only the selection once the burst quiets is committed:
 * the query re-runs once per commit, not once per tick.
 */
import { encodeDeviceRefs, type DeviceRef } from '$lib/deviceRef';

export interface ScopeDebouncer {
	/** Records `refs` as the selection to commit once it has quiets for the delay. */
	push(refs: DeviceRef[]): void;
	/** Drops any pending commit (teardown). */
	cancel(): void;
}

/** The quiet period after the last push before the selection is committed. */
export const SCOPE_QUIET_MS = 300;

export function createScopeDebouncer(
	commit: (deviceIds: string) => void,
	quietMs: number = SCOPE_QUIET_MS
): ScopeDebouncer {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let pending: DeviceRef[] = [];
	return {
		push(refs) {
			pending = refs;
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				const ids = encodeDeviceRefs(pending);
				pending = [];
				commit(ids);
			}, quietMs);
		},
		cancel() {
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
			pending = [];
		}
	};
}
