import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendOfflineMemory,
  initOfflineQueue,
  listOfflineQueue,
  parseOfflineQueue,
  replayOfflineQueue,
} from '../src/offline-queue.mjs';
import { searchFacts } from '../src/memory-os.mjs';
import { persistToClaudeMem } from '../src/memory-bridge.mjs';

const CLI_PATH = path.resolve('src', 'cli.mjs');

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gma-queue-'));
}

test('initOfflineQueue creates template once and never overwrites existing entries', () => {
  const tmp = makeTmpDir();
  try {
    const first = initOfflineQueue(tmp);
    assert.equal(first.created, true);
    assert.ok(fs.existsSync(first.filePath));

    appendOfflineMemory(tmp, {
      project: 'DemoRepo',
      title: 'Preserve SQLite WAL mode',
      text: 'Keep WAL enabled for concurrent agent reads.',
      now: new Date('2026-12-29T12:00:00Z'),
    });

    const second = initOfflineQueue(tmp);
    assert.equal(second.created, false);
    const listed = listOfflineQueue(tmp);
    assert.equal(listed.total, 1);
    assert.equal(listed.entries[0].title, 'Preserve SQLite WAL mode');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('appendOfflineMemory assigns sequential IDs and preserves multiline blocks and metadata', () => {
  const tmp = makeTmpDir();
  try {
    const d = new Date('2026-12-29T15:30:00Z');
    const a = appendOfflineMemory(tmp, {
      project: 'RouterCore',
      title: 'Round-robin failover policy',
      text: 'Line one decision.\nLine two rationale.',
      metadata: { source: 'session-test', ref: 'adr-01' },
      now: d,
    });
    const b = appendOfflineMemory(tmp, {
      project: 'RouterCore',
      title: 'Cooldown backoff rule',
      text: 'Back off exponentially after HTTP 429.',
      status: 'verificar_duplicidade',
      now: d,
    });

    assert.equal(a.id, 'MEM-20261229-01');
    assert.equal(b.id, 'MEM-20261229-02');
    const entries = parseOfflineQueue(fs.readFileSync(a.filePath, 'utf8'));
    assert.equal(entries.length, 2);
    assert.equal(entries[0].metadata.ref, 'adr-01');
    assert.equal(entries[0].text, 'Line one decision.\nLine two rationale.');
    assert.equal(entries[1].status, 'verificar_duplicidade');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SecurityGuard rejects API keys, OAuth tokens, private keys, and CPF before writing', () => {
  const tmp = makeTmpDir();
  try {
    const badPayloads = [
      { title: 'Leak Google', text: `key ${'AIza'}SyDUMMYKEY12345678901234567890` },
      { title: 'Leak NVIDIA', text: `token ${'nvapi'}-abc123def456` },
      { title: 'Leak OpenRouter', text: `key ${'sk-or'}-v1-abcdefghijkl123456` },
      { title: 'Leak CPF', text: `user cpf ${'123'}.${'456'}.${'789'}-00` },
    ];
    for (const p of badPayloads) {
      assert.throws(
        () => appendOfflineMemory(tmp, { project: 'SecTest', title: p.title, text: p.text }),
        /SecurityGuard/
      );
    }
    assert.equal(listOfflineQueue(tmp).exists, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('replayOfflineQueue syncs, deduplicates, defers on 429, and supports localOnly', async () => {
  const tmp = makeTmpDir();
  try {
    appendOfflineMemory(tmp, {
      project: 'Demo',
      title: 'Unique architectural decision',
      text: 'Use pure domain helpers with zero cycles.',
      now: new Date('2026-12-29T10:00:00Z'),
    });
    appendOfflineMemory(tmp, {
      project: 'Demo',
      title: 'Already stored remote decision',
      text: 'Should not be duplicated on replay.',
      status: 'verificar_duplicidade',
      now: new Date('2026-12-29T10:01:00Z'),
    });

    const postCalls = [];
    const mockFetch = async (url, opts) => {
      if (opts.method === 'GET') {
        const isDup = String(url).includes('Already');
        return new Response(
          JSON.stringify(isDup ? [{ id: 901, title: 'Already stored remote decision' }] : []),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      postCalls.push({ url, body: JSON.parse(opts.body) });
      return new Response(JSON.stringify({ id: 777 }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res1 = await replayOfflineQueue(tmp, {
      baseUrl: 'http://127.0.0.1:37777',
      fetchImpl: mockFetch,
      now: new Date('2026-12-29T11:00:00Z'),
    });
    assert.equal(res1.synced, 1);
    assert.equal(res1.deduplicated, 1);
    assert.equal(res1.deferred, 0);
    assert.equal(postCalls.length, 1);
    assert.equal(postCalls[0].body.metadata.buffer_id, 'MEM-20261229-01');

    const after1 = listOfflineQueue(tmp);
    assert.equal(after1.pending, 0);
    assert.equal(after1.synced, 2);
    assert.match(after1.entries[1].sync_result, /duplicata evitada/);

    // HTTP 429 must defer and keep status pendente
    appendOfflineMemory(tmp, {
      project: 'Demo',
      title: 'Rate limited entry',
      text: 'Must stay pending during 429.',
      now: new Date('2026-12-29T12:00:00Z'),
    });
    const rateLimitedFetch = async (_url, opts) =>
      opts.method === 'GET'
        ? new Response('[]', { status: 200 })
        : new Response('rate limited', { status: 429 });

    const res429 = await replayOfflineQueue(tmp, { baseUrl: 'http://127.0.0.1:37777', fetchImpl: rateLimitedFetch });
    assert.equal(res429.deferred, 1);
    assert.equal(res429.synced, 0);
    assert.equal(listOfflineQueue(tmp, { status: 'pending' }).entries.length, 1);

    // localOnly writes to SQLite FTS5 + Fabric and marks sincronizado
    const resLocal = await replayOfflineQueue(tmp, { localOnly: true, now: new Date('2026-12-29T13:00:00Z') });
    assert.equal(resLocal.synced, 1);
    assert.equal(listOfflineQueue(tmp, { status: 'pending' }).pending, 0);
    const hits = searchFacts(tmp, 'Rate limited entry');
    assert.equal(hits.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('persistToClaudeMem queues digest when fallbackToQueue is true and daemon is offline', async () => {
  const tmp = makeTmpDir();
  try {
    const out = await persistToClaudeMem(
      tmp,
      { title: 'graphify_ast_Demo', markdown: '# Demo AST digest' },
      { port: 1, pushRemote: true, fallbackToQueue: true }
    );
    assert.equal(out.daemonStatus, 'offline');
    assert.match(out.queuedId, /^MEM-\d{8}-01$/);
    assert.equal(listOfflineQueue(tmp).pending, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI queue E2E: init, add, list, replay --local-only', () => {
  const tmp = makeTmpDir();
  try {
    const initOut = JSON.parse(execFileSync('node', [CLI_PATH, 'queue', 'init', '--root', tmp], { encoding: 'utf8' }));
    assert.equal(initOut.created, true);

    const addOut = JSON.parse(
      execFileSync(
        'node',
        [
          CLI_PATH,
          'queue',
          'add',
          '--project',
          'CliDemo',
          '--title',
          'Zero-loss memory buffer',
          '--text',
          'Queued cleanly through CLI',
          '--root',
          tmp,
        ],
        { encoding: 'utf8' }
      )
    );
    assert.match(addOut.id, /^MEM-\d{8}-01$/);

    const listOut = JSON.parse(execFileSync('node', [CLI_PATH, 'queue', 'list', '--status', 'pending', '--root', tmp], { encoding: 'utf8' }));
    assert.equal(listOut.pending, 1);

    const repOut = JSON.parse(execFileSync('node', [CLI_PATH, 'queue', 'replay', '--local-only', '--root', tmp], { encoding: 'utf8' }));
    assert.equal(repOut.synced, 1);
    assert.equal(listOfflineQueue(tmp).pending, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
