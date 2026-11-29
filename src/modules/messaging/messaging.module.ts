import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/postgresql';
import { MetricsSampler } from '../observability/metrics/metrics-sampler';
import { WagerMetrics } from '../observability/metrics/wager-metrics';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { APP_CONFIG } from '../../config/config.module';
import type { AppConfig } from '../../config/env.schema';
import { createOrmConfig } from '../../database/mikro-orm.config';
import { CLOCK } from '../../infrastructure/system.module';
import {
  RECEIVE_WAIT_SECONDS,
  createConsumerSqsClient,
  createPublisherSqsClient,
  resolveQueueUrl,
  resolveVisibilityTimeout,
} from '../../infrastructure/sqs/sqs-clients';
import type { BackgroundWorker } from '../../infrastructure/workers/worker';
import { BACKGROUND_WORKERS, WorkersHost } from '../../infrastructure/workers/workers.host';
import type { Clock } from '../../shared/ports';
import { InstrumentedWagerProcessor } from '../wagering/application/instrumented-wager-processor';
import { ResolvePendingReferenceUseCase } from '../wagering/application/resolve-pending-reference.use-case';
import { WageringModule } from '../wagering/http/wagering.module';
import { PendingReferenceWorker } from '../wagering/infrastructure/pending-reference.worker';
import { MikroOrmOutboxStore, OutboxPublisher } from './infrastructure/outbox.publisher';
import { SqsWagerConsumer } from './infrastructure/sqs-wager.consumer';

const CONSUMER_SQS = Symbol('CONSUMER_SQS');
const PUBLISHER_SQS = Symbol('PUBLISHER_SQS');
const PUBLISHER_ORM = Symbol('PUBLISHER_ORM');

/**
 * Laços concorrentes do publisher por instância (ADR-012 passo 3) e pool pequeno e dedicado (ADR-005): uma conexão
 * por laço + 1 de folga, sem disputar com o fluxo financeiro. Por instância: 10 (financeiro) + 4 (publisher) +
 * 2 (health) = 16; com 3 instâncias, 48 contra `max_connections` 100.
 */
const OUTBOX_PUBLISHER_LANES = 3;
const PUBLISHER_POOL_MAX = OUTBOX_PUBLISHER_LANES + 1;

/** Workers de fundo (design/02 § Processos e flags). A ordem da lista é a ordem de parada: consumer primeiro. */
/** `select 1` com prazo de 1 s, fora do lock de qualquer wallet (plano do G8, D6). */
async function probeDatabase(orm: MikroORM): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), 1_000);
  });
  try {
    return await Promise.race([
      orm.em.fork().getConnection().execute('select 1').then(() => true, () => false),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

@Module({
  imports: [WageringModule],
  providers: [
    { provide: CONSUMER_SQS, inject: [APP_CONFIG], useFactory: (config: AppConfig) => createConsumerSqsClient(config) },
    { provide: PUBLISHER_SQS, inject: [APP_CONFIG], useFactory: (config: AppConfig) => createPublisherSqsClient(config) },
    {
      provide: PUBLISHER_ORM,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Promise<MikroORM> => {
        const base = createOrmConfig(config.DATABASE_URL);
        return MikroORM.init({ ...base, pool: { ...base.pool, min: 0, max: PUBLISHER_POOL_MAX }, connect: false });
      },
    },
    {
      provide: BACKGROUND_WORKERS,
      inject: [APP_CONFIG, CONSUMER_SQS, PUBLISHER_SQS, PUBLISHER_ORM, InstrumentedWagerProcessor, ResolvePendingReferenceUseCase, CLOCK, WagerMetrics, MikroORM],
      useFactory: async (
        config: AppConfig,
        consumerSqs: SQSClient,
        publisherSqs: SQSClient,
        publisherOrm: MikroORM,
        processWager: InstrumentedWagerProcessor,
        resolvePending: ResolvePendingReferenceUseCase,
        clock: Clock,
        metrics: WagerMetrics,
        orm: MikroORM,
      ): Promise<BackgroundWorker[]> => {
        const workers: BackgroundWorker[] = [];
        if (config.CONSUMER_ENABLED) {
          const [queueUrl, dlqUrl] = await Promise.all([
            resolveQueueUrl(consumerSqs, config.SQS_WAGER_QUEUE_NAME),
            resolveQueueUrl(consumerSqs, config.SQS_WAGER_DLQ_NAME),
          ]);
          const visibilityTimeoutSeconds = await resolveVisibilityTimeout(consumerSqs, queueUrl);
          workers.push(
            new SqsWagerConsumer(consumerSqs, processWager, {
              visibilityTimeoutSeconds,
              databaseProbe: () => probeDatabase(orm),
              queueUrl,
              dlqUrl,
              waitTimeSeconds: RECEIVE_WAIT_SECONDS,
              maxRetryDelaySeconds: config.SQS_RETRY_MAX_DELAY_S,
              shutdownGraceMs: config.SHUTDOWN_GRACE_MS,
              maxParallelGroups: 8,
              crashAfterCommitBeforeAck: config.FAULT_INJECT === 'crash_after_commit_before_ack',
            }, {
              retried: (reason) => metrics.sqsRetry(reason),
              deadLettered: (reason) => metrics.sqsDeadLettered(reason),
            }),
          );
        }
        if (config.OUTBOX_ENABLED) {
          workers.push(
            new OutboxPublisher(new MikroOrmOutboxStore(publisherOrm), publisherSqs, clock, {
              crashAfterPublishBeforeMark: config.FAULT_INJECT === 'crash_after_publish_before_mark',
              resolveQueueUrl: () => resolveQueueUrl(publisherSqs, config.SQS_EVENTS_QUEUE_NAME),
              onPublishFailed: (count) => metrics.outboxPublishFailed(count),
              lanes: OUTBOX_PUBLISHER_LANES,
            }),
          );
        }
        if (config.PENDING_WORKER_ENABLED) {
          workers.push(new PendingReferenceWorker(resolvePending, config.PENDING_WORKER_INTERVAL_MS));
        }
        // gauges de 5 s só onde o papel correspondente roda (plano do G6, D10)
        if (config.OUTBOX_ENABLED || config.PENDING_WORKER_ENABLED) {
          workers.push(new MetricsSampler(orm, metrics, { outbox: config.OUTBOX_ENABLED, pendingReferences: config.PENDING_WORKER_ENABLED }));
        }
        return workers;
      },
    },
    WorkersHost,
  ],
})
export class MessagingModule implements OnApplicationShutdown {
  constructor(
    @Inject(PUBLISHER_ORM) private readonly publisherOrm: MikroORM,
    @Inject(CONSUMER_SQS) private readonly consumerSqs: SQSClient,
    @Inject(PUBLISHER_SQS) private readonly publisherSqs: SQSClient,
  ) {}

  /** Depois do `beforeApplicationShutdown` dos workers: só fecha recursos. */
  async onApplicationShutdown(): Promise<void> {
    this.consumerSqs.destroy();
    this.publisherSqs.destroy();
    await this.publisherOrm.close(true);
  }
}
