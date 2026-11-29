// G8 F4 (revisão A M5, revisão B M3): heartbeat de visibilidade do consumer. Cliente SQS falso (só em test/unit).
import { expect, test } from 'bun:test';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { TransientError } from '../../src/application/errors';
import { SqsWagerConsumer } from '../../src/modules/messaging/infrastructure/sqs-wager.consumer';
import type { InstrumentedWagerProcessor } from '../../src/modules/wagering/application/instrumented-wager-processor';
import { newMessage } from '../support/messaging';

interface Sent {
  name: string;
  input: Record<string, unknown>;
}

function fakeSqs(bodies: string[]): { client: SQSClient; sent: Sent[] } {
  const sent: Sent[] = [];
  let delivered = false;
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      if (command.constructor.name === 'ReceiveMessageCommand') {
        if (delivered) {
          await Bun.sleep(50);
          return { Messages: [] };
        }
        delivered = true;
        return {
          Messages: bodies.map((Body, i) => ({
            MessageId: `sqs-${i}`,
            ReceiptHandle: `rh-${i}`,
            Body,
            Attributes: { ApproximateReceiveCount: '1', MessageGroupId: 'g1' },
          })),
        };
      }
      return {};
    },
  } as unknown as SQSClient;
  return { client, sent };
}

const options = {
  queueUrl: 'q',
  dlqUrl: 'dlq',
  waitTimeSeconds: 0,
  maxRetryDelaySeconds: 60,
  shutdownGraceMs: 1_000,
  maxParallelGroups: 8,
  crashAfterCommitBeforeAck: false,
  visibilityTimeoutSeconds: 3,
};
const wallet = { walletId: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1', playerId: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a2' };

test('mensagem lenta tem a visibilidade estendida a cada 1/3 do VisibilityTimeout até terminar', async () => {
  const { client, sent } = fakeSqs([JSON.stringify(newMessage(wallet))]);
  const useCase = {
    execute: async () => {
      await Bun.sleep(2_600); // mais de 2 períodos de 1 s
      throw new TransientError('banco lento');
    },
  } as unknown as InstrumentedWagerProcessor;
  const consumer = new SqsWagerConsumer(client, useCase, options);
  await consumer.start();
  await Bun.sleep(3_200);
  await consumer.stop();

  const extensions = sent.filter((s) => s.name === 'ChangeMessageVisibilityBatchCommand');
  expect(extensions.length).toBeGreaterThanOrEqual(2);
  expect((extensions[0]?.input['Entries'] as Array<{ VisibilityTimeout: number }>)[0]?.VisibilityTimeout).toBe(3);
  // depois do destino (retry), o heartbeat não sobrescreve o atraso
  const retryIndex = sent.findIndex((s) => s.name === 'ChangeMessageVisibilityCommand');
  expect(retryIndex).toBeGreaterThan(0);
  expect(sent.slice(retryIndex + 1).some((s) => s.name === 'ChangeMessageVisibilityBatchCommand')).toBe(false);
}, 10_000);

test('retry na 1ª do grupo: as seguintes do mesmo grupo voltam com o mesmo atraso, sem processar', async () => {
  const { client, sent } = fakeSqs([JSON.stringify(newMessage(wallet)), JSON.stringify(newMessage(wallet))]);
  let calls = 0;
  const useCase = {
    execute: async () => {
      calls++;
      throw new TransientError('banco fora');
    },
  } as unknown as InstrumentedWagerProcessor;
  const consumer = new SqsWagerConsumer(client, useCase, options);
  await consumer.start();
  await Bun.sleep(300);
  await consumer.stop();

  expect(calls).toBe(1);
  const visibility = sent.filter((s) => s.name === 'ChangeMessageVisibilityCommand').map((s) => s.input);
  expect(visibility.map((v) => v['ReceiptHandle'])).toEqual(['rh-0', 'rh-1']);
  expect(visibility.map((v) => v['VisibilityTimeout'])).toEqual([2, 2]);
});

test('com o banco suspeito, não chama ReceiveMessage até o probe passar', async () => {
  const { client, sent } = fakeSqs([JSON.stringify(newMessage(wallet))]);
  let probes = 0;
  const useCase = {
    execute: async () => {
      throw new TransientError('banco fora');
    },
  } as unknown as InstrumentedWagerProcessor;
  const consumer = new SqsWagerConsumer(client, useCase, {
    ...options,
    databaseProbe: async () => {
      probes++;
      return false;
    },
  });
  await consumer.start();
  await Bun.sleep(1_500);
  await consumer.stop();
  expect(probes).toBeGreaterThanOrEqual(1);
  expect(sent.filter((s) => s.name === 'ReceiveMessageCommand').length).toBe(1);
});
