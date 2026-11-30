import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from './config/configuration.js';
import { SignalTowerModule } from './signal-tower/signal-tower.module.js';

@Module({
  imports: [SignalTowerModule],
  imports: [
    // config.yaml as custom configuration file, see src/config/configuration.ts
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    SignalTowerModule,
  ],
})
export class AppModule {}
