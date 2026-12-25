import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { Brain } from '@uniqent/builder';
import { validateBundle, type Bundle } from '@uniqent/core';
import { CredentialScopeError, runConformance } from '@uniqent/adapter-sdk';
import {
  codexAdapter,
  CodexConfigError,
  EnvKeyConflictError,
  MissingCredentialError,
  UncapturableServerError,
} from '../src/index';

const META = {
  name: 'dev',
  displayName: 'Dev',
  version: '0.1.0',
  description: 'd',
  author: { name: 'me' },
  license: 'CC0-1.0',
  tags: [],
};
const AT = '2026-05-31T00:00:00.000Z';
const SKILL = '---\nname: triage\ndescription: Triage issues\n---\nTriage.\n';

/** Runs `body` in a fresh folder that is removed afterwards. */
async function inTmp(body: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'uniqent-codex-'));
  try {
    await body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
const mode = (root: string, path: string) => statSync(join(root, path)).mode & 0o777;

async function install(root: string, bundle: Bundle, resolved: Record<string, string>) {
  const plan = await codexAdapter.plan(bundle, { root });
  const result = await codexAdapter.apply(bundle, plan, resolved, { root });
  return { plan, notes: result.notes };
}

/** A stdio server whose env needs credential `ref`. */
function withStdio(b: Brain, id: string, ref: string): void {
  b.addMcpServer({
    id,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'server', '${HOME}/data'],
    env: { API_KEY: `\${credentialRef:${ref}}`, MODE: 'fast' },
    auth: { type: 'none' },
    tools: { include: ['search'] },
  });
  b.addCredential({
    ref,
    label: ref,
    type: 'envVar',
    consumedBy: [`mcp:${id}`],
    required: true,
  });
}

function withBearer(b: Brain, id: string, ref: string): void {
  b.addMcpServer({
    id,
    transport: 'streamable-http',
    url: `https://${id}.example.com/mcp`,
    auth: { type: 'bearer', credentialRef: ref },
    tools: { include: 'all' },
  });
  b.addCredential({ ref, label: ref, type: 'bearer', consumedBy: [`mcp:${id}`], required: true });
}

function fullBrain(): Brain {
  const b = Brain.create(META);
  b.setPersona('# Persona\nCodex agent.');
  b.setPolicies('Never push to main.');
  b.addMemory({ id: 'm1', kind: 'fact', text: 'Deploys on Fridays', createdAt: AT });
  b.addMemory({ id: 'e1', kind: 'episodic', text: 'Said hello', createdAt: AT });
  b.addSkill('triage', SKILL, { 'scripts/run.sh': new TextEncoder().encode('echo hi\n') });
  b.addMcpFromCatalog('github');
  withStdio(b, 'local', 'local_key');
  b.addChannelFromCatalog('telegram');
  b.addTask({
    id: 'daily',
    name: 'Daily',
    trigger: { type: 'schedule', cron: '0 9 * * *' },
    action: { kind: 'prompt', prompt: "Summarise yesterday's work" },
    enabled: true,
  });
  return b;
}

const RESOLVED = { github_pat: 'pat-value', local_key: 'local-value' };

describe('codexAdapter install', () => {
  it('merges into an existing $CODEX_HOME and puts each secret where Codex reads it', () =>
    inTmp(async (root) => {
      const config = '# mine\nmodel = "gpt" # keep\n\n[mcp_servers.own]\ncommand = "echo"\n';
      writeFileSync(join(root, 'config.toml'), config);
      writeFileSync(join(root, 'AGENTS.md'), 'My rules.\n');
      writeFileSync(join(root, '.env'), 'EXISTING=1\n');
      const { plan } = await install(root, fullBrain().toBundle(), RESOLVED);

      const agents = read(root, 'AGENTS.md');
      for (const text of ['My rules.', 'Codex agent.', 'Never push to main.', 'Deploys on Fridays'])
        expect(agents).toContain(text);
      expect(read(root, 'skills/triage/scripts/run.sh')).toBe('echo hi\n');

      const merged = read(root, 'config.toml');
      expect(merged.startsWith(config)).toBe(true);
      const servers = parse(merged).mcp_servers as Record<string, Record<string, unknown>>;
      expect(servers.github?.bearer_token_env_var).toBe('GITHUB_PAT');
      expect(servers.local).toMatchObject({
        env: { API_KEY: 'local-value', MODE: 'fast' },
        enabled_tools: ['search'],
      });
      expect((servers.local?.args as string[])[2]).toMatch(/^\/.*\/data$/); // ${HOME} expanded
      expect(merged).not.toContain('pat-value');
      expect(read(root, '.env')).toBe('EXISTING=1\nGITHUB_PAT=pat-value\n');
      expect([mode(root, 'config.toml'), mode(root, '.env')]).toEqual([0o600, 0o600]);

      expect(plan.requiresCredentials.sort()).toEqual(['github_pat', 'local_key']);
      const lossy = Object.fromEntries(plan.lossiness.map((l) => [l.component, l.issue]));
      expect(Object.keys(lossy)).toEqual(
        expect.arrayContaining(['channel:telegram', 'task:daily', 'episodic memory', 'memory']),
      );
      expect(lossy['task:daily']).toContain(`codex exec 'Summarise yesterday'\\''s work'`);
    }));

  it('passes the conformance contract', () =>
    inTmp(async (root) => {
      const result = await runConformance(codexAdapter, fullBrain().toBundle(), root);
      expect(result.checks.filter((c) => !c.pass)).toEqual([]);
    }));

  it('replaces only its own server on re-install, keeping neighbours and their comments', () =>
    inTmp(async (root) => {
      writeFileSync(
        join(root, 'config.toml'),
        '[mcp_servers.local]\ncommand = "old"\n\n[mcp_servers.local.env]\nA = "1"\n\n# about tui\n[tui]\nanimations = false\n',
      );
      const { plan } = await install(root, fullBrain().toBundle(), RESOLVED);
      const merged = read(root, 'config.toml');
      expect(merged.startsWith('# about tui\n[tui]\nanimations = false\n')).toBe(true);
      expect(merged).not.toContain('"old"');
      const issue = plan.lossiness.find((l) => l.component === 'mcp:local')?.issue;
      expect(issue).toContain('replaces your existing, different mcp_servers.local');

      const again = await install(root, fullBrain().toBundle(), RESOLVED);
      expect(read(root, 'config.toml')).toBe(merged);
      expect(again.plan.lossiness.map((l) => l.component)).not.toContain('mcp:local');
    }));

  it('refuses a config.toml it cannot parse or extend, leaving it untouched', () =>
    inTmp(async (root) => {
      for (const text of ['model = \n', 'mcp_servers = { own = { command = "echo" } }\n']) {
        writeFileSync(join(root, 'config.toml'), text);
        const attempt = install(root, fullBrain().toBundle(), RESOLVED);
        await expect(attempt).rejects.toThrow(CodexConfigError);
        expect(read(root, 'config.toml')).toBe(text);
      }
    }));

  it('writes to AGENTS.override.md when Codex would ignore AGENTS.md', () =>
    inTmp(async (root) => {
      writeFileSync(join(root, 'AGENTS.override.md'), 'Override.\n');
      const { plan, notes } = await install(root, fullBrain().toBundle(), RESOLVED);
      expect(read(root, 'AGENTS.override.md')).toContain('Codex agent.');
      expect(plan.writes.map((w) => w.path)).not.toContain('AGENTS.md');
      expect(notes.join('\n')).toContain('Codex ignores AGENTS.md');
    }));

  it('reports servers and skills Codex will not load, and asks for no credentials for them', () =>
    inTmp(async (root) => {
      const b = Brain.create(META);
      b.addSkill('bare', '---\nname: bare\n---\nNo description.\n');
      b.addSkill('triage', SKILL);
      b.addMcpServer({
        id: 'old',
        transport: 'sse',
        url: 'https://example.com/sse',
        auth: { type: 'bearer', credentialRef: 'old_token' },
        tools: { include: 'all' },
      });
      b.addCredential({
        ref: 'old_token',
        label: 'Old',
        type: 'bearer',
        consumedBy: ['mcp:old'],
        required: true,
      });
      mkdirSync(join(root, 'skills/mine/deep'), { recursive: true });
      writeFileSync(join(root, 'skills/mine/deep/SKILL.md'), SKILL);
      const plan = await codexAdapter.plan(b.toBundle(), { root });
      const lossy = Object.fromEntries(plan.lossiness.map((l) => [l.component, l.issue]));
      expect(lossy['mcp:old']).toContain('no SSE transport');
      expect(lossy['skill bare']).toContain('has a description');
      expect(lossy['skill triage']).toContain('skills/mine/deep/SKILL.md');
      expect(plan.requiresCredentials).toEqual([]);
      expect(plan.mcpRegistrations).toEqual([]);
    }));

  it('avoids .env names Codex drops, and refuses two credentials under one name', () =>
    inTmp(async (root) => {
      const b = Brain.create(META);
      withBearer(b, 'one', 'codex_token');
      await install(root, b.toBundle(), { codex_token: `it's "$x"` });
      expect(read(root, '.env')).toBe('UNIQENT_CODEX_TOKEN="it\'s \\"\\$x\\""\n');

      withBearer(b, 'two', 'a-b');
      withBearer(b, 'three', 'a_b');
      await expect(codexAdapter.plan(b.toBundle(), { root })).rejects.toThrow(EnvKeyConflictError);
    }));

  it('refuses missing or ungranted credentials', () =>
    inTmp(async (root) => {
      const bundle = fullBrain().toBundle();
      await expect(install(root, bundle, {})).rejects.toThrow(MissingCredentialError);

      // The builder attributes placeholder users to consumedBy, so hand-narrow the manifest.
      const ungranted = fullBrain().toBundle();
      const manifest = ungranted.manifest();
      ungranted.set(
        'uniqent.json',
        JSON.stringify({
          ...manifest,
          credentials: manifest.credentials.map((c) => ({ ...c, consumedBy: ['mcp:github'] })),
        }),
      );
      const plan = codexAdapter.plan(ungranted, { root });
      await expect(plan).rejects.toThrow(CredentialScopeError);
    }));
});

describe('codexAdapter export', () => {
  it('captures instructions, skills and servers with requirements instead of secret values', () =>
    inTmp(async (root) => {
      writeFileSync(join(root, 'AGENTS.md'), 'My rules.\n');
      await install(root, fullBrain().toBundle(), RESOLVED);
      const bundle = await codexAdapter.export({ root });

      expect(validateBundle(bundle).ok).toBe(true);
      expect(bundle.persona()).toContain('My rules.');
      expect(bundle.persona()).toContain('Codex agent.');
      expect(bundle.persona()).not.toContain('uniqent:begin');
      expect(bundle.list()).toContain('skills/triage/scripts/run.sh');
      const servers = Object.fromEntries(bundle.mcpServers().map((s) => [s.id, s]));
      expect(servers.github?.auth).toEqual({ type: 'bearer', credentialRef: 'github_pat' });
      expect(servers.local?.env).toEqual({
        API_KEY: '${credentialRef:local_api_key}',
        MODE: 'fast',
      });
      const everything = bundle.entries().map(([, bytes]) => new TextDecoder().decode(bytes));
      expect(everything.join('\n')).not.toMatch(/pat-value|local-value/);
    }));

  it('refuses a server whose settings a bundle cannot hold', () =>
    inTmp(async (root) => {
      for (const setting of ['cwd = "/srv"', 'disabled_tools = ["rm"]']) {
        writeFileSync(join(root, 'config.toml'), `[mcp_servers.x]\ncommand = "a"\n${setting}\n`);
        await expect(codexAdapter.export({ root })).rejects.toThrow(UncapturableServerError);
      }
    }));
});
