import { createHash, timingSafeEqual } from 'node:crypto';
import { BadGatewayException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/configuration.js';
import { SignalTowerService } from '../signal-tower/signal-tower.service.js';
import { toFullState, type SignalTowerState } from '../signal-tower/signal-tower.types.js';
import type { WebhookEvent, WebhooksConfig } from './webhooks-config.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest();

const sameToken = (given: string, expected: string) =>
  timingSafeEqual(sha256(given), sha256(expected));

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);
  private events = new Map<string, WebhookEvent>();

  constructor(
    configService: ConfigService<AppConfig, true>,
    private readonly signalTower: SignalTowerService,
  ) {
    this.applyConfig(configService.get('webhooks', { infer: true }));
  }

  applyConfig({ events }: WebhooksConfig): void {
    this.events = new Map(events.map((event) => [event.name, event]));
  }

  /**
   * Switches the lamp to the state of the event. Counts as a manual change, so Statuspages like Gatus pauses for
   * manualPauseMinutes. An unknown name and a wrong token get the same answer, so names cannot be
   * found out without a token.
   */
  async trigger(name: string, token: string): Promise<SignalTowerState> {
    const event = this.events.get(name);
    if (!event || !sameToken(token, event.token)) {
      throw new NotFoundException('Unknown event or wrong token');
    }
    let state: SignalTowerState;
    try {
      state = await this.signalTower.update(toFullState(event.state), 'manual');
    } catch (error) {
      throw new BadGatewayException((error as Error).message);
    }
    this.logger.log(`Webhook "${name}" triggered`);
    return state;
  }
}
