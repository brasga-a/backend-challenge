import { runWithLogContext } from '../log-context';

/** Um worker de fundo (consumer, publisher, pending worker): sobe no boot e para no shutdown. */
export interface BackgroundWorker {
  readonly name: string;
  start(): Promise<void>;
  /** Para de buscar trabalho e espera o lote em curso (ADR-011 § Shutdown). */
  stop(): Promise<void>;
}

/**
 * Laço com intervalo variável e parada cooperativa: `tick` devolve se achou trabalho. `'more'` = achou um lote
 * cheio e provavelmente há mais: o próximo ciclo começa já, sem o `busyDelayMs` (ADR-012 passo 1).
 */
export class PollingLoop {
  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;

  constructor(
    private readonly tick: () => Promise<boolean | 'more'>,
    private readonly busyDelayMs: number,
    private readonly idleDelayMs: number,
    private readonly onError: (error: unknown) => void,
    /** Nome no contexto de log; cada ciclo ganha um correlationId próprio (design/03). */
    private readonly name?: string,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
  }

  private async run(): Promise<void> {
    while (this.running) {
      let found: boolean | 'more' = false;
      try {
        found = await runWithLogContext({ worker: this.name, correlationId: Bun.randomUUIDv7() }, () => this.tick());
      } catch (error) {
        this.onError(error);
      }
      if (!this.running) break;
      await new Promise<void>((resolve) => {
        const delay = found === 'more' ? 0 : found ? this.busyDelayMs : this.idleDelayMs;
        const timer = setTimeout(resolve, delay);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = undefined;
    }
  }
}
