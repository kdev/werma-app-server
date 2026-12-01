import {
  Body,
  Controller,
  Get,
  InternalServerErrorException,
  Logger,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AdminGuard } from '../auth/admin.guard.js';
import { ErrorResponseSchema } from '../signal-tower/signal-tower.types.js';
import {
  ConfigPutSchema,
  ConfigResponseSchema,
  type ConfigPut,
  type ConfigResponse,
} from './config-editor.dto.js';
import {
  EDITABLE_SECTIONS,
  FILE_ONLY,
  mergeUpdate,
  pendingRestart,
  toView,
} from './config-editor.js';
import { ConfigFileService, conflict, fileName } from './config-file.service.js';
import type { AppConfig } from './configuration.js';
import { changedPaths } from './object-path.js';

@Controller('config')
@UseGuards(AdminGuard)
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  description: 'Login required',
  standardSchema: ErrorResponseSchema,
})
export class ConfigController {
  private readonly logger = new Logger(ConfigController.name);
  private readonly running: Pick<AppConfig, 'server' | 'signalTower'>;

  constructor(
    private readonly file: ConfigFileService,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.running = {
      server: configService.get('server', { infer: true }),
      signalTower: configService.get('signalTower', { infer: true }),
    };
  }

  @Get()
  @ApiOkResponse({
    description: 'config.yaml without the file-only settings and without header values.',
    standardSchema: ConfigResponseSchema,
  })
  async getConfig(): Promise<ConfigResponse> {
    const { version, raw, config } = await this.file.read();
    let view: ConfigResponse['config'];
    try {
      view = toView(raw);
    } catch (error) {
      throw new InternalServerErrorException(`${fileName()} is ${(error as Error).message}`);
    }
    return {
      version,
      config: view,
      fileOnly: [...FILE_ONLY],
      pendingRestart: pendingRestart(config, this.running),
    };
  }

  @Put()
  @ApiOkResponse({
    description:
      'Saved to config.yaml. Used right away, except the settings listed in pendingRestart.',
    standardSchema: ConfigResponseSchema,
  })
  @ApiBadRequestResponse({ standardSchema: ErrorResponseSchema })
  @ApiConflictResponse({
    description: 'config.yaml was changed since `version` was read',
    standardSchema: ErrorResponseSchema,
  })
  async saveConfig(
    @Body({ schema: ConfigPutSchema }) { version, config }: ConfigPut,
  ): Promise<ConfigResponse> {
    const before = await this.file.read();
    if (before.version !== version) throw conflict();
    const sections = mergeUpdate(before.raw, config);
    await this.file.write(version, sections);
    // Names the changed settings
    const changed = EDITABLE_SECTIONS.flatMap((section) =>
      changedPaths(before.raw[section], sections[section], [section]),
    );
    this.logger.log(`Config saved by the admin, changed: ${changed.join(', ') || 'nothing'}`);
    return this.getConfig();
  }
}
