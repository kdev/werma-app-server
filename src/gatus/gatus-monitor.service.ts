import { isDeepStrictEqual } from 'node:util';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/configuration.js';
import {
  isSameState,
  SignalTowerService,
} from '../signal-tower/signal-tower.service.js';
import { fetchUpCount } from './gatus-client.js';
import type { GatusConfig } from './gatus-config.js';
import { toFullState } from '../signal-tower/signal-tower.types.js';
import { pickThreshold, upPercent } from './gatus-rules.js';
import type { GatusStatus } from './gatus.types.js';

// Replaceable in tests.
export const GATUS_FETCH = Symbol('GATUS_FETCH');
export type GatusFetch = typeof fetchUpCount;

type CheckStatus = Omit<GatusStatus, 'enabled' | 'pausedUntil'>;

const emptyStatus = (): CheckStatus => ({
  lastCheck: null,
  up: 0,
  total: 0,
  percent: null,
  matched: null,
  state: null,
  errors: [],
});

@Injectable()
export class GatusMonitorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GatusMonitorService.name);
  private timer?: ReturnType<typeof setInterval>;
  private checking = false;
  private lastLogged?: string;
  private config: GatusConfig | null;
  private status = emptyStatus();

  constructor(
    configService: ConfigService<AppConfig, true>,
    @Inject(GATUS_FETCH) private readonly fetchCount: GatusFetch,
    private readonly signalTower: SignalTowerService,
  ) {
    this.config = configService.get('statusPages', { infer: true })?.gatus ?? null;
  }

  onModuleInit() {
    this.start();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  applyConfig(config: GatusConfig | null): void {
    if (isDeepStrictEqual(config, this.config)) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.config = config;
    this.status = emptyStatus();
    this.lastLogged = undefined;
    this.start();
  }

  private start() {
    if (!this.config) {
      this.logger.log('No "statusPages.gatus" section in the config, Gatus control is off');
      return;
    }
    const { instances, pollIntervalSeconds } = this.config;
    this.logger.log(
      `Watching ${instances.length} Gatus instance(s) every ${pollIntervalSeconds} s`,
    );
    void this.check();
    this.timer = setInterval(() => void this.check(), pollIntervalSeconds * 1000);
  }

  getStatus(): GatusStatus {
    const pausedUntil = this.pausedUntil();
    return {
      enabled: this.config !== null,
      ...this.status,
      state: this.status.state && { ...this.status.state },
      errors: [...this.status.errors],
      pausedUntil: pausedUntil?.toISOString() ?? null,
    };
  }

  private pausedUntil(now = Date.now()): Date | undefined {
    const lastManual = this.signalTower.lastManualChangeAt;
    if (!this.config || !lastManual) return undefined;
    const until = lastManual.getTime() + this.config.manualPauseMinutes * 60_000;
    return until > now ? new Date(until) : undefined;
  }

  async check(): Promise<void> {
    const config = this.config;
    if (!config || this.checking) return;
    this.checking = true;
    try {
      await this.runCheck(config);
    } catch (error) {
      this.logger.error(`Could not switch the lamp: ${(error as Error).message}`);
    } finally {
      this.checking = false;
    }
    // The config was replaced while this check ran: check again with the new one right away.
    if (this.config !== config) await this.check();
  }

  private async runCheck(config: GatusConfig) {
    const results = await Promise.allSettled(
      config.instances.map((instance) =>
        this.fetchCount(instance, config.requestTimeoutSeconds * 1000),
      ),
    );
    if (this.config !== config) return; // outdated, see check()
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [(result.reason as Error).message] : [],
    );
    const counts = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    const { up, total, percent } = upPercent(counts);
    if (errors.length === 0 && percent === null) {
      errors.push('No monitor has a result yet');
    }

    const rule =
      errors.length > 0 || percent === null ? null : pickThreshold(percent, config.thresholds);
    const matched = rule ? rule.minPercent : 'error';
    const target = toFullState(rule ? rule.state : config.onError.state);
    this.status = {
      lastCheck: new Date().toISOString(),
      up,
      total,
      percent,
      matched,
      state: target,
      errors,
    };
    this.logChange(percent, matched, errors);

    if (this.pausedUntil()) return;
    if (isSameState(this.signalTower.getState(), target)) return;
    await this.signalTower.update(target, 'auto');
  }

  private logChange(percent: number | null, matched: number | 'error', errors: string[]) {
    const key = `${matched}|${errors.join(';')}`;
    if (key === this.lastLogged) return;
    this.lastLogged = key;
    if (matched === 'error') {
      this.logger.warn(`Gatus check failed, using onError: ${errors.join('; ')}`);
    } else {
      this.logger.log(`${percent!.toFixed(1)} % UP, using threshold ${matched} %`);
    }
  }
}
