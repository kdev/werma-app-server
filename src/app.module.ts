import { Module } from '@nestjs/common';
import { SignalTowerModule } from './signal-tower/signal-tower.module.js';

@Module({
  imports: [SignalTowerModule],
})
export class AppModule {}
