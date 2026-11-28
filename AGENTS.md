# AGENTS.md — Regras para agentes de código

Você implementa; as decisões já foram tomadas pelo arquiteto. Leia antes de escrever código:

0. [`MEMORY.md`](MEMORY.md) — estado atual e log das sessões anteriores (protocolo no fim deste arquivo)
1. [`docs/gates/handoff.md`](docs/gates/handoff.md) — **o único escopo autorizado agora**
2. [`docs/invariantes/README.md`](docs/invariantes/README.md)
3. ADRs em [`docs/adrs/`](docs/adrs/) relevantes à fatia
4. [`docs/spec/`](docs/spec/) e [`docs/design/`](docs/design/) citados no handoff

Ordem de autoridade em conflito: ADR Accepted > invariantes > README.md (enunciado) > spec/design > gates > proposals. Ver [`docs/README.md`](docs/README.md).

- **O README valida as ADRs:** uma ADR vale enquanto não contrariar o README (enunciado). Se contrariar, a ADR é que está errada: pare e avise o arquiteto.
- **Risk/Suggest não é decisão:** as seções *Risk*/*Suggest* das ADRs são sugestões até serem promovidas à *Decision*. Não implemente sugestão que não esteja na *Decision*, no `handoff.md` ou no plano aprovado (`docs/reviews/2026-11-28-plano-correcao-docs.md`).

## Proibido (eliminatório no desafio)

- `number`, `parseFloat`, `Number()`, `toFixed` com dinheiro. Use `Money`.
- Idempotência ou deduplicação em memória (Map, Set, cache) como garantia.
- Publicar no SQS de dentro da transação financeira ou antes do commit. Só o `OutboxPublisher` publica eventos.
- `UPDATE`/`DELETE` em `wallet_ledger_entries`.
- Lock global; saldo via read→calculate→update sem `FOR UPDATE`.
- I/O externo (HTTP, SQS) dentro de `em.transactional()` financeiro.
- Mockar PostgreSQL ou SQS fora de `test/unit/`.
- Imports de `@nestjs/*`, `@mikro-orm/*`, `pg`, `@aws-sdk/*` em qualquer pasta `domain/`.
- Usar o `EntityManager` global; sempre `em.fork()` por operação.

## Obrigatório

- TypeScript estrito, sem `any` implícito, sem `!` não justificado.
- Construtor `private` + factories `create`/`from`/`rehydrate` no domínio.
- Toda constraint de `docs/spec/02-database.md` na migration, com `down()`.
- Todo teste de integração/concorrência termina em `assertLedgerConsistent`.
- Marcado como **OPEN** na documentação → não implemente; pergunte.
- Ambiguidade não coberta pelos docs → pare e pergunte ao arquiteto; não invente regra de negócio.
- Ao terminar uma fatia: rode a evidência do gate e reporte a saída.

## Comandos

```
bun install
bun run test:unit                                    # sem infraestrutura

# testes de integração/concorrência/carga (ADR-008): só o compose de testes
docker compose -f docker-compose.test.yml up -d --wait
bun run migration:up
bun run test:schema | test:integration | test:concurrency | test:load

# ambiente de dev (demonstração manual, 3 instâncias)
docker compose up -d --wait --scale app=3
```

Comandos documentados devem funcionar em **fish e bash**: nada de `export`/`source .env`; env só via `bun --env-file=<arquivo>` dentro dos scripts do `package.json` (ou `env VAR=valor cmd`).

## Memória compartilhada (vários modelos)

Este repositório é trabalhado por modelos diferentes (Claude, Gemini, 6.2 Sol, Codex). `AGENTS.md` é a **fonte única** de regras; `CLAUDE.md` e `GEMINI.md` só o importam. A continuidade entre sessões fica em [`MEMORY.md`](MEMORY.md) e no `git log`, nunca na conversa.

**Ao começar uma sessão:**
1. Leia `MEMORY.md` → "Estado atual" e as últimas 3 entradas do "Log".
2. Leia `docs/gates/handoff.md` e o gate correspondente em [`docs/gates/roadmap.md`](docs/gates/roadmap.md).
3. Rode `git status` e `git log --oneline -5`; se divergir do "Estado atual", confie no git e registre a divergência.

**Ao terminar uma sessão (ou um passo do roadmap):**
1. Rode a evidência do passo e anote o comando e o resultado.
2. Marque `[x]` no passo do `roadmap.md`.
3. **Acrescente** uma entrada no fim do "Log" do `MEMORY.md`, no formato fixo do arquivo (data/hora BRT, modelo, gate/passo, feito, evidência, commit, pendências).
4. **Reescreva** "Estado atual" (máx. ~30 linhas): gate, último commit verde, próximo passo, bloqueios.
5. Descobriu um fato não documentado (armadilha de lib, comportamento do LocalStack, etc.)? Uma linha em "Aprendizados e armadilhas".
6. Commit pequeno incluindo `MEMORY.md` e `roadmap.md` junto do código.

**Regras:**
- Nunca edite nem apague entradas antigas do Log; corrija com uma entrada nova.
- `MEMORY.md` registra o que foi **feito**; não cria regra nem decisão. Decisão nova → ADR proposta + pergunta ao arquiteto.
- Não edite `docs/gates/handoff.md` (só o arquiteto).
- Um modelo por vez no mesmo checkout. Trabalho paralelo só em branch/worktree próprios, com o `MEMORY.md` mesclado ao integrar.
- Revisão de outro modelo vai para `docs/reviews/AAAA-MM-DD-<tema>.md`, citando arquivo e linha.
- Mantenha `MEMORY.md` abaixo de ~150 linhas; se passar, mova o Log antigo para `docs/memory/log-AAAA-MM-DD.md` e deixe um link.
