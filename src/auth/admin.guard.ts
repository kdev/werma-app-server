import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { bearerToken } from './auth.types.js';

// @UseGuards(AdminGuard) on a controller or route needs "Authorization: Bearer <token>" from
// POST /auth/login.
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(request.headers.authorization);
    if (!token || !this.auth.isValid(token)) {
      throw new UnauthorizedException('Login required');
    }
    return true;
  }
}
