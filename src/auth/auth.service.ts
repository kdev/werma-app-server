import { createHash, randomBytes } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/configuration.js';
import type { Session } from './auth.types.js';
import { verifyPassword } from './password-hash.js';

export const SESSION_TTL_MS = 8 * 60 * 60_000;
const MAX_SESSIONS = 50;
const FAILURE_LIMIT = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
const LOCK_BASE_MS = 30_000;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private readonly passwordHash: string | undefined;
  private readonly sessions = new Map<string, number>();
  private failures: number[] = [];
  private lockedUntil = 0;
  private verifying = false;

  constructor(configService: ConfigService<AppConfig, true>) {
    this.passwordHash = configService.get('admin', { infer: true })?.passwordHash;
  }

  onModuleInit() {
    if (!this.passwordHash) {
      this.logger.warn('No "admin.passwordHash" in the config, the config editor is off');
    }
  }

  async login(password: string, now = Date.now()): Promise<Session> {
    if (!this.passwordHash) {
      throw new ServiceUnavailableException(
        'The config editor is off: config.yaml has no admin.passwordHash',
      );
    }
    if (now < this.lockedUntil || this.verifying) {
      throw new HttpException(
        'Too many login attempts, try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.verifying = true;
    let valid: boolean;
    try {
      valid = await verifyPassword(password, this.passwordHash);
    } finally {
      this.verifying = false;
    }
    if (!valid) {
      this.registerFailure(now);
      throw new UnauthorizedException('Wrong password');
    }
    this.failures = [];
    return this.createSession(now);
  }

  isValid(token: string, now = Date.now()): boolean {
    const key = sha256(token);
    const expiresAt = this.sessions.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) {
      this.sessions.delete(key);
      return false;
    }
    return true;
  }

  logout(token: string): void {
    this.sessions.delete(sha256(token));
  }

  private createSession(now: number): Session {
    for (const [key, expiresAt] of this.sessions) {
      if (expiresAt <= now) this.sessions.delete(key);
    }
    while (this.sessions.size >= MAX_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value!);
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + SESSION_TTL_MS;
    this.sessions.set(sha256(token), expiresAt);
    this.logger.log('Admin logged in');
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  private registerFailure(now: number) {
    this.failures = [...this.failures.filter((at) => at > now - FAILURE_WINDOW_MS), now];
    const over = this.failures.length - FAILURE_LIMIT;
    if (over >= 0) {
      this.lockedUntil = now + Math.min(LOCK_BASE_MS * 2 ** over, FAILURE_WINDOW_MS);
      this.logger.warn(
        `${this.failures.length} failed logins, locked until ${new Date(this.lockedUntil).toISOString()}`,
      );
    }
  }
}
