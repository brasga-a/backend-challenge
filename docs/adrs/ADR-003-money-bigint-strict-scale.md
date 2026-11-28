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

## Risks
Provedor que envia `"25"` recebe 400 → mitigado pela mensagem de erro clara (`INVALID_MONEY`, `retryable:false`).

## Revisit conditions
Moedas com escala ≠ 2 (ex.: JPY 0, BHD 3) entrarem em escopo → escala por moeda.

## Evidence
Testes unitários de Money (`spec/01-domain.md`).

## Confidence
Alta.
