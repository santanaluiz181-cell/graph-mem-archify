---
name: graph-mem-archify
description: "5-pillar AST & Memory OS: Graphify, @claude-mem, Archify, TokenEconomizer & 7-layer local memory (FTS5 facts, fabric, wiki, ground truth)."
version: 3.0.0
author: NEXUS OMEGA / Luiz Antonio Santana / SuperAntigravityTJTO
tags: [ast, code-graph, memory-os, tokens, claude-mem, graphify, archify, ponytail, tokeneconomizer, fts5, fabric, wiki, ground-truth]
---
# Graph-Mem-Archify v3.0 (`/graph-mem-archify` & `/graphify-mem`)

Unified 5-Pillar Local Memory & Token Economy Engine (100% local, zero Docker, zero external API keys):
1. **Graphify (`src/indexer.mjs`):** deterministic AST knowledge graph & hub centrality (`.graphify.json`).
2. **@claude-mem (`src/memory-bridge.mjs`):** persistent cross-session observation memory (`:37777` / MCP).
3. **Archify (`src/archify-diagram.mjs`):** interactive standalone HTML5 architecture diagrams (`.archify/architecture.html`).
4. **Microsoft TokenEconomizer:** repo micro-skills (`~/.tokeneconomizer`), tool pruning & loop guard (`r=1`).
5. **Memory OS (`src/memory-os.mjs`, `fabric.mjs`, `wiki-curator.mjs`, `context-injector.mjs`, MIT from `ClaudioDrews/memory-os`):** 7-layer local memory operating system on Node `node:sqlite` (WAL + FTS5) with Bayesian trust scoring, cross-session Fabric, incremental SHA-256 Wiki, surgical hybrid RRF injection, and **Layer 7 Ground Truth**.

---

## 1. Layer 7: Ground Truth Hierarchy & Pre-Action Protocol (Mandatory)

Never treat a question as novel when verified memory is already injected or indexed:

| Rank | Source | Authority |
| --- | --- | --- |
| **1** | **Terminal / Runtime Output** | Ground Truth for live system & test state |
| **2** | **Injected Memory (`[graph]`, `[facts]`, `[fabric]`, `[wiki]`, `@claude-mem`)** | Ground Truth for project context, architecture & prior decisions |
| **3** | **Official Docs** | Authoritative for APIs & version-specific syntax |
| **4** | **Model Training Memory** | Reference only — always verify against 1–3 |

**Pre-Action Loop:** `Inventory` (check injected blocks + `.graphify_memory.md`) -> `Match` (locate exact symbol/fact) -> `Use/Declare` (cite or feed back via `fact feedback`) -> `Act` (read `~30`-line slice around `symbol:line`, never whole 500+ line files).

---

## 2. CLI Commands (`E:\Downloads_C\graph-mem-archify\src\cli.mjs`)

### AST + Archify Pipeline (Original)
```powershell
$GMA = "E:\Downloads_C\graph-mem-archify\src\cli.mjs"
node $GMA . --project <NomeDoProjeto> --out .archify/architecture.html
```

### Memory OS Engine (Layer 3–6)
```powershell
# Layer 3 — Structured Facts (SQLite WAL + FTS5 + Bayesian Trust + Decay)
node $GMA fact add "API runs on Hono :4320" --category project --entities "hono,api" --tags "runtime" --root .
node $GMA fact search "Hono port" --limit 5 --root .
node $GMA fact probe hono --root .
node $GMA fact reason "hono,api" --root .
node $GMA fact feedback 1 --helpful --root .
node $GMA fact contradict --root .
node $GMA fact decay --days 30 --dry-run --root .

# Layer 4 — Icarus Fabric (Cross-Session Markdown Entries)
node $GMA fabric write --type decision --summary "Use SQLite WAL" --entities "sqlite,memory" --root .
node $GMA fabric recall "SQLite WAL" --root .
node $GMA fabric brief --root .

# Layer 6 — Self-Curating Wiki (SHA-256 Incremental)
node $GMA wiki init --root .
node $GMA wiki sync --root .
node $GMA wiki search "architecture" --root .

# Layer 5 — Surgical Context Injector (Social Closer Gate + Hybrid RRF)
node $GMA inject "fix BM25 query" --root .

# Offline Memory Queue (zero-loss append-only fallback for HTTP 429 / cooldowns)
node $GMA queue init --root .
node $GMA queue add --project MyProject --title "Decision title" --text "Verified facts without secrets" --root .
node $GMA queue list --status pending --root .
node $GMA queue replay --port 37777 --root .
node $GMA queue replay --local-only --root .
```

### Offline Queue Rule (HTTP 429 / Observer Cooldown)
- Whenever `@claude-mem` reports a quota cooldown or HTTP `429`, append durable decisions and verified facts via `queue add` (`status: pendente`, sequential `MEM-YYYYMMDD-NN`).
- `SecurityGuard` blocks API keys (`AIza`, `nvapi-`, `sk-*`, `ghp_`, `ya29`), private keys, and CPF patterns before disk writes.
- After recovery (or with `--local-only`), run `queue replay`: duplicates are skipped (`duplicata evitada`), `429`/offline items stay `pendente`, and historical synced blocks are never deleted.

---

## 3. Progressive Disclosure References

- [memory-os-7layers.md](./references/memory-os-7layers.md): Architecture of all 7 local layers, SQLite FTS5 schema, Bayesian trust formula, Fabric, and SHA-256 Wiki.
- [ground-truth-protocol.md](./references/ground-truth-protocol.md): Conflict resolution rules, Social Closer Gate, and `fact_feedback` discipline.

**Conformidade TJTO / MJ:** Zero envio de autos, chaves ou dados para nuvem externa; tudo persiste localmente em `.memory-os/`, `.graphify.json`, `.archify/` e `@claude-mem` (`:37777`).
