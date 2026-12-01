import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BehaviorSubject, distinctUntilChanged, type Observable } from 'rxjs';
import type { AppConfig } from '../config/configuration.js';
import type { SignalTowerConfig } from './signal-tower-config.js';
import { SerialQueue } from './serial-queue.js';
import {
  COLORS,
  INITIAL_STATE,
  type SignalTowerState,
} from './signal-tower.types.js';
import {
  checkWriteReply,
  isReadReply,
  isWriteReply,
  parseReadReply,
  READ_COMMAND,
  toCommand,
} from './werma-protocol.js';

export const isSameState = (a: SignalTowerState, b: SignalTowerState) =>
  COLORS.every((color) => a[color] === b[color]);

@Injectable()
export class SignalTowerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SignalTowerService.name);
  private readonly state$ = new BehaviorSubject<SignalTowerState>({
    ...INITIAL_STATE,
  });

  // Emits the current state on subscribe and again on every actual change,
  readonly changes: Observable<SignalTowerState> = this.state$.pipe(
    distinctUntilChanged(isSameState),
  );
  private poller?: ReturnType<typeof setInterval>;
  private pollFailing = false;
  private lastManualChange?: Date;
  private shuttingDown = false;

  private pollIntervalSeconds: number;

  constructor(
    private readonly queue: SerialQueue,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.pollIntervalSeconds = configService.get('signalTower.pollIntervalSeconds', {
      infer: true,
    });
  }

  onModuleInit() {
    // Set the initial state to match the expected initial state.
    this.update(INITIAL_STATE, 'auto').catch((error: Error) =>
      this.logger.error(`Initial write failed: ${error.message}`),
    );
    this.startPolling();
  }


  applyConfig({ pollIntervalSeconds }: Pick<SignalTowerConfig, 'pollIntervalSeconds'>): void {
    if (pollIntervalSeconds === this.pollIntervalSeconds) return;
    this.pollIntervalSeconds = pollIntervalSeconds;
    if (!this.poller) return; // not started yet, or shut down
    clearInterval(this.poller);
    this.startPolling();
    this.logger.log(`Polling the device every ${pollIntervalSeconds} s`);
  }

  private startPolling() {
    this.poller = setInterval(() => void this.poll(), this.pollIntervalSeconds * 1000);
  }

  // Switches the lamp off before the app exits
  async onModuleDestroy() {
    clearInterval(this.poller);
    this.poller = undefined;
    try {
      await this.update(INITIAL_STATE, 'auto');
      this.logger.log('Signal tower switched off');
    } catch (error) {
      this.logger.error(`Switching off failed: ${(error as Error).message}`);
    }
    this.shuttingDown = true;
    this.state$.complete(); // ends open subscriptions on shutdown
  }

  getState(): SignalTowerState {
    return { ...this.state$.value };
  }

  private setState(state: SignalTowerState) {
    this.state$.next({ ...state });
  }

  get lastManualChangeAt(): Date | undefined {
    return this.lastManualChange;
  }

  // source: 'auto' is for automation
  update(
    changes: Partial<SignalTowerState>,
    source: 'manual' | 'auto' = 'manual',
  ): Promise<SignalTowerState> {
    if (this.shuttingDown) {
      return Promise.reject(new Error('Signal tower is shutting down'));
    }
    return this.queue.run(async (request) => {
      const next = { ...this.state$.value, ...changes };
      checkWriteReply(await request(toCommand(next), isWriteReply));
      this.setState(next);
      if (source === 'manual') this.lastManualChange = new Date();
      return this.getState();
    });
  }

  // Reads the real state from the device, but skips the turn while another request is queued.
  async poll(): Promise<void> {
    if (!this.queue.idle) return;
    try {
      this.setState(
        await this.queue.run(async (request) =>
          parseReadReply(await request(READ_COMMAND, isReadReply)),
        ),
      );
      if (this.pollFailing) this.logger.log('Device answers again');
      this.pollFailing = false;
    } catch (error) {
      // Log only the first failure in a row
      if (!this.pollFailing) {
        this.logger.warn(`Polling failed: ${(error as Error).message}`);
      }
      this.pollFailing = true;
    }
  }
}
