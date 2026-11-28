# ADR-003: Money em bigint com escala estrita

## Status
Accepted

## Context
FACT README §5.1: proibido `number`/`float`/`double` (eliminatório §14). §6.1: string decimal, escala fixa de 2, rejeitar NaN, Infinity, notação científica, vazio, >2 casas, negativos na entrada; imutável; erro em moeda diferente.

## Decision
Estado interno `bigint` em centavos. Entrada aceita somente `^(0|[1-9]\d{0,15})\.\d{2}$` (exatamente 2 casas, sem zeros à esquerda, sem sinal). Moeda `^[A-Z]{3}$`. Nenhuma operação de multiplicação/divisão → **nunca há arredondamento**. Banco: `numeric(20,2)`; driver devolve string.

## Alternatives considered
- **decimal.js / big.js** — o esqueleto do README usa `Decimal`; funciona, mas é dependência extra para soma/subtração. Aceitável se o avaliador preferir.
- **Aceitar `"25"` e `"25.5"` e normalizar** — mais tolerante, mas o mesmo valor teria representações diferentes e o `payloadHash` divergiria entre reenvios.

## Consequences
Contrato rígido para o provedor; aritmética trivialmente exata.

## Risk

**R1. Provedor que envia `"25"`, `"25.5"` ou número JSON recebe 400.** *(Nível: baixo)* A escala estrita é intencional, mas integrações novas tendem a falhar nesse ponto e só descobrem em produção. Como o erro não é retentável, a transação se perde do lado do provedor até alguém corrigir o cliente.

*Suggest*: publicar no contrato da API (OpenAPI/DTO) o `pattern` `^(0|[1-9]\d{0,15})\.\d{2}$` com exemplos válidos e inválidos. A mensagem de `INVALID_MONEY` deve trazer o valor recebido e o formato esperado. Adicionar a métrica `invalid_money_total{providerId}` com alerta, para detectar uma integração quebrada em minutos.

**R2. Overflow de saldo acima de `numeric(20,2)`.** *(Nível: moderado)* A entrada aceita até 16 dígitos inteiros e a coluna comporta 18, mas `Wallet.credit` não tem teto. Uma sequência de créditos grandes (provedor com bug ou malicioso) gera `22003 numeric_value_out_of_range` no PostgreSQL, que cai no caminho "bug → `FAILED`/500". Pelo mesmo motivo, `Money.fromStored` rejeitaria qualquer valor acima de 18 dígitos.

*Suggest*: definir `MAX_BALANCE_MINOR` no domínio, derivado de `numeric(20,2)`, e fazer `Wallet.credit` devolver rejeição de negócio (ex.: `BALANCE_LIMIT_EXCEEDED`, `retryable:false`) antes de chegar ao banco. Mapear `22003` para erro não retentável em vez de 500 genérico. Teste unitário de crédito no limite e teste de schema com o valor máximo.

**R3. Agregações SQL devolvem escala diferente de 2 e quebram a reidratação.** *(Nível: moderado)* `COALESCE(SUM(amount), 0)` sobre uma wallet sem lançamentos devolve `"0"` (escala 0), que não casa com `STORED_AMOUNT`. Somas de muitos lançamentos podem passar de 18 dígitos inteiros. Nos dois casos `Money.fromStored` lança `InvalidMoneyError` e a `ReconcileWalletUseCase` (INV-F12, executada no fim de todo teste) falha por formato, não por divergência.

*Suggest*: fixar a escala no SQL com `COALESCE(SUM(amount), 0)::numeric(38,2)` e reidratar agregados por um parser próprio (`Money.fromAggregate`) com faixa maior que a de saldo. Teste de reconciliação com wallet vazia (saldo inicial 0) e com muitos lançamentos.

**R4. A camada de persistência converte `numeric` em `number` em silêncio.** *(Nível: grave)* A garantia "o driver devolve string" depende de configuração: um `type: 'number'` ou `decimal` em modo numérico no `EntitySchema`, ou um `pg.types.setTypeParser(1700, parseFloat)` adicionado em qualquer lugar, faz o valor passar por float sem que os testes de domínio percebam. Isso viola INV-F01, que é eliminatório (README §14). A infraestrutura ainda não foi implementada, então o risco está todo à frente.

*Suggest*: um único custom type do MikroORM (`MoneyAmountType`) que só aceita e devolve string, usado por todas as colunas `numeric`. Teste de integração de ida e volta com `"9999999999999999.99"` e `"0.10"`, comparando a string exata. Estender o lint/grep de INV-F01 para proibir `setTypeParser`, `parseFloat`, `Number(` e `type: 'number'` nos mapeamentos de dinheiro.

**R5. Moeda validada só pelo formato.** *(Nível: moderado)* `^[A-Z]{3}$` aceita códigos inexistentes (`"ABC"`) e moedas reais com escala ≠ 2. Uma wallet `JPY` (escala 0) ou `BHD` (escala 3) seria aberta e passaria a aceitar `"100.50"`, valor sem sentido para essa moeda. A condição de revisão só protege se alguém lembrar de revisá-la.

*Suggest*: lista explícita de moedas suportadas em configuração, com a escala de cada uma (hoje só `BRL`, 2). Moeda fora da lista é rejeitada na entrada com `UNSUPPORTED_CURRENCY`, inclusive na abertura de wallet. Quando outra moeda entrar, a escala por moeda já tem lugar definido.

**R6. `bigint` exposto como propriedade enumerável.** *(Nível: baixo)* `minor` é `private` apenas no TypeScript: em runtime é propriedade comum. `JSON.stringify(money)` funciona por causa do `toJSON`, mas `{ ...money }`, `Object.entries` ou um serializador que ignore `toJSON` (logger, payload de evento, snapshot de teste) produz `TypeError: Do not know how to serialize a BigInt` e derruba o fluxo.

*Suggest*: trocar para campo privado nativo (`#minor`), que não é enumerável nem copiado por spread. Teste unitário de `JSON.stringify` sobre eventos e objetos que contêm `Money`.

**R7. Multiplicação ou divisão introduzida sem regra de arredondamento.** *(Nível: baixo)* "Nunca há arredondamento" vale só enquanto o domínio tiver apenas soma e subtração. Uma feature futura (taxa percentual, bônus, câmbio) pode ser implementada com divisão de `bigint` ou, pior, com `number`, cada desenvolvedor escolhendo um arredondamento diferente.

*Suggest*: manter `Money` sem `multiply`/`divide`. Quando for necessário, adicioná-los só com `RoundingMode` obrigatório (ex.: `HALF_EVEN`) e uma nova ADR. Registrar isso como condição de revisão adicional.

## Revisit conditions
Moedas com escala ≠ 2 (ex.: JPY 0, BHD 3) entrarem em escopo → escala por moeda.

## Evidence
Testes unitários de Money (`spec/01-domain.md`).

## Confidence
Alta.
