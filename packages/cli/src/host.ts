import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import type { InstallPlan } from '@uniqent/adapter-sdk';
import { AGENTS_MD, CLAUDE_MD, shadowingParentClaudeFile } from '@uniqent/adapter-claude-code';
import type { Bundle } from '@uniqent/core';
import { safe } from '@uniqent/builder';

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether `command` can be started from this environment, only looking at the filesystem (it is
 * never run). Undefined when that cannot be told: a `${…}` placeholder, a relative path (the
 * framework's working directory is unknown) or a network share (probing it would contact it).
 */
export async function commandFound(
  command: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean | undefined> {
  const windows = platform === 'win32';
  if (command.includes('${') || (windows && /^[\\/]{2}/.test(command))) return undefined;
  const hasDir = command.includes('/') || (windows && command.includes('\\'));
  if (hasDir && !isAbsolute(command)) return undefined;

  // Windows starts `npx` as npx.cmd and the like: the name plus one of PATHEXT's extensions.
  let extensions = [''];
  if (windows) {
    const pathext = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
    extensions = win32.extname(command) ? ['', ...pathext] : pathext;
  }
  const path = env.PATH ?? (windows ? env.Path : undefined) ?? '';
  const dirs = hasDir ? [''] : path.split(windows ? ';' : ':').filter(Boolean);
  for (const dir of dirs)
    for (const ext of extensions)
      if (await isExecutable(dir ? join(dir, command + ext) : command + ext)) return true;
  return false;
}

// Quoted and escaped, so bundle text cannot close the quote and pose as part of the message.
const quoted = (value: string): string => JSON.stringify(safe(value));

/** A warning for each registered stdio MCP server whose command is not on this machine. */
export async function missingCommandWarnings(
  bundle: Bundle,
  registered: string[],
  env: Record<string, string | undefined>,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const s of bundle.mcpServers()) {
    // A server that sets its own PATH is looked up there, not in ours.
    if (s.transport !== 'stdio' || !s.command || s.env?.PATH || !registered.includes(s.id))
      continue;
    if ((await commandFound(s.command, env)) !== false) continue;
    const hint = s.command === 'uvx' ? ' Install uv: https://docs.astral.sh/uv/' : '';
    warnings.push(
      `WARNING: ${quoted(s.command)} was not found on PATH, so MCP server ${quoted(s.id)} cannot start until it is installed.${hint}`,
    );
  }
  return warnings;
}

/**
 * A warning when a Claude Code plan writes an AGENTS.md that a CLAUDE.md file in a parent folder
 * keeps Claude Code from loading.
 */
export async function unloadedAgentsWarning(
  plan: InstallPlan,
  root: string,
  home: string,
): Promise<string | undefined> {
  if (!plan.writes.some((w) => w.path === AGENTS_MD)) return undefined;
  const parent = await shadowingParentClaudeFile(root, home);
  if (parent === undefined) return undefined;
  const fix = join(resolve(root), CLAUDE_MD);
  return `WARNING: Claude Code will not load ${AGENTS_MD} here: by default it ignores it when a parent folder has ${safe(parent)}. To fix, create ${safe(fix)} containing the line @${AGENTS_MD}`;
}
