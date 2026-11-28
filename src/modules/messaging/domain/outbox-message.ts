import { addMs, exponentialBackoffMs } from '../../../shared/backoff';
import { InvalidMessageStateError } from '../../../shared/errors';
import type { IntegrationEvent } from './integration-event';

export interface OutboxMessageState {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: Readonly<Record<string, unknown>>;
  occurredAt: Date;
  attempts: number;
  nextAttemptAt?: Date | undefined;
  publishedAt?: Date | undefined;
  lastError?: string | undefined;
}

export interface OutboxRetryConfig {
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_RETRY: OutboxRetryConfig = { baseDelayMs: 1_000, maxDelayMs: 300_000 };

export class OutboxMessage {
  private constructor(
    public readonly id: string,
    public readonly aggregateId: string,
    public readonly eventType: string,
    public readonly payload: Readonly<Record<string, unknown>>,
    public readonly occurredAt: Date,
    private _attempts: number,
    private _nextAttemptAt: Date | undefined,
    private _publishedAt: Date | undefined,
    private _lastError: string | undefined,
  ) {}

  static enqueue(event: IntegrationEvent<unknown>): OutboxMessage {
    const payload = event.toJSON() as unknown as Record<string, unknown>;
    return new OutboxMessage(
      event.eventId,
      event.aggregateId,
      event.eventType,
      Object.freeze(payload),
      new Date(event.occurredAt.getTime()),
      0,
      new Date(event.occurredAt.getTime()),
      undefined,
      undefined,
    );
  }

  static rehydrate(state: OutboxMessageState): OutboxMessage {
    return new OutboxMessage(
      state.id,
      state.aggregateId,
      state.eventType,
      state.payload,
      new Date(state.occurredAt.getTime()),
      state.attempts,
      state.nextAttemptAt ? new Date(state.nextAttemptAt.getTime()) : undefined,
      state.publishedAt ? new Date(state.publishedAt.getTime()) : undefined,
      state.lastError,
    );
  }

  get attempts(): number {
    return this._attempts;
  }
  get nextAttemptAt(): Date | undefined {
    return this._nextAttemptAt ? new Date(this._nextAttemptAt.getTime()) : undefined;
  }
  get publishedAt(): Date | undefined {
    return this._publishedAt ? new Date(this._publishedAt.getTime()) : undefined;
  }
  get lastError(): string | undefined {
    return this._lastError;
  }

  isPending(): boolean {
    return this._publishedAt === undefined;
  }

  isDue(now: Date): boolean {
    return this.isPending() && (this._nextAttemptAt === undefined || this._nextAttemptAt.getTime() <= now.getTime());
  }

  markPublished(at: Date): void {
    if (!this.isPending()) {
      throw new InvalidMessageStateError(`outbox message ${this.id} already published`);
    }
    this._publishedAt = new Date(at.getTime());
  }

  /** incrementa attempts e calcula o próximo nextAttemptAt (backoff exponencial) */
  scheduleRetry(now: Date, error?: string, config: OutboxRetryConfig = DEFAULT_RETRY): void {
    if (!this.isPending()) {
      throw new InvalidMessageStateError(`outbox message ${this.id} already published`);
    }
    this._attempts += 1;
    this._nextAttemptAt = addMs(now, exponentialBackoffMs(this._attempts, config.baseDelayMs, config.maxDelayMs));
    this._lastError = error?.slice(0, 1_000);
  }
}
