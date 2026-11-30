import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SerialQueue } from './serial-queue.js';
import { INITIAL_STATE, type SignalTowerState } from './signal-tower.types.js';
import {
  checkWriteReply,
  isReadReply,
  isWriteReply,
  parseReadReply,
  READ_COMMAND,
  toCommand,
} from './werma-protocol.js';

export const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 5000);

@Injectable()
export class SignalTowerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SignalTowerService.name);
  private state: SignalTowerState = { ...INITIAL_STATE };
  private poller?: ReturnType<typeof setInterval>;
  private pollFailing = false;

  constructor(private readonly queue: SerialQueue) {}

  onModuleInit() {
    // Set the initial state to match the expected initial state.
    this.update(INITIAL_STATE).catch((error: Error) =>
      this.logger.error(`Initial write failed: ${error.message}`),
    );
    this.poller = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
  }

  onModuleDestroy() {
    clearInterval(this.poller);
  }

  getState(): SignalTowerState {
    return { ...this.state };
  }

  update(changes: Partial<SignalTowerState>): Promise<SignalTowerState> {
    return this.queue.run(async (request) => {
      const next = { ...this.state, ...changes };
      checkWriteReply(await request(toCommand(next), isWriteReply));
      this.state = next;
      return this.getState();
    });
  }

  // Reads the real state from the device, but skips the turn while another request is queued.
  async poll(): Promise<void> {
    if (!this.queue.idle) return;
    try {
      this.state = await this.queue.run(async (request) =>
        parseReadReply(await request(READ_COMMAND, isReadReply)),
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
