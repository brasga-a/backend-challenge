import { addMs, exponentialBackoffMs } from '../../../shared/backoff';

export interface ReferenceRetryPolicyProps {
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
  ttlMs: number;
}

/**
 * Reprocessamento de PENDING_REFERENCE (ARCHITECTURE §9).
 * Default: 1 s, 2 s, 4 s … até 5 min; no máximo 12 tentativas ou 1 h de vida.
 */
export class ReferenceRetryPolicy {
  static readonly DEFAULT = new ReferenceRetryPolicy({
    baseDelayMs: 1_000,
    maxDelayMs: 300_000,
    maxAttempts: 12,
    ttlMs: 3_600_000,
  });

  private constructor(private readonly props: Readonly<ReferenceRetryPolicyProps>) {
    Object.freeze(this);
  }

  static of(props: ReferenceRetryPolicyProps): ReferenceRetryPolicy {
    const values = [props.baseDelayMs, props.maxDelayMs, props.maxAttempts, props.ttlMs];
    if (values.some((v) => !Number.isInteger(v) || v < 1) || props.maxDelayMs < props.baseDelayMs) {
      throw new RangeError('invalid ReferenceRetryPolicy');
    }
    return new ReferenceRetryPolicy({ ...props });
  }

  /** Próxima tentativa após `attempts` tentativas já realizadas (0 = recém-criada). */
  nextAttemptAt(attempts: number, now: Date): Date {
    return addMs(now, exponentialBackoffMs(attempts + 1, this.props.baseDelayMs, this.props.maxDelayMs));
  }

  isExhausted(attempts: number, createdAt: Date, now: Date): boolean {
    return attempts >= this.props.maxAttempts || now.getTime() - createdAt.getTime() >= this.props.ttlMs;
  }
}
