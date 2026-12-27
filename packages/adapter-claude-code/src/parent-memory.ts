import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { CLAUDE_FILES } from './translate.js';

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/** `path` with symlinks resolved, as a process started there sees it; it need not exist yet. */
async function physicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    return join(await physicalPath(dirname(path)), basename(path));
  }
}

/** Whether `path` is a file this user can reach. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(errorCode(error) ?? ''))
      return false;
    throw error;
  }
}

async function claudeFilesIn(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const { path } of CLAUDE_FILES) {
    const file = join(dir, path);
    if (await isFile(file)) found.push(file);
  }
  return found;
}

/**
 * The nearest CLAUDE.md variant above `root` that stops Claude Code from reading `root`'s
 * AGENTS.md. Undefined when `root` has its own (the install adds the import there) or no parent
 * has one. As in Claude Code, the user's `~/.claude/CLAUDE.md` and the filesystem root do not count.
 */
export async function shadowingParentClaudeFile(
  root: string,
  home: string,
): Promise<string | undefined> {
  const start = await physicalPath(resolve(root));
  if ((await claudeFilesIn(start)).length > 0) return undefined;
  const userMemory = join(await physicalPath(resolve(home)), '.claude', 'CLAUDE.md');
  for (let dir = dirname(start); dir !== dirname(dir); dir = dirname(dir)) {
    const found = (await claudeFilesIn(dir)).find((file) => file !== userMemory);
    if (found !== undefined) return found;
  }
  return undefined;
}
