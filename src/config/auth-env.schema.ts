import { z } from 'zod';

/**
 * Env da auth (spec/05; plano do G5, D11). Schema próprio, validado no boot como o `envSchema`: o issuer
 * esperado fica separado da URL das chaves (ADR-006 R2) e não existe variável para desligar a auth.
 */
export const authEnvSchema = z.object({
  AUTH_ISSUER_URL: z.url(),
  AUTH_JWKS_URL: z.url(),
  AUTH_AUDIENCE: z.string().min(1).default('wagering-api'),
});

export type AuthConfig = z.infer<typeof authEnvSchema>;
