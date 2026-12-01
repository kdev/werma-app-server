import { z } from 'zod';
import { parseHash } from './password-hash.js';

const isPasswordHash = (hash: string) => {
  try {
    parseHash(hash);
    return true;
  } catch {
    return false;
  }
};

export const AdminConfigSchema = z.strictObject({
  // Created with `pnpm -s hash-password`.
  passwordHash: z
    .string()
    .refine(isPasswordHash, 'unknown format, create it with `pnpm -s hash-password`'),
});
export type AdminConfig = z.infer<typeof AdminConfigSchema>;
