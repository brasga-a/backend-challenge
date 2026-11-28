// Proxy TCP mínimo para injetar falhas de rede entre a app e o PostgreSQL (revisão B).
// `kill('fin')` fecha as conexões abertas (FIN), `kill('rst')` reseta (RST), `pause()` para de repassar bytes
// (simula partição de rede: o TCP fica aberto, nada chega), `close()` derruba o listener (ECONNREFUSED).
import net from 'node:net';

export interface FaultProxy {
  port: number;
  kill(mode: 'fin' | 'rst'): void;
  pause(): void;
  resume(): void;
  close(): Promise<void>;
  connections(): number;
}

export async function startProxy(targetPort: number, targetHost = '127.0.0.1', listenPort = 0): Promise<FaultProxy> {
  const sockets = new Set<net.Socket>();
  let paused = false;
  const parked: net.Socket[] = [];

  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, targetHost);
    sockets.add(client);
    sockets.add(upstream);
    const forward = (from: net.Socket, to: net.Socket) => {
      from.on('data', (chunk) => {
        if (paused) return; // partição: o byte some, ninguém fica sabendo
        to.write(chunk);
      });
    };
    forward(client, upstream);
    forward(upstream, client);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on('error', drop);
    upstream.on('error', drop);
    client.on('close', drop);
    upstream.on('close', drop);
  });
  await new Promise<void>((resolve) => server.listen(listenPort, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('proxy sem porta');

  return {
    port: address.port,
    kill(mode) {
      for (const s of [...sockets]) {
        if (mode === 'rst' && typeof (s as net.Socket & { resetAndDestroy?: () => void }).resetAndDestroy === 'function') {
          (s as net.Socket & { resetAndDestroy: () => void }).resetAndDestroy();
        } else {
          s.destroy();
        }
      }
      sockets.clear();
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      parked.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
    connections: () => sockets.size,
  };
}
