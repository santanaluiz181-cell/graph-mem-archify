#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { buildGraph } from './indexer.mjs';
import { distillGraphForMemory, persistToClaudeMem } from './memory-bridge.mjs';
import { generateArchifyHtml } from './archify-diagram.mjs';
import {
  addFact,
  findContradictions,
  probeEntity,
  reasonEntities,
  recordFeedback,
  scanDecay,
  searchFacts,
} from './memory-os.mjs';
import { fabricBrief, fabricRecall, fabricWrite } from './fabric.mjs';
import { initWiki, searchWiki, syncWiki, upsertWikiPage } from './wiki-curator.mjs';
import { buildSurgicalContext } from './context-injector.mjs';
import {
  appendOfflineMemory,
  initOfflineQueue,
  listOfflineQueue,
  replayOfflineQueue,
} from './offline-queue.mjs';

const SUBCOMMANDS = new Set(['fact', 'fabric', 'wiki', 'inject', 'queue']);

export function parseCliArgs(argv) {
  const args = argv.slice(2);
  let targetDir = process.cwd();
  let projectName = null;
  let diagramOut = null;
  let pushRemote = true;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--project' && args[i + 1]) {
      projectName = args[++i];
    } else if (arg === '--out' && args[i + 1]) {
      diagramOut = args[++i];
    } else if (arg === '--no-remote') {
      pushRemote = false;
    } else if (!arg.startsWith('--')) {
      targetDir = arg;
    }
  }

  const resolvedRoot = path.resolve(targetDir);
  return {
    resolvedRoot,
    projectName: projectName || path.basename(resolvedRoot),
    diagramOut: diagramOut ? path.resolve(diagramOut) : path.join(resolvedRoot, '.archify', 'architecture.html'),
    pushRemote,
  };
}

function parseFlags(tokens) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = tokens[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(tok);
    }
  }
  return { flags, pos };
}

function splitCsv(val) {
  if (!val || typeof val !== 'string') return [];
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function runMemorySubcommand(argv) {
  const [, , cmd, ...rest] = argv;
  const { flags, pos } = parseFlags(rest);
  const rootDir = path.resolve(typeof flags.root === 'string' ? flags.root : process.cwd());

  if (cmd === 'fact') {
    const [action, ...args] = pos;
    if (action === 'add') {
      const content = args.join(' ').trim();
      const out = addFact(rootDir, {
        content,
        category: typeof flags.category === 'string' ? flags.category : 'general',
        entities: splitCsv(flags.entities),
        tags: splitCsv(flags.tags),
      });
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'search') {
      const query = args.join(' ').trim();
      const limit = flags.limit ? Number(flags.limit) : 5;
      const out = searchFacts(rootDir, query, { limit });
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'probe') {
      const entity = args.join(' ').trim();
      const out = probeEntity(rootDir, entity);
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'reason') {
      const entities = splitCsv(args.join(','));
      const out = reasonEntities(rootDir, entities);
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'feedback') {
      const id = Number(args[0]);
      if (flags.helpful && flags.unhelpful) {
        throw new Error('Specify either --helpful or --unhelpful, not both');
      }
      if (!flags.helpful && !flags.unhelpful) {
        throw new Error('Specify --helpful or --unhelpful');
      }
      const out = recordFeedback(rootDir, id, Boolean(flags.helpful));
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'contradict') {
      const out = findContradictions(rootDir);
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'decay') {
      const maxAgeDays = flags.days ? Number(flags.days) : 30;
      const out = scanDecay(rootDir, { maxAgeDays, dryRun: Boolean(flags['dry-run']) });
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    throw new Error(`Unknown fact action "${action}"`);
  }

  if (cmd === 'fabric') {
    const [action, ...args] = pos;
    if (action === 'write') {
      const out = fabricWrite(rootDir, {
        type: typeof flags.type === 'string' ? flags.type : 'note',
        summary: typeof flags.summary === 'string' ? flags.summary : args.join(' '),
        context: typeof flags.context === 'string' ? flags.context : '',
        action: typeof flags.action === 'string' ? flags.action : '',
        outcome: typeof flags.outcome === 'string' ? flags.outcome : '',
        entities: splitCsv(flags.entities),
        status: typeof flags.status === 'string' ? flags.status : 'completed',
      });
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'recall') {
      const query = args.join(' ').trim();
      const limit = flags.limit ? Number(flags.limit) : 5;
      const out = fabricRecall(rootDir, query, { limit });
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'brief') {
      const out = fabricBrief(rootDir);
      console.log(out);
      return out;
    }
    throw new Error(`Unknown fabric action "${action}"`);
  }

  if (cmd === 'wiki') {
    const [action, ...args] = pos;
    if (action === 'init') {
      const out = initWiki(rootDir);
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'upsert') {
      const out = upsertWikiPage(rootDir, {
        kind: typeof flags.kind === 'string' ? flags.kind : 'entities',
        slug: typeof flags.slug === 'string' ? flags.slug : '',
        title: typeof flags.title === 'string' ? flags.title : '',
        summary: typeof flags.summary === 'string' ? flags.summary : '',
        content: typeof flags.content === 'string' ? flags.content : '',
        tags: splitCsv(flags.tags),
        sources: splitCsv(flags.sources),
      });
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'sync') {
      const out = syncWiki(rootDir);
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'search') {
      const query = args.join(' ').trim();
      const limit = flags.limit ? Number(flags.limit) : 3;
      const out = searchWiki(rootDir, query, { limit });
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    throw new Error(`Unknown wiki action "${action}"`);
  }

  if (cmd === 'inject') {
    const query = pos.join(' ').trim();
    const out = buildSurgicalContext(rootDir, query, {
      firstTurn: !flags['turn-n'],
    });
    console.log(out.text || `[skipped: ${out.reason || 'empty'}]`);
    return out;
  }

  if (cmd === 'queue') {
    const [action] = pos;
    const filePath = typeof flags.file === 'string' ? flags.file : undefined;
    if (action === 'init') {
      const out = initOfflineQueue(rootDir, { filePath });
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'add') {
      let metadata = {};
      if (typeof flags.metadata === 'string' && flags.metadata.trim()) {
        metadata = JSON.parse(flags.metadata);
      }
      const out = appendOfflineMemory(rootDir, {
        project: typeof flags.project === 'string' ? flags.project : path.basename(rootDir),
        title: typeof flags.title === 'string' ? flags.title : '',
        text: typeof flags.text === 'string' ? flags.text : '',
        metadata,
        status: typeof flags.status === 'string' ? flags.status : 'pendente',
        filePath,
      });
      console.log(JSON.stringify(out));
      return out;
    }
    if (action === 'list') {
      const out = listOfflineQueue(rootDir, {
        status: typeof flags.status === 'string' ? flags.status : 'all',
        filePath,
      });
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    if (action === 'replay') {
      const out = await replayOfflineQueue(rootDir, {
        filePath,
        port: flags.port ? Number(flags.port) : 37777,
        baseUrl: typeof flags.url === 'string' ? flags.url : undefined,
        localOnly: Boolean(flags['local-only']),
        dryRun: Boolean(flags['dry-run']),
      });
      console.log(JSON.stringify(out, null, 2));
      return out;
    }
    throw new Error(`Unknown queue action "${action}"`);
  }

  throw new Error(`Unknown subcommand "${cmd}"`);
}

export async function runPipeline(options) {
  const graph = buildGraph(options.resolvedRoot);
  const graphPath = path.join(options.resolvedRoot, '.graphify.json');
  fs.writeFileSync(graphPath, JSON.stringify(graph, null, 2), 'utf8');

  const digest = distillGraphForMemory(graph, options.projectName);
  const { mdPath, daemonStatus } = await persistToClaudeMem(options.resolvedRoot, digest, {
    pushRemote: options.pushRemote,
  });

  const html = generateArchifyHtml(graph, digest, options.projectName);
  fs.mkdirSync(path.dirname(options.diagramOut), { recursive: true });
  fs.writeFileSync(options.diagramOut, html, 'utf8');

  return {
    graph,
    digest,
    graphPath,
    mdPath,
    daemonStatus,
    diagramPath: options.diagramOut,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isMain) {
  const maybeCmd = process.argv[2];
  if (maybeCmd && SUBCOMMANDS.has(maybeCmd) && !fs.existsSync(path.resolve(maybeCmd))) {
    runMemorySubcommand(process.argv).catch((err) => {
      console.error(`[Graph-Mem-Archify ERROR] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
  } else {
    const opts = parseCliArgs(process.argv);
    runPipeline(opts)
      .then((res) => {
        console.log(`[Graph-Mem-Archify] Indexed ${res.graph.stats.totalFilesIndexed} files (${res.graph.stats.resolvedLocalEdges} local links)`);
        console.log(`[Graph-Mem-Archify] Token Savings: ${res.digest.metrics.savingsPct}% (${res.digest.metrics.digestTokensEst} vs ${res.digest.metrics.rawTokensEst} est. tokens)`);
        console.log(`[Graph-Mem-Archify] Memory Digest: ${res.mdPath} (claude-mem daemon: ${res.daemonStatus})`);
        console.log(`[Graph-Mem-Archify] Interactive Diagram: ${res.diagramPath}`);
      })
      .catch((err) => {
        console.error(`[Graph-Mem-Archify ERROR] ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      });
  }
}
