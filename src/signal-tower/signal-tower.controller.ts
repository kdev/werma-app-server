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
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { map, type Observable } from 'rxjs';
import { SignalTowerService } from './signal-tower.service.js';
import {
  ChangesSchema,
  COLORS,
  ErrorResponseSchema,
  MODES,
  SignalTowerOptionsSchema,
  SignalTowerStateSchema,
  type Changes,
  type SignalTowerOptions,
  type SignalTowerState,
} from './signal-tower.types.js';

@Controller('signal-tower')
export class SignalTowerController {
  constructor(private readonly signalTower: SignalTowerService) {}

  @Get()
  @ApiOkResponse({ standardSchema: SignalTowerStateSchema })
  getState(): SignalTowerState {
    return this.signalTower.getState();
  }

  // Server side events send the current state
  @Sse('events')
  @ApiProduces('text/event-stream')
  @ApiOkResponse({
    description:
      'Sends the state on connect and on every change; each `data` is the full state as JSON.',
    standardSchema: SignalTowerStateSchema,
  })
  events(): Observable<MessageEvent> {
    return this.signalTower.changes.pipe(map((state) => ({ data: state })));
  }

  @Post()
  @ApiCreatedResponse({ standardSchema: SignalTowerStateSchema })
  @ApiBadRequestResponse({ standardSchema: ErrorResponseSchema })
  @ApiBadGatewayResponse({
    description: 'The device did not accept the command',
    standardSchema: ErrorResponseSchema,
  })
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
  @ApiOkResponse({ standardSchema: SignalTowerOptionsSchema })
  @Header('Allow', 'GET, POST, OPTIONS')
  getOptions(): SignalTowerOptions {
    return { colors: COLORS, modes: MODES };
  }
}
