import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConfigFileService } from './config-file.service.js';
import { ConfigController } from './config.controller.js';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [ConfigController],
  providers: [ConfigFileService],
  exports: [ConfigFileService],
})
export class ConfigEditorModule {}
