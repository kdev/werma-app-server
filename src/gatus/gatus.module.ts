import { Module, type OnModuleInit } from '@nestjs/common';
import { ConfigFileService } from '../config/config-file.service.js';
import { SignalTowerModule } from '../signal-tower/signal-tower.module.js';
import { fetchUpCount } from './gatus-client.js';
import { GATUS_FETCH, GatusMonitorService } from './gatus-monitor.service.js';
import { GatusController } from './gatus.controller.js';

@Module({
  imports: [SignalTowerModule],
  controllers: [GatusController],
  providers: [GatusMonitorService, { provide: GATUS_FETCH, useValue: fetchUpCount }],
})
export class GatusModule implements OnModuleInit {
  constructor(
    private readonly file: ConfigFileService,
    private readonly monitor: GatusMonitorService,
  ) {}

  onModuleInit() {
    this.file.changes.subscribe((config) =>
      this.monitor.applyConfig(config.statusPages?.gatus ?? null),
    );
  }
}
