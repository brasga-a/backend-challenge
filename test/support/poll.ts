/** Espera uma condição com prazo explícito, em vez de `sleep` fixo (design/04 § Determinismo). */
export async function pollUntil<T>(
  probe: () => Promise<T | undefined>,
  { timeoutMs = 10_000, intervalMs = 50, what = 'condição' }: { timeoutMs?: number; intervalMs?: number; what?: string } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(`pollUntil: ${what} não aconteceu em ${timeoutMs} ms${lastError ? ` (último erro: ${String(lastError)})` : ''}`);
}
