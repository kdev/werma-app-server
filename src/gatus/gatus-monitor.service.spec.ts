import { ConfigService } from '@nestjs/config';
import { parseConfiguration } from '../config/configuration.js';
import { DeviceSimulator } from '../signal-tower/device-simulator.js';
import { SerialQueue } from '../signal-tower/serial-queue.js';
import { SignalTowerService } from '../signal-tower/signal-tower.service.js';
import type { UpCount } from './gatus-client.js';
import type { GatusConfig } from './gatus-config.js';
import { GatusMonitorService, type GatusFetch } from './gatus-monitor.service.js';

const config: GatusConfig = {
  pollIntervalSeconds: 30,
  requestTimeoutSeconds: 5,
  manualPauseMinutes: 10,
  instances: [
    { name: 'a', url: 'http://a', headers: {} },
    { name: 'b', url: 'http://b', headers: {} },
  ],
  thresholds: [
    { minPercent: 100, state: { green: 'on' } },
    { minPercent: 75, state: { yellow: 'on' } },
    { minPercent: 0, state: { red: 'blink' } },
  ],
  onError: { state: { red: 'on', yellow: 'blink' } },
};

describe('GatusMonitorService', () => {
  let signalTower: SignalTowerService;
  let counts: Record<string, UpCount | Error>;
  let fetchCount: ReturnType<typeof vi.fn<GatusFetch>>;
  let monitor: GatusMonitorService;

  beforeEach(() => {
    signalTower = new SignalTowerService(
      new SerialQueue(new DeviceSimulator()),
      new ConfigService(parseConfiguration('')),
    );
    counts = { a: { up: 3, total: 4 }, b: { up: 4, total: 4 } };
    fetchCount = vi.fn<GatusFetch>(({ name }) => {
      const count = counts[name];
      return count instanceof Error ? Promise.reject(count) : Promise.resolve(count);
    });
    monitor = new GatusMonitorService(new ConfigService({ statusPages: { gatus: config } }), fetchCount, signalTower);
  });

  afterEach(() => vi.useRealTimers());

  it('applies the rule for the share across all instances', async () => {
    await monitor.check(); // 7 of 8 = 87.5 %
    expect(signalTower.getState()).toEqual({ red: 'off', yellow: 'on', green: 'off' });
    expect(monitor.getStatus()).toMatchObject({
      enabled: true,
      up: 7,
      total: 8,
      percent: 87.5,
      matched: 75,
      errors: [],
      pausedUntil: null,
    });
  });

  it('uses onError when an instance fails', async () => {
    counts.b = new Error('b: HTTP 502');
    await monitor.check();
    expect(signalTower.getState()).toEqual({ red: 'on', yellow: 'blink', green: 'off' });
    expect(monitor.getStatus()).toMatchObject({ matched: 'error', errors: ['b: HTTP 502'] });
  });

  it('uses onError when no monitor has a result', async () => {
    counts = { a: { up: 0, total: 0 }, b: { up: 0, total: 0 } };
    await monitor.check();
    expect(monitor.getStatus().matched).toBe('error');
    expect(signalTower.getState().red).toBe('on');
  });

  it('does not write when the lamp already shows the target', async () => {
    await monitor.check();
    const update = vi.spyOn(signalTower, 'update');
    await monitor.check();
    expect(update).not.toHaveBeenCalled();
  });

  it('pauses after a manual change and resumes afterwards', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await signalTower.update({ green: 'blink' });
    await monitor.check();
    expect(signalTower.getState().green).toBe('blink');
    expect(monitor.getStatus().pausedUntil).toBe(
      new Date(Date.now() + 10 * 60_000).toISOString(),
    );

    vi.advanceTimersByTime(10 * 60_000 + 1);
    await monitor.check();
    expect(signalTower.getState()).toEqual({ red: 'off', yellow: 'on', green: 'off' });
    expect(monitor.getStatus().pausedUntil).toBeNull();
  });

  it('does not count its own changes as manual', async () => {
    await monitor.check();
    expect(signalTower.lastManualChangeAt).toBeUndefined();
  });

  it('does nothing without a config', async () => {
    const idle = new GatusMonitorService(new ConfigService({}), fetchCount, signalTower);
    idle.onModuleInit();
    await idle.check();
    expect(fetchCount).not.toHaveBeenCalled();
    expect(idle.getStatus().enabled).toBe(false);
  });
});
