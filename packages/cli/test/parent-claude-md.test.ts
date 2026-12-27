import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile, realpath, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/run.js';

const dirs: string[] = [];
/** A temp HOME holding a project `repo` with an install root `repo/sub`. */
async function project() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'uq-parent-')));
  dirs.push(home);
  vi.stubEnv('HOME', home);
  const repo = join(home, 'repo');
  const sub = join(repo, 'sub');
  await mkdir(sub, { recursive: true });
  return { home, repo, sub };
}
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function dryRun(root: string): Promise<string> {
  const out: string[] = [];
  const io = { log: (m: string) => out.push(m), error: (m: string) => out.push(m) };
  const args = ['try', 'research-analyst', '--target', 'claude-code', '--root', root, '--dry-run'];
  expect(await run(args, io)).toBe(0);
  return out.join('\n');
}

describe('a CLAUDE.md above the Claude Code install root', () => {
  it.each(['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'])(
    'names a parent %s in the plan and writes nothing',
    async (name) => {
      const { repo, sub } = await project();
      await mkdir(join(repo, '.claude'));
      await writeFile(join(repo, name), 'parent\n');
      const log = await dryRun(sub);
      expect(log).toContain(join(repo, name));
      expect(log).toContain(join(sub, 'CLAUDE.md'));
      expect(await readdir(sub)).toEqual([]);
    },
  );

  it('warns before asking to proceed, also for a root reached through a link or not yet made', async () => {
    const { home, repo, sub } = await project();
    await writeFile(join(repo, 'CLAUDE.md'), 'parent\n');
    await symlink(sub, join(home, 'link'));
    expect(await dryRun(join(home, 'link'))).toContain(join(repo, 'CLAUDE.md'));
    expect(await dryRun(join(repo, 'new', 'deeper'))).toContain(join(repo, 'CLAUDE.md'));

    const events: string[] = [];
    const io = {
      log: (m: string) => events.push(m),
      error: (m: string) => events.push(m),
      prompt: async () => {
        events.push('<prompt>');
        return 'n';
      },
    };
    await run(['try', 'research-analyst', '--target', 'claude-code', '--root', sub], io);
    const warned = events.findIndex((e) => e.includes(join(repo, 'CLAUDE.md')));
    expect(warned).toBeGreaterThanOrEqual(0);
    expect(warned).toBeLessThan(events.indexOf('<prompt>'));
  });

  it('does not stop on a parent CLAUDE.md that is a link to itself', async () => {
    const { repo, sub } = await project();
    await symlink('CLAUDE.md', join(repo, 'CLAUDE.md'));
    expect(await dryRun(sub)).not.toContain(join(repo, 'CLAUDE.md'));
  });

  it('is silent for user memory and when the root has its own file', async () => {
    const { home, repo, sub } = await project();
    await mkdir(join(home, '.claude'));
    const userMemory = join(home, '.claude', 'CLAUDE.md');
    await writeFile(userMemory, 'mine\n');
    expect(await dryRun(sub)).not.toContain(userMemory);

    await writeFile(join(repo, 'CLAUDE.md'), 'parent\n');
    await writeFile(join(sub, 'CLAUDE.local.md'), 'own\n');
    expect(await dryRun(sub)).not.toContain(join(repo, 'CLAUDE.md'));
  });
});
