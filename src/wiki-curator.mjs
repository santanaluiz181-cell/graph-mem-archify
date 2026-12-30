import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const WIKI_KINDS = ['concepts', 'entities', 'comparisons'];
const SLUG_RE = /^[a-z0-9-]+$/;

function wikiDir(rootDir) {
  return path.join(path.resolve(rootDir), '.memory-os', 'wiki');
}

function stateFilePath(rootDir) {
  return path.join(wikiDir(rootDir), '.ingest-state.json');
}

function parsePageMeta(raw, fallbackSlug) {
  const norm = raw.replace(/\r\n/g, '\n');
  const m = norm.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  let body = norm;
  if (m) {
    body = m[2].trim();
    for (const line of m[1].split('\n')) {
      const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (!kv) continue;
      const k = kv[1];
      const v = kv[2].trim();
      try {
        meta[k] = JSON.parse(v);
      } catch {
        meta[k] = v.replace(/^['"]|['"]$/g, '');
      }
    }
  }
  return {
    title: meta.title || fallbackSlug,
    summary: meta.summary || '',
    type: meta.type || 'entity',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    sources: Array.isArray(meta.sources) ? meta.sources : [],
    confidence: meta.confidence || 'high',
    body,
  };
}

/**
 * Idempotently scaffold the local self-curating wiki layout.
 */
export function initWiki(rootDir) {
  const dir = wikiDir(rootDir);
  for (const sub of [...WIKI_KINDS, '_archive', 'raw']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }

  const schemaPath = path.join(dir, 'SCHEMA.md');
  if (!fs.existsSync(schemaPath)) {
    fs.writeFileSync(
      schemaPath,
      [
        '# Wiki Constitution (SCHEMA)',
        '',
        '- **Kinds:** `concepts`, `entities`, `comparisons`',
        '- **Required frontmatter:** `type`, `title`, `summary`, `tags`, `sources`, `confidence`, `updated_at`',
        '- **Closed taxonomy tags:** `architecture`, `memory`, `ast`, `tjto`, `mj`, `security`, `testing`, `tooling`',
        '- **Rule:** Every page must have a concise 1-line `summary` for `index.md` and valid `[[wikilinks]]` when related.',
        '',
      ].join('\n'),
      'utf8'
    );
  }

  const indexPath = path.join(dir, 'index.md');
  if (!fs.existsSync(indexPath)) {
    fs.writeFileSync(indexPath, '# Wiki Index\n\n_Empty catalog._\n', 'utf8');
  }

  const logPath = path.join(dir, 'log.md');
  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, '# Wiki Curation Log\n\n', 'utf8');
  }

  return { wikiPath: dir, schemaPath, indexPath, logPath };
}

/**
 * Create or update a wiki page with strict slug validation.
 */
export function upsertWikiPage(
  rootDir,
  {
    kind = 'entities',
    slug,
    title,
    summary,
    content,
    tags = [],
    sources = [],
    confidence = 'high',
  }
) {
  if (!WIKI_KINDS.includes(kind)) {
    throw new Error(`Invalid wiki kind "${kind}". Allowed: ${WIKI_KINDS.join(', ')}`);
  }
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error(`Invalid wiki slug "${slug}". Must match ^[a-z0-9-]+$`);
  }
  if (!title || !summary || !content) {
    throw new Error('Wiki page requires title, summary, and content');
  }

  initWiki(rootDir);
  const pagePath = path.join(wikiDir(rootDir), kind, `${slug}.md`);
  const normTags = Array.isArray(tags) ? [...new Set(tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))] : [];
  const normSources = Array.isArray(sources) ? sources.map((s) => String(s).trim()).filter(Boolean) : [];
  const singularType = kind.replace(/s$/, '');
  const updatedAt = new Date().toISOString();

  const md = [
    '---',
    `type: ${JSON.stringify(singularType)}`,
    `title: ${JSON.stringify(String(title).trim())}`,
    `summary: ${JSON.stringify(String(summary).trim())}`,
    `tags: ${JSON.stringify(normTags)}`,
    `sources: ${JSON.stringify(normSources)}`,
    `confidence: ${JSON.stringify(confidence)}`,
    `updated_at: ${JSON.stringify(updatedAt)}`,
    '---',
    '',
    `# ${String(title).trim()}`,
    '',
    String(content).trim(),
    '',
  ].join('\n');

  fs.writeFileSync(pagePath, md, 'utf8');
  return { kind, slug, pagePath };
}

/**
 * Incrementally sync wiki pages using SHA-256 hash tracking (idempotent on unchanged files).
 */
export function syncWiki(rootDir) {
  const { indexPath, logPath } = initWiki(rootDir);
  const dir = wikiDir(rootDir);
  const statePath = stateFilePath(rootDir);

  let prevState = {};
  if (fs.existsSync(statePath)) {
    try {
      prevState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      prevState = {};
    }
  }

  const nextState = {};
  const pages = [];
  const changedPages = [];
  const skippedPages = [];

  for (const kind of WIKI_KINDS) {
    const kindDir = path.join(dir, kind);
    if (!fs.existsSync(kindDir)) continue;
    for (const file of fs.readdirSync(kindDir).sort()) {
      if (!file.endsWith('.md')) continue;
      const rel = `${kind}/${file}`;
      const full = path.join(kindDir, file);
      const raw = fs.readFileSync(full, 'utf8');
      const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
      const slug = file.replace(/\.md$/, '');
      const parsed = parsePageMeta(raw, slug);

      pages.push({ kind, slug, rel, full, ...parsed });

      if (prevState[rel]?.sha256 === sha256) {
        nextState[rel] = prevState[rel];
        skippedPages.push(rel);
      } else {
        nextState[rel] = { sha256, synced_at: new Date().toISOString() };
        changedPages.push(rel);
      }
    }
  }

  const removed = Object.keys(prevState).filter((k) => !(k in nextState));
  const anyChange = changedPages.length > 0 || removed.length > 0;

  if (anyChange || !fs.existsSync(statePath)) {
    fs.writeFileSync(statePath, JSON.stringify(nextState, null, 2), 'utf8');
  }

  // Deterministic index regeneration
  const indexLines = ['# Wiki Index', ''];
  for (const kind of WIKI_KINDS) {
    const group = pages.filter((p) => p.kind === kind);
    indexLines.push(`## ${kind[0].toUpperCase() + kind.slice(1)} (${group.length})`);
    if (group.length === 0) {
      indexLines.push('- _None_');
    } else {
      for (const p of group) {
        indexLines.push(`- [[${p.slug}]] (${p.rel}): ${p.summary || p.title}`);
      }
    }
    indexLines.push('');
  }
  const newIndexText = indexLines.join('\n');
  const oldIndexText = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : '';
  if (newIndexText !== oldIndexText) {
    fs.writeFileSync(indexPath, newIndexText, 'utf8');
  }

  if (anyChange) {
    const ts = new Date().toISOString();
    const summaryLine = `- ${ts}: synced ${pages.length} pages (changed: ${changedPages.length}, removed: ${removed.length}) [${changedPages.join(', ')}]\n`;
    fs.appendFileSync(logPath, summaryLine, 'utf8');
  }

  return {
    totalPages: pages.length,
    changedPages,
    skippedPages,
    removedPages: removed,
    indexPath,
  };
}

/**
 * Local lexical + TF-weighted search across wiki pages.
 */
export function searchWiki(rootDir, query, { limit = 3 } = {}) {
  const tokens = [...new Set(String(query ?? '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])];
  const dir = wikiDir(rootDir);
  if (!fs.existsSync(dir) || tokens.length === 0) return [];

  const results = [];
  for (const kind of WIKI_KINDS) {
    const kindDir = path.join(dir, kind);
    if (!fs.existsSync(kindDir)) continue;
    for (const file of fs.readdirSync(kindDir)) {
      if (!file.endsWith('.md')) continue;
      const slug = file.replace(/\.md$/, '');
      const full = path.join(kindDir, file);
      const parsed = parsePageMeta(fs.readFileSync(full, 'utf8'), slug);

      const titleLow = parsed.title.toLowerCase();
      const sumLow = parsed.summary.toLowerCase();
      const tagsLow = parsed.tags.join(' ').toLowerCase();
      const bodyLow = parsed.body.toLowerCase();

      let score = 0;
      for (const tok of tokens) {
        if (titleLow.includes(tok)) score += 3.5;
        if (sumLow.includes(tok)) score += 2.5;
        if (tagsLow.includes(tok)) score += 2;
        if (bodyLow.includes(tok)) score += 1;
      }

      if (score > 0) {
        results.push({
          slug,
          kind,
          title: parsed.title,
          summary: parsed.summary,
          score: Number(score.toFixed(4)),
          path: full,
        });
      }
    }
  }

  results.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  return results.slice(0, limit);
}
