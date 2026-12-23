import { joinPath } from './pure-paths.js';
import type { FileRef, FindRef, ReadFiles } from './io.js';

/** Everything in a skill's folder, so capture keeps its scripts and references, not just SKILL.md. */
export function skillFolderFind(folder: FileRef, skipDirs: string[]): FindRef {
  return {
    root: folder.root,
    dir: folder.path,
    fileName: null,
    skipDirs,
    symlinks: 'refuse',
  };
}

/** A read skill folder's files other than its own SKILL.md, keyed by path inside the folder. */
export function skillSupportFiles(read: ReadFiles, folder: FileRef): Record<string, Uint8Array> {
  const prefix = joinPath(joinPath(folder.root, folder.path), '');
  return Object.fromEntries(
    [...read]
      .filter(([path]) => path.startsWith(prefix) && path !== `${prefix}SKILL.md`)
      .map(([path, bytes]) => [path.slice(prefix.length), bytes]),
  );
}
