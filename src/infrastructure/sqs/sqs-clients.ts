import { GetQueueAttributesCommand, GetQueueUrlCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { AppConfig } from '../../config/env.schema';

/** Long poll do consumer (ADR-011). O `requestTimeout` do cliente precisa ficar acima disto. */
export const RECEIVE_WAIT_SECONDS = 20;

function baseOptions(config: AppConfig) {
  return {
    region: config.AWS_REGION,
    endpoint: config.SQS_ENDPOINT,
    credentials: { accessKeyId: config.AWS_ACCESS_KEY_ID, secretAccessKey: config.AWS_SECRET_ACCESS_KEY },
  };
}

/** Cliente do consumer: timeout acima do long poll (senão o SDK corta o ReceiveMessage), retries padrão do SDK. */
export function createConsumerSqsClient(config: AppConfig): SQSClient {
  return new SQSClient({
    ...baseOptions(config),
    requestHandler: { requestTimeout: (RECEIVE_WAIT_SECONDS + 10) * 1_000, connectionTimeout: 2_000 },
  });
}

/** Cliente do publisher (ADR-005): uma tentativa e 5 s; o backoff da outbox é o retry. */
export function createPublisherSqsClient(config: AppConfig): SQSClient {
  return new SQSClient({
    ...baseOptions(config),
    maxAttempts: 1,
    requestHandler: { requestTimeout: 5_000, connectionTimeout: 2_000 },
  });
}

/** Resolve a URL de uma fila no boot; fila ausente derruba o boot com mensagem clara. */
export async function resolveQueueUrl(client: SQSClient, queueName: string): Promise<string> {
  try {
    const { QueueUrl } = await client.send(new GetQueueUrlCommand({ QueueName: queueName }));
    if (QueueUrl === undefined) throw new Error('GetQueueUrl sem QueueUrl');
    return QueueUrl;
  } catch (error) {
    throw new Error(`fila SQS ${queueName} inacessível: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/** `VisibilityTimeout` da fila (ADR-011: 30 s). Sem o atributo, usa o padrão do SQS. */
export async function resolveVisibilityTimeout(client: SQSClient, queueUrl: string): Promise<number> {
  const { Attributes } = await client.send(
    new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['VisibilityTimeout'] }),
  );
  const raw = Attributes?.VisibilityTimeout;
  const seconds = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isInteger(seconds) && seconds > 0 ? seconds : 30;
}
