import { z } from 'zod';

export const LoginSchema = z
  .strictObject({ password: z.string().min(1).max(1024) })
  .meta({ id: 'Login' });
export type Login = z.infer<typeof LoginSchema>;

export const SessionSchema = z
  .object({
    token: z.string().meta({ description: 'Send as "Authorization: Bearer <token>"' }),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'Session' });
export type Session = z.infer<typeof SessionSchema>;

export const bearerToken = (header: string | undefined): string | undefined => {
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header ?? '');
  return match?.[1];
};
