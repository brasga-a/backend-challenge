import { NotFoundError } from '../../../application/errors';
import type { TransactionRunner } from '../../../application/ports';
import type { WagerTransaction } from '../domain/wager-transaction';

/** spec/03: GET /wagering/transactions/:id e GET /providers/:providerId/wagering/transactions/:externalId. */
export class TransactionQueries {
  constructor(private readonly runner: TransactionRunner) {}

  async getById(transactionId: string): Promise<WagerTransaction> {
    const tx = await this.runner.read((repos) => repos.transactions.findById(transactionId));
    if (!tx) throw new NotFoundError(`transação ${transactionId} não encontrada`);
    return tx;
  }

  async getByExternal(providerId: string, externalTransactionId: string): Promise<WagerTransaction> {
    const tx = await this.runner.read((repos) => repos.transactions.findByExternal(providerId, externalTransactionId));
    if (!tx) throw new NotFoundError(`transação ${providerId}/${externalTransactionId} não encontrada`);
    return tx;
  }
}
