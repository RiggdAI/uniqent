import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Brain } from '@uniqent/builder';
import { commandFound, missingCommandWarnings } from '../src/host.js';
import { run } from '../src/run.js';

const dirs: string[] = [];
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'uq-host-'));
  dirs.push(dir);
  return dir;
}
async function executable(dir: string, name: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, '#!/bin/sh\nexit 1\n');
  await chmod(file, 0o755);
  return file;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('commandFound', () => {
  it('looks a bare name up on PATH and checks an absolute path as it is', async () => {
    const bin = await tmp();
    const file = await executable(bin, 'uvx');
    await mkdir(join(bin, 'folder'));
    expect(await commandFound('uvx', { PATH: bin }, 'linux')).toBe(true);
    expect(await commandFound('uvx', { PATH: await tmp() }, 'linux')).toBe(false);
    expect(await commandFound('uvx', {}, 'linux')).toBe(false);
    expect(await commandFound('folder', { PATH: bin }, 'linux')).toBe(false);
    expect(await commandFound(file, {}, 'linux')).toBe(true);
    expect(await commandFound(join(bin, 'nope'), { PATH: bin }, 'linux')).toBe(false);
  });

  it('tries PATHEXT on Windows', async () => {
    const bin = await tmp();
    await executable(bin, 'npx.cmd');
    await executable(bin, 'python3.11.exe');
    const env = { Path: `${await tmp()};${bin}`, PATHEXT: '.exe;.cmd' };
    for (const name of ['npx', 'npx.cmd', 'python3.11'])
      expect(await commandFound(name, env, 'win32')).toBe(true);
    expect(await commandFound('uvx', env, 'win32')).toBe(false);
  });

  it('gives no answer for placeholders, relative paths and network shares', async () => {
    expect(await commandFound('${HOME}/bin/x', {}, 'linux')).toBeUndefined();
    expect(await commandFound('./bin/x', {}, 'linux')).toBeUndefined();
    expect(await commandFound('\\\\host\\share\\x.exe', {}, 'win32')).toBeUndefined();
  });
});

describe('missing command warnings', () => {
  it('covers registered stdio servers only and strips control characters', async () => {
    const brain = Brain.create({ name: 'x', version: '1.0.0', author: { name: 'a' } });
    const server = { transport: 'stdio' as const, auth: { type: 'none' as const } };
    const tools = { include: 'all' as const };
    brain.addMcpServer({ ...server, tools, id: 'a', command: 'no\u001b[31m\nsuch' });
    brain.addMcpServer({ ...server, tools, id: 'skipped', command: 'also-missing' });
    const warnings = await missingCommandWarnings(brain.toBundle(), ['a'], { PATH: '' });
    expect(warnings).toEqual([
      'WARNING: "no such" was not found on PATH, so MCP server "a" cannot start until it is installed.',
    ]);
  });

  it('does not let a command close its quotes', async () => {
    const brain = Brain.create({ name: 'x', version: '1.0.0', author: { name: 'a' } });
    brain.addMcpServer({
      id: 'a',
      transport: 'stdio',
      command: 'x" is fine',
      auth: { type: 'none' },
      tools: { include: 'all' },
    });
    const [warning] = await missingCommandWarnings(brain.toBundle(), ['a'], { PATH: '' });
    expect(warning).toContain('WARNING: "x\\" is fine" was not found');
  });

  async function tryResearchAnalyst(path: string, ...extra: string[]): Promise<string> {
    vi.stubEnv('PATH', path);
    const out: string[] = [];
    const io = { log: (m: string) => out.push(m), error: (m: string) => out.push(m) };
    const root = await tmp();
    const args = ['try', 'research-analyst', '--target', 'claude-code', '--root', root, '--yes'];
    expect(await run([...args, ...extra], io)).toBe(0);
    return out.join('\n');
  }

  it('warns after an install when uvx is missing, and still succeeds', async () => {
    const log = await tryResearchAnalyst(await tmp());
    expect(log).toContain(
      'WARNING: "uvx" was not found on PATH, so MCP server "fetch" cannot start until it is installed. Install uv: https://docs.astral.sh/uv/',
    );
    expect(log).toMatch(/Done\./);
  });

  it('says nothing when uvx is there, or on a dry run', async () => {
    const bin = await tmp();
    await executable(bin, process.platform === 'win32' ? 'uvx.cmd' : 'uvx');
    expect(await tryResearchAnalyst(bin)).not.toMatch(/not found on PATH/);
    expect(await tryResearchAnalyst(await tmp(), '--dry-run')).not.toMatch(/not found on PATH/);
  });
});
