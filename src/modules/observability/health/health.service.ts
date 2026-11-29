import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/postgresql';
import { GetQueueAttributesCommand, GetQueueUrlCommand, SQSClient } from '@aws-sdk/client-sqs';
import { APP_CONFIG } from '../../../config/config.module';
import type { AppConfig } from '../../../config/env.schema';

/** ORM só do health, com pool de 2 conexões (health.module.ts). */
export const HEALTH_ORM = Symbol('HEALTH_ORM');

/** Cada checagem tem timeout próprio (1 s, design/03): o /ready responde 503 rápido em vez de pendurar. */
const CHECK_TIMEOUT_MS = 1_000;

export type DependencyStatus = 'up' | 'down';

export interface DependencyCheck {
  status: DependencyStatus;
  latencyMs: number;
  error?: string;
}

export interface ReadinessReport {
  status: 'ok' | 'unavailable';
  checks: { postgres: DependencyCheck; sqs: DependencyCheck };
}

class CheckTimeoutError extends Error {
  constructor() {
    super(`timeout após ${CHECK_TIMEOUT_MS} ms`);
  }
}

/** Erro curto e sem dados sensíveis; `AggregateError` (IPv4+IPv6 recusados) vira o código do 1º erro. */
function describeError(error: unknown): string {
  const first = error instanceof AggregateError && error.errors.length > 0 ? error.errors[0] : error;
  if (first instanceof Error) {
    const code = (first as Error & { code?: unknown }).code;
    return typeof code === 'string' ? code : first.message || first.name;
  }
  return String(first);
}

async function runCheck(probe: (signal: AbortSignal) => Promise<unknown>): Promise<DependencyCheck> {
  const startedAt = performance.now();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new CheckTimeoutError());
    }, CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([probe(controller.signal), timeout]);
    return { status: 'up', latencyMs: Math.round(performance.now() - startedAt) };
  } catch (error) {
    return { status: 'down', latencyMs: Math.round(performance.now() - startedAt), error: describeError(error) };
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class HealthService implements OnApplicationShutdown {
  /** Cliente próprio do health: sem retries do SDK (padrão 3 tentativas com backoff). */
  private readonly sqs: SQSClient;
  private wagerQueueUrl: string | undefined;

  constructor(
    @Inject(HEALTH_ORM) private readonly orm: MikroORM,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.sqs = new SQSClient({
      region: config.AWS_REGION,
      endpoint: config.SQS_ENDPOINT,
      credentials: {
        accessKeyId: config.AWS_ACCESS_KEY_ID,
        secretAccessKey: config.AWS_SECRET_ACCESS_KEY,
      },
      maxAttempts: 1,
    });
  }

  async readiness(): Promise<ReadinessReport> {
    const [postgres, sqs] = await Promise.all([
      runCheck(() => this.checkPostgres()),
      runCheck((signal) => this.checkSqs(signal)),
    ]);
    const status = postgres.status === 'up' && sqs.status === 'up' ? 'ok' : 'unavailable';
    return { status, checks: { postgres, sqs } };
  }

  private async checkPostgres(): Promise<void> {
    // fork por operação; nunca o EntityManager global (AGENTS.md).
    await this.orm.em.fork().getConnection().execute('select 1');
  }

  private async checkSqs(abortSignal: AbortSignal): Promise<void> {
    if (this.wagerQueueUrl === undefined) {
      const { QueueUrl } = await this.sqs.send(
        new GetQueueUrlCommand({ QueueName: this.config.SQS_WAGER_QUEUE_NAME }),
        { abortSignal },
      );
      if (QueueUrl === undefined) throw new Error('GetQueueUrl sem QueueUrl');
      this.wagerQueueUrl = QueueUrl;
    }
    await this.sqs.send(
      new GetQueueAttributesCommand({ QueueUrl: this.wagerQueueUrl, AttributeNames: ['QueueArn'] }),
      { abortSignal },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    this.sqs.destroy();
    await this.orm.close(true);
  }
}
