# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.
> Atualizado em 2026-11-28 11:20 BRT por pedido escrito do arquiteto ("Atualize o handoff"), após o merge do G3 na `main` (PR #3).
> Atualizado em 2026-11-28 11:38 BRT por pedido escrito do arquiteto ("Aprovo do D1 a D12, pode alterar o handoff e implementar"): plano do G4 aprovado.
> Atualizado em 2026-11-28 14:34 BRT por pedido escrito do arquiteto ("aprovo e pode editar o handoff"), após o merge do G4 na `main` (PR #4): plano do G5 aprovado.
> Atualizado em 2026-11-28 15:28 BRT por pedido escrito do arquiteto ("Aprovo, pode alterar o handoff e implementar"), após o merge do G5 na `main` (PR #5, `4b7d53f`): plano do G6 aprovado.
> Atualizado em 2026-11-28 16:16 BRT por pedido escrito do arquiteto ("aprovo e pode alterar o handoff e implementar"): plano do G7 aprovado. O G6 está implementado no PR #6, ainda não mergeado; o G7 parte da branch `g6-observability` e será atualizado com a `main` (merge) depois do merge do #6.
> Atualizado em 2026-11-28 21:37 BRT por pedido escrito do arquiteto ("aprovo"): G8 (endurecimento depois das revisões A, B e de conformidade). G6 e G7 já estão na `main` (PR #6 `2b6c947`, PR #7 `c620567`).
> Atualizado em 2026-11-28 22:08 BRT por pedido escrito do arquiteto ("aprovo a edição e o merge do PR"): G8 fechado (PR #8) e G9 (ADR-012 passo 3, pedido "Sim e faça o opcional" das 21:52 BRT) fechado com o merge do PR #9. Nenhuma fatia nova autorizada.

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G1 infra | ✅ fechado — merge na `main` (PR #2); evidência no Log do `MEMORY.md` |
| G2 domínio | ✅ fechado — `bun run test:unit`, `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ migrations 0001–0003 validadas em PG16 (`test/schema/schema-check.sql`) |
| G3 persistência + HTTP | ✅ fechado — merge na `main` (PR #3); evidência em `docs/reviews/2026-11-28-evidencia-g3.md` |
| G4 mensageria e falhas | ✅ fechado — merge na `main` (PR #4, `674d3bd`); evidência em `docs/reviews/2026-11-28-evidencia-g4.md` |
| G5 auth | ✅ fechado — merge na `main` (PR #5, `4b7d53f`); evidência em `docs/reviews/2026-11-28-evidencia-g5.md` |
| G6 observabilidade + reconciliação | ✅ fechado — merge na `main` (PR #6, `2b6c947`); evidência em `docs/reviews/2026-11-28-evidencia-g6.md` |
| G7 entrega | ✅ fechado — merge na `main` (PR #7, `c620567`); evidência em `docs/reviews/2026-11-28-evidencia-g7.md` |
| G8 endurecimento | ✅ fechado — merge na `main` (PR #8, `f7c9367`); evidência em `docs/reviews/2026-11-28-evidencia-g8.md` |
| G9 vazão da outbox | ✅ fechado — ADR-012 passo 3 e verificação final (PR #9); evidência em `docs/reviews/2026-11-28-evidencia-g9.md` |

## G8 — Endurecimento (autorizado)

Implementar [`docs/plans/2026-11-28-plano-g8.md`](../plans/2026-11-28-plano-g8.md) F1–F13 com D1–D14 na recomendação (D11: dono da wallet = primeiro provider que operar). Regras de negócio decididas pelo arquiteto em 2026-11-28 23:24 BRT ("concordo"): rejeitar qualquer liquidação depois da primeira na mesma BET (ADR-014; ADR-007 R1) e responder como inexistente a provider que opera wallet de outro (ADR-006). ADR-012/013 aceitas pelo arquiteto em 2026-11-28 21:40 BRT ("aprovo", D-06): ADR-012 passos 1 e 2 (publisher sem espera com lote cheio; índice parcial `ix_outbox_pending`, migration 0004) entram no G8; o passo 3 só pela *Revisit condition*. ADR-013 sem código.

### Critério de saída
Compose de testes do zero → `migration:up` → `test:schema` → `bun run test` → `typecheck` → `typecheck:tests` → `check:domain-purity`, todos verdes; cada teste novo falha na `main` e passa no G8; repros da revisão B com o comportamento corrigido; `bun run test:load` com os 3 cenários válidos. Evidência em `docs/reviews/2026-11-28-evidencia-g8.md`.
