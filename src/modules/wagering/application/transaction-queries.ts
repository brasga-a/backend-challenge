import { NotFoundError } from '../../../application/errors';
import type { TransactionRunner } from '../../../application/ports';
import type { ReadScope } from '../../auth/application/authorization';
import type { WagerTransaction } from '../domain/wager-transaction';

const ALL: ReadScope = { kind: 'all' };

/**
 * spec/03: GET /wagering/transactions/:id e GET /providers/:providerId/wagering/transactions/:externalId.
 * Política de leitura (ADR-006): com escopo de provider, transação de outro provider → 404 igual ao de
 * "não existe" (não confirma existência; plano do G5, D4).
 */
export class TransactionQueries {
  constructor(private readonly runner: TransactionRunner) {}

  async getById(transactionId: string, scope: ReadScope = ALL): Promise<WagerTransaction> {
    const tx = await this.runner.read((repos) => repos.transactions.findById(transactionId));
    if (!tx || !visibleTo(scope, tx.providerId)) throw new NotFoundError(`transação ${transactionId} não encontrada`);
    return tx;
  }

  async getByExternal(providerId: string, externalTransactionId: string, scope: ReadScope = ALL): Promise<WagerTransaction> {
    const notFound = new NotFoundError(`transação ${providerId}/${externalTransactionId} não encontrada`);
    // outro provider na rota: nem consulta o banco
    if (!visibleTo(scope, providerId)) throw notFound;
    const tx = await this.runner.read((repos) => repos.transactions.findByExternal(providerId, externalTransactionId));
    if (!tx) throw notFound;
    return tx;
  }
}

function visibleTo(scope: ReadScope, providerId: string): boolean {
  return scope.kind === 'all' || scope.providerId === providerId;
}
