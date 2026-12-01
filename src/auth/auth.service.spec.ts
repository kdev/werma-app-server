import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseConfiguration } from '../config/configuration.js';
import { AdminGuard } from './admin.guard.js';
import { AuthService, SESSION_TTL_MS } from './auth.service.js';
import { bearerToken } from './auth.types.js';
import { hashPassword, parseHash, verifyPassword } from './password-hash.js';

// Cheap parameters, so the tests stay fast
const FAST = { N: 1024, r: 8, p: 1 };
const PASSWORD = 'correct horse battery staple';

// An AuthService as with `admin: { passwordHash }` in config.yaml
const authWith = (passwordHash?: string) =>
  new AuthService(new ConfigService(passwordHash ? { admin: { passwordHash } } : {}));

describe('password hash', () => {
  it('verifies the right password only', async () => {
    const hash = await hashPassword(PASSWORD, FAST);
    expect(hash).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword(`${PASSWORD}!`, hash)).toBe(false);
  });

  it('uses a new salt every time', async () => {
    expect(await hashPassword(PASSWORD, FAST)).not.toBe(await hashPassword(PASSWORD, FAST));
  });

  it('rejects an unknown format', () => {
    expect(() => parseHash('plaintext')).toThrow('unknown format');
    expect(() => parseHash('scrypt$x$8$1$a$b')).toThrow('unknown format');
  });

  it('runs as a script', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      'src/auth/password-hash.ts',
      PASSWORD,
    ]);
    expect(await verifyPassword(PASSWORD, stdout.trim())).toBe(true);
  });

  it('refuses a short password as a script', async () => {
    await expect(
      promisify(execFile)(process.execPath, ['src/auth/password-hash.ts', 'short']),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('at least 12') });
  });
});

describe('AuthService', () => {
  let auth: AuthService;

  beforeEach(async () => {
    auth = authWith(await hashPassword(PASSWORD, FAST));
  });

  it('hands out a token that is valid until it expires', async () => {
    const now = Date.now();
    const { token, expiresAt } = await auth.login(PASSWORD, now);
    expect(Date.parse(expiresAt)).toBe(now + SESSION_TTL_MS);
    expect(auth.isValid(token, now)).toBe(true);
    expect(auth.isValid(token, now + SESSION_TTL_MS)).toBe(false);
    expect(auth.isValid(token, now)).toBe(false); // removed once expired
  });

  it('rejects a wrong password', async () => {
    await expect(auth.login('wrong')).rejects.toThrow(UnauthorizedException);
  });

  it('forgets a token on logout', async () => {
    const { token } = await auth.login(PASSWORD);
    auth.logout(token);
    expect(auth.isValid(token)).toBe(false);
  });

  it('does not accept made up tokens', () => {
    expect(auth.isValid('a'.repeat(43))).toBe(false);
  });

  it('locks logins after 5 wrong passwords, even for the right one', async () => {
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      await expect(auth.login('wrong', now + i)).rejects.toThrow(UnauthorizedException);
    }
    await expect(auth.login(PASSWORD, now + 10)).rejects.toMatchObject({
      status: 429,
    });
    // 30 s later it works again
    await expect(auth.login(PASSWORD, now + 30_010)).resolves.toHaveProperty('token');
  });

  it('doubles the lock with every further failure', async () => {
    const now = Date.now();
    for (let i = 0; i < 5; i++) await auth.login('wrong', now).catch(() => {});
    await auth.login('wrong', now + 30_000).catch(() => {}); // 6th: locked for 60 s
    await expect(auth.login(PASSWORD, now + 80_000)).rejects.toBeInstanceOf(HttpException);
    await expect(auth.login(PASSWORD, now + 90_001)).resolves.toHaveProperty('token');
  });

  it('allows only one password check at a time', async () => {
    const first = auth.login(PASSWORD);
    await expect(auth.login(PASSWORD)).rejects.toMatchObject({ status: 429 });
    await expect(first).resolves.toHaveProperty('token');
  });

  it('is off without admin.passwordHash', async () => {
    await expect(authWith().login(PASSWORD)).rejects.toThrow(ServiceUnavailableException);
  });

  it('reads admin.passwordHash from config.yaml', async () => {
    const hash = await hashPassword(PASSWORD, FAST);
    const config = parseConfiguration(`admin:\n  passwordHash: ${hash}\n`);
    expect(config.admin?.passwordHash).toBe(hash);
    const fromFile = new AuthService(new ConfigService(config));
    await expect(fromFile.login(PASSWORD)).resolves.toHaveProperty('token');
  });

  it('rejects a config.yaml with a broken admin.passwordHash', () => {
    expect(() => parseConfiguration('admin: { passwordHash: secret }')).toThrow(
      /unknown format[\s\S]*at admin\.passwordHash/,
    );
    expect(() => parseConfiguration('admin: { password: secret }')).toThrow('password');
  });
});

describe('AdminGuard', () => {
  const contextWith = (authorization?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
      }),
    }) as ExecutionContext;

  it('lets a valid session through and rejects everything else', async () => {
    const auth = authWith(await hashPassword(PASSWORD, FAST));
    const guard = new AdminGuard(auth);
    const { token } = await auth.login(PASSWORD);

    expect(guard.canActivate(contextWith(`Bearer ${token}`))).toBe(true);
    for (const header of [undefined, token, `Basic ${token}`, 'Bearer nope', `Bearer ${token}x`]) {
      expect(() => guard.canActivate(contextWith(header))).toThrow(UnauthorizedException);
    }
  });

  it('reads only well-formed bearer tokens', () => {
    expect(bearerToken('Bearer abcdefghijklmnopqrstuvwxyz')).toBe('abcdefghijklmnopqrstuvwxyz');
    expect(bearerToken('Bearer  abcdefghijklmnopqrstuvwxyz')).toBeUndefined();
    expect(bearerToken('Bearer abc')).toBeUndefined();
  });
});
