<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-archify-graphify-mem-dark.svg" />
    <img src="assets/logo-archify-graphify-mem.svg" alt="Archify • Graphify • claude-mem" width="520" />
  </picture>
</p>

<h3 align="center">Deterministic AST Knowledge Graph + Persistent Agent Memory + Interactive HTML Diagrams</h3>

<p align="center">
  <a href="https://santanaluiz181-cell.github.io/graph-mem-archify/"><img src="https://img.shields.io/badge/Live_Showcase-GitHub_Pages-0066FF?style=for-the-badge" alt="Live Showcase" /></a>
  <img src="https://img.shields.io/badge/AST_Indexing-0_LLM_Tokens-1D7447?style=for-the-badge" alt="Zero Token Indexing" />
  <img src="https://img.shields.io/badge/Memory-Claude--Mem_37777-D96B43?style=for-the-badge" alt="Claude-Mem" />
  <img src="https://img.shields.io/badge/Diagrams-Archify_HTML-0EA5A4?style=for-the-badge" alt="Archify HTML" />
  <a href="https://github.com/santanaluiz181-cell/kitsune-router"><img src="https://img.shields.io/badge/Anti--429-Kitsune_Router-FF7D26?style=for-the-badge" alt="Kitsune Router Anti-429" /></a>
  <img src="https://img.shields.io/badge/Offline_Queue-Zero_Loss-10B981?style=for-the-badge" alt="Offline Queue Zero Loss" />
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-graph-mem-archify-dark.svg" />
    <img src="assets/logo-graph-mem-archify.svg" alt="Graph-mem-Archify" width="380" />
  </picture>
</p>

---

**`graph-mem-archify`** is a unified Agent Skill & CLI tool built by fusing three complementary open-source ecosystems into a single zero-waste workflow:

1. **Graphify AST + PonyTail** builds `.graphify.json` deterministically (`0` LLM tokens) with exact `file:line` symbol pointers and hub centrality.
2. **Claude-Mem Bridge** compresses the graph into `.graphify_memory.md` (`65–85%` fewer tokens than reading raw files) and syncs with `claude-mem` (`http://localhost:37777`).
3. **Archify HTML Generator** reads the compressed graph directly (never re-scanning raw repositories) to emit an interactive standalone `.archify/architecture.html` with **Lens Search**, **Path Trace**, **Dark/Light Mode**, and **PonyTail `file:line` Inspector**.

---

## Credits & Upstream Attribution

This project is explicitly a **synthesis and bridge** inspired by and built atop the concepts of three original open-source repositories:

| Upstream Project | Role in This Fusion | Original Repository |
| :--- | :--- | :--- |
| **Graphify** | Deterministic AST parsing, dependency edges & knowledge graph | [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify) |
| **Claude-Mem** | Cross-session compressed memory & observation daemon | [thedotmack/claude-mem](https://github.com/thedotmack/claude-mem) |
| **Archify** | Interactive HTML system diagrams, path tracing & code-linked boxes | [tt-a1i/archify](https://github.com/tt-a1i/archify) |

---

## Architecture Pipeline

```text
[Source Code]
     │  (0 LLM tokens — deterministic AST scan)
     ▼
[src/indexer.mjs] ─────────► .graphify.json (hubs, resolved local edges, file:line symbols)
     │
     ├─────────────────────► [src/memory-bridge.mjs] ──► .graphify_memory.md + claude-mem (:37777)
     │
     └─────────────────────► [src/archify-diagram.mjs] ─► .archify/architecture.html (Interactive Map)
```

---

## 3-Tier Zero-Loss Resilience: Kitsune Router + Offline Memory Queue (`queue`)

Never lose an architectural decision or session finding when an LLM provider returns HTTP `429` or enters quota cooldown:

| Tier | Component | Role |
| :--- | :--- | :--- |
| **Tier 1** | **@claude-mem (`:37777`) + [Kitsune Router](https://github.com/santanaluiz181-cell/kitsune-router) (`:4319/v1`)** | Round-robin multi-provider failover across live free/local slots so observation capture keeps running. |
| **Tier 2** | **Offline Memory Queue (`.memory-os/offline_queue.md`)** | Append-only Markdown buffer (`MEM-YYYYMMDD-NN`, `0` LLM tokens) with automatic secret/CPF `SecurityGuard` whenever all providers hit cooldown/429. |
| **Tier 3** | **Dedup Replay (`queue replay`)** | Scans target (`GET /api/search` + SQLite FTS5) with Jaccard similarity to avoid duplicates, persists missing entries, and leaves `429`/offline items `pendente`. |

```bash
# Offline queue commands (zero tokens, zero secrets)
node src/cli.mjs queue init --root .
node src/cli.mjs queue add --project MyProject --title "Keep SQLite WAL" --text "Concurrent reads verified." --root .
node src/cli.mjs queue list --status pending --root .

# Replay to claude-mem (:37777) with deduplication, or persist locally to Memory OS SQLite FTS5
node src/cli.mjs queue replay --port 37777 --root .
node src/cli.mjs queue replay --local-only --root .
```

### Memory OS v3.0 Commands (Layers 3 to 6)

```bash
# Structured facts (SQLite WAL + FTS5 + Bayesian trust)
node src/cli.mjs fact add "Gateway listens on port 4319" --category project --entities "kitsune,gateway" --root .
node src/cli.mjs fact search "gateway port" --limit 5 --root .
node src/cli.mjs fact feedback 1 --helpful --root .

# Cross-session Fabric, incremental SHA-256 Wiki & surgical context injector
node src/cli.mjs fabric write --type decision --summary "Enable offline queue" --entities "memory,queue" --root .
node src/cli.mjs wiki sync --root .
node src/cli.mjs inject "offline queue replay" --root .
```

---

## Quick Start

### 1. Run the CLI on Any Repository
```bash
git clone https://github.com/santanaluiz181-cell/graph-mem-archify.git
cd graph-mem-archify

# Index + compress to memory + generate interactive HTML diagram
node src/cli.mjs /path/to/your-project --project MyProject
```

### 2. Install as an Agent Skill
Copy [`SKILL.md`](SKILL.md) to your agent skills folder (`~/.gemini/config/skills/graph-mem-archify/SKILL.md` or `~/.claude/skills/graph-mem-archify/SKILL.md`) and invoke `/graph-mem-archify`.

### 3. Run Automated Tests (Including Negative Assertions)
```bash
npm test
```

---

## Brand & SVG Assets

All vector emblems and Light/Dark lockups in [`assets/`](assets/) were extracted cleanly as pure SVGs from the custom tri-logo fusion artwork:

- [`assets/logo-emblem-v1.svg`](assets/logo-emblem-v1.svg) & [`assets/logo-emblem-v2.svg`](assets/logo-emblem-v2.svg) — Isolated emblem SVGs (app icon & favicon)
- [`assets/logo-archify-graphify-mem.svg`](assets/logo-archify-graphify-mem.svg) (`-dark.svg`) — Primary hero lockup
- [`assets/logo-graph-mem-archify.svg`](assets/logo-graph-mem-archify.svg) (`-dark.svg`) — Compact horizontal lockup
