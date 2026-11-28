import {
  CreateQueueCommand,
  DeleteMessageCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  type Message,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { requireEnv } from './test-env';

export function testSqsClient(): SQSClient {
  return new SQSClient({
    region: requireEnv('AWS_REGION'),
    endpoint: requireEnv('SQS_ENDPOINT'),
    credentials: { accessKeyId: requireEnv('AWS_ACCESS_KEY_ID'), secretAccessKey: requireEnv('AWS_SECRET_ACCESS_KEY') },
    maxAttempts: 1,
  });
}

export interface RunQueues {
  wager: string;
  dlq: string;
  events: string;
  urls: string[];
  wagerUrl: string;
  dlqUrl: string;
  eventsUrl: string;
}

/** Filas da execução (ADR-008): sufixo por runId, DLQ com redrive maxReceiveCount=5, visibility curta. */
export async function createRunQueues(sqs: SQSClient, runId: string): Promise<RunQueues> {
  const visibility = process.env['SQS_VISIBILITY_TIMEOUT_S'] ?? '5';
  const names = {
    wager: `wager-transactions-${runId}.fifo`,
    dlq: `wager-transactions-dlq-${runId}.fifo`,
    events: `wagering-events-${runId}.fifo`,
  };
  const dlq = await sqs.send(new CreateQueueCommand({ QueueName: names.dlq, Attributes: { FifoQueue: 'true' } }));
  const dlqArn = (
    await sqs.send(new GetQueueAttributesCommand({ QueueUrl: dlq.QueueUrl, AttributeNames: ['QueueArn'] }))
  ).Attributes?.['QueueArn'];
  if (dlq.QueueUrl === undefined || dlqArn === undefined) throw new Error('falha ao criar a DLQ da execução');
  const wager = await sqs.send(
    new CreateQueueCommand({
      QueueName: names.wager,
      Attributes: {
        FifoQueue: 'true',
        VisibilityTimeout: visibility,
        RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: '5' }),
      },
    }),
  );
  const events = await sqs.send(new CreateQueueCommand({ QueueName: names.events, Attributes: { FifoQueue: 'true' } }));
  if (wager.QueueUrl === undefined || events.QueueUrl === undefined) throw new Error('falha ao criar as filas da execução');
  const urls = [wager.QueueUrl, events.QueueUrl, dlq.QueueUrl];
  return { ...names, urls, wagerUrl: wager.QueueUrl, dlqUrl: dlq.QueueUrl, eventsUrl: events.QueueUrl };
}

export async function deleteRunQueues(sqs: SQSClient, queues: RunQueues): Promise<void> {
  await Promise.all(queues.urls.map((QueueUrl) => sqs.send(new DeleteQueueCommand({ QueueUrl })).catch(() => undefined)));
}

/**
 * Filas próprias de um arquivo de teste (plano do G4, D10): mesmo formato das filas da execução, para que mensagens
 * que sobram de um teste não sejam consumidas pela app de outro. `env` vai como override do `startApp`.
 */
export async function createScopedQueues(sqs: SQSClient, tag: string): Promise<RunQueues & { env: Record<string, string> }> {
  const runId = process.env['TEST_RUN_ID'] ?? Date.now().toString(36);
  const queues = await createRunQueues(sqs, `${runId}-${tag}`);
  return {
    ...queues,
    env: { SQS_WAGER_QUEUE_NAME: queues.wager, SQS_WAGER_DLQ_NAME: queues.dlq, SQS_EVENTS_QUEUE_NAME: queues.events },
  };
}

export interface WagerMessageData {
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: { amount: string; currency: string };
  referenceExternalTransactionId?: string;
}

export function wagerMessage(messageId: string, data: WagerMessageData): Record<string, unknown> {
  return { messageId, type: 'WagerTransactionRequested', occurredAt: new Date().toISOString(), data };
}

/**
 * Envia uma mensagem de entrada (spec/04: grupo = walletId, dedup = messageId). `dedupId` diferente simula uma
 * reentrega tardia do mesmo `messageId`, que a deduplicação de 5 min do FIFO esconderia.
 */
export async function sendWagerMessage(
  sqs: SQSClient,
  queueUrl: string,
  body: Record<string, unknown> | string,
  options: { groupId?: string; dedupId?: string } = {},
): Promise<void> {
  const parsed = typeof body === 'string' ? undefined : body;
  const data = parsed?.['data'] as { walletId?: string } | undefined;
  const messageId = typeof parsed?.['messageId'] === 'string' ? (parsed['messageId'] as string) : Bun.randomUUIDv7();
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: typeof body === 'string' ? body : JSON.stringify(body),
      MessageGroupId: options.groupId ?? data?.walletId ?? 'grupo-teste',
      MessageDeduplicationId: options.dedupId ?? messageId,
    }),
  );
}

/** Lê (e apaga) as mensagens que chegarem até `waitMs`, com atributos. */
export async function drainQueue(sqs: SQSClient, queueUrl: string, waitMs = 1_000): Promise<Message[]> {
  const out: Message[] = [];
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const res = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 1,
        MessageAttributeNames: ['All'],
        MessageSystemAttributeNames: ['All'],
      }),
    );
    for (const m of res.Messages ?? []) {
      out.push(m);
      await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle }));
    }
  }
  return out;
}

/** Mensagens visíveis + em voo + atrasadas (aproximado, como o próprio SQS). */
export async function queueDepth(sqs: SQSClient, queueUrl: string): Promise<{ visible: number; inFlight: number }> {
  const res = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    }),
  );
  const attr = res.Attributes ?? {};
  return {
    visible: Number.parseInt(attr['ApproximateNumberOfMessages'] ?? '0', 10),
    inFlight: Number.parseInt(attr['ApproximateNumberOfMessagesNotVisible'] ?? '0', 10),
  };
}
