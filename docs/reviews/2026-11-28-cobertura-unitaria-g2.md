# Cobertura unitária das regras do G2

Experimento em 2026-11-28 sobre `test/g1-infra` em `b0e2fda`. Apliquei 75 alterações de comportamento, uma por execução, em uma cópia do código. Rodei `bun run test:unit` para cada alteração e restaurei o arquivo antes da próxima. Repeti a mesma matriz com 26 testes complementares.

| Suíte | Execução sem mutação | Linhas cobertas no relatório do Bun | Mutações detectadas |
|---|---:|---:|---:|
| Unitária original | 153 passam | 95,07% | 49 de 75 |
| Com os 26 testes complementares | 179 passam | 98,49% | 73 de 75 |

`bun run test:unit --coverage --reporter=dots` inclui no total os arquivos reportados pelo Bun, inclusive os fixtures. A matriz exercitou escala e precisão monetária, débito até zero e saldo insuficiente, consistência do ledger, efeitos de BET/WIN/LOSS/REFUND/ROLLBACK, reversão única e de valor igual, estados terminais, hash canônico, retry e eventos de integração.

## Comportamentos protegidos pelos testes complementares

| Regra | Regressão que passava na suíte original | Local |
|---|---|---|
| Abertura e contexto da carteira | Saldo inicial negativo com IDs de abertura gerava o tipo incorreto de erro. A política podia ignorar a divergência entre a wallet carregada e a wallet da aposta. | [Wallet.open](../../src/modules/wallet/domain/wallet.ts#L51), [WagerPolicy](../../src/modules/wagering/domain/wager-policy.ts#L39) |
| Referências | Comparações de player, carteira e moeda da referência podiam ser removidas. WIN e LOSS podiam aceitar referência a WIN, e ROLLBACK a outro ROLLBACK. Uma referência em `PENDING` podia ser rejeitada em vez de aguardar. | [Validação de contexto e estado](../../src/modules/wagering/domain/wager-policy.ts#L66), [kinds permitidos](../../src/modules/wagering/domain/wager-transaction.ts#L33) |
| Hash do payload | Trocar SHA-256 por SHA3-256 ou fixar o provider no cálculo passava. O teste complementar compara um digest SHA-256 calculado independentemente. | [Hash canônico](../../src/shared/canonical-json.ts#L40), [seleção de campos](../../src/modules/wagering/domain/wager-payload.ts#L24) |
| Validação e resultado | Uma referência só com espaços podia ser aceita, `FAILED` podia perder o código e `REJECTED` podia perder o saldo observado na moeda da carteira. | [Validação](../../src/modules/wagering/domain/wager-transaction.ts#L179), [rejeição e falha](../../src/modules/wagering/domain/wager-transaction.ts#L278) |
| Retry de referência | Alterações na base de 1 s, teto de 5 min, limite de 12 tentativas e TTL de 1 h passavam, assim como aceitar teto abaixo da base. | [ReferenceRetryPolicy](../../src/modules/wagering/domain/reference-retry-policy.ts#L14) |
| Mensageria | Eventos podiam enviar código de rejeição ou horário de retry incorreto. Inbox podia aceitar consumer vazio. Inbox e outbox podiam perder o estado terminal ao reidratar. | [Eventos](../../src/modules/messaging/domain/events/wagering-events.ts#L98), [inbox](../../src/modules/messaging/domain/inbox-message.ts#L23), [outbox](../../src/modules/messaging/domain/outbox-message.ts#L51) |

## Duas alterações ainda passam

- Ao retirar a validação explícita da moeda de `balanceAfter`, a igualdade monetária usada por `isBalanced()` ainda rejeita o lançamento com `InvalidLedgerEntryError`. [WalletLedgerEntry.create](../../src/modules/wallet/domain/ledger-entry.ts#L44)
- Ao retirar a checagem explícita de moeda de `Wallet.credit`, `Money.add` ainda rejeita a operação com `CurrencyMismatchError` em uma carteira consistente. [Wallet.credit](../../src/modules/wallet/domain/wallet.ts#L119) · [Money.add](../../src/shared/money.ts#L57)

A avaliação de idempotência neste experimento cobriu a comparação do hash no domínio. Os cinco casos de conflito e replay da ADR-004 dependem do caso de uso e da persistência previstos no G3. As garantias do banco, da fila e da concorrência exigem os testes dos gates correspondentes. [ADR-004](../adrs/ADR-004-idempotency-two-layers.md) · [Roadmap](../gates/roadmap.md)

O handoff mantém `test/unit/` congelado. Os 26 testes e as mutações foram executados em cópia temporária. O patch dos testes passou em `git apply --check` na branch experimental, e os testes passaram na checagem estrita do TypeScript. [Handoff](../gates/handoff.md#não-tocar)
