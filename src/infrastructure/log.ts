import { hostname } from 'node:os';
import pino, { type DestinationStream, type Logger } from 'pino';
import { InvalidMoneyError } from '../shared/errors';
import { currentLogContext } from './log-context';

/**
 * Logger da app (design/03; plano do G6, D1–D4): pino direto, uma linha JSON por evento, `level` em texto,
 * `time` ISO, `pid`, `instanceId` e o contexto do `AsyncLocalStorage` (correlationId, messageId, …).
 * `info`/`debug` vão para o stdout; `warn`/`error`/`fatal` para o stderr. Escrita síncrona: a linha sai antes de
 * um `SIGKILL` de fault injection.
 */
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

/** Campos que nunca saem em claro (D3): tokens, headers de auth, valores monetários e corpos completos. */
const REDACTED_KEYS = ['authorization', 'token', 'accessToken', 'clientSecret', 'money', 'amount', 'balance', 'body', 'payload'];
export const REDACT_PATHS = [
  ...REDACTED_KEYS,
  ...REDACTED_KEYS.map((key) => `*.${key}`),
  'headers.authorization',
  'req.headers.authorization',
];
export const REDACTED = '[REDACTED]';

export interface LoggerOptions {
  level?: LogLevel;
  instanceId?: string | undefined;
  /** Só para teste: um destino único em vez de stdout/stderr. */
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const destination =
    options.destination ??
    pino.multistream(
      [
        { level: 'trace', stream: pino.destination({ dest: 1, sync: true }) },
        { level: 'warn', stream: pino.destination({ dest: 2, sync: true }) },
      ],
      { dedupe: true },
    );
  return pino(
    {
      level: options.level ?? 'info',
      base: { pid: process.pid, instanceId: options.instanceId ?? `${hostname()}-${process.pid}` },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      // o contexto entra antes; campos explícitos da chamada vencem
      mixin: () => ({ ...currentLogContext() }),
      mixinMergeStrategy: (mergeObject, mixinObject) => Object.assign(mixinObject, mergeObject),
      redact: { paths: REDACT_PATHS, censor: REDACTED },
    },
    destination,
  );
}

let root: Logger = createLogger({ level: (process.env['LOG_LEVEL'] as LogLevel | undefined) ?? 'info', instanceId: process.env['INSTANCE_ID'] });

/** Chamado no boot, depois de validar o env (LOG_LEVEL, INSTANCE_ID). */
export function configureLogger(options: LoggerOptions): void {
  root = createLogger(options);
}

export function rootLogger(): Logger {
  return root;
}

/** Evento estruturado: `msg` é o nome estável do evento (os testes procuram por ele). */
export function logEvent(level: 'debug' | 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}): void {
  root[level](fields, msg);
}

/**
 * Texto seguro de um erro para log (D3): só `nome: mensagem`, nunca o objeto inteiro nem `detail`/`where` do
 * PostgreSQL (trazem a linha com valores). `InvalidMoneyError` de `Money.fromStored` traz o valor na mensagem:
 * sai sem ele.
 */
export function describeError(error: unknown): string {
  if (error instanceof InvalidMoneyError) return `${error.name}: valor monetário inválido (valor omitido)`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
