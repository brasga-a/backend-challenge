import { ReferenceRetryPolicy } from '../modules/wagering/domain/reference-retry-policy';
import type { AppConfig } from './env.schema';

/** ADR-009: política das referências pendentes; fora de teste o env só aceita os valores padrão (D3). */
export function referenceRetryPolicyFrom(config: AppConfig): ReferenceRetryPolicy {
  return ReferenceRetryPolicy.of({
    baseDelayMs: config.PENDING_BASE_DELAY_MS,
    maxDelayMs: config.PENDING_MAX_DELAY_MS,
    maxAttempts: config.PENDING_MAX_ATTEMPTS,
    ttlMs: config.PENDING_TTL_MS,
  });
}
