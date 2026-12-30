import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FABRIC_TYPES = new Set([
  'decision',
  'resolution',
  'note',
  'code-session',
  'review',
  'research',
  'task',
]);

function fabricDir(rootDir) {
  return path.join(path.resolve(rootDir), '.memory-os', 'fabric');
}

function sanitizeInline(text) {
  return String(text ?? '').replace(/`+/g, "'").trim();
}

function parseFrontmatter(raw) {
  const norm = raw.replace(/\r\n/g, '\n');
  const m = norm.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: norm };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();
    try {
      meta[key] = JSON.parse(val);
    } catch {
      meta[key] = val.replace(/^['"]|['"]$/g, '');
    }
  }
  return { meta, body: m[2].trim() };
}

/**
 * Write a structured cross-session Fabric entry as Markdown + YAML frontmatter.
 */
export function fabricWrite(
  rootDir,
  {
    type = 'note',
    summary,
    context = '',
    action = '',
    outcome = '',
    entities = [],
    status = 'completed',
    confidence = 'high',
    createdAt = new Date(),
  }
) {
  if (!FABRIC_TYPES.has(type)) {
    throw new Error(`Invalid fabric type "${type}". Allowed: ${[...FABRIC_TYPES].join(', ')}`);
  }
  if (!summary || typeof summary !== 'string' || !summary.trim()) {
    throw new Error('Fabric summary must be a non-empty string');
  }

  const cleanSummary = sanitizeInline(summary);
  const normEntities = Array.isArray(entities)
    ? [...new Set(entities.map((e) => String(e).trim().toLowerCase()).filter(Boolean))]
    : [];
  const iso = createdAt instanceof Date ? createdAt.toISOString() : new Date(createdAt).toISOString();
  const datePrefix = iso.slice(0, 10);
  const id = crypto
    .createHash('sha256')
    .update(`${iso}:${type}:${cleanSummary}:${Math.random()}`)
    .digest('hex')
    .slice(0, 8);

  const dir = fabricDir(rootDir);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${datePrefix}-${id}.md`);

  const lines = [
    '---',
    `id: ${JSON.stringify(id)}`,
    `type: ${JSON.stringify(type)}`,
    `summary: ${JSON.stringify(cleanSummary)}`,
    `entities: ${JSON.stringify(normEntities)}`,
    `status: ${JSON.stringify(status)}`,
    `confidence: ${JSON.stringify(confidence)}`,
    `created_at: ${JSON.stringify(iso)}`,
    '---',
    '',
    '## Context',
    sanitizeInline(context) || '_N/A_',
    '',
    '## Action/Decision',
    sanitizeInline(action) || '_N/A_',
    '',
    '## Outcome',
    sanitizeInline(outcome) || '_N/A_',
    '',
  ];

  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
  return { id, filePath, summary: cleanSummary, type, status, entities: normEntities, created_at: iso };
}

/**
 * List all Fabric entries sorted newest-first.
 */
export function fabricList(rootDir) {
  const dir = fabricDir(rootDir);
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.md')) continue;
    const full = path.join(dir, name);
    const raw = fs.readFileSync(full, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    entries.push({
      id: meta.id || name.replace(/\.md$/, ''),
      type: meta.type || 'note',
      summary: meta.summary || name,
      entities: Array.isArray(meta.entities) ? meta.entities : [],
      status: meta.status || 'completed',
      confidence: meta.confidence || 'high',
      created_at: meta.created_at || '',
      body,
      filePath: full,
    });
  }
  entries.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return entries;
}

/**
 * Rank Fabric entries by token overlap (summary + entities + body) + recency boost.
 */
export function fabricRecall(rootDir, query, { limit = 5 } = {}) {
  const tokens = [...new Set(String(query ?? '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])];
  const entries = fabricList(rootDir);
  if (entries.length === 0 || tokens.length === 0) return [];

  const scored = [];
  for (let idx = 0; idx < entries.length; idx++) {
    const e = entries[idx];
    const sumLow = e.summary.toLowerCase();
    const entLow = e.entities.join(' ').toLowerCase();
    const bodyLow = e.body.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (sumLow.includes(tok)) score += 3;
      if (entLow.includes(tok)) score += 2.5;
      if (bodyLow.includes(tok)) score += 1;
    }
    if (score > 0) {
      const recencyBoost = Math.max(0, (entries.length - idx) / Math.max(1, entries.length)) * 0.25;
      scored.push({ ...e, score: Number((score + recencyBoost).toFixed(4)) });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Generate a concise Markdown daily brief separating pending tasks and recent decisions.
 */
export function fabricBrief(rootDir, { limit = 10 } = {}) {
  const entries = fabricList(rootDir);
  const pending = entries.filter((e) => e.status !== 'completed').slice(0, limit);
  const completed = entries.filter((e) => e.status === 'completed').slice(0, limit);

  const lines = ['# FABRIC DAILY BRIEF', ''];
  lines.push(`## Pending Tasks (${pending.length})`);
  if (pending.length === 0) {
    lines.push('- _None_');
  } else {
    for (const p of pending) {
      lines.push(`- [${p.type}] (${p.created_at.slice(0, 10)}) ${p.summary} \`#${p.id}\``);
    }
  }

  lines.push('', `## Recent Decisions & Resolutions (${completed.length})`);
  if (completed.length === 0) {
    lines.push('- _None_');
  } else {
    for (const c of completed) {
      lines.push(`- [${c.type}] (${c.created_at.slice(0, 10)}) ${c.summary} \`#${c.id}\``);
    }
  }
  return lines.join('\n');
}
