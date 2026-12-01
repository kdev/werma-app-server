import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// Format of admin.passwordHash in config.yaml: scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>
// No imports from this project, so it also runs as a script: `pnpm -s hash-password`.

const DEFAULTS = { N: 2 ** 15, r: 8, p: 1 };
const KEY_LENGTH = 32;
export const MIN_PASSWORD_LENGTH = 12;

const derive = (password: string, salt: Buffer, keyLength: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password.normalize('NFC'),
      salt,
      keyLength,
      // scrypt needs 128 * N * r bytes
      { ...options, maxmem: 256 * options.N! * options.r! },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );

export const hashPassword = async (password: string, params = DEFAULTS): Promise<string> => {
  const salt = randomBytes(16);
  const key = await derive(password, salt, KEY_LENGTH, params);
  return [
    'scrypt',
    params.N,
    params.r,
    params.p,
    salt.toString('base64'),
    key.toString('base64'),
  ].join('$');
};

export const parseHash = (encoded: string) => {
  const [scheme, N, r, p, salt, key] = encoded.trim().split('$');
  const numbers = [N, r, p].map(Number);
  if (scheme !== 'scrypt' || !salt || !key || !numbers.every(Number.isInteger)) {
    throw new Error(
      'The password hash has an unknown format, create it with `pnpm -s hash-password`',
    );
  }
  return {
    params: { N: numbers[0], r: numbers[1], p: numbers[2] },
    salt: Buffer.from(salt, 'base64'),
    key: Buffer.from(key, 'base64'),
  };
};

export const verifyPassword = async (password: string, encoded: string): Promise<boolean> => {
  const { params, salt, key } = parseHash(encoded);
  const candidate = await derive(password, salt, key.length, params);
  return timingSafeEqual(candidate, key);
};

const readStdin = async () => {
  let text = '';
  for await (const chunk of process.stdin) text += String(chunk);
  return text.replace(/\r?\n$/, '');
};

// pnpm -s hash-password 'my password'   or   printf '%s' "$PW" | pnpm -s hash-password
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const password = process.argv[2] ?? (await readStdin());
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`The password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
    process.exit(1);
  }
  console.log(await hashPassword(password));
}
