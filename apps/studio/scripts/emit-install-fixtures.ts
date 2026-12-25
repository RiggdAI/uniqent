import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeCodePure } from '@uniqent/adapter-claude-code/pure';
import { hermesPure } from '@uniqent/adapter-hermes/pure';
import { openClawPure } from '@uniqent/adapter-openclaw/pure';
import { codexPure } from '@uniqent/adapter-codex/pure';
import {
  gatherInputs,
  nodeContext,
  readFromDisk,
  type FindRef,
  type InputRequest,
  type PureAdapter,
  type ReadFn,
} from '@uniqent/adapter-sdk';
import { Brain } from '@uniqent/builder';
import { pack, unpack, type Bundle } from '@uniqent/core';
import { run, type CliIo } from '@uniqent/cli';

export type FixtureTarget = 'claude-code' | 'hermes' | 'openclaw' | 'codex';

/** One target's golden install/capture, all paths POSIX and relative to the install root. */
export interface InstallFixture {
  target: FixtureTarget;
  /** Files present before the install (path → UTF-8 text). Seeds exercise every merge path. */
  seed: Record<string, string>;
  /** Dummy credential values passed as `--cred ref=value` (not secret-shaped). */
  credentials: Record<string, string>;
  /** Every file after `uniqent install` (path → bytes, and whether its mode is owner-only). */
  tree: Record<string, { bytesBase64: string; ownerOnly: boolean }>;
  /** What the pure adapter asked to read (root-relative) and the bytes it got, on the seed. */
  inputs: {
    files: string[];
    finds: Array<Omit<FindRef, 'root'>>;
    read: Record<string, string>; // path → base64
  };
  /** The pure translate's writes for the seed + credentials — exactly what Studio hands to write_outputs. */
  writes: Array<{ path: string; bytesBase64: string; mode: number | null }>;
  /** `uniqent export --from <target>` of that tree: bundle path → base64 bytes. */
  captured: Record<string, string>;
}

const CREATED_AT = '2026-05-31T00:00:00.000Z';

/** Deterministic brain that touches every component the adapters translate. */
export function fixtureBundle(): Bundle {
  const brain = Brain.create({
    name: 'parity-brain',
    displayName: 'Parity Brain',
    version: '0.1.0',
    description: 'Install parity fixture',
    author: { name: 'fixture' },
    license: 'CC0-1.0',
    tags: [],
  });
  brain.setPersona('# Persona\n\nA precise, friendly assistant.\n');
  brain.setPolicies('# Policies\n\nNever guess.\n');
  brain.setProfile({ name: 'Ada', role: 'Lead' });
  brain.addMemory({
    id: 'f1',
    kind: 'fact',
    text: 'Prefers TypeScript',
    createdAt: CREATED_AT,
    importance: 1,
  });
  brain.addMemory({
    id: 'f2',
    kind: 'fact',
    text: 'Deploys on Fridays',
    createdAt: CREATED_AT,
    importance: 0.5,
  });
  brain.addMemory({
    id: 'f3',
    kind: 'fact',
    text: 'Likes terse answers',
    createdAt: CREATED_AT,
    importance: 0,
  });
  brain.addMemory({
    id: 'e1',
    kind: 'episodic',
    text: 'Said hello on day one',
    createdAt: CREATED_AT,
  });
  brain.addSkill(
    'triage',
    '---\nname: triage\ndescription: Triage incoming issues\n---\nTriage issues.\n',
    { 'assets/logo.bin': new Uint8Array([0, 255, 1, 128]) },
  );
  brain.addMcpFromCatalog('github');
  brain.addChannelFromCatalog('telegram');
  brain.addTask({
    id: 'daily',
    name: 'Daily briefing',
    trigger: { type: 'schedule', cron: '0 9 * * *' },
    action: { kind: 'prompt', prompt: 'Summarise yesterday.' },
    enabled: true,
  });
  return brain.toBundle();
}

const SEEDS: Record<FixtureTarget, Record<string, string>> = {
  'claude-code': {
    'AGENTS.md': '# My agents\n\nUser-written text.\n',
    'CLAUDE.md': '# Claude\n\nUser-written claude notes.\n',
    '.mcp.json':
      JSON.stringify({ mcpServers: { other: { command: 'echo', args: ['hi'] } } }, null, 2) + '\n',
  },
  hermes: {
    'config.yaml': '# keep this comment\nmodel: some-model\n',
    '.env': 'EXISTING=1\n',
    'memories/MEMORY.md': 'First existing entry\n§\nSecond existing entry\n',
    'SOUL.md': 'User soul text.\n',
  },
  openclaw: {
    'openclaw.json': '{\n  // keep this comment\n  gateway: { port: 18789 },\n}\n',
    '.env': 'EXISTING=1\n',
    'workspace/SOUL.md': 'User soul text.\n',
  },
  codex: {
    'config.toml': '# keep this comment\nmodel = "some-model"\n',
    '.env': 'EXISTING=1\n',
    'AGENTS.md': '# My agents\n\nUser-written text.\n',
  },
};

const PURE: Record<FixtureTarget, PureAdapter> = {
  'claude-code': claudeCodePure,
  hermes: hermesPure,
  openclaw: openClawPure,
  codex: codexPure,
};

const toPosix = (p: string): string => p.split(sep).join('/');

async function listFiles(root: string, dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) =>
      e.isDirectory()
        ? listFiles(root, join(dir, e.name))
        : [toPosix(relative(root, join(dir, e.name)))],
    ),
  );
  return nested.flat().sort();
}

/** Write `seed` (path → UTF-8 text) under `root`. */
export async function writeSeed(root: string, seed: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(seed)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

/** Every file under `root`: bytes and whether its mode is owner-only. */
export async function snapshot(root: string): Promise<InstallFixture['tree']> {
  const entries = await Promise.all(
    (await listFiles(root, root)).map(async (path) => {
      const abs = join(root, path);
      const [bytes, st] = await Promise.all([readFile(abs), stat(abs)]);
      return [
        path,
        { bytesBase64: bytes.toString('base64'), ownerOnly: (st.mode & 0o077) === 0 },
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/** `abs` relative to `root`; throws if it lies elsewhere (the fixture is single-root by construction). */
function underRoot(root: string, abs: string): string {
  if (!abs.startsWith(`${root}/`))
    throw new Error(
      `"${abs}" lies outside the install root "${root}"; the fixture must be single-root`,
    );
  return abs.slice(root.length + 1);
}

/** Throws unless `refRoot` is the install root (the fixture is single-root by construction). */
function assertRoot(root: string, refRoot: string, path: string): void {
  if (refRoot !== root)
    throw new Error(
      `"${path}" is under "${refRoot}", not the install root "${root}"; the fixture must be single-root`,
    );
}

/**
 * Studio's install path on the seeded `root`: gather the pure adapter's inputs (recording every
 * request), then translate with `credentials`. Returns the root-relative reads and writes.
 */
async function pureTranslation(
  pure: PureAdapter,
  bundle: Bundle,
  root: string,
  credentials: Record<string, string>,
): Promise<Pick<InstallFixture, 'inputs' | 'writes'>> {
  const ctx = nodeContext(root);
  const requests: InputRequest[] = [];
  const recording: ReadFn = (request) => {
    requests.push(request);
    return readFromDisk(request);
  };
  const read = await gatherInputs((r, asked) => pure.inputs(bundle, r, ctx, asked), recording);
  const { writes } = pure.translate(bundle, read, credentials, ctx);
  const files = requests.flatMap((r) => r.files);
  const finds = requests.flatMap((r) => r.finds);
  files.forEach((f) => assertRoot(ctx.root, f.root, f.path));
  finds.forEach((f) => assertRoot(ctx.root, f.root, f.dir));
  writes.forEach((w) => assertRoot(ctx.root, w.root, w.path));
  return {
    inputs: {
      files: files.map((f) => f.path),
      finds: finds.map(({ root: _root, ...find }) => find),
      read: Object.fromEntries(
        [...read]
          .map(([abs, bytes]) => [underRoot(ctx.root, abs), Buffer.from(bytes).toString('base64')])
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    },
    writes: writes.map((w) => ({
      path: w.path,
      bytesBase64: Buffer.from(w.bytes).toString('base64'),
      mode: w.mode,
    })),
  };
}

/** Install the fixture bundle into a seeded sandbox via the real CLI, then capture it back. */
export async function buildInstallFixture(target: FixtureTarget): Promise<InstallFixture> {
  const base = await mkdtemp(join(tmpdir(), `uniqent-fixture-${target}-`));
  try {
    const root = join(base, 'root');
    const seed = SEEDS[target];
    await writeSeed(root, seed);
    const bundleFile = join(base, 'parity.uniqent');
    const capturedFile = join(base, 'captured.uniqent');
    const bundleBytes = await pack(fixtureBundle());
    await writeFile(bundleFile, bundleBytes);

    const lines: string[] = [];
    const io: CliIo = { log: (m) => lines.push(m), error: (m) => lines.push(m) };
    const credentials = Object.fromEntries(
      fixtureBundle()
        .manifest()
        .credentials.map((c) => [c.ref, `test-${c.ref}`]),
    );
    // Studio's path, on the untouched seed: the pure translate only reads, the CLI writes after.
    const { inputs, writes } = await pureTranslation(
      PURE[target],
      await unpack(bundleBytes),
      root,
      credentials,
    );
    const credArgs = Object.entries(credentials).flatMap(([ref, v]) => ['--cred', `${ref}=${v}`]);
    const installCode = await run(
      [
        'install',
        bundleFile,
        '--target',
        target,
        '--root',
        root,
        '--allow-unsigned',
        '--yes',
        ...credArgs,
      ],
      io,
    );
    if (installCode !== 0)
      throw new Error(`uniqent install --target ${target} failed:\n${lines.join('\n')}`);
    const tree = await snapshot(root);

    const exportCode = await run(
      ['export', '--from', target, '--root', root, '--out', capturedFile],
      io,
    );
    if (exportCode !== 0)
      throw new Error(`uniqent export --from ${target} failed:\n${lines.join('\n')}`);
    const capturedBundle = await unpack(new Uint8Array(await readFile(capturedFile)));
    const captured = Object.fromEntries(
      capturedBundle
        .entries()
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]),
    );
    return { target, seed, credentials, tree, inputs, writes, captured };
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

// Only run when executed directly (not when imported by tests).
const selfPath = fileURLToPath(import.meta.url);
const isMain = process.argv[1] != null && resolve(process.argv[1]) === resolve(selfPath);

if (isMain) {
  const out = join(dirname(selfPath), '..', 'fixtures', 'install');
  await mkdir(out, { recursive: true });
  for (const target of ['claude-code', 'hermes', 'openclaw', 'codex'] as const) {
    const fixture = await buildInstallFixture(target);
    await writeFile(join(out, `${target}.json`), JSON.stringify(fixture, null, 2) + '\n');
  }
  console.log('install fixtures written to', out);
}
