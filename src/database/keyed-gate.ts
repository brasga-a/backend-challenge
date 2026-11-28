import { LockTimeoutError } from '../application/errors';

/**
 * Portão por chave (walletId), por instância (plano do G8, D9; revisão B M1; ADR-001 R4 b parcial).
 *
 * Só uma transação financeira por wallet por instância pega conexão do pool; as outras esperam AQUI, sem conexão,
 * até `timeoutMs` (o mesmo prazo do `lock_timeout`) e então recebem `LOCK_TIMEOUT` (503, retryable). Sem isso,
 * N requests numa wallet disputada seguram N conexões esperando o `FOR UPDATE` e esgotam o pool das outras.
 *
 * NÃO é garantia de correção nem de idempotência: com várias instâncias, quem serializa é o `FOR UPDATE` no
 * banco. O portão só limita quanto do pool uma wallet pode ocupar. Perdê-lo (restart) não muda nenhum resultado.
 */
interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Slot {
  waiters: Waiter[];
}

export class KeyedGate {
  private readonly slots = new Map<string, Slot>();

  constructor(private readonly timeoutMs: number) {}

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    await this.acquire(key);
    try {
      return await work();
    } finally {
      this.release(key);
    }
  }

  /** Quantas chaves têm alguém dentro (para teste/diagnóstico). */
  activeKeys(): number {
    return this.slots.size;
  }

  private acquire(key: string): Promise<void> {
    const slot = this.slots.get(key);
    if (slot === undefined) {
      this.slots.set(key, { waiters: [] });
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = slot.waiters.indexOf(waiter);
          if (index >= 0) slot.waiters.splice(index, 1);
          reject(new LockTimeoutError());
        }, this.timeoutMs),
      };
      slot.waiters.push(waiter);
    });
  }

  private release(key: string): void {
    const slot = this.slots.get(key);
    if (slot === undefined) return;
    const next = slot.waiters.shift();
    if (next === undefined) {
      this.slots.delete(key);
      return;
    }
    clearTimeout(next.timer);
    next.resolve(); // a vez passa direto para o próximo; o slot continua ocupado
  }
}
