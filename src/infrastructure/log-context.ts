import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Contexto de log por unidade de trabalho (design/03): o middleware HTTP abre um por request, o consumer um
 * por mensagem e os workers um por ciclo. Toda linha de log feita "dentro" herda estes campos.
 */
export interface LogContext {
  correlationId?: string | undefined;
  messageId?: string | undefined;
  transactionId?: string | undefined;
  walletId?: string | undefined;
  providerId?: string | undefined;
  worker?: string | undefined;
}

const storage = new AsyncLocalStorage<LogContext>();

/** Roda `fn` com um contexto novo: herda o atual e sobrescreve com `context` (sem mutar o pai). */
export function runWithLogContext<T>(context: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...compact(context) }, fn);
}

/** Acrescenta campos ao contexto corrente (ex.: `transactionId`, que só existe depois do use case). */
export function addLogContext(context: LogContext): void {
  const store = storage.getStore();
  if (store !== undefined) Object.assign(store, compact(context));
}

export function currentLogContext(): LogContext {
  return storage.getStore() ?? {};
}

function compact(context: LogContext): LogContext {
  return Object.fromEntries(Object.entries(context).filter(([, value]) => value !== undefined)) as LogContext;
}
