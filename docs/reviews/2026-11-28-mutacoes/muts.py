# Uso (fish ou bash), a partir de uma CÓPIA do repo:
#   python3 muts.py; and python3 mut.py <copia-do-repo> muts.json   (fish)
#   python3 muts.py && python3 mut.py <copia-do-repo> muts.json     (bash)
import json
W='src/modules/wallet/domain/wallet.ts'; L='src/modules/wallet/domain/ledger-entry.ts'
P='src/modules/wagering/domain/wager-policy.ts'; T='src/modules/wagering/domain/wager-transaction.ts'
R='src/modules/wagering/domain/reference-retry-policy.ts'; C='src/shared/canonical-json.ts'
H='src/modules/wagering/domain/wager-payload.ts'; E='src/modules/messaging/domain/events/wagering-events.ts'
I='src/modules/messaging/domain/inbox-message.ts'; O='src/modules/messaging/domain/outbox-message.ts'
ST='src/modules/wagering/domain/wager-settlement.ts'; M='src/shared/money.ts'
m=[
# Wallet.open
('W1',W,"if (initialBalance.isNegative()) {","if (false) {","open: remove negative check"),
('W2',W,"if (!props.opening) {","if (false && !props.opening) {","open: no opening required"),
('W3',W,"walletVersion: 1, // a criação","walletVersion: 2, // a criação","opening entry version 2"),
('W4',W,"  credit(money: Money, ctx: MovementContext): WalletLedgerEntry {\n    this.assertSameCurrency(money);","  credit(money: Money, ctx: MovementContext): WalletLedgerEntry {","credit: remove currency check"),
('W5',W,"  debit(money: Money, ctx: MovementContext): DebitResult {\n    this.assertSameCurrency(money);","  debit(money: Money, ctx: MovementContext): DebitResult {","debit: remove currency check"),
('W6',W,"if (this._balance.isLessThan(money)) {","if (this._balance.isLessThan(money) || this._balance.equals(money)) {","debit: forbid debit to zero"),
('W7',W,"this._updatedAt = new Date(ctx.at.getTime());","","apply: don't update updatedAt"),
('W8',W,"const nextVersion = this._version + 1;","const nextVersion = this._version + 2;","version +2"),
# Ledger
('L1',L,"      !entry.balanceBefore.hasCurrency(entry.money.currency) ||\n","","ledger: drop balanceBefore currency check"),
('L2',L," ||\n      !entry.balanceAfter.hasCurrency(entry.money.currency)\n","\n","ledger: drop balanceAfter currency check"),
('L3',L,"if (entry.balanceBefore.isNegative() || entry.balanceAfter.isNegative()) {","if (false) {","ledger: allow negative balances"),
('L4',L,"!Number.isInteger(entry.walletVersion) || entry.walletVersion < 1","entry.walletVersion < 1","ledger: allow fractional version"),
('L5',L,"if (!entry.money.isPositive()) {","if (entry.money.isNegative()) {","ledger: allow zero amount"),
('L6',L,"    Object.freeze(this);\n","","ledger: not frozen"),
# Policy
('P1',P,"tx.walletId !== wallet.id || tx.playerId !== wallet.playerId","tx.playerId !== wallet.playerId","policy: ignore walletId mismatch"),
('P2',P,"tx.walletId !== wallet.id || tx.playerId !== wallet.playerId","tx.walletId !== wallet.id","policy: ignore playerId mismatch"),
('P3',P,"    reference.playerId === tx.playerId &&\n","","ref ctx: drop playerId"),
('P4',P,"    reference.walletId === tx.walletId &&\n","","ref ctx: drop walletId"),
('P5',P,"    reference.money.currency === tx.money.currency &&\n","","ref ctx: drop currency"),
('P6',P,"    reference.roundId === tx.roundId;","    true;","ref ctx: drop roundId"),
('P7',P,"reference.providerId === tx.providerId &&","true &&","ref ctx: drop providerId"),
('P8',P,"reference.status === WagerTransactionStatus.PendingReference || reference.status === WagerTransactionStatus.Pending","reference.status === WagerTransactionStatus.PendingReference","ref PENDING -> rejected"),
('P9',P,"if (referenceAlreadyReversed) {","if (false) {","already reversed ignored"),
('P10',P,"if (!tx.money.equals(reference.money)) {","if (false) {","amount mismatch ignored"),
('P11',P,"tx.isReversal() ? FailureCode.ReversalInsufficientFunds : FailureCode.InsufficientFunds);\n  }\n  return { type: 'APPLY'","FailureCode.InsufficientFunds);\n  }\n  return { type: 'APPLY'","policy: reversal insuf code"),
('P12',P,"  if (tx.isReversal()) {\n    if (!tx.money","  if (tx.kind === 'ROLLBACK') {\n    if (!tx.money","amount check only for ROLLBACK"),
('P13',P,"if (reference.status !== WagerTransactionStatus.Processed) {","if (reference.status === WagerTransactionStatus.Failed) {","REJECTED ref accepted"),
# Transaction kinds / validation
('T1',T,"[WagerTransactionKind.Win]: [WagerTransactionKind.Bet],","[WagerTransactionKind.Win]: [WagerTransactionKind.Bet, WagerTransactionKind.Win],","WIN may ref WIN"),
('T2',T,"[WagerTransactionKind.Loss]: [WagerTransactionKind.Bet],","[WagerTransactionKind.Loss]: [WagerTransactionKind.Bet, WagerTransactionKind.Win],","LOSS may ref WIN"),
('T3',T,"[WagerTransactionKind.Rollback]: [WagerTransactionKind.Bet, WagerTransactionKind.Win, WagerTransactionKind.Refund],","[WagerTransactionKind.Rollback]: [WagerTransactionKind.Bet, WagerTransactionKind.Win, WagerTransactionKind.Refund, WagerTransactionKind.Rollback],","ROLLBACK may ref ROLLBACK"),
('T4',T,"[WagerTransactionKind.Refund]: [WagerTransactionKind.Bet],","[WagerTransactionKind.Refund]: [WagerTransactionKind.Bet, WagerTransactionKind.Win],","REFUND may ref WIN"),
('T5',T,"(typeof ref !== 'string' || ref.trim().length === 0)","(typeof ref !== 'string' || ref.length === 0)","ref whitespace accepted"),
('T6',T,"value.trim().length === 0","value.length === 0","required whitespace accepted"),
('T7',T,"if (ref !== undefined && ref === props.externalTransactionId) {","if (false) {","self reference allowed"),
('T8',T,"    this._failureCode = code;\n    this._nextAttemptAt = undefined;\n  }\n\n  // ──","    this._nextAttemptAt = undefined;\n  }\n\n  // ──","fail() loses code"),
('T9',T,"    this._failureCode = code;\n    this._resultBalance = resultBalance;","    this._failureCode = code;","reject loses resultBalance"),
('T10',T,"if (props.providerId === INTERNAL_PROVIDER_ID) {","if (false) {","internal provider allowed"),
('T11',T,"if (code === FailureCode.InternalInvariantViolation) {","if (false) {","reject accepts invariant code"),
('T12',T,"this._attempts += 1;","","retry doesn't increment"),
('T13',T,"    this._resultBalance = resultBalance;\n    this._nextAttemptAt = undefined;\n  }\n\n  markPendingReference","    this._nextAttemptAt = undefined;\n  }\n\n  markPendingReference","markProcessed loses resultBalance"),
('T14',T,"if (props.kind !== WagerTransactionKind.Loss && !props.money.isPositive()) {","if (false) {","zero amount BET allowed"),
# Retry policy
('R1',R,"baseDelayMs: 1_000,\n    maxDelayMs: 300_000,","baseDelayMs: 2_000,\n    maxDelayMs: 300_000,","base 2s"),
('R2',R,"maxDelayMs: 300_000,\n    maxAttempts","maxDelayMs: 600_000,\n    maxAttempts","cap 10min"),
('R3',R,"maxAttempts: 12,","maxAttempts: 13,","12->13 attempts"),
('R4',R,"ttlMs: 3_600_000,","ttlMs: 7_200_000,","ttl 2h"),
('R5',R," || props.maxDelayMs < props.baseDelayMs",""," cap<base accepted"),
('R6',R,"attempts >= this.props.maxAttempts","attempts > this.props.maxAttempts","exhausted off-by-one"),
('R7',R,">= this.props.ttlMs",">  this.props.ttlMs","ttl off-by-one"),
# Hash
('H1',C,"createHash('sha256')","createHash('sha3-256')","sha3"),
('H2',H,"providerId: payload.providerId,","providerId: 'p',","provider fixed in hash"),
('H3',H,"gameId: payload.gameId,","gameId: 'g',","gameId fixed in hash"),
('H4',H,"roundId: payload.roundId,","roundId: 'r',","roundId fixed in hash"),
('H5',C,".sort()",""," no key sort"),
# events / messaging
('E1',E,"failureCode: tx.failureCode,","failureCode: 'X' as FailureCode,","rejected event wrong code"),
('E2',E,"nextAttemptAt: next.toISOString(),","nextAttemptAt: new Date(0).toISOString(),","pending event wrong time"),
('I1',I,"if (!props.messageId || !props.consumerName) {","if (!props.messageId) {","inbox empty consumer"),
('I2',I,"      state.processedAt ? new Date(state.processedAt.getTime()) : undefined,","      undefined,","inbox rehydrate loses processed"),
('O1',O,"      state.publishedAt ? new Date(state.publishedAt.getTime()) : undefined,","      undefined,","outbox rehydrate loses published"),
('O2',O,"this._lastError = error?.slice(0, 1_000);","this._lastError = error;","outbox error not truncated"),
# settlement
('S1',ST,"if (input.retryPolicy.isExhausted(tx.attempts + 1, tx.createdAt, now)) {","if (input.retryPolicy.isExhausted(tx.attempts, tx.createdAt, now)) {","worker exhausted off-by-one"),
('S2',ST,"tx.reject(FailureCode.ReferenceNotFound, wallet.balance);","tx.reject(FailureCode.ReferenceNotFound, undefined);","exhausted reject without balance"),
('S3',ST,"if (tx.isTerminal()) {","if (false) {","settle terminal allowed"),
('S4',ST,"events: [WagerTransactionProcessed.from(tx, ctx()), WalletBalanceChanged.from(wallet, entry, ctx())],","events: [WagerTransactionProcessed.from(tx, ctx())],","no WalletBalanceChanged"),
('H6',H,"providerId: payload.providerId,","providerId: 'provider-a',","provider fixed to fixture value"),
('H7',H,"externalTransactionId: payload.externalTransactionId,","externalTransactionId: 'transaction-123',","extId fixed to fixture value"),
# money
('M1',M,"/^(0|[1-9]\\d{0,15})\\.\\d{2}$/","/^(0|[1-9]\\d{0,16})\\.\\d{2}$/","17 int digits accepted"),
('M2',M,"/^-?(0|[1-9]\\d{0,17})\\.\\d{2}$/","/^-?(0|[1-9]\\d{0,18})\\.\\d{2}$/","stored 19 digits"),
('M3',M,"return this.currency === other.currency && this.minor === other.minor;","return this.minor === other.minor;","equals ignores currency"),
('M4',M,"    Object.freeze(this);\n","","money not frozen"),
]
json.dump([dict(id=a,file=b,old=c,new=d,desc=e) for a,b,c,d,e in m],open('muts.json','w'))
