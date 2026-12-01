import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ErrorResponseSchema } from '../signal-tower/signal-tower.types.js';
import { AdminGuard } from './admin.guard.js';
import { AuthService } from './auth.service.js';
import { bearerToken, LoginSchema, SessionSchema, type Login, type Session } from './auth.types.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @HttpCode(200)
  @ApiOkResponse({ standardSchema: SessionSchema })
  @ApiUnauthorizedResponse({
    description: 'Wrong password',
    standardSchema: ErrorResponseSchema,
  })
  @ApiTooManyRequestsResponse({
    description: 'Locked for a while after too many wrong passwords',
    standardSchema: ErrorResponseSchema,
  })
  @ApiServiceUnavailableResponse({
    description: 'config.yaml has no admin.passwordHash',
    standardSchema: ErrorResponseSchema,
  })
  login(@Body({ schema: LoginSchema }) { password }: Login): Promise<Session> {
    return this.auth.login(password);
  }

  @Post('logout')
  @HttpCode(204)
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiNoContentResponse()
  @ApiUnauthorizedResponse({ standardSchema: ErrorResponseSchema })
  logout(@Req() request: Request): void {
    this.auth.logout(bearerToken(request.headers.authorization)!);
  }
}
