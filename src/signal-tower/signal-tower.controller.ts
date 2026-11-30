import {
  BadGatewayException,
  Body,
  Controller,
  Get,
  Header,
  type MessageEvent,
  Options,
  Post,
  Sse,
} from '@nestjs/common';
import { map, type Observable } from 'rxjs';
import { SignalTowerService } from './signal-tower.service.js';
import {
  ChangesSchema,
  COLORS,
  MODES,
  type Changes,
  type SignalTowerState,
} from './signal-tower.types.js';

@Controller('signal-tower')
export class SignalTowerController {
  constructor(private readonly signalTower: SignalTowerService) {}

  @Get()
  getState(): SignalTowerState {
    return this.signalTower.getState();
  }

  // Server side events send the current state
  @Sse('events')
  events(): Observable<MessageEvent> {
    return this.signalTower.changes.pipe(map((state) => ({ data: state })));
  }

  @Post()
  async update(
    @Body({ schema: ChangesSchema }) changes: Changes,
  ): Promise<SignalTowerState> {
    try {
      return await this.signalTower.update(changes);
    } catch (error) {
      throw new BadGatewayException((error as Error).message);
    }
  }

  @Options()
  @Header('Allow', 'GET, POST, OPTIONS')
  getOptions() {
    return { colors: COLORS, modes: MODES };
  }
}
