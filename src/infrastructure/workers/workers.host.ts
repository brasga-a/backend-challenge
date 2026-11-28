import { type BeforeApplicationShutdown, Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { describeError, logEvent } from '../log';
import type { BackgroundWorker } from './worker';

export const BACKGROUND_WORKERS = Symbol('BACKGROUND_WORKERS');

/**
 * Sobe os workers ligados pelas flags (design/02 § Processos e flags) e os para no `beforeApplicationShutdown`,
 * que o Nest roda ANTES de fechar o HTTP e antes do `onApplicationShutdown` do DatabaseModule (que fecha o ORM).
 * Ordem de parada (ADR-011 § Shutdown): o consumer primeiro, depois os demais (a lista já vem nessa ordem).
 */
@Injectable()
export class WorkersHost implements OnApplicationBootstrap, BeforeApplicationShutdown {
  constructor(@Inject(BACKGROUND_WORKERS) private readonly workers: BackgroundWorker[]) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const worker of this.workers) {
      await worker.start();
      logEvent('info', 'worker.started', { worker: worker.name });
    }
  }

  async beforeApplicationShutdown(signal?: string): Promise<void> {
    for (const worker of this.workers) {
      try {
        await worker.stop();
        logEvent('info', 'worker.stopped', { worker: worker.name, signal });
      } catch (error) {
        logEvent('error', 'worker.stop_failed', { worker: worker.name, error: describeError(error) });
      }
    }
  }
}
