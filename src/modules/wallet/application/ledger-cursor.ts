import { RequestValidationError } from '../../../application/errors';

/** Paginação do ledger (design/01 § Consultas): `limit` 1..200, padrão 50. */
export const LEDGER_DEFAULT_LIMIT = 50;
export const LEDGER_MAX_LIMIT = 200;

/** Cursor opaco = base64url(`{"v": <wallet_version>}`); estável porque `wallet_version` é único e imutável por wallet. */
export function encodeLedgerCursor(walletVersion: number): string {
  if (!Number.isSafeInteger(walletVersion) || walletVersion < 1) {
    throw new RangeError(`wallet_version inválida para cursor: ${walletVersion}`);
  }
  return Buffer.from(JSON.stringify({ v: walletVersion }), 'utf8').toString('base64url');
}

/** Rejeita qualquer cursor que não tenha sido produzido por `encodeLedgerCursor` (→ 400). */
export function decodeLedgerCursor(cursor: string): number {
  const invalid = () => new RequestValidationError('cursor inválido');
  if (cursor.length === 0 || cursor.length > 64 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid();
  const keys = Object.keys(parsed);
  const v = (parsed as { v?: unknown }).v;
  if (keys.length !== 1 || keys[0] !== 'v' || typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw invalid();
  // forma canônica: o mesmo cursor que o servidor emitiria (evita variantes equivalentes)
  if (encodeLedgerCursor(v) !== cursor) throw invalid();
  return v;
}

/** `limit` da query string: ausente → padrão; fora de 1..200 ou não inteiro → 400. */
export function parseLedgerLimit(raw: string | undefined): number {
  if (raw === undefined) return LEDGER_DEFAULT_LIMIT;
  if (!/^[1-9]\d{0,2}$/.test(raw)) throw new RequestValidationError('limit deve ser inteiro entre 1 e 200');
  const limit = Number.parseInt(raw, 10);
  if (limit > LEDGER_MAX_LIMIT) throw new RequestValidationError('limit deve ser inteiro entre 1 e 200');
  return limit;
}
