import fs from 'node:fs';
import path from 'node:path';
import { addFact, searchFacts } from './memory-os.mjs';
import { fabricWrite } from './fabric.mjs';

const VALID_STATUSES = new Set(['pendente', 'verificar_duplicidade', 'sincronizado']);
const WRITE_STATUSES = new Set(['pendente', 'verificar_duplicidade']);

const SECRET_PATTERNS = [
  { label: 'Google API key', regex: /AIza[0-9A-Za-z_-]{20,}/ },
  { label: 'NVIDIA API key', regex: /nvapi-[0-9A-Za-z_-]+/ },
  { label: 'Provider secret key', regex: /sk-(?:ant|or|proj|live|test)?-[0-9A-Za-z_-]{12,}/ },
  { label: 'GitHub PAT', regex: /ghp_[0-9A-Za-z]{20,}/ },
  { label: 'Google OAuth token', regex: /ya29\.[0-9A-Za-z._-]+/ },
  { label: 'Private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: 'CPF / PII pattern', regex: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/ },
];

export function resolveQueuePath(rootDir, filePath) {
  if (filePath && typeof filePath === 'string' && filePath.trim()) {
    return path.resolve(filePath);
  }
  return path.join(path.resolve(rootDir), '.memory-os', 'offline_queue.md');
}

export function assertSafeQueueContent(payload) {
  const combined = [
    payload?.project ?? '',
    payload?.title ?? '',
    payload?.text ?? '',
    typeof payload?.metadata === 'string' ? payload.metadata : JSON.stringify(payload?.metadata ?? {}),
  ].join('\n');

  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(combined)) {
      throw new Error(`SecurityGuard blocked offline queue write: detected ${rule.label}`);
    }
  }
}

export function buildQueueTemplate() {
  return [
    '# Offline Memory Queue (`claude-mem` / Memory OS)',
    '',
    'Append-only disk buffer for decisions, verified facts, pending items, and handoffs while the automatic `claude-mem` observer is unavailable (for example HTTP `429` or provider quota cooldown).',
    '',
    '> **Security:** ZERO passwords, tokens, API keys, CPF, or confidential records in this file.',
    '',
    '---',
    '',
    '## Replay Command (paste into any session after `claude-mem` recovers)',
    '',
    '```text',
    'Read ".memory-os/offline_queue.md" (or run `node src/cli.mjs queue replay`).',
    'For each block with `status: pendente` or `status: verificar_duplicidade`:',
    '1. Search the target (`mem_search` or Memory OS FTS5) using `title` + keywords in `project` to check for duplicates.',
    '2. If no equivalent memory exists, persist it via `save_memory` (or `POST /api/observations`) with `source` and `buffer_id`.',
    '3. If equivalent facts already exist, do NOT duplicate: mark `sincronizado` with `sync_result: "duplicata evitada (ID existente: ...)"`.',
    '4. Update only `status`, `synced_at` (ISO UTC), and `sync_result`. Never delete synced historical blocks.',
    '```',
    '',
    '---',
    '',
    '## Continuous Maintenance Rule',
    '',
    '- Whenever a `claude-mem` failure or cooldown warning appears and a durable decision/fact occurs, append a new `### MEM-YYYYMMDD-NN` block.',
    '- Required fields: `id`, `status: pendente`, `created_at` (ISO UTC), `project`, `title`, `metadata`, `text`.',
    '- Never overwrite or delete prior entries. Never store secrets, tokens, passwords, or PII.',
    '',
    '---',
    '',
    '## Entradas',
    '',
  ].join('\n');
}

export function initOfflineQueue(rootDir, { filePath } = {}) {
  const target = resolveQueuePath(rootDir, filePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    return { filePath: target, created: false };
  }
  fs.writeFileSync(target, buildQueueTemplate(), 'utf8');
  return { filePath: target, created: true };
}

function extractBacktickField(block, key) {
  const re = new RegExp(`^-\\s*\\*\\*${key}:\\*\\*\\s*\`([^\\r\\n\`]*)\``, 'm');
  const match = block.match(re);
  return match ? match[1].trim() : null;
}

function extractTextBlock(block) {
  const lines = block.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => /^-\s*\*\*text:\*\*/.test(line));
  if (startIdx < 0) return '';
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*>\s?/.test(line)) {
      body.push(line.replace(/^\s*>\s?/, ''));
    } else if (/^---\s*$/.test(line) || /^###\s+/.test(line)) {
      break;
    } else if (body.length > 0 && line.trim() === '') {
      body.push('');
    }
  }
  return body.join('\n').trim();
}

export function parseOfflineQueue(markdown) {
  const src = String(markdown ?? '');
  const headerRe = /^###\s+(MEM-[0-9A-Za-z-]+)\s*$/gm;
  const matches = [...src.matchAll(headerRe)];
  const entries = [];

  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const start = m.index;
    const end = i + 1 < matches.length ? matches[i + 1].index : src.length;
    const raw = src.slice(start, end);
    const id = extractBacktickField(raw, 'id') || m[1];
    const rawStatus = extractBacktickField(raw, 'status') || 'pendente';
    const metaRaw = extractBacktickField(raw, 'metadata') || '{}';
    let metadata = {};
    try {
      const parsed = JSON.parse(metaRaw);
      metadata = parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      metadata = {};
    }

    entries.push({
      id,
      status: VALID_STATUSES.has(rawStatus) ? rawStatus : 'pendente',
      created_at: extractBacktickField(raw, 'created_at') || '',
      synced_at: extractBacktickField(raw, 'synced_at'),
      sync_result: extractBacktickField(raw, 'sync_result'),
      project: extractBacktickField(raw, 'project') || 'default',
      title: extractBacktickField(raw, 'title') || id,
      metadata,
      text: extractTextBlock(raw),
    });
  }
  return entries;
}

function nextEntryId(existingEntries, now) {
  const d = now instanceof Date ? now : new Date(now);
  const ymd = d.toISOString().slice(0, 10).replaceAll('-', '');
  const prefix = `MEM-${ymd}-`;
  let maxSeq = 0;
  for (const e of existingEntries) {
    if (e.id.startsWith(prefix)) {
      const num = Number.parseInt(e.id.slice(prefix.length), 10);
      if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(2, '0')}`;
}

function formatEntryBlock(entry) {
  const quotedLines = entry.text
    .split(/\r?\n/)
    .map((line) => (line.length > 0 ? `  > ${line}` : '  >'))
    .join('\n');
  return [
    '---',
    '',
    `### ${entry.id}`,
    `- **id:** \`${entry.id}\``,
    `- **status:** \`${entry.status}\``,
    `- **created_at:** \`${entry.created_at}\``,
    `- **project:** \`${entry.project}\``,
    `- **title:** \`${entry.title}\``,
    `- **metadata:** \`${JSON.stringify(entry.metadata)}\``,
    '- **text:**',
    quotedLines,
    '',
  ].join('\n');
}

export function appendOfflineMemory(
  rootDir,
  { project, title, text, metadata = {}, status = 'pendente', filePath, now = new Date() } = {}
) {
  const cleanProject = String(project ?? '').trim();
  const cleanTitle = String(title ?? '').trim();
  const cleanText = String(text ?? '').trim();
  if (!cleanProject || !cleanTitle || !cleanText) {
    throw new Error('appendOfflineMemory requires non-empty project, title, and text');
  }
  if (!WRITE_STATUSES.has(status)) {
    throw new Error(`Invalid initial queue status "${status}". Use pendente or verificar_duplicidade.`);
  }
  const safeMeta = metadata && typeof metadata === 'object' ? metadata : {};
  assertSafeQueueContent({ project: cleanProject, title: cleanTitle, text: cleanText, metadata: safeMeta });

  const { filePath: target } = initOfflineQueue(rootDir, { filePath });
  const current = fs.readFileSync(target, 'utf8');
  const existing = parseOfflineQueue(current);
  const id = nextEntryId(existing, now);
  const created_at = (now instanceof Date ? now : new Date(now)).toISOString();
  const block = formatEntryBlock({
    id,
    status,
    created_at,
    project: cleanProject,
    title: cleanTitle,
    metadata: safeMeta,
    text: cleanText,
  });

  const sep = current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  fs.writeFileSync(target, `${current}${sep}${block}`, 'utf8');
  return { id, status, created_at, filePath: target };
}

export function listOfflineQueue(rootDir, { status = 'all', filePath } = {}) {
  const target = resolveQueuePath(rootDir, filePath);
  if (!fs.existsSync(target)) {
    return { filePath: target, exists: false, total: 0, pending: 0, synced: 0, entries: [] };
  }
  const entries = parseOfflineQueue(fs.readFileSync(target, 'utf8'));
  const pending = entries.filter((e) => WRITE_STATUSES.has(e.status)).length;
  const synced = entries.filter((e) => e.status === 'sincronizado').length;
  const filtered =
    status === 'all'
      ? entries
      : status === 'pending'
        ? entries.filter((e) => WRITE_STATUSES.has(e.status))
        : entries.filter((e) => e.status === status);
  return { filePath: target, exists: true, total: entries.length, pending, synced, entries: filtered };
}

function normalizeTokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

function isDuplicateTitle(a, b) {
  const tA = normalizeTokens(a);
  const tB = normalizeTokens(b);
  if (tA.length === 0 || tB.length === 0) return false;
  if (tA.join(' ') === tB.join(' ')) return true;
  const setA = new Set(tA);
  const setB = new Set(tB);
  let overlap = 0;
  for (const tok of setA) {
    if (setB.has(tok)) overlap += 1;
  }
  const union = new Set([...setA, ...setB]).size;
  return union > 0 && overlap / union >= 0.8;
}

function findLocalDuplicate(rootDir, entry) {
  try {
    const hits = searchFacts(rootDir, entry.title, { limit: 5 });
    for (const hit of hits) {
      const contentTitle = String(hit.content ?? '').split(':')[0];
      if (isDuplicateTitle(contentTitle, entry.title) || isDuplicateTitle(hit.content, entry.title)) {
        return `fact #${hit.id}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchWithTimeout(fetchImpl, url, opts, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function findRemoteDuplicate(fetchImpl, endpoint, entry) {
  try {
    const q = encodeURIComponent(entry.title);
    const p = encodeURIComponent(entry.project);
    const res = await fetchWithTimeout(fetchImpl, `${endpoint}/api/search?query=${q}&project=${p}`, { method: 'GET' });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const list = Array.isArray(data) ? data : data?.results || data?.observations || data?.items || [];
    for (const item of list) {
      const candidateTitle = item?.title || item?.summary || '';
      if (isDuplicateTitle(candidateTitle, entry.title)) {
        const foundId = item?.id ?? item?.observation_id ?? 'remote';
        return `#${foundId}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function updateEntryBlockInMarkdown(markdown, id, syncedAt, syncResult) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^###\\s+${escapedId}\\s*$`, 'm');
  const match = headerRe.exec(markdown);
  if (!match) return markdown;

  const rest = markdown.slice(match.index + match[0].length);
  const nextHeader = /^###\s+MEM-/m.exec(rest);
  const blockEnd = nextHeader ? match.index + match[0].length + nextHeader.index : markdown.length;
  let block = markdown.slice(match.index, blockEnd);

  block = block.replace(/^(-\s*\*\*status:\*\*\s*)`[^`]*`/m, '$1`sincronizado`');
  if (/^-\s*\*\*synced_at:\*\*/m.test(block)) {
    block = block.replace(/^(-\s*\*\*synced_at:\*\*\s*)`[^`]*`/m, `$1\`${syncedAt}\``);
  } else {
    block = block.replace(/^(-\s*\*\*created_at:\*\*.*)$/m, `$1\n- **synced_at:** \`${syncedAt}\``);
  }
  if (/^-\s*\*\*sync_result:\*\*/m.test(block)) {
    block = block.replace(/^(-\s*\*\*sync_result:\*\*\s*)`[^`]*`/m, `$1\`${syncResult}\``);
  } else {
    block = block.replace(/^(-\s*\*\*synced_at:\*\*.*)$/m, `$1\n- **sync_result:** \`${syncResult}\``);
  }
  return markdown.slice(0, match.index) + block + markdown.slice(blockEnd);
}

function persistLocalMemoryOs(rootDir, entry) {
  const factRes = addFact(rootDir, {
    content: `${entry.title}: ${entry.text}`,
    category: 'project',
    entities: [entry.project],
    tags: ['offline-queue', entry.id],
  });
  fabricWrite(rootDir, {
    type: 'decision',
    summary: entry.title,
    context: entry.text,
    entities: [entry.project],
  });
  return factRes?.id ?? 'ok';
}

export async function replayOfflineQueue(
  rootDir,
  { filePath, port = 37777, baseUrl, localOnly = false, dryRun = false, fetchImpl = globalThis.fetch, now = new Date() } = {}
) {
  const target = resolveQueuePath(rootDir, filePath);
  if (!fs.existsSync(target)) {
    return { filePath: target, synced: 0, deduplicated: 0, deferred: 0, details: [] };
  }

  const endpoint = (baseUrl || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
  const syncedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  let markdown = fs.readFileSync(target, 'utf8');
  const entries = parseOfflineQueue(markdown).filter((e) => WRITE_STATUSES.has(e.status));
  const summary = { filePath: target, synced: 0, deduplicated: 0, deferred: 0, details: [] };

  for (const entry of entries) {
    const localDup = findLocalDuplicate(rootDir, entry);
    const remoteDup = !localDup && !localOnly ? await findRemoteDuplicate(fetchImpl, endpoint, entry) : null;
    const dupId = localDup || remoteDup;

    if (dupId) {
      const resultMsg = `duplicata evitada (ID existente: ${dupId})`;
      summary.deduplicated += 1;
      summary.details.push({ id: entry.id, action: 'deduplicated', reason: resultMsg });
      if (!dryRun) markdown = updateEntryBlockInMarkdown(markdown, entry.id, syncedAt, resultMsg);
      continue;
    }

    if (dryRun) {
      summary.synced += 1;
      summary.details.push({ id: entry.id, action: 'dry_run', reason: localOnly ? 'would save local' : 'would post remote' });
      continue;
    }

    if (localOnly) {
      const factId = persistLocalMemoryOs(rootDir, entry);
      const resultMsg = `Memory OS local (fact #${factId}, fabric)`;
      summary.synced += 1;
      summary.details.push({ id: entry.id, action: 'synced', reason: resultMsg });
      markdown = updateEntryBlockInMarkdown(markdown, entry.id, syncedAt, resultMsg);
      continue;
    }

    try {
      const res = await fetchWithTimeout(fetchImpl, `${endpoint}/api/observations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: entry.title,
          text: entry.text,
          project: entry.project,
          type: 'discovery',
          metadata: { ...entry.metadata, source: path.basename(target), buffer_id: entry.id },
        }),
      });
      if (!res.ok) {
        const reason = `http_${res.status}`;
        summary.deferred += 1;
        summary.details.push({ id: entry.id, action: 'deferred', reason });
        continue;
      }
      const json = await res.json().catch(() => null);
      const remoteId = json?.id ?? json?.observation_id;
      addFact(rootDir, {
        content: `${entry.title}: ${entry.text}`,
        category: 'project',
        entities: [entry.project],
        tags: ['offline-queue', entry.id],
      });
      const resultMsg = remoteId !== undefined ? `Saved memory #${remoteId}` : 'Saved to claude-mem';
      summary.synced += 1;
      summary.details.push({ id: entry.id, action: 'synced', reason: resultMsg });
      markdown = updateEntryBlockInMarkdown(markdown, entry.id, syncedAt, resultMsg);
    } catch {
      summary.deferred += 1;
      summary.details.push({ id: entry.id, action: 'deferred', reason: 'offline' });
    }
  }

  if (!dryRun && (summary.synced > 0 || summary.deduplicated > 0)) {
    fs.writeFileSync(target, markdown, 'utf8');
  }
  return summary;
}
