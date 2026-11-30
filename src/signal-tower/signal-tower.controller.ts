import {
  BadGatewayException,
  Body,
  Controller,
  Get,
  Header,
  Options,
  Post,
} from '@nestjs/common';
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
