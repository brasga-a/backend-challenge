/**
 * Log estruturado mínimo (uma linha JSON no stdout) para eventos que os testes leem, como `outbox.published`
 * (plano do G4, D7). O logger completo com pino e redação é do G6.
 */
export function logEvent(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, msg, pid: process.pid, time: new Date().toISOString(), ...fields });
  if (level === 'info') console.log(line);
  else console.error(line);
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
