import { Module } from '@nestjs/common';
import { SignalTowerModule } from '../signal-tower/signal-tower.module.js';
import { fetchUpCount } from './gatus-client.js';
import { GATUS_FETCH, GatusMonitorService } from './gatus-monitor.service.js';
import { GatusController } from './gatus.controller.js';

// Reads its settings from the "statusPages.gatus" section of config.yaml via the global ConfigModule.
@Module({
  imports: [SignalTowerModule],
  controllers: [GatusController],
  providers: [GatusMonitorService, { provide: GATUS_FETCH, useValue: fetchUpCount }],
})
export class GatusModule {}
