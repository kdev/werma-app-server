import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import {
  ErrorResponseSchema,
  SignalTowerStateSchema,
  type SignalTowerState,
} from '../signal-tower/signal-tower.types.js';
import { WebhooksService } from './webhooks.service.js';

// Next to GET /signal-tower/events (SSE, see SignalTowerController), which only answers GET.
@Controller('signal-tower/events')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  // No @Body: whatever the sender posts (Discord, Gatus, GitHub, ...) is ignored.
  @Post(':name/:token')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Triggers a webhook event from config.yaml (webhooks.events)',
    description:
      'Switches the lamp to the state of the event, colors it leaves out are switched off. ' +
      'Counts as a manual change, so Gatus pauses for manualPauseMinutes.',
  })
  @ApiOkResponse({ description: 'The new state', standardSchema: SignalTowerStateSchema })
  @ApiNotFoundResponse({
    description: 'Unknown event or wrong token',
    standardSchema: ErrorResponseSchema,
  })
  @ApiBadGatewayResponse({
    description: 'The device did not accept the command',
    standardSchema: ErrorResponseSchema,
  })
  triggerEvent(
    @Param('name') name: string,
    @Param('token') token: string,
  ): Promise<SignalTowerState> {
    return this.webhooks.trigger(name, token);
  }
}
