import { CreateQueueCommand, DeleteQueueCommand, GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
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
  const urls = [wager.QueueUrl, events.QueueUrl, dlq.QueueUrl].filter((u): u is string => u !== undefined);
  return { ...names, urls };
}

export async function deleteRunQueues(sqs: SQSClient, queues: RunQueues): Promise<void> {
  await Promise.all(queues.urls.map((QueueUrl) => sqs.send(new DeleteQueueCommand({ QueueUrl })).catch(() => undefined)));
}
