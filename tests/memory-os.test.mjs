import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addFact,
  computeBayesianTrust,
  findContradictions,
  openMemoryDb,
  probeEntity,
  reasonEntities,
  recordFeedback,
  sanitizeFtsQuery,
  scanDecay,
  searchFacts,
} from '../src/memory-os.mjs';
import { fabricBrief, fabricRecall, fabricWrite } from '../src/fabric.mjs';
import { initWiki, searchWiki, syncWiki, upsertWikiPage } from '../src/wiki-curator.mjs';
import {
  buildSurgicalContext,
  createSessionDeduplicator,
  isSocialCloser,
  reciprocalRankFusion,
} from '../src/context-injector.mjs';

const CLI_PATH = path.resolve('src', 'cli.mjs');
const SKILL_PATH = 'C:\\Users\\tharcio\\.gemini\\config\\skills\\graph-mem-archify\\SKILL.md';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'memos-test-'));
}

test('Layer 3: addFact deduplicates exact & near-duplicate facts and rejects empty input', () => {
  const tmp = makeTmpDir();
  try {
    assert.throws(() => addFact(tmp, { content: '   ' }), /non-empty/);

    const first = addFact(tmp, {
      content: 'Hono API server listens on port 4320 with SQLite WAL',
      category: 'project',
      entities: ['Hono', 'SQLite'],
      tags: ['runtime'],
    });
    assert.equal(first.status, 'added');
    assert.equal(first.trust_score, 0.5);

    const exactDup = addFact(tmp, {
      content: 'Hono API server listens on port 4320 with SQLite WAL',
    });
    assert.equal(exactDup.status, 'duplicate');
    assert.equal(exactDup.id, first.id);

    const nearDup = addFact(tmp, {
      content: 'Hono API server listens on port 4320 using SQLite WAL',
    });
    assert.equal(nearDup.status, 'duplicate');
    assert.equal(nearDup.id, first.id);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Layer 3: FTS5 search, punctuation resilience, probeEntity & reasonEntities increment retrieval_count', () => {
  const tmp = makeTmpDir();
  try {
    const f1 = addFact(tmp, {
      content: 'Qdrant vector DB uses named vectors with cosine distance',
      entities: ['Qdrant', 'Docker'],
      tags: ['vector'],
    });
    const f2 = addFact(tmp, {
      content: 'Docker Compose runs Redis 7 alpine container',
      entities: ['Docker', 'Redis'],
      tags: ['infra'],
    });

    // Edge-case punctuation must not throw FTS5 syntax errors
    assert.equal(sanitizeFtsQuery(':::---***'), null);
    const hits = searchFacts(tmp, 'Qdrant: "cosine" (vector)!');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, f1.id);
    assert.equal(hits[0].retrieval_count, 1);

    const probed = probeEntity(tmp, 'Docker');
    assert.equal(probed.length, 2);
    assert.ok(probed.every((r) => r.retrieval_count >= 1));

    const reasoned = reasonEntities(tmp, ['Qdrant', 'Docker']);
    assert.equal(reasoned.length, 1);
    assert.equal(reasoned[0].id, f1.id);
    assert.deepEqual(reasoned[0].matchedEntities, ['qdrant', 'docker']);
    assert.equal(reasoned[0].retrieval_count, 3);
    assert.notEqual(f2.id, f1.id);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Layer 3: Bayesian trust scoring, contradiction detection, and decay archival', () => {
  const tmp = makeTmpDir();
  try {
    assert.throws(() => recordFeedback(tmp, 9999, true), /not found/);

    const good = addFact(tmp, {
      content: 'Antigravity Dashboard runs Vite dev server on :5175',
      entities: ['Dashboard'],
    });
    const bad = addFact(tmp, {
      content: 'Antigravity Dashboard does not run on :5175',
      entities: ['Dashboard'],
    });

    const up = recordFeedback(tmp, good.id, true);
    assert.equal(up.helpful_count, 1);
    assert.equal(up.trust_score, computeBayesianTrust(1, 0));
    assert.ok(up.trust_score > 0.5);

    const down = recordFeedback(tmp, bad.id, false);
    assert.equal(down.unhelpful_count, 1);
    assert.equal(down.trust_score, computeBayesianTrust(0, 1));
    assert.ok(down.trust_score < 0.4);

    const conflicts = findContradictions(tmp);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].entity, 'dashboard');
    assert.equal(conflicts[0].reason, 'polarity_conflict');

    // Backdate both facts to 45 days ago; only low-trust `bad` should archive
    const oldIso = new Date(Date.now() - 45 * 86400 * 1000).toISOString();
    const db = openMemoryDb(tmp);
    try {
      db.prepare('UPDATE facts SET last_accessed_at = ?').run(oldIso);
    } finally {
      db.close();
    }

    const dry = scanDecay(tmp, { maxAgeDays: 30, dryRun: true });
    assert.equal(dry.archivedCount, 1);
    assert.deepEqual(dry.archivedIds, [bad.id]);

    const real = scanDecay(tmp, { maxAgeDays: 30, dryRun: false });
    assert.equal(real.archivedCount, 1);
    assert.deepEqual(real.archivedIds, [bad.id]);

    // Good fact remains active and searchable; bad fact is archived
    assert.equal(searchFacts(tmp, 'Vite dev server').length, 1);
    assert.equal(searchFacts(tmp, 'does not run').length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Layer 4: Fabric write, recall ranking, daily brief, and invalid type rejection', () => {
  const tmp = makeTmpDir();
  try {
    assert.throws(
      () => fabricWrite(tmp, { type: 'invalid_type', summary: 'x' }),
      /Invalid fabric type/
    );

    fabricWrite(tmp, {
      type: 'decision',
      summary: 'Adopted SQLite WAL + FTS5 instead of Qdrant Docker',
      entities: ['sqlite', 'memory-os'],
      status: 'completed',
    });
    fabricWrite(tmp, {
      type: 'task',
      summary: 'Wire incremental wiki sync into nightly runner',
      entities: ['wiki'],
      status: 'pending',
    });

    const recalled = fabricRecall(tmp, 'SQLite WAL');
    assert.equal(recalled.length, 1);
    assert.equal(recalled[0].type, 'decision');

    const brief = fabricBrief(tmp);
    assert.ok(brief.includes('Pending Tasks (1)'));
    assert.ok(brief.includes('Recent Decisions & Resolutions (1)'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Layer 6: Wiki curator SHA-256 incremental sync is idempotent and blocks path traversal', () => {
  const tmp = makeTmpDir();
  try {
    initWiki(tmp);
    assert.throws(
      () =>
        upsertWikiPage(tmp, {
          kind: 'entities',
          slug: '../evil',
          title: 'Evil',
          summary: 'Bad',
          content: 'Bad',
        }),
      /Invalid wiki slug/
    );

    upsertWikiPage(tmp, {
      kind: 'concepts',
      slug: 'ground-truth-hierarchy',
      title: 'Ground Truth Hierarchy',
      summary: 'Four-level priority ranking terminal and injected memory above assumptions.',
      content: 'Always verify against injected memory before running rediscovery tools.',
      tags: ['architecture', 'memory'],
      sources: ['layers/07-ground-truth.md'],
    });

    const s1 = syncWiki(tmp);
    assert.equal(s1.totalPages, 1);
    assert.equal(s1.changedPages.length, 1);
    const logAfterFirst = fs.readFileSync(path.join(tmp, '.memory-os', 'wiki', 'log.md'), 'utf8');

    const s2 = syncWiki(tmp);
    assert.equal(s2.totalPages, 1);
    assert.equal(s2.changedPages.length, 0);
    assert.equal(s2.skippedPages.length, 1);
    const logAfterSecond = fs.readFileSync(path.join(tmp, '.memory-os', 'wiki', 'log.md'), 'utf8');
    assert.equal(logAfterSecond, logAfterFirst, 'log.md must not grow when nothing changed');

    const hits = searchWiki(tmp, 'Ground Truth');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].slug, 'ground-truth-hierarchy');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Layer 5: Social Closer Gate, Hybrid RRF, and per-session deduplication', () => {
  const tmp = makeTmpDir();
  try {
    // Social closers skipped; short technical queries preserved
    for (const trivial of ['ok', 'valeu!', 'thanks', '👍', 'sim', 'hi']) {
      assert.equal(isSocialCloser(trivial), true, `Expected closer for ${trivial}`);
    }
    for (const tech of ['fix BM25', 'probe FTS5', 'SQL', 'v2', 'api?']) {
      assert.equal(isSocialCloser(tech), false, `Expected technical query allowed: ${tech}`);
    }

    addFact(tmp, {
      content: 'BM25 FTS5 query requires operator sanitization before MATCH',
      entities: ['fts5', 'bm25'],
    });
    fabricWrite(tmp, {
      type: 'resolution',
      summary: 'Fixed FTS5 MATCH crash using sanitizeFtsQuery',
      entities: ['fts5'],
    });
    upsertWikiPage(tmp, {
      kind: 'concepts',
      slug: 'fts5-sanitization',
      title: 'FTS5 Sanitization',
      summary: 'Wrap stripped unicode tokens in quotes joined by OR.',
      content: 'Prevents syntax errors on colons and dashes.',
      tags: ['memory'],
    });
    syncWiki(tmp);

    const skipped = buildSurgicalContext(tmp, 'valeu');
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.text, '');

    const deduper = createSessionDeduplicator();
    const turn1 = buildSurgicalContext(tmp, 'fix BM25 FTS5', { deduper, firstTurn: true });
    assert.equal(turn1.skipped, false);
    assert.ok(turn1.text.includes('[facts]'));
    assert.ok(turn1.text.includes('[fabric]'));
    assert.ok(turn1.text.includes('[wiki]'));

    // Turn 2 with same query should dedup already-injected items cleanly
    const turn2 = buildSurgicalContext(tmp, 'fix BM25 FTS5', { deduper, firstTurn: false });
    assert.equal(turn2.counts.facts, 0);
    assert.equal(turn2.counts.fabric, 0);
    assert.equal(turn2.counts.wiki, 0);

    // RRF merges duplicate keys with boosted score
    const fused = reciprocalRankFusion([
      [{ id: 1, name: 'a' }, { id: 2, name: 'b' }],
      [{ id: 2, name: 'b' }, { id: 3, name: 'c' }],
    ]);
    assert.equal(fused[0].id, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI E2E & SKILL.md budget check (<=140 chars, no BOM)', () => {
  const tmp = makeTmpDir();
  try {
    const addOut = execFileSync(
      'node',
      [CLI_PATH, 'fact', 'add', 'TJTO uses eproc', '--entities', 'tjto,eproc', '--root', tmp],
      { encoding: 'utf8' }
    );
    assert.equal(JSON.parse(addOut).status, 'added');

    const fbOut = execFileSync(
      'node',
      [CLI_PATH, 'fact', 'feedback', '1', '--helpful', '--root', tmp],
      { encoding: 'utf8' }
    );
    assert.ok(JSON.parse(fbOut).trust_score > 0.5);

    const fabOut = execFileSync(
      'node',
      [CLI_PATH, 'fabric', 'write', '--type', 'decision', '--summary', 'Verified CLI E2E', '--root', tmp],
      { encoding: 'utf8' }
    );
    assert.equal(JSON.parse(fabOut).type, 'decision');

    const syncOut = execFileSync('node', [CLI_PATH, 'wiki', 'sync', '--root', tmp], { encoding: 'utf8' });
    assert.equal(JSON.parse(syncOut).totalPages, 0);

    const injOut = execFileSync('node', [CLI_PATH, 'inject', 'eproc TJTO', '--root', tmp], { encoding: 'utf8' });
    assert.ok(injOut.includes('[facts]'));

    // Validate skill frontmatter constraints
    const skillRaw = fs.readFileSync(SKILL_PATH, 'utf8');
    assert.ok(!skillRaw.startsWith('\uFEFF'), 'SKILL.md must not have UTF-8 BOM');
    const descMatch = skillRaw.match(/^description:\s*(.+)$/m);
    assert.ok(descMatch, 'SKILL.md must have single-line description');
    const desc = JSON.parse(descMatch[1].trim());
    assert.ok(desc.length <= 140, `Description length ${desc.length} exceeds 140 chars`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Rule 11.1 negative/mutation check: Bayesian trust & social closer invariants fail on inverted logic', () => {
  const realScore = computeBayesianTrust(3, 0);
  const invertedScore = computeBayesianTrust(0, 3);
  assert.ok(realScore > 0.75 && invertedScore < 0.25);
  assert.notEqual(realScore, invertedScore);

  // Verify real mutation on source copy breaks tests (proving tests aren't vacuous)
  const tmp = makeTmpDir();
  try {
    fs.cpSync(path.resolve('src'), path.join(tmp, 'src'), { recursive: true });
    fs.cpSync(path.resolve('tests'), path.join(tmp, 'tests'), { recursive: true });
    const injFile = path.join(tmp, 'src', 'context-injector.mjs');
    const orig = fs.readFileSync(injFile, 'utf8');
    const mutated = orig.replace('if (SOCIAL_CLOSERS.has(normalized) || SOCIAL_CLOSERS.has(raw)) {\n    return true;\n  }', 'if (SOCIAL_CLOSERS.has(normalized) || SOCIAL_CLOSERS.has(raw)) {\n    return false;\n  }');
    assert.notEqual(mutated, orig, 'Mutation target must match');
    fs.writeFileSync(injFile, mutated, 'utf8');
    let failed = false;
    const cleanEnv = { ...process.env };
    for (const k of Object.keys(cleanEnv)) {
      if (k.startsWith('NODE_TEST')) delete cleanEnv[k];
    }
    try {
      execFileSync('node', ['--test', '--test-name-pattern=Layer 5', 'tests/memory-os.test.mjs'], {
        cwd: tmp,
        env: cleanEnv,
        stdio: 'pipe',
      });
    } catch {
      failed = true;
    }
    assert.equal(failed, true, 'Test suite MUST fail when Social Closer Gate is mutated');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
