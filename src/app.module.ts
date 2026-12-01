import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module.js';
import { ConfigEditorModule } from './config/config-editor.module.js';
import configuration from './config/configuration.js';
import { GatusModule } from './gatus/gatus.module.js';
import { SignalTowerModule } from './signal-tower/signal-tower.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';

@Module({
  imports: [
    // config.yaml as custom configuration file, see src/config/configuration.ts
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    AuthModule,
    ConfigEditorModule,
    SignalTowerModule,
    GatusModule,
    WebhooksModule,
  ],
})
export class AppModule {}
