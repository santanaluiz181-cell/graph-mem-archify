import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const VALID_CATEGORIES = new Set(['user_pref', 'project', 'tool', 'decision', 'general']);
const NEGATION_RE = /\b(not|never|no|não|nao|nunca|disabled|deprecated|removed|instead of|replaced by|false|off)\b/i;

function memoryDir(rootDir) {
  return path.join(path.resolve(rootDir), '.memory-os');
}

export function dbFilePath(rootDir) {
  return path.join(memoryDir(rootDir), 'memory_store.db');
}

function normalizeList(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  for (const item of items) {
    const clean = String(item ?? '').trim().toLowerCase();
    if (clean) seen.add(clean);
  }
  return [...seen];
}

function parseFactRow(row) {
  if (!row) return null;
  return {
    ...row,
    entities: JSON.parse(row.entities || '[]'),
    tags: JSON.parse(row.tags || '[]'),
  };
}

/**
 * Open (and idempotently initialize) the local SQLite WAL + FTS5 fact store.
 */
export function openMemoryDb(rootDir) {
  const dir = memoryDir(rootDir);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbFilePath(rootDir));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL DEFAULT 'general',
      entities TEXT NOT NULL DEFAULT '[]',
      tags TEXT NOT NULL DEFAULT '[]',
      trust_score REAL NOT NULL DEFAULT 0.5,
      retrieval_count INTEGER NOT NULL DEFAULT 0,
      helpful_count INTEGER NOT NULL DEFAULT 0,
      unhelpful_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      last_accessed_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
      content,
      entities,
      tags,
      content='facts',
      content_rowid='id'
    );

    CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
      INSERT INTO facts_fts(rowid, content, entities, tags)
      VALUES (new.id, new.content, new.entities, new.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
      INSERT INTO facts_fts(facts_fts, rowid, content, entities, tags)
      VALUES ('delete', old.id, old.content, old.entities, old.tags);
    END;

    CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE ON facts BEGIN
      INSERT INTO facts_fts(facts_fts, rowid, content, entities, tags)
      VALUES ('delete', old.id, old.content, old.entities, old.tags);
      INSERT INTO facts_fts(rowid, content, entities, tags)
      VALUES (new.id, new.content, new.entities, new.tags);
    END;
  `);
  return db;
}

/**
 * Strip FTS5 operators and wrap safe unicode alphanumeric tokens in quotes.
 */
export function sanitizeFtsQuery(raw) {
  const tokens = String(raw ?? '').match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return null;
  const unique = [...new Set(tokens.map((t) => t.trim()).filter(Boolean))];
  if (unique.length === 0) return null;
  return unique.map((t) => `"${t}"`).join(' OR ');
}

/**
 * Bayesian trust score starting at 0.50 with priorWeight=2.
 */
export function computeBayesianTrust(helpful, unhelpful, priorWeight = 2, priorMean = 0.5) {
  const h = Math.max(0, Number(helpful) || 0);
  const u = Math.max(0, Number(unhelpful) || 0);
  const score = (h + priorWeight * priorMean) / (h + u + priorWeight);
  return Number(score.toFixed(4));
}

/**
 * Normalized token-set Jaccard similarity for zero-API semantic/lexical dedup.
 */
export function tokenJaccard(a, b) {
  const tok = (str) =>
    new Set(
      String(str ?? '')
        .toLowerCase()
        .match(/[\p{L}\p{N}_]+/gu) || []
    );
  const setA = tok(a);
  const setB = tok(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function touchFacts(db, ids, nowIso) {
  if (!ids.length) return;
  const stmt = db.prepare(
    'UPDATE facts SET retrieval_count = retrieval_count + 1, last_accessed_at = ? WHERE id = ?'
  );
  for (const id of ids) {
    stmt.run(nowIso, id);
  }
}

/**
 * Insert a structured fact with exact SHA-256 and Jaccard semantic deduplication.
 */
export function addFact(
  rootDir,
  { content, category = 'general', entities = [], tags = [], dedupThreshold = 0.80 }
) {
  if (!content || typeof content !== 'string' || !content.trim()) {
    throw new Error('Fact content must be a non-empty string');
  }
  const cleanContent = content.trim();
  const normCategory = VALID_CATEGORIES.has(category) ? category : 'general';
  const normEntities = normalizeList(entities);
  const normTags = normalizeList(tags);
  const contentHash = crypto.createHash('sha256').update(cleanContent.toLowerCase()).digest('hex');

  const db = openMemoryDb(rootDir);
  try {
    const exact = db.prepare('SELECT * FROM facts WHERE content_hash = ?').get(contentHash);
    if (exact) {
      return { status: 'duplicate', id: exact.id, existing: parseFactRow(exact) };
    }

    const activeRows = db.prepare("SELECT * FROM facts WHERE status = 'active'").all();
    for (const row of activeRows) {
      if (tokenJaccard(cleanContent, row.content) >= dedupThreshold) {
        return { status: 'duplicate', id: row.id, existing: parseFactRow(row) };
      }
    }

    const nowIso = new Date().toISOString();
    const res = db
      .prepare(
        `INSERT INTO facts (
          content, content_hash, category, entities, tags,
          trust_score, retrieval_count, helpful_count, unhelpful_count,
          status, created_at, last_accessed_at
        ) VALUES (?, ?, ?, ?, ?, 0.5, 0, 0, 0, 'active', ?, ?)`
      )
      .run(
        cleanContent,
        contentHash,
        normCategory,
        JSON.stringify(normEntities),
        JSON.stringify(normTags),
        nowIso,
        nowIso
      );

    return {
      status: 'added',
      id: Number(res.lastInsertRowid),
      trust_score: 0.5,
      category: normCategory,
      entities: normEntities,
      tags: normTags,
    };
  } finally {
    db.close();
  }
}

/**
 * Search facts via FTS5 BM25 with LIKE fallback. Increments retrieval_count.
 */
export function searchFacts(rootDir, query, { limit = 5, includeArchived = false } = {}) {
  const raw = String(query ?? '').trim();
  if (!raw) return [];

  const db = openMemoryDb(rootDir);
  try {
    const statusFilter = includeArchived ? '1=1' : "f.status = 'active'";
    const ftsQuery = sanitizeFtsQuery(raw);
    let rows = [];

    if (ftsQuery) {
      rows = db
        .prepare(
          `SELECT f.*, bm25(facts_fts) AS rank
           FROM facts_fts
           JOIN facts f ON f.id = facts_fts.rowid
           WHERE facts_fts MATCH ? AND ${statusFilter}
           ORDER BY rank ASC, f.trust_score DESC
           LIMIT ?`
        )
        .all(ftsQuery, limit);
    }

    if (rows.length === 0) {
      const likePattern = `%${raw}%`;
      rows = db
        .prepare(
          `SELECT f.*, 0 AS rank
           FROM facts f
           WHERE ${statusFilter}
             AND (f.content LIKE ? OR f.entities LIKE ? OR f.tags LIKE ?)
           ORDER BY f.trust_score DESC, f.id DESC
           LIMIT ?`
        )
        .all(likePattern, likePattern, likePattern, limit);
    }

    const nowIso = new Date().toISOString();
    touchFacts(
      db,
      rows.map((r) => r.id),
      nowIso
    );

    const refreshed = rows.map((r) =>
      parseFactRow(db.prepare('SELECT * FROM facts WHERE id = ?').get(r.id))
    );
    return refreshed;
  } finally {
    db.close();
  }
}

/**
 * Probe all active facts referencing an entity. Increments retrieval_count.
 */
export function probeEntity(rootDir, entity, { limit = 10 } = {}) {
  const target = String(entity ?? '').trim().toLowerCase();
  if (!target) return [];

  const db = openMemoryDb(rootDir);
  try {
    const rows = db
      .prepare("SELECT * FROM facts WHERE status = 'active' ORDER BY trust_score DESC, id DESC")
      .all()
      .map(parseFactRow)
      .filter((f) => f.entities.includes(target))
      .slice(0, limit);

    const nowIso = new Date().toISOString();
    touchFacts(
      db,
      rows.map((r) => r.id),
      nowIso
    );

    return rows.map((r) => parseFactRow(db.prepare('SELECT * FROM facts WHERE id = ?').get(r.id)));
  } finally {
    db.close();
  }
}

/**
 * Compositional reasoning across multiple entities. Increments retrieval_count.
 */
export function reasonEntities(rootDir, entities, { limit = 10 } = {}) {
  const targets = normalizeList(entities);
  if (targets.length === 0) return [];

  const db = openMemoryDb(rootDir);
  try {
    const active = db
      .prepare("SELECT * FROM facts WHERE status = 'active'")
      .all()
      .map(parseFactRow);

    const scored = [];
    for (const fact of active) {
      const matches = targets.filter((t) => fact.entities.includes(t)).length;
      if (matches > 0) {
        scored.push({ fact, matches });
      }
    }

    const exactAll = scored.filter((item) => item.matches === targets.length);
    const chosen =
      exactAll.length > 0
        ? exactAll
        : targets.length >= 2
          ? scored.filter((item) => item.matches >= 2)
          : scored;

    chosen.sort(
      (a, b) =>
        b.matches - a.matches ||
        b.fact.trust_score - a.fact.trust_score ||
        b.fact.id - a.fact.id
    );

    const top = chosen.slice(0, limit).map((item) => item.fact);
    const nowIso = new Date().toISOString();
    touchFacts(
      db,
      top.map((r) => r.id),
      nowIso
    );

    return top.map((r) => ({
      ...parseFactRow(db.prepare('SELECT * FROM facts WHERE id = ?').get(r.id)),
      matchedEntities: targets.filter((t) => r.entities.includes(t)),
    }));
  } finally {
    db.close();
  }
}

/**
 * Record helpful/unhelpful feedback and recompute Bayesian trust_score.
 */
export function recordFeedback(rootDir, factId, helpful) {
  if (typeof helpful !== 'boolean') {
    throw new Error('helpful must be a boolean');
  }
  const db = openMemoryDb(rootDir);
  try {
    const existing = db.prepare('SELECT * FROM facts WHERE id = ?').get(Number(factId));
    if (!existing) {
      throw new Error(`Fact ID ${factId} not found`);
    }
    const nextHelpful = existing.helpful_count + (helpful ? 1 : 0);
    const nextUnhelpful = existing.unhelpful_count + (helpful ? 0 : 1);
    const nextTrust = computeBayesianTrust(nextHelpful, nextUnhelpful);
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE facts
       SET helpful_count = ?, unhelpful_count = ?, trust_score = ?, last_accessed_at = ?
       WHERE id = ?`
    ).run(nextHelpful, nextUnhelpful, nextTrust, nowIso, existing.id);

    return parseFactRow(db.prepare('SELECT * FROM facts WHERE id = ?').get(existing.id));
  } finally {
    db.close();
  }
}

/**
 * Detect conflicting active claims sharing an entity.
 */
export function findContradictions(rootDir) {
  const db = openMemoryDb(rootDir);
  try {
    const active = db
      .prepare("SELECT * FROM facts WHERE status = 'active' ORDER BY id ASC")
      .all()
      .map(parseFactRow);

    const conflicts = [];
    const extractPortsOrVersions = (text) =>
      [...new Set((text.match(/(?::\d{2,5}\b|\bv?\d+\.\d+(?:\.\d+)?\b)/g) || []).map((s) => s.toLowerCase()))];

    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i];
        const b = active[j];
        const shared = a.entities.filter((e) => b.entities.includes(e));
        if (shared.length === 0) continue;

        const negA = NEGATION_RE.test(a.content);
        const negB = NEGATION_RE.test(b.content);
        const numsA = extractPortsOrVersions(a.content);
        const numsB = extractPortsOrVersions(b.content);

        if (negA !== negB) {
          conflicts.push({
            entity: shared[0],
            factA: a,
            factB: b,
            reason: 'polarity_conflict',
          });
        } else if (
          numsA.length > 0 &&
          numsB.length > 0 &&
          numsA.some((v) => !numsB.includes(v))
        ) {
          conflicts.push({
            entity: shared[0],
            factA: a,
            factB: b,
            reason: 'value_mismatch',
          });
        }
      }
    }
    return conflicts;
  } finally {
    db.close();
  }
}

/**
 * Archive stale, low-trust, unretrieved facts beyond maxAgeDays.
 */
export function scanDecay(
  rootDir,
  { maxAgeDays = 30, minTrust = 0.4, maxRetrievals = 1, dryRun = false, now = new Date() } = {}
) {
  const db = openMemoryDb(rootDir);
  try {
    const active = db.prepare("SELECT * FROM facts WHERE status = 'active'").all();
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;

    const candidates = [];
    for (const row of active) {
      const lastMs = Date.parse(row.last_accessed_at || row.created_at);
      if (Number.isNaN(lastMs)) continue;
      const ageMs = nowMs - lastMs;
      if (ageMs > maxAgeMs && row.trust_score < minTrust && row.retrieval_count <= maxRetrievals) {
        candidates.push(row.id);
      }
    }

    if (!dryRun && candidates.length > 0) {
      const stmt = db.prepare("UPDATE facts SET status = 'archived' WHERE id = ?");
      for (const id of candidates) {
        stmt.run(id);
      }
    }

    return {
      scanned: active.length,
      archivedCount: candidates.length,
      archivedIds: candidates,
      dryRun,
    };
  } finally {
    db.close();
  }
}
