import {
  ChangeMessageVisibilityBatchCommand,
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  SendMessageCommand,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { describeError, logEvent } from '../../../infrastructure/log';
import type { BackgroundWorker } from '../../../infrastructure/workers/worker';
import { addLogContext, runWithLogContext } from '../../../infrastructure/log-context';
import type { InstrumentedWagerProcessor } from '../../wagering/application/instrumented-wager-processor';
import { type ConsumerAction, type ConsumerAttempt, classifyConsumerOutcome } from '../application/consumer-outcome';
import { parseWagerMessage } from '../application/wager-message';

export const WAGER_CONSUMER_NAME = 'wager-transactions-consumer';

/**
 * `consumerName` da inbox por provider (plano do G8, D13; revisão A M3): o `messageId` é escolhido pelo produtor
 * e dois providers podem repetir o mesmo valor. A chave continua `(consumerName, messageId)` (README §10).
 */
export function inboxConsumerName(providerId: string): string {
  return `${WAGER_CONSUMER_NAME}:${providerId}`;
}

/** Métricas da fila (design/03); wallet inexistente e conflito já contam na borda do use case. */
export interface ConsumerMetrics {
  retried(reason: string): void;
  deadLettered(reason: string): void;
}

export interface SqsWagerConsumerOptions {
  queueUrl: string;
  dlqUrl: string;
  waitTimeSeconds: number;
  /** Teto do backoff de visibilidade (ADR-011: 60 s; menor só em teste). */
  maxRetryDelaySeconds: number;
  shutdownGraceMs: number;
  /** Grupos (= wallets) processados em paralelo; mensagens do mesmo grupo em sequência (ADR-011). */
  maxParallelGroups: number;
  /** `FAULT_INJECT=crash_after_commit_before_ack` (só NODE_ENV=test). */
  crashAfterCommitBeforeAck: boolean;
  /**
   * `VisibilityTimeout` da fila (lido com GetQueueAttributes no boot). O heartbeat estende a visibilidade das
   * mensagens do lote que ainda não terminaram a cada 1/3 desse tempo (plano do G8, D8).
   */
  visibilityTimeoutSeconds: number;
  /**
   * Banco responde? (`select 1` com prazo curto). Depois de um retry transitório, o consumer só volta a chamar
   * `ReceiveMessage` quando o probe passa, para não gastar tentativas da redrive policy com o banco fora
   * (plano do G8, D6; revisão B G3, revisão A M4). Sem probe, não pausa.
   */
  databaseProbe?: () => Promise<boolean>;
}

/** Espera entre probes com o banco fora: 1, 2, 4, 8, 10, 10… s. */
const PROBE_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 10_000] as const;

interface InFlight {
  message: Message;
  abandoned: boolean;
  /** Já tem destino (ack, DLQ, retry, adiada): o heartbeat não mexe mais na visibilidade. */
  settled: boolean;
}

/**
 * Consumer de `wager-transactions.fifo` (ADR-011; design/02). Chama o MESMO use case do HTTP, com a inbox na
 * mesma transação; ack (DeleteMessage) só depois que o `execute` retorna, ou seja, depois do commit.
 * Um lote por vez (plano do G4, D12): ReceiveMessage → grupos em paralelo → espera o lote → próximo.
 */
export class SqsWagerConsumer implements BackgroundWorker {
  readonly name = 'sqs-wager-consumer';
  private running = false;
  private loop: Promise<void> | undefined;
  private abort = new AbortController();
  private readonly inFlight = new Map<string, InFlight>();
  /** Houve retry transitório: confere o banco antes do próximo `ReceiveMessage`. */
  private databaseSuspect = false;

  constructor(
    private readonly sqs: SQSClient,
    private readonly useCase: InstrumentedWagerProcessor,
    private readonly options: SqsWagerConsumerOptions,
    private readonly metrics: ConsumerMetrics = { retried: () => undefined, deadLettered: () => undefined },
  ) {}

  async start(): Promise<void> {
    this.running = true;
    this.abort = new AbortController();
    this.loop = this.run();
  }

  /** ADR-011 § Shutdown: para o polling, espera o lote até a carência e devolve a visibilidade do que sobrou. */
  async stop(): Promise<void> {
    this.running = false;
    this.abort.abort();
    const loop = this.loop ?? Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const graceOver = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.options.shutdownGraceMs);
    });
    const outcome = await Promise.race([loop.then(() => 'done' as const), graceOver]);
    clearTimeout(timer);
    if (outcome === 'done') return;
    const pending = [...this.inFlight.values()];
    for (const entry of pending) entry.abandoned = true;
    await Promise.all(pending.map((entry) => this.releaseVisibility(entry.message)));
    logEvent('warn', 'consumer.shutdown_released', { count: pending.length });
  }

  private async run(): Promise<void> {
    while (this.running) {
      if (this.databaseSuspect && !(await this.waitForDatabase())) break;
      let messages: Message[];
      try {
        const response = await this.sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: this.options.queueUrl,
            MaxNumberOfMessages: 10,
            WaitTimeSeconds: this.options.waitTimeSeconds,
            MessageSystemAttributeNames: ['ApproximateReceiveCount', 'MessageGroupId'],
          }),
          { abortSignal: this.abort.signal },
        );
        messages = response.Messages ?? [];
      } catch (error) {
        if (!this.running) break;
        logEvent('error', 'consumer.receive_failed', { error: describeError(error) });
        await Bun.sleep(1_000);
        continue;
      }
      if (messages.length === 0) continue;
      for (const message of messages) {
        if (message.ReceiptHandle !== undefined) this.inFlight.set(message.ReceiptHandle, { message, abandoned: false, settled: false });
      }
      const heartbeat = this.startHeartbeat(messages);
      try {
        await this.processBatch(messages);
      } finally {
        clearInterval(heartbeat);
      }
    }
  }

  /**
   * Com o banco suspeito, só segue quando o probe passar (espera crescente, interrompida pelo shutdown).
   * Devolve `false` se o consumer parou enquanto esperava.
   */
  private async waitForDatabase(): Promise<boolean> {
    const probe = this.options.databaseProbe;
    if (probe === undefined) {
      this.databaseSuspect = false;
      return true;
    }
    for (let attempt = 0; this.running; attempt++) {
      if (await probe().catch(() => false)) {
        if (attempt > 0) logEvent('info', 'consumer.resumed_database_available', { probes: attempt + 1 });
        this.databaseSuspect = false;
        return true;
      }
      if (attempt === 0) logEvent('warn', 'consumer.paused_database_unavailable');
      const delay = PROBE_BACKOFF_MS[Math.min(attempt, PROBE_BACKOFF_MS.length - 1)] ?? 10_000;
      await this.sleepUnlessStopped(delay);
    }
    return false;
  }

  private async sleepUnlessStopped(ms: number): Promise<void> {
    if (!this.running) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      const signal = this.abort.signal;
      function done(): void {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done);
    });
  }

  /**
   * Heartbeat de visibilidade (plano do G8, D8; revisão A M5, revisão B M3): a visibilidade conta desde o
   * `ReceiveMessage` do lote, mas as mensagens de um grupo rodam em série. A cada 1/3 do `VisibilityTimeout`,
   * as que ainda não têm destino ganham de novo o tempo inteiro, sem gastar `ApproximateReceiveCount`.
   */
  private startHeartbeat(messages: Message[]): ReturnType<typeof setInterval> {
    const periodMs = Math.max(1, Math.floor(this.options.visibilityTimeoutSeconds / 3)) * 1_000;
    return setInterval(() => {
      const pending = messages.filter((message) => {
        const entry = message.ReceiptHandle === undefined ? undefined : this.inFlight.get(message.ReceiptHandle);
        return entry !== undefined && !entry.settled && !entry.abandoned;
      });
      if (pending.length === 0) return;
      void this.sqs
        .send(
          new ChangeMessageVisibilityBatchCommand({
            QueueUrl: this.options.queueUrl,
            Entries: pending.map((message, index) => ({
              Id: `m${index}`,
              ReceiptHandle: message.ReceiptHandle,
              VisibilityTimeout: this.options.visibilityTimeoutSeconds,
            })),
          }),
        )
        .then(
          () => logEvent('debug', 'consumer.visibility_extended', { count: pending.length }),
          (error: unknown) => logEvent('warn', 'consumer.visibility_extend_failed', { error: describeError(error) }),
        );
    }, periodMs);
  }

  private async processBatch(messages: Message[]): Promise<void> {
    const groups = new Map<string, Message[]>();
    for (const message of messages) {
      const group = message.Attributes?.MessageGroupId ?? message.MessageId ?? 'sem-grupo';
      const list = groups.get(group) ?? [];
      list.push(message);
      groups.set(group, list);
    }
    const queue = [...groups.values()];
    const workers = Array.from({ length: Math.min(this.options.maxParallelGroups, queue.length) }, async () => {
      for (let group = queue.shift(); group !== undefined; group = queue.shift()) {
        for (let index = 0; index < group.length; index++) {
          const message = group[index];
          if (message === undefined) continue;
          if (!this.running && this.isAbandoned(message)) continue;
          // um contexto de log por mensagem (design/03): correlationId = messageId do corpo, se houver
          const action = await runWithLogContext({ correlationId: message.MessageId, worker: this.name }, () => this.handle(message));
          if (action?.type === 'RETRY') {
            // ordem do grupo (plano do G8, D7; revisão A M1): as seguintes voltam junto com a que falhou
            await this.deferRest(group.slice(index + 1), action.delaySeconds);
            break;
          }
        }
      }
    });
    await Promise.all(workers);
  }

  /** Mensagens do grupo que vinham depois de um retry: sem processar, voltam com o mesmo atraso. */
  private async deferRest(rest: Message[], delaySeconds: number): Promise<void> {
    for (const message of rest) {
      if (this.isAbandoned(message)) continue;
      this.settle(message);
      try {
        await this.sqs.send(
          new ChangeMessageVisibilityCommand({
            QueueUrl: this.options.queueUrl,
            ReceiptHandle: message.ReceiptHandle,
            VisibilityTimeout: delaySeconds,
          }),
        );
        logEvent('info', 'consumer.deferred_behind_retry', { sqsMessageId: message.MessageId, delaySeconds });
      } catch (error) {
        logEvent('error', 'consumer.action_failed', { sqsMessageId: message.MessageId, action: 'DEFER', actionError: describeError(error) });
      }
      if (message.ReceiptHandle !== undefined) this.inFlight.delete(message.ReceiptHandle);
    }
  }

  private settle(message: Message): void {
    const entry = message.ReceiptHandle === undefined ? undefined : this.inFlight.get(message.ReceiptHandle);
    if (entry !== undefined) entry.settled = true;
  }

  private isAbandoned(message: Message): boolean {
    return message.ReceiptHandle !== undefined && this.inFlight.get(message.ReceiptHandle)?.abandoned === true;
  }

  private async handle(message: Message): Promise<ConsumerAction | undefined> {
    const receiveCount = Number.parseInt(message.Attributes?.ApproximateReceiveCount ?? '1', 10) || 1;
    const parsed = parseWagerMessage(message.Body);
    let attempt: ConsumerAttempt;
    let context: Record<string, unknown> = { sqsMessageId: message.MessageId, receiveCount };
    if (!parsed.ok) {
      attempt = { kind: 'invalid', code: parsed.code };
      context = { ...context, messageId: parsed.messageId, detail: parsed.detail };
    } else {
      const { messageId, idempotencyKey, request } = parsed.message;
      // canal interno confiável (ADR-011 D10): sem autenticação por mensagem, mas o providerId é sempre logado
      context = { ...context, messageId, providerId: request.providerId, idempotencyKey, walletId: request.walletId };
      // design/03: sem header de correlação na fila, o correlationId é o messageId
      addLogContext({ correlationId: messageId, messageId, providerId: request.providerId, walletId: request.walletId });
      try {
        const result = await this.useCase.execute(
          {
            request,
            idempotencyKey,
            correlationId: messageId,
            causationId: messageId,
            inbox: { consumerName: inboxConsumerName(request.providerId), messageId },
          },
          'sqs',
        );
        addLogContext({ transactionId: result.transaction.id });
        attempt = { kind: 'result', result };
        context = { ...context, transactionId: result.transaction.id, status: result.transaction.status, replay: result.idempotentReplay };
        if (this.options.crashAfterCommitBeforeAck) {
          logEvent('warn', 'fault.crash_after_commit_before_ack', context);
          process.kill(process.pid, 'SIGKILL');
        }
      } catch (error) {
        attempt = { kind: 'error', error };
        context = { ...context, error: describeError(error) };
      }
    }

    const action = classifyConsumerOutcome(attempt, receiveCount, this.options.maxRetryDelaySeconds);
    if (this.isAbandoned(message)) {
      logEvent('warn', 'consumer.abandoned_after_shutdown', { ...context, action: action.type });
      return undefined;
    }
    if (action.type === 'RETRY' && action.reason === 'TRANSIENT_UNAVAILABLE') this.databaseSuspect = true;
    this.settle(message); // antes do apply: o heartbeat não pode sobrescrever o atraso do retry
    await this.apply(message, action, parsed.ok ? parsed.message.messageId : parsed.messageId, receiveCount, context);
    if (message.ReceiptHandle !== undefined) this.inFlight.delete(message.ReceiptHandle);
    return action;
  }

  private async apply(
    message: Message,
    action: ConsumerAction,
    bodyMessageId: string | undefined,
    receiveCount: number,
    context: Record<string, unknown>,
  ): Promise<void> {
    try {
      switch (action.type) {
        case 'ACK':
          await this.deleteMessage(message);
          logEvent('info', 'consumer.acked', context);
          return;
        case 'ACK_WALLET_NOT_FOUND':
          // negócio terminal (ADR-004 Decision 7): ack + warn; wallet_not_found_total{source="sqs"} conta na borda
          await this.deleteMessage(message);
          logEvent('warn', 'consumer.wallet_not_found', context);
          return;
        case 'DLQ':
          await this.sendToDlq(message, action.errorCode, bodyMessageId, receiveCount);
          // só apaga depois do SendMessage confirmado; se o envio falhar, cai no catch e a mensagem volta
          await this.deleteMessage(message);
          this.metrics.deadLettered(action.errorCode);
          logEvent('warn', 'consumer.dead_lettered', { ...context, errorCode: action.errorCode });
          return;
        case 'RETRY':
          await this.sqs.send(
            new ChangeMessageVisibilityCommand({
              QueueUrl: this.options.queueUrl,
              ReceiptHandle: message.ReceiptHandle,
              VisibilityTimeout: action.delaySeconds,
            }),
          );
          this.metrics.retried(action.reason);
          logEvent('warn', 'consumer.retry_scheduled', { ...context, reason: action.reason, delaySeconds: action.delaySeconds });
          return;
      }
    } catch (error) {
      logEvent('error', 'consumer.action_failed', { ...context, action: action.type, actionError: describeError(error) });
    }
  }

  private async sendToDlq(message: Message, errorCode: string, bodyMessageId: string | undefined, receiveCount: number): Promise<void> {
    const original = message.MessageId ?? 'desconhecido';
    await this.sqs.send(
      new SendMessageCommand({
        QueueUrl: this.options.dlqUrl,
        MessageBody: message.Body ?? '',
        MessageGroupId: message.Attributes?.MessageGroupId ?? original,
        MessageDeduplicationId: bodyMessageId ?? original,
        MessageAttributes: {
          errorCode: { DataType: 'String', StringValue: errorCode },
          originalMessageId: { DataType: 'String', StringValue: original },
          receiveCount: { DataType: 'Number', StringValue: String(receiveCount) },
        },
      }),
    );
  }

  private async deleteMessage(message: Message): Promise<void> {
    await this.sqs.send(new DeleteMessageCommand({ QueueUrl: this.options.queueUrl, ReceiptHandle: message.ReceiptHandle }));
  }

  private async releaseVisibility(message: Message): Promise<void> {
    try {
      await this.sqs.send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: this.options.queueUrl,
          ReceiptHandle: message.ReceiptHandle,
          VisibilityTimeout: 0,
        }),
      );
    } catch (error) {
      logEvent('error', 'consumer.release_failed', { sqsMessageId: message.MessageId, error: describeError(error) });
    }
  }
}
