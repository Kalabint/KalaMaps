import { writable } from 'svelte/store';

export interface Device {
  deviceId: number;
  name?: string;
  disabled?: boolean;
}

function createDevicesStore() {
  const { subscribe, set, update } = writable<Device[]>([]);

  return {
    subscribe,
    set: (devices: Device[]) => set(devices),
    add: (device: Device) => update(devices => [...devices, device]),
    remove: (deviceId: number) => update(devices => devices.filter(d => d.deviceId !== deviceId)),
    update: (deviceId: number, updates: Partial<Omit<Device, 'deviceId'>>) =>
      update(devices => devices.map(d => d.deviceId === deviceId ? { ...d, ...updates } : d)),
    reset: () => set([])
  };
}

export const devices = createDevicesStore();

// Store for selected device IDs
export const selectedDeviceIDs = writable<number[]>([]);
