# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.
> Atualizado em 2026-11-28 11:20 BRT por pedido escrito do arquiteto ("Atualize o handoff"), após o merge do G3 na `main` (PR #3).
> Atualizado em 2026-11-28 11:38 BRT por pedido escrito do arquiteto ("Aprovo do D1 a D12, pode alterar o handoff e implementar"): plano do G4 aprovado.
> Atualizado em 2026-11-28 14:34 BRT por pedido escrito do arquiteto ("aprovo e pode editar o handoff"), após o merge do G4 na `main` (PR #4): plano do G5 aprovado.
> Atualizado em 2026-11-28 15:28 BRT por pedido escrito do arquiteto ("Aprovo, pode alterar o handoff e implementar"), após o merge do G5 na `main` (PR #5, `4b7d53f`): plano do G6 aprovado.
> Atualizado em 2026-11-28 16:16 BRT por pedido escrito do arquiteto ("aprovo e pode alterar o handoff e implementar"): plano do G7 aprovado. O G6 está implementado no PR #6, ainda não mergeado; o G7 parte da branch `g6-observability` e será atualizado com a `main` (merge) depois do merge do #6.

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G1 infra | ✅ fechado — merge na `main` (PR #2); evidência no Log do `MEMORY.md` |
| G2 domínio | ✅ fechado — `bun run test:unit` (210 testes após o reforço por mutation testing), `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ `migrations/sql/0001_initial.{up,down}.sql` validado em PG16 (`test/schema/schema-check.sql`) |
| G3 persistência + HTTP | ✅ fechado — merge na `main` (PR #3); evidência em `docs/reviews/2026-11-28-evidencia-g3.md` |
| G4 mensageria e falhas | ✅ fechado — merge na `main` (PR #4, `674d3bd`); evidência em `docs/reviews/2026-11-28-evidencia-g4.md` |
| G5 auth | ✅ fechado — merge na `main` (PR #5, `4b7d53f`); evidência em `docs/reviews/2026-11-28-evidencia-g5.md` |
| G6 observabilidade + reconciliação | ✅ implementado — PR #6 (branch `g6-observability`) aguardando merge; evidência em `docs/reviews/2026-11-28-evidencia-g6.md` |
| **G7 entrega** | 🔨 **autorizado agora** (branch `g7-delivery`) |

## G7 — Entrega (autorizado)

Passo a passo: `roadmap.md` § G7 (G7.1–G7.5) e F3.6 do plano de correção. Decisões: `design/04` § Carga, README §14, ADR-008. Plano aprovado: [`docs/plans/2026-11-28-plano-g7.md`](../plans/2026-11-28-plano-g7.md) (D1–D16 na recomendação).

### Fazer
- `bun run test:load` (3 cenários: distribuído, hot wallet, 1 instância; laço fechado, só HTTP, sem retry; validação de ledger e reconciliação no fim) e `test/load/REPORT.md` com ambiente, metodologia, throughput, p50/p95/p99, erros por status, lock wait/timeouts, outbox lag e análise (D1–D12).
- `EXPLAIN` da outbox e conferência dos gatilhos da ADR-001/002/005 só como medição (D16).
- `bun run smoke` contra o compose de dev (D15).
- README do projeto no topo, com o enunciado intacto embaixo (D14, F3.6).
- ARCHITECTURE com o que mudou e limitações reais; `validation-checklist.md` com "Implementado".
- `bun run test` como suíte completa (D13).

### Pode tocar
- `test/load/` (novo), `scripts/smoke-dev.ts` (novo), testes unitários novos das partes puras do gerador.
- `package.json` (scripts `test`, `test:load`, `smoke`), `.gitignore`.
- `README.md` (só acrescentar acima do enunciado), `ARCHITECTURE.md`, `docs/gates/validation-checklist.md`, `docs/gates/README.md` (G7 e checkboxes), `docs/design/04-testing.md` (tabela de comandos), `docs/reviews/2026-11-28-evidencia-g7.md`.

### Não fazer ainda
Índice novo da outbox, fast path de replay, pools separados, limite de tentativas da outbox, Prometheus/Grafana/OpenTelemetry, carga pela fila SQS.

### Não tocar
`src/**` (nenhuma mudança de código de produção), migrations, arquivos existentes de `test/unit/**`, o texto do enunciado no `README.md`, ADRs (achado vira ADR **proposta** nova, não edição).

### Regras específicas do G7
- Nenhum `number` para dinheiro no gerador nem no smoke.
- Rodada de carga com qualquer inconsistência de ledger ou 409 é inválida.
- Números do relatório só da rodada oficial registrada (commit + ambiente).

### Critério de saída
Compose de testes do zero → `migration:up` → `test:schema` → `bun run test` (unit + integração + concorrência C1–C8) → `typecheck` → `typecheck:tests` → `check:domain-purity`, todos verdes; `bun run test:load` com os 3 cenários válidos; `bun run smoke` verde com `--scale app=3`; roadmap G7.1–G7.5 e G0/F3.6 `[x]`.
