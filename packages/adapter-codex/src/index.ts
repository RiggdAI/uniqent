import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { nodeAdapter, type Adapter, type DetectResult } from '@uniqent/adapter-sdk';
import { codexPure } from './pure.js';

export * from './pure.js';

async function detect({ root }: { root?: string }): Promise<DetectResult> {
  const home = root ?? (process.env.CODEX_HOME || join(homedir(), '.codex'));
  return { present: existsSync(home), configRoot: home };
}

/** Installs into a Codex home: `root` is $CODEX_HOME (normally ~/.codex). */
export const codexAdapter: Adapter = nodeAdapter(codexPure, detect);
