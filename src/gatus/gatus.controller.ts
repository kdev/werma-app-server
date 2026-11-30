import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { GatusMonitorService } from './gatus-monitor.service.js';
import { GatusStatusSchema, type GatusStatus } from './gatus.types.js';

@Controller('gatus')
export class GatusController {
  constructor(private readonly monitor: GatusMonitorService) {}

  @Get()
  @ApiOkResponse({
    description: 'Result of the last status check and whether a manual change pauses it.',
    standardSchema: GatusStatusSchema,
  })
  getStatus(): GatusStatus {
    return this.monitor.getStatus();
  }
}
