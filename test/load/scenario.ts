// Escolha das operações do teste de carga (plano do G7, D4). Puro e determinístico por semente:
// testado em test/unit/load-scenario.test.ts. Valores monetários só como string (regra do AGENTS.md).

export type LoadKind = 'BET' | 'WIN' | 'LOSS' | 'REFUND';

/** Mix de design/04: 60% BET, 30% WIN, 5% LOSS, 5% REFUND. */
export const MIX: ReadonlyArray<readonly [LoadKind, number]> = [
  ['BET', 60],
  ['WIN', 30],
  ['LOSS', 5],
  ['REFUND', 5],
];

/** Valores possíveis de BET/WIN/LOSS. Lista fixa de strings: o gerador nunca faz conta com dinheiro. */
export const AMOUNTS: readonly string[] = ['1.00', '2.50', '5.00', '10.00'];

export const INITIAL_BALANCE = '100000.00';

/** Gerador pseudoaleatório com semente (mulberry32): a mesma semente dá a mesma sequência de operações. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PlacedBet {
  externalTransactionId: string;
  roundId: string;
  amount: string;
}

/** Estado de uma wallet no gerador: rodadas já abertas e BETs aplicadas que ainda podem receber REFUND. */
export interface LoadWallet {
  walletId: string;
  playerId: string;
  rounds: string[];
  refundable: PlacedBet[];
}

export interface PlannedOperation {
  kind: LoadKind;
  roundId: string;
  amount: string;
  /** só no REFUND */
  referenceExternalTransactionId?: string;
  /** só no REFUND: a BET tirada de `refundable` (devolvida se o REFUND não for aplicado) */
  reference?: PlacedBet;
}

function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)] as T;
}

export function pickKind(rng: () => number): LoadKind {
  const total = MIX.reduce((acc, [, weight]) => acc + weight, 0);
  let roll = rng() * total;
  for (const [kind, weight] of MIX) {
    if (roll < weight) return kind;
    roll -= weight;
  }
  return 'BET';
}

/**
 * Próxima operação para a wallet. WIN/LOSS usam uma rodada que já teve BET; REFUND tira uma BET aplicada de
 * `refundable` na hora da escolha (dois usuários virtuais nunca reembolsam a mesma BET). Sem rodada ou sem BET
 * reembolsável, vira BET numa rodada nova.
 */
export function planOperation(wallet: LoadWallet, rng: () => number, newRoundId: () => string): PlannedOperation {
  const kind = pickKind(rng);
  if (kind === 'REFUND' && wallet.refundable.length > 0) {
    const index = Math.floor(rng() * wallet.refundable.length);
    const [reference] = wallet.refundable.splice(index, 1) as [PlacedBet];
    return {
      kind,
      roundId: reference.roundId,
      amount: reference.amount,
      referenceExternalTransactionId: reference.externalTransactionId,
      reference,
    };
  }
  if ((kind === 'WIN' || kind === 'LOSS') && wallet.rounds.length > 0) {
    return { kind, roundId: pick(wallet.rounds, rng), amount: pick(AMOUNTS, rng) };
  }
  const roundId = newRoundId();
  return { kind: 'BET', roundId, amount: pick(AMOUNTS, rng) };
}

/** Atualiza o estado depois da resposta: BET aplicada vira reembolsável; REFUND não aplicado devolve a BET. */
export function recordOutcome(wallet: LoadWallet, op: PlannedOperation, externalTransactionId: string, applied: boolean): void {
  if (op.kind === 'BET') {
    wallet.rounds.push(op.roundId);
    if (wallet.rounds.length > 50) wallet.rounds.shift();
    if (applied) wallet.refundable.push({ externalTransactionId, roundId: op.roundId, amount: op.amount });
    if (wallet.refundable.length > 200) wallet.refundable.shift();
  }
  if (op.kind === 'REFUND' && !applied && op.reference !== undefined) wallet.refundable.push(op.reference);
}
