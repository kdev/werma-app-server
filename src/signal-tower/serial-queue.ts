import {
  Inject,
  Injectable,
  type OnApplicationShutdown,
} from '@nestjs/common';

export const SERIAL_PORT = Symbol('SERIAL_PORT');

export interface SerialLine {
  write(data: string): unknown;
  onLine(listener: (line: string) => void): void;
  close?(): Promise<void>;
}

export type Request = (
  command: string,
  isReply: (line: string) => boolean,
) => Promise<string>;

export const REPLY_TIMEOUT_MS = 1000;

// Serializes all access to the device: tasks can only be started after the previous have finished
@Injectable()
export class SerialQueue implements OnApplicationShutdown {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private waiting?: {
    isReply: (line: string) => boolean;
    resolve: (line: string) => void;
  };

  constructor(@Inject(SERIAL_PORT) private readonly port: SerialLine) {
    port.onLine((raw) => {
      const line = raw.trim();
      // Lines nobody waits for (echoes, late answers after a timeout) are dropped.
      if (this.waiting?.isReply(line)) this.waiting.resolve(line);
    });
  }

  // Runs after every onModuleDestroy hook, so the final "off" write is already done.
  async onApplicationShutdown() {
    await this.tail;
    await this.port.close?.();
  }

  // True when no task is running or waiting.
  get idle(): boolean {
    return this.pending === 0;
  }

  // Runs `task` once all earlier tasks are done
  run<T>(task: (request: Request) => Promise<T>): Promise<T> {
    this.pending++;
    const result = this.tail
      .then(() => task(this.request))
      .finally(() => this.pending--);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private readonly request: Request = (command, isReply) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        reject(
          new Error(
            `No answer to "${command.trim()}" within ${REPLY_TIMEOUT_MS} ms`,
          ),
        );
      }, REPLY_TIMEOUT_MS);
      this.waiting = {
        isReply,
        resolve: (line) => {
          clearTimeout(timer);
          this.waiting = undefined;
          resolve(line);
        },
      };
      this.port.write(command);
    });
}
