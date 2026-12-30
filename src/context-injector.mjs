import fs from 'node:fs';
import path from 'node:path';
import { searchFacts } from './memory-os.mjs';
import { fabricRecall } from './fabric.mjs';
import { searchWiki } from './wiki-curator.mjs';

const SOCIAL_CLOSERS = new Set([
  'ok',
  'okay',
  'k',
  'thanks',
  'thank you',
  'thx',
  'ty',
  'obrigado',
  'obrigada',
  'valeu',
  'vlw',
  'yes',
  'no',
  'sim',
  'nao',
  'não',
  'certo',
  'claro',
  'beleza',
  'blz',
  'show',
  'top',
  'done',
  'got it',
  '👍',
  '👌',
  '✅',
]);

const TECH_MARKER_RE = /[:/.@#$_?\-\d]/;
const UPPER_ACRONYM_RE = /\b[A-Z]{2,}\b/;

/**
 * Skip trivial social closers and short non-technical messages to save tokens.
 */
export function isSocialCloser(message) {
  const raw = String(message ?? '').trim();
  if (!raw) return true;
  const normalized = raw.toLowerCase().replace(/[!.,]+$/g, '').trim();
  if (SOCIAL_CLOSERS.has(normalized) || SOCIAL_CLOSERS.has(raw)) {
    return true;
  }
  const isAscii = /^[\x00-\x7F]+$/.test(raw);
  if (raw.length < 6 && isAscii && !TECH_MARKER_RE.test(raw) && !UPPER_ACRONYM_RE.test(raw)) {
    return true;
  }
  return false;
}

/**
 * Reciprocal Rank Fusion (RRF) merging multiple ranked result lists.
 */
export function reciprocalRankFusion(rankings, k = 60) {
  const map = new Map();
  for (const list of rankings) {
    if (!Array.isArray(list)) continue;
    list.forEach((item, rank) => {
      const key = String(item.id ?? item.key ?? item.slug ?? item.file);
      const prev = map.get(key) || { item, rrfScore: 0 };
      prev.rrfScore += 1 / (k + rank + 1);
      map.set(key, prev);
    });
  }
  return [...map.values()]
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map((entry) => ({ ...entry.item, rrfScore: Number(entry.rrfScore.toFixed(6)) }));
}

function tokenize(text) {
  return String(text ?? '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
}

/**
 * Local TF-IDF-style cosine ranker (zero external embeddings required).
 */
export function rankByCosine(query, items, textFn) {
  const qTokens = tokenize(query);
  if (!qTokens.length || !items.length) return [];
  const qCounts = new Map();
  for (const t of qTokens) qCounts.set(t, (qCounts.get(t) || 0) + 1);

  const scored = [];
  for (const item of items) {
    const dTokens = tokenize(textFn(item));
    if (!dTokens.length) continue;
    const dCounts = new Map();
    for (const t of dTokens) dCounts.set(t, (dCounts.get(t) || 0) + 1);

    let dot = 0;
    let qNorm = 0;
    let dNorm = 0;
    for (const [, v] of qCounts) qNorm += v * v;
    for (const [, v] of dCounts) dNorm += v * v;
    for (const [t, qv] of qCounts) {
      if (dCounts.has(t)) dot += qv * dCounts.get(t);
    }
    const sim = dot === 0 ? 0 : dot / (Math.sqrt(qNorm) * Math.sqrt(dNorm));
    if (sim > 0) scored.push({ item, sim });
  }

  scored.sort((a, b) => b.sim - a.sim);
  return scored.map((s) => s.item);
}

/**
 * Per-session deduplicator keyed independently by memory source.
 */
export function createSessionDeduplicator() {
  const seen = {
    graph: new Set(),
    facts: new Set(),
    fabric: new Set(),
    wiki: new Set(),
  };
  return {
    filter(source, items, keyFn) {
      const bucket = seen[source] || (seen[source] = new Set());
      const kept = [];
      for (const item of items) {
        const key = String(keyFn(item));
        if (bucket.has(key)) continue;
        bucket.add(key);
        kept.push(item);
      }
      return kept;
    },
    reset() {
      for (const bucket of Object.values(seen)) bucket.clear();
    },
  };
}

function searchGraphHubs(rootDir, query, limit = 4) {
  const graphFile = path.join(path.resolve(rootDir), '.graphify.json');
  if (!fs.existsSync(graphFile)) return [];
  let graph;
  try {
    graph = JSON.parse(fs.readFileSync(graphFile, 'utf8'));
  } catch {
    return [];
  }
  const tokens = [...new Set(tokenize(query))];
  if (!tokens.length || !graph?.nodes) return [];

  const matches = [];
  for (const [file, info] of Object.entries(graph.nodes)) {
    const fileLow = file.toLowerCase();
    const symList = info.symbols || [];
    let score = 0;
    let matchedSym = null;
    for (const tok of tokens) {
      if (fileLow.includes(tok)) score += 2.5;
      for (const sym of symList) {
        if (String(sym.name || '').toLowerCase().includes(tok)) {
          score += 3;
          if (!matchedSym) matchedSym = sym;
        }
      }
    }
    if (score > 0) {
      matches.push({
        file,
        lines: info.lines || 0,
        symbol: matchedSym ? `${matchedSym.name}:${matchedSym.line}` : null,
        score,
      });
    }
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit);
}

/**
 * Assemble a source-labeled surgical context block across Graph + Memory OS layers.
 */
export function buildSurgicalContext(
  rootDir,
  query,
  { deduper = null, firstTurn = true, maxFacts = 4, maxFabric = 3, maxWiki = 2, maxGraph = 4 } = {}
) {
  if (isSocialCloser(query)) {
    return {
      skipped: true,
      reason: 'social_closer',
      text: '',
      counts: { graph: 0, facts: 0, fabric: 0, wiki: 0 },
    };
  }

  let graphHits = searchGraphHubs(rootDir, query, maxGraph * 2);
  let fabricHits = fabricRecall(rootDir, query, { limit: maxFabric * 2 });
  let wikiHits = searchWiki(rootDir, query, { limit: maxWiki * 2 });

  // Hybrid RRF fusion for facts (FTS5 BM25 + local cosine) when firstTurn is true
  let factHits = [];
  if (firstTurn) {
    const bm25Facts = searchFacts(rootDir, query, { limit: maxFacts * 3 });
    const cosineFacts = rankByCosine(
      query,
      bm25Facts,
      (f) => `${f.content} ${f.entities.join(' ')} ${f.tags.join(' ')}`
    );
    factHits = reciprocalRankFusion([bm25Facts, cosineFacts]);
  }

  if (deduper) {
    graphHits = deduper.filter('graph', graphHits, (g) => g.file);
    factHits = deduper.filter('facts', factHits, (f) => f.id ?? f.content.slice(0, 60));
    fabricHits = deduper.filter('fabric', fabricHits, (e) => e.id ?? e.summary.slice(0, 60));
    wikiHits = deduper.filter('wiki', wikiHits, (w) => `${w.kind}/${w.slug}`);
  }

  graphHits = graphHits.slice(0, maxGraph);
  factHits = factHits.slice(0, maxFacts);
  fabricHits = fabricHits.slice(0, maxFabric);
  wikiHits = wikiHits.slice(0, maxWiki);

  const blocks = ['[memory-os]'];

  if (graphHits.length) {
    blocks.push('[graph] matching AST hubs & symbols:');
    for (const g of graphHits) {
      blocks.push(`  - ${g.file}${g.symbol ? ` (${g.symbol})` : ''} [${g.lines} lines]`);
    }
  }

  if (factHits.length) {
    blocks.push('[facts] structured facts:');
    for (const f of factHits) {
      blocks.push(`  - (#${f.id}, trust:${f.trust_score}) ${f.content}`);
    }
  }

  if (fabricHits.length) {
    blocks.push('[fabric] relevant cross-session entries:');
    for (const e of fabricHits) {
      blocks.push(`  - [${e.created_at.slice(0, 10)}] ${e.type}: ${e.summary}`);
    }
  }

  if (wikiHits.length) {
    blocks.push('[wiki] curated knowledge:');
    for (const w of wikiHits) {
      blocks.push(`  - [${w.kind}] ${w.title} — ${w.summary}`);
    }
  }

  const total = graphHits.length + factHits.length + fabricHits.length + wikiHits.length;
  return {
    skipped: false,
    reason: null,
    text: total > 0 ? blocks.join('\n') : '',
    counts: {
      graph: graphHits.length,
      facts: factHits.length,
      fabric: fabricHits.length,
      wiki: wikiHits.length,
    },
  };
}
