// Proxy TCP para injetar falhas de rede entre a app e o PostgreSQL (vem do repro da revisão B; G8).
// `kill("fin")` fecha as conexões (FIN), `kill("rst")` reseta (RST), `pause()` para de repassar bytes (partição:
// o TCP fica aberto e nada chega), `close()` derruba o listener (ECONNREFUSED).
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
    // partição: o FIN/RST de um lado também não chega ao outro (só o lado que caiu fica sabendo)
    const dropUnlessPaused = (side: net.Socket) => () => {
      if (!paused) return drop();
      side.destroy();
      sockets.delete(side);
    };
    client.on('error', dropUnlessPaused(client));
    upstream.on('error', dropUnlessPaused(upstream));
    client.on('close', dropUnlessPaused(client));
    upstream.on('close', dropUnlessPaused(upstream));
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
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
    connections: () => sockets.size,
  };
}
