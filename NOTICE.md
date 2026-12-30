# Third-Party Notices

This project includes architectural patterns and components adapted under the MIT License from:

## ClaudioDrews/memory-os
- Repository: https://github.com/ClaudioDrews/memory-os
- License: MIT License (Copyright (c) ClaudioDrews)
- Integrated concepts (re-implemented as zero-dependency local Node.js modules):
  - Layer 3: Structured Fact Store with FTS5, Bayesian trust scoring, entity probe/reason, contradiction detection, and decay scanning (`src/memory-os.mjs`).
  - Layer 4: Icarus Fabric cross-session Markdown knowledge entries and daily brief (`src/fabric.mjs`).
  - Layer 5: Surgical context injection with Social Closer Gate, Reciprocal Rank Fusion (RRF), and per-session source deduplication (`src/context-injector.mjs`).
  - Layer 6: Incremental SHA-256 self-curating local Wiki (`src/wiki-curator.mjs`).
  - Layer 7: Ground Truth 4-tier hierarchy and Pre-Action Protocol (`SKILL.md`).
