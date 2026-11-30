import { DeviceSimulator } from './device-simulator.js';
import { SerialQueue } from './serial-queue.js';
import { SignalTowerService } from './signal-tower.service.js';
import type { SignalTowerState } from './signal-tower.types.js';

const OFF: SignalTowerState = { red: 'off', yellow: 'off', green: 'off' };

describe('SignalTowerService.changes', () => {
  let device: DeviceSimulator;
  let service: SignalTowerService;
  let seen: SignalTowerState[];

  beforeEach(() => {
    device = new DeviceSimulator();
    service = new SignalTowerService(new SerialQueue(device));
    seen = [];
    service.changes.subscribe((state) => seen.push(state));
  });

  it('emits the current state right on subscribe', () => {
    expect(seen).toEqual([OFF]);
  });

  it('emits after a successful update', async () => {
    await service.update({ red: 'on' });
    expect(seen).toEqual([OFF, { ...OFF, red: 'on' }]);
  });

  it('emits when polling finds a state changed from outside', async () => {
    device.digits = '20000';
    await service.poll();
    expect(seen).toEqual([OFF, { ...OFF, green: 'blink' }]);
  });

  it('does not emit when nothing changed', async () => {
    await service.poll(); // device still reports 00000
    await service.update({ red: 'off' });
    expect(seen).toEqual([OFF]);
  });

  it('does not emit when the device rejects an update', async () => {
    device.failure = 'error';
    await expect(service.update({ red: 'on' })).rejects.toThrow();
    expect(seen).toEqual([OFF]);
  });

  it('completes on shutdown', () => {
    let completed = false;
    service.changes.subscribe({ complete: () => (completed = true) });
    service.onModuleDestroy();
    expect(completed).toBe(true);
  });
});
