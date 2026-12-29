import { describe, it, expect } from 'vitest';
import { Brain } from '@uniqent/builder';
import type { Bundle } from '@uniqent/core';
import { gatherInputs, joinPath, PathEscapeError, type ReadFiles } from '@uniqent/adapter-sdk/pure';
import { AgentSelectionError, openClawPure } from '../src/pure';

const META = {
  name: 'dev',
  displayName: 'Dev',
  version: '0.1.0',
  description: 'd',
  author: { name: 'me' },
  license: 'CC0-1.0',
  tags: [],
};

function makeBundle() {
  const b = Brain.create(META);
  b.setPersona('# Persona\nClaw agent.');
  b.addMcpFromCatalog('github');
  b.addSkill('triage', '---\nname: triage\n---\nTriage.\n');
  b.addChannelFromCatalog('telegram');
  b.addMemory({ id: 'f1', kind: 'fact', text: 'a fact', createdAt: '2026-05-31T00:00:00.000Z' });
  return b.toBundle();
}

const bundle = makeBundle();
const resolved = { github_pat: 'ghp_demo000111222333444', telegram_bot_token: 'bot:secrettoken' };
const ctx = { root: '/s', home: '/home/u', cwd: '/work' };
const enc = new TextEncoder();
const config = (workspace: string) =>
  enc.encode(JSON.stringify({ agents: { defaults: { workspace } } }));
/** openclaw.json already asked for (round 2 onwards). */
const configAsked: ReadonlySet<string> = new Set(['/s/openclaw.json']);

/** Settle `inputs()` against an in-memory disk. */
function gather(disk: Map<string, Uint8Array>): Promise<ReadFiles> {
  return gatherInputs(
    (r, asked) => openClawPure.inputs(bundle, r, ctx, asked),
    async (req) =>
      new Map(
        req.files.flatMap((f) => {
          const v = disk.get(joinPath(f.root, f.path));
          return v ? [[joinPath(f.root, f.path), v] as const] : [];
        }),
      ),
  );
}

describe('openClawPure (no disk)', () => {
  it('needs openclaw.json before it knows the workspace (two rounds)', async () => {
    const disk = new Map([['/s/openclaw.json', config('~/clawd')]]);
    const rounds: string[][] = [];
    const read = await gatherInputs(
      (r, asked) => openClawPure.inputs(bundle, r, ctx, asked),
      async (req) => {
        rounds.push(req.files.map((f) => `${f.root}|${f.path}`));
        return new Map(
          req.files.flatMap((f) => {
            const v = disk.get(joinPath(f.root, f.path));
            return v ? [[joinPath(f.root, f.path), v] as const] : [];
          }),
        );
      },
    );
    expect(rounds[0]).toEqual(['/s|openclaw.json', '/s|.env']);
    expect(rounds[1]).toContain('/home/u/clawd|SOUL.md');
    expect(rounds.flat().filter((f) => f.startsWith('/s|workspace/'))).toEqual([]);
    const t = openClawPure.translate(bundle, read, resolved, ctx);
    expect(t.writes.find((w) => w.path === 'SOUL.md')?.root).toBe('/home/u/clawd');
    expect(t.writes.find((w) => w.path === '.env')).toMatchObject({ root: '/s', mode: 0o600 });
  });

  it('roots the default workspace at the state dir once openclaw.json is known absent', () => {
    const files = openClawPure.inputs(bundle, new Map(), ctx, configAsked).files;
    expect(files).toContainEqual({ root: '/s', path: 'workspace/SOUL.md' });
    expect(files).toContainEqual({ root: '/s', path: 'workspace/skills/triage/SKILL.md' });
  });

  it('resolves a relative configured workspace against the cwd', () => {
    const read = new Map([['/s/openclaw.json', config('ws/../claw')]]);
    expect(openClawPure.inputs(bundle, read, ctx, configAsked).files).toContainEqual({
      root: '/work/claw',
      path: 'MEMORY.md',
    });
  });

  it('expands ~//x under the home dir, like OpenClaw', () => {
    const read = new Map([['/s/openclaw.json', config('~//clawd')]]);
    expect(openClawPure.inputs(bundle, read, ctx, configAsked).files).toContainEqual({
      root: '/home/u/clawd',
      path: 'SOUL.md',
    });
  });

  it('refuses a hostile skill path into a workspace outside the state dir', () => {
    const evil = 'skills/../../escape.md';
    const hostile = Object.assign(Object.create(bundle) as Bundle, {
      list: () => [...bundle.list(), evil],
    });
    const read = new Map([['/s/openclaw.json', config('/elsewhere/claw')]]);
    expect(() => openClawPure.inputs(hostile, read, ctx, configAsked)).toThrow(PathEscapeError);
  });

  it('reports replacing an existing, different skill file', async () => {
    const skill = bundle.list().find((p) => p.startsWith('skills/'))!;
    const read = await gather(new Map([[`/s/workspace/${skill}`, enc.encode('my own\n')]]));
    expect(openClawPure.plan(bundle, read, ctx).lossiness).toContainEqual({
      component: `skill ${skill}`,
      issue: 'replaces an existing, different workspace skill file.',
      action: 'transformed',
    });
  });

  it('drops only the skills OpenClaw would skip for lack of a description', () => {
    const skipped = {
      bare: 'Do it.\n',
      'no-key': '---\nname: no-key\n---\nDo it.\n',
      'empty-value': '---\ndescription:\nname: empty-value\n---\nDo it.\n',
      'empty-quotes': '---\ndescription: "" # later\n---\nDo it.\n',
      'empty-block': '---\ndescription: >\n---\nDo it.\n',
      'no-space': '---\ndescription:x\n---\nDo it.\n',
      unclosed: '---\ndescription: x\nDo it.\n',
      'not-first': '\n---\ndescription: x\n---\nDo it.\n',
    };
    const loaded = {
      'no-name': '---\ndescription: Does it.\n---\nDo it.\n',
      quoted: '---\n"description": \'Does it.\'\n---\nDo it.\n',
      folded: '---\ndescription: >-\n  Does\n  it.\n---\nDo it.\n',
      'next-line': '---\ndescription:\n\n  Does it.\n---\nDo it.\n',
      crlf: '\uFEFF---\r\ndescription: Does it.\r\n---\r\nDo it.\r\n',
    };
    const b = Brain.create(META);
    for (const [name, md] of Object.entries({ ...skipped, ...loaded })) b.addSkill(name, md);
    const { lossiness } = openClawPure.plan(b.toBundle(), new Map(), ctx);
    expect(lossiness.map((l) => [l.component, l.action])).toEqual(
      Object.keys(skipped)
        .sort()
        .map((name) => [`skill ${name}`, 'dropped']),
    );
  });

  it('notes replacing a different .env value right before the credentials line', async () => {
    const read = await gather(new Map([['/s/.env', enc.encode('GITHUB_PAT=old\n')]]));
    const { notes } = openClawPure.translate(bundle, read, resolved, ctx);
    expect(notes.slice(-2)).toEqual([
      'transformed: .env — replaces your existing, different value of GITHUB_PAT.',
      'credentials stored in .env (mode 0600) as GITHUB_PAT, TELEGRAM_BOT_TOKEN',
    ]);
  });

  it('captures facts and episodic notes from the workspace MEMORY.md', async () => {
    const disk = new Map([
      ['/s/workspace/MEMORY.md', enc.encode('- prefers pnpm\n- Episodic: met Bob\n')],
    ]);
    const read = await gatherInputs(
      (r, asked) => openClawPure.captureInputs(r, ctx, asked),
      async (req) =>
        new Map(
          req.files.flatMap((f) => {
            const v = disk.get(joinPath(f.root, f.path));
            return v ? [[joinPath(f.root, f.path), v] as const] : [];
          }),
        ),
    );
    const captured = openClawPure.capture(read, ctx);
    expect(captured.memoryFacts().map((m) => [m.id, m.text])).toEqual([['m1', 'prefers pnpm']]);
    expect(captured.memoryEpisodic().map((m) => [m.id, m.text])).toEqual([['e1', 'met Bob']]);
  });

  describe('agent workspace', () => {
    const files = (agents: unknown) => {
      const read = new Map([['/s/openclaw.json', enc.encode(JSON.stringify({ agents }))]]);
      return openClawPure
        .inputs(bundle, read, ctx, configAsked)
        .files.map((f) => joinPath(f.root, f.path));
    };

    it("uses the only agent's own workspace over agents.defaults", () => {
      const asked = files({
        defaults: { workspace: '/shared' },
        entries: { ops: { workspace: '/work/ops' } },
      });
      expect(asked).toContain('/work/ops/SOUL.md');
      expect(asked).not.toContain('/shared/SOUL.md');
    });

    it('uses the agent marked default among several, and the legacy agents.list form', () => {
      const entries = { ops: { workspace: '/ops' }, main: { workspace: '/main', default: true } };
      expect(files({ entries })).toContain('/main/SOUL.md');
      const list = [{ id: 'main', workspace: '/listed' }];
      expect(files({ list })).toContain('/listed/SOUL.md');
    });

    it('falls back to the shared workspace for an agent that sets none', () => {
      expect(files({ defaults: { workspace: '/shared' }, entries: { main: {} } })).toContain(
        '/shared/SOUL.md',
      );
      expect(files({ entries: { main: {} } })).toContain('/s/workspace/SOUL.md');
    });

    it('refuses to guess between several agents with no default', () => {
      expect(() => files({ entries: { ops: {}, main: {} } })).toThrow(AgentSelectionError);
      expect(() => files({ entries: { ops: {}, main: {} } })).toThrow('main, ops');
    });
  });

  it("reports USER.md over OpenClaw's fixed 4,000-character cap", () => {
    const b = Brain.create(META);
    b.setProfile({ bio: 'x'.repeat(4000) });
    const issue = openClawPure
      .plan(b.toBundle(), new Map(), ctx)
      .lossiness.find((l) => l.component === 'workspace USER.md')?.issue;
    expect(issue).toContain('4000');
  });

  it('says a Discord channel needs its plugin, and gives the command to recreate each schedule', () => {
    const b = Brain.create(META);
    b.addChannelFromCatalog('discord');
    b.addTask({
      id: 'standup',
      name: "Dana's standup",
      trigger: { type: 'schedule', cron: '0 9 * * 1-5' },
      action: { kind: 'prompt', prompt: 'Summarize yesterday.' },
      enabled: true,
    });
    const loss = openClawPure.plan(b.toBundle(), new Map(), ctx).lossiness;
    expect(loss.map((l) => l.issue).join('\n')).toContain(
      'openclaw plugins install @openclaw/discord',
    );
    expect(loss.find((l) => l.component === 'task:standup')?.issue).toContain(
      `openclaw automations create '0 9 * * 1-5' 'Summarize yesterday.' --name 'Dana'\\''s standup'`,
    );
  });

  it('captures a channel token held as a SecretRef object, by name only', () => {
    const token = { source: 'env', provider: 'default', id: 'MY_DISCORD_TOKEN' };
    const read = new Map([
      ['/s/openclaw.json', enc.encode(JSON.stringify({ channels: { discord: { token } } }))],
    ]);
    expect(openClawPure.capture(read, ctx).channels()).toMatchObject([
      { id: 'discord', credentialRef: 'my_discord_token' },
    ]);
  });

  it('captures a remote server with no transport as SSE, the way OpenClaw runs it', () => {
    const servers = { legacy: { url: 'https://example.com/sse' } };
    const read = new Map([['/s/openclaw.json', enc.encode(JSON.stringify({ mcp: { servers } }))]]);
    expect(openClawPure.capture(read, ctx).mcpServers()).toMatchObject([
      { id: 'legacy', transport: 'sse', url: 'https://example.com/sse' },
    ]);
  });
});
