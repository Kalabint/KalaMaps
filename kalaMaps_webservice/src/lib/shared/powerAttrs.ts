/**
 * The attributes behind a device's power readout, which not every fix carries: the
 * last value sent stands until a newer one. Attribute, DeviceDetail field, type.
 */
export const POWER_ATTRS = [
	['batteryLevel', 'battery', 'number'],
	['charge', 'charging', 'boolean'],
	// the external supply in volts; the device's own backup cell is `battery`
	['power', 'supplyVolts', 'number'],
	['ignition', 'ignition', 'boolean']
] as const;

/** What stored fixes hold of them: per attribute the newest value and its epoch ms. */
export interface StoredPower {
	serverId: string;
	deviceId: number;
	values: Record<string, { value: unknown; at: number }>;
}
