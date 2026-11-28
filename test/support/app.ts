import type { Subprocess } from 'bun';
import { pollUntil } from './poll';

export interface RunningApp {
  baseUrl: string;
  proc: Subprocess<'ignore', 'pipe', 'pipe'>;
  output: () => string;
  stop: () => Promise<void>;
}

/**
 * Env do processo de teste sem MIKRO_ORM_*: o próprio MikroORM grava `MIKRO_ORM_COLORS` em process.env quando
 * é iniciado no processo de teste, e a app recusa qualquer MIKRO_ORM_* no boot. Só o teste pode pedir um (override).
 */
function inheritedEnv(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('MIKRO_ORM_')));
}

async function freePort(): Promise<number> {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const { port } = server;
  server.stop(true);
  return port;
}

/**
 * Sobe a app sob teste no host (ADR-008): mesmo env do preload (já sobrescrito pelo .env.test e com as filas
 * da execução), porta livre e overrides do teste. Espera o /health/ready. Pare sempre pelo PID (`stop`).
 */
export async function startApp(overrides: Record<string, string> = {}, { waitReady = true } = {}): Promise<RunningApp> {
  const port = await freePort();
  const proc = Bun.spawn(['bun', 'src/main.ts'], {
    env: { ...inheritedEnv(), PORT: String(port), ...overrides },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let log = '';
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) log += decoder.decode(chunk);
  };
  void drain(proc.stdout);
  void drain(proc.stderr);
  const baseUrl = `http://127.0.0.1:${port}`;
  const app: RunningApp = {
    baseUrl,
    proc,
    output: () => log,
    stop: async () => {
      if (proc.exitCode === null) proc.kill('SIGTERM');
      await proc.exited;
    },
  };
  if (waitReady) {
    try {
      await pollUntil(
        async () => {
          if (proc.exitCode !== null) throw new Error(`app saiu com ${proc.exitCode}`);
          const res = await fetch(`${baseUrl}/health/ready`);
          return res.status === 200 ? true : undefined;
        },
        { timeoutMs: 20_000, what: 'app pronta (/health/ready 200)' },
      );
    } catch (error) {
      await app.stop();
      throw new Error(`${String(error)}\n--- saída da app ---\n${log}`);
    }
  }
  return app;
}
