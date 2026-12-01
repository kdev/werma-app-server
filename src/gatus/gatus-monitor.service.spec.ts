import { Logger } from '@nestjs/common';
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

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('applies the rule for the share across all instances', async () => {
    await monitor.check(); // 7 of 8 = 87.5 %
    expect(signalTower.getState()).toEqual({ red: 'off', yellow: 'on', green: 'off' });
    expect(monitor.getStatus()).toMatchObject({
      enabled: true,
      up: 7,
      total: 8,
      percent: 87.5,
      matched: 75,
      state: { red: 'off', yellow: 'on', green: 'off' },
      errors: [],
      pausedUntil: null,
    });
  });

  it('uses onError when an instance fails', async () => {
    counts.b = new Error('b: HTTP 502');
    await monitor.check();
    expect(signalTower.getState()).toEqual({ red: 'on', yellow: 'blink', green: 'off' });
    expect(monitor.getStatus()).toMatchObject({
      matched: 'error',
      state: { red: 'on', yellow: 'blink', green: 'off' },
      errors: ['b: HTTP 502'],
    });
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

  it('passes requestTimeoutSeconds to every request in milliseconds', async () => {
    await monitor.check();
    expect(fetchCount).toHaveBeenCalledWith(config.instances[0], 5000);
    expect(fetchCount).toHaveBeenCalledWith(config.instances[1], 5000);
  });

  it('does not start a second check while one is still running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchCount.mockImplementation(async () => {
      await gate;
      return { up: 1, total: 1 };
    });

    const first = monitor.check();
    await monitor.check(); // returns at once, the first one is still waiting
    expect(fetchCount).toHaveBeenCalledTimes(2); // 2 instances, asked once

    release();
    await first;
    await monitor.check(); // the flag is cleared again
    expect(fetchCount).toHaveBeenCalledTimes(4);
  });

  it('logs a failed switch and carries on with the next check', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const update = vi
      .spyOn(signalTower, 'update')
      .mockRejectedValueOnce(new Error('device gone'));

    await expect(monitor.check()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith('Could not switch the lamp: device gone');
    expect(signalTower.getState().yellow).toBe('off');

    await monitor.check();
    expect(update).toHaveBeenCalledTimes(2);
    expect(signalTower.getState().yellow).toBe('on');
  });

  it('logs a result only when it changes', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    await monitor.check();
    await monitor.check();
    expect(log).toHaveBeenCalledTimes(1);

    counts.b = new Error('b: HTTP 502');
    await monitor.check();
    await monitor.check();
    expect(warn).toHaveBeenCalledTimes(1);

    counts.b = { up: 4, total: 4 };
    await monitor.check();
    expect(log).toHaveBeenCalledTimes(2);
  });

  describe('applyConfig', () => {
    const newConfig: GatusConfig = {
      ...config,
      pollIntervalSeconds: 60,
      instances: [{ name: 'c', url: 'http://c', headers: {} }],
      thresholds: [{ minPercent: 0, state: { green: 'blink' } }],
    };

    beforeEach(() => {
      vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      counts.c = { up: 1, total: 1 };
    });

    it('checks with the new config at once and restarts the timer', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      monitor.onModuleInit();
      await vi.waitFor(() => expect(monitor.getStatus().lastCheck).not.toBeNull());

      monitor.applyConfig(newConfig);
      expect(monitor.getStatus()).toMatchObject({
        lastCheck: null,
        matched: null,
      });
      await vi.waitFor(() => expect(signalTower.getState().green).toBe('blink'));
      expect(fetchCount).toHaveBeenLastCalledWith(newConfig.instances[0], 5000);

      fetchCount.mockClear();
      vi.advanceTimersByTime(30_000); // the old interval is gone
      expect(fetchCount).not.toHaveBeenCalled();
      vi.advanceTimersByTime(30_000);
      expect(fetchCount).toHaveBeenCalledTimes(1);
      monitor.onModuleDestroy();
    });

    it('ignores the same config, so a save elsewhere does not restart the checks', async () => {
      monitor.onModuleInit();
      await vi.waitFor(() => expect(monitor.getStatus().lastCheck).not.toBeNull());
      const lastCheck = monitor.getStatus().lastCheck;

      monitor.applyConfig(structuredClone(config));
      expect(monitor.getStatus().lastCheck).toBe(lastCheck);
      monitor.onModuleDestroy();
    });

    it('turns Gatus control off with null', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      monitor.onModuleInit();
      await vi.waitFor(() => expect(monitor.getStatus().lastCheck).not.toBeNull());
      fetchCount.mockClear();

      monitor.applyConfig(null);
      expect(monitor.getStatus()).toMatchObject({ enabled: false, lastCheck: null });
      vi.advanceTimersByTime(60_000);
      await monitor.check();
      expect(fetchCount).not.toHaveBeenCalled();
    });

    it('turns Gatus control on when there was no config', async () => {
      const idle = new GatusMonitorService(new ConfigService({}), fetchCount, signalTower);
      idle.onModuleInit();
      expect(idle.getStatus().enabled).toBe(false);

      idle.applyConfig(newConfig);
      expect(idle.getStatus().enabled).toBe(true);
      await vi.waitFor(() => expect(idle.getStatus().lastCheck).not.toBeNull());
      idle.onModuleDestroy();
    });

    it('drops the result of a check that still used the old config and checks again', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      fetchCount.mockImplementationOnce(async () => {
        await gate;
        return { up: 0, total: 1 };
      });
      const running = monitor.check(); // old config, waits

      monitor.applyConfig(newConfig);
      release();
      await running;

      expect(monitor.getStatus()).toMatchObject({
        up: 1,
        total: 1,
        matched: 0,
      });
      expect(signalTower.getState()).toEqual({
        red: 'off',
        yellow: 'off',
        green: 'blink',
      });
      monitor.onModuleDestroy();
    });
  });

  it('checks right on start, then every pollIntervalSeconds until shutdown', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const check = vi.spyOn(monitor, 'check').mockResolvedValue();

    monitor.onModuleInit();
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(check).toHaveBeenCalledTimes(2);

    monitor.onModuleDestroy();
    vi.advanceTimersByTime(60_000);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
