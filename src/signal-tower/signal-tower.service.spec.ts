import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseConfiguration } from '../config/configuration.js';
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
    service = new SignalTowerService(
      new SerialQueue(device),
      new ConfigService(parseConfiguration('')),
    );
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

  it('switches the lamp off and completes on shutdown', async () => {
    await service.update({ red: 'on', green: 'blink' });
    let completed = false;
    service.changes.subscribe({ complete: () => (completed = true) });
    await service.onModuleDestroy();
    expect(device.digits).toBe('00000');
    expect(completed).toBe(true);
    await expect(service.update({ red: 'on' })).rejects.toThrow(/shutting down/);
  });

  it('still completes on shutdown when switching off fails', async () => {
    device.failure = 'error';
    let completed = false;
    service.changes.subscribe({ complete: () => (completed = true) });
    await service.onModuleDestroy();
    expect(completed).toBe(true);
  });

  it('only counts API updates as manual changes', async () => {
    service.onModuleInit(); // writes the initial state
    await vi.waitFor(() => expect(device.digits).toBe('00000'));
    await service.update({ red: 'on' }, 'auto');
    expect(service.lastManualChangeAt).toBeUndefined();
    await service.update({ red: 'off' });
    expect(service.lastManualChangeAt).toBeInstanceOf(Date);
    await service.onModuleDestroy();
  });
});

describe('SignalTowerService polling', () => {
  let service: SignalTowerService;
  let poll: ReturnType<typeof vi.fn<SignalTowerService['poll']>>;

  beforeEach(() => {
    // only the interval is faked; the simulator still answers via real setTimeout
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    service = new SignalTowerService(
      new SerialQueue(new DeviceSimulator()),
      new ConfigService(parseConfiguration('signalTower: { pollIntervalSeconds: 2 }')),
    );
    poll = vi.fn<SignalTowerService['poll']>().mockResolvedValue();
    service.poll = poll;
  });

  afterEach(() => vi.useRealTimers());

  it('polls every pollIntervalSeconds, converted to milliseconds', () => {
    service.onModuleInit();
    vi.advanceTimersByTime(1999);
    expect(poll).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(poll).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('stops polling on shutdown', async () => {
    service.onModuleInit();
    await service.onModuleDestroy();
    vi.advanceTimersByTime(10_000);
    expect(poll).not.toHaveBeenCalled();
  });

  it('takes over a new poll interval right away', () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    service.onModuleInit();
    vi.advanceTimersByTime(1000);
    service.applyConfig({ pollIntervalSeconds: 10 });
    vi.advanceTimersByTime(9999);
    expect(poll).not.toHaveBeenCalled(); // the old 2 s interval is gone
    vi.advanceTimersByTime(1);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('does not start polling from a new config after shutdown', async () => {
    service.onModuleInit();
    await service.onModuleDestroy();
    service.applyConfig({ pollIntervalSeconds: 1 });
    vi.advanceTimersByTime(10_000);
    expect(poll).not.toHaveBeenCalled();
  });
});
