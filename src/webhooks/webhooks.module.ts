import { Module, type OnModuleInit } from '@nestjs/common';
import { ConfigFileService } from '../config/config-file.service.js';
import { SignalTowerModule } from '../signal-tower/signal-tower.module.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  imports: [SignalTowerModule],
  controllers: [WebhooksController],
  providers: [WebhooksService],
})
export class WebhooksModule implements OnModuleInit {
  constructor(
    private readonly file: ConfigFileService,
    private readonly webhooks: WebhooksService,
  ) {}

  onModuleInit() {
    this.file.changes.subscribe((config) => this.webhooks.applyConfig(config.webhooks));
  }
}
