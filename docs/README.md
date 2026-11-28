# docs/ — Pacote de contexto do projeto

Documentação que guia a implementação (feita por agentes de IA sob direção do arquiteto) e a avaliação.
Fonte de requisitos: [`../README.md`](../README.md) (enunciado do desafio). Decisões: [`../ARCHITECTURE.md`](../ARCHITECTURE.md) + `adrs/`.

## Navegação

| Pasta | Conteúdo | Pergunta que responde |
|---|---|---|
| [`adrs/`](adrs/) | decisões arquiteturais (ADR-001…) | **por que** escolhemos X |
| [`invariantes/`](invariantes/) | regras inegociáveis, cada uma com garantia e teste | **o que nunca pode quebrar** |
| [`spec/`](spec/) | contratos: domínio, schema, API, mensagens, auth | **o que** construir, exatamente |
| [`design/`](design/) | algoritmos e fluxos: use cases, mensageria, observabilidade, testes | **como** funciona |
| [`gates/`](gates/) | fases, critérios de saída com evidência, fatia autorizada atual | **quando** está pronto e **o que** fazer agora |

## Ordem de autoridade (conflito → vence o de cima)

1. ADRs com status **Accepted**
2. `invariantes/`
3. `../README.md` (requisitos do desafio)
4. `spec/` e `design/` (canônicos)
5. `gates/` (roadmap)
6. arquivos `*-proposal.md` / `*-analysis.md` (não autoritativos)

**O README valida as ADRs.** Uma ADR Accepted é a fonte da verdade da arquitetura **enquanto não contrariar o `../README.md`** (enunciado do desafio). Se contrariar ou deixar de cobrir um requisito, a ADR é que deve ser corrigida, não o requisito.

Seções *Risk*/*Suggest* das ADRs não são decisão até serem promovidas à *Decision*.

`ARCHITECTURE.md` é o resumo navegável das ADRs; se divergir de uma ADR Accepted, a ADR vence e o ARCHITECTURE deve ser corrigido.

## Convenção de classificação

Conteúdo material pode ser marcado:

- **FACT** — exigido literalmente pelo enunciado (cite `README §N`);
- **DECISION** — escolha do projeto (cite a ADR);
- **OPEN** — ainda não decidido → **proibido implementar**;
- **CONFLICT** — fontes discordam → resolver antes de implementar.

Sem marcação explícita, conteúdo de `spec/` e `design/` é DECISION.

## Nomes

- `topic.md` — design atual autoritativo
- `topic-proposal.md` — proposta, não autoritativa
- `topic-analysis.md` — raciocínio/alternativas
