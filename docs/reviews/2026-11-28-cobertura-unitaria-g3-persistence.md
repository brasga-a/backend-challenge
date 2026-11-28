# Revisão dos testes unitários em `g3-persistence`

Comparei `9827f4e`, anterior ao reforço, com `eda0c06`, base de `test/g3-persistence`. O commit `4827a6c` ampliou a suíte do G2 de 153 para 210 casos. O código em `src/` e os fixtures em `test/support/` são idênticos entre as duas revisões.

## Resultado

| Suíte sem mutações | Testes verdes | Linhas cobertas no Bun | Matriz versionada de 69 | Matriz anterior de 75 | 20 mutações adicionais |
|---|---:|---:|---:|---:|---:|
| Antes do reforço · `9827f4e` | 153 | 95,07% | 33/69 | 49/75 | 2/20 |
| Suíte da branch · `eda0c06` | 210 | 98,14% | 66/69 | 73/75 | 2/20 |
| Cópia com 14 testes complementares | 224 | 98,89% | 66/69 | 73/75 | 20/20 |

O Bun inclui os fixtures no percentual de linhas. As duas matrizes anteriores têm casos em comum. As 20 mutações adicionais foram escolhidas para exercitar contratos ainda pouco assertados.

Cada execução aplicou uma única alteração em cópia isolada, rodou `bun run test:unit` e restaurou o arquivo. A classificação exigiu que a suíte executasse todos os casos esperados e que pelo menos um teste falhasse para contar uma detecção. A análise anterior registrava 35/69 para a suíte antiga. Em `9827f4e`, tanto o runner original de `4827a6c` quanto a repetição desta revisão obtiveram 33/69. O resultado de 66/69 da suíte reforçada foi reproduzido. [Revisão anterior](2026-11-28-cobertura-unitaria-g2.md)

## O que os 57 casos adicionais passaram a proteger

- Remover a guarda de `settleWager` sobre uma transação terminal passou a falhar pela alteração indevida do saldo e da versão da carteira. [Liquidação](../../src/modules/wagering/domain/wager-settlement.ts#L42)
- Fixar o provider do hash em `provider-a` e trocar SHA-256 por SHA3-256 passaram a falhar. A suíte agora inclui o digest esperado calculado de forma independente. [Hash do payload](../../src/modules/wagering/domain/wager-payload.ts#L24) · [Hash canônico](../../src/shared/canonical-json.ts#L40)
- Remover a comparação de player, carteira ou moeda da referência, aceitar kinds proibidos ou rejeitar uma referência em `PENDING` passou a falhar. [Política de referência](../../src/modules/wagering/domain/wager-policy.ts#L66)
- Alterar as constantes padrão de retry, perder o código de rejeição no evento ou reidratar inbox/outbox sem o estado terminal passou a falhar. [Política de retry](../../src/modules/wagering/domain/reference-retry-policy.ts#L14) · [Inbox](../../src/modules/messaging/domain/inbox-message.ts#L36) · [Outbox](../../src/modules/messaging/domain/outbox-message.ts#L52)

As mutações W4, W5 e L2 sobrevivem na matriz versionada. Nas carteiras consistentes exercitadas, `Money` continua rejeitando moeda divergente após remover as checagens explícitas de crédito e débito. A aritmética do ledger continua rejeitando a moeda divergente de `balanceAfter`. A matriz de 75 contém o crédito e a validação do ledger entre seus sobreviventes. [Carteira](../../src/modules/wallet/domain/wallet.ts#L110) · [Ledger](../../src/modules/wallet/domain/ledger-entry.ts#L44)

## Lacunas confirmadas pelas 20 mutações adicionais

| IDs | Comportamento que a suíte atual deixa passar | Asserção testada na cópia |
|---|---|---|
| X01–X02 | A inbox perde o valor de `processedAt` ou o getter deixa de devolvê-lo. | Fixar um instante conhecido e comparar o valor após reidratar. |
| X03–X05 | A outbox reidratada perde tentativas, agenda ou último erro. | Conferir os três campos, a elegibilidade da mensagem e o próximo backoff a partir da contagem persistida. |
| X06–X09 | `PROCESSED` registra um horário errado. A reidratação perde a próxima tentativa, ou a agenda permanece após `REJECTED` e `FAILED`. | Comparar `processedAt` e `nextAttemptAt` com os instantes esperados e exigir agenda limpa ao entrar em estado terminal. |
| X11–X15 | Eventos perdem a referência resolvida, informam referência externa ou `walletId` incorretos ou deixam de propagar `causationId`. | Conferir esses campos no JSON dos eventos produzidos pela liquidação. |
| X16–X17 | O retry deixa de sinalizar alteração para persistir ou a política passa a aceitar zero e números fracionários no limite de tentativas. | Asserir `transactionChanged` no reagendamento e rejeitar as duas configurações inválidas. |
| X18–X19 | A política aceita um `OPENING` interno no fluxo de apostas ou o ledger reidrata com versão errada. | Usar `createOpening` para chegar à política e checar a versão recuperada de um lançamento persistido. |

Os dois controles já detectados pela suíte em `eda0c06` foram X10, que deixa a agenda após `PROCESSED`, e X20, que torna a outbox indisponível no instante exato de `nextAttemptAt`. Com os 14 testes complementares, todas as 20 mutações foram detectadas.

## Evidência e escopo

- `bun run test:unit --coverage --reporter=dots` passou com as três suítes sem mutações. TypeScript estrito incluindo `test/unit/` e `test/support/` passou na cópia com os testes complementares.
- `bun run typecheck` e `bun run check:domain-purity` passaram em `test/g3-persistence`. Os 14 testes foram preparados em patch e exercitados em cópia. O handoff mantém `test/unit/` congelado. [Handoff](../gates/handoff.md#não-tocar)
- Os cenários de persistência, HTTP e concorrência C1–C3 ficam no G3. Os testes deste relatório exercitam a reidratação no domínio. PostgreSQL, SQS e os demais casos fora do domínio têm seu ciclo descrito no review anterior. [Roadmap](../gates/roadmap.md) · [Testes fora do domínio](2026-11-28-cobertura-unitaria-g2.md#testes-complementares-fora-do-domínio)

## Patch dos testes complementares

O patch acrescenta 14 casos em `test/unit/persisted-state-coverage.test.ts`. Em uma cópia de `test/g3-persistence`, `git apply docs/reviews/2026-11-28-cobertura-unitaria-g3-persistence.patch` prepara a suíte de 224 testes para `bun run test:unit`. [Patch com os testes](2026-11-28-cobertura-unitaria-g3-persistence.patch)
