import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { PROJECT_MARKERS, projectTargets } from './detect-markers.js';
import type { ProjectMarker, TargetGuess } from './detect-markers.js';

export type { TargetId, TargetGuess } from './detect-markers.js';

export interface DetectInput {
  cwd: string;
  home: string;
  env: Record<string, string | undefined>;
}

/** Several frameworks were found at the same level, so no target can be picked safely. */
export class AmbiguousTargetError extends Error {
  readonly candidates: TargetGuess[];
  constructor(where: string, candidates: TargetGuess[]) {
    super(
      `several agent frameworks detected in ${where}: ${candidates
        .map((c) => `${c.id} (${c.configRoot})`)
        .join(', ')}; pass --target <${candidates.map((c) => c.id).join('|')}> to choose one`,
    );
    this.name = 'AmbiguousTargetError';
    this.candidates = candidates;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Hermes' `active_profile` names a profile that does not exist, so `hermes` itself cannot start. */
export class MissingHermesProfileError extends Error {
  constructor(
    readonly profile: string,
    readonly dir: string,
  ) {
    super(
      `Hermes is set to profile "${profile}", but ${dir} does not exist; run \`hermes profile use default\` or pass --root <dir>`,
    );
    this.name = 'MissingHermesProfileError';
  }
}

/**
 * The home plain `hermes` really loads for `home`: its sticky `active_profile`'s folder, unless
 * `home` already is a profile folder or no profile is active (hermes_cli/main.py).
 */
export async function activeHermesHome(home: string): Promise<string> {
  if (basename(dirname(home)) === 'profiles') return home;
  const file = join(home, 'active_profile');
  if (!(await exists(file))) return home;
  const profile = (await readFile(file, 'utf8')).trim();
  if (profile === '' || profile === 'default') return home;
  const dir = join(home, 'profiles', profile);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile) || !(await exists(dir)))
    throw new MissingHermesProfileError(profile, dir);
  return dir;
}

/** Frameworks whose project-level markers sit in `cwd`; each installs into `cwd`. */
async function detectProject(cwd: string): Promise<TargetGuess[]> {
  const present = new Set<ProjectMarker>();
  for (const marker of PROJECT_MARKERS) if (await exists(join(cwd, marker))) present.add(marker);
  return projectTargets(cwd, present);
}

/** Frameworks installed for the user (in $HOME or via their state-dir env vars). */
async function detectHome(input: DetectInput): Promise<TargetGuess[]> {
  const found: TargetGuess[] = [];
  // Claude Code keeps user config in ~/.claude, but a brain installs into the project (cwd).
  if (await exists(join(input.home, '.claude')))
    found.push({ id: 'claude-code', configRoot: input.cwd });
  // OpenClaw: an explicit state dir, else ~/.openclaw holding openclaw.json.
  const openclawDir = input.env.OPENCLAW_STATE_DIR;
  if (openclawDir) found.push({ id: 'openclaw', configRoot: openclawDir });
  else if (await exists(join(input.home, '.openclaw', 'openclaw.json')))
    found.push({ id: 'openclaw', configRoot: join(input.home, '.openclaw') });
  // Hermes: an explicit HERMES_HOME, else the ~/.hermes dir.
  const hermesDir = input.env.HERMES_HOME;
  if (hermesDir) found.push({ id: 'hermes', configRoot: await activeHermesHome(hermesDir) });
  else if (await exists(join(input.home, '.hermes')))
    found.push({
      id: 'hermes',
      configRoot: await activeHermesHome(join(input.home, '.hermes')),
    });
  // Codex: an explicit CODEX_HOME, else the ~/.codex dir.
  const codexDir = input.env.CODEX_HOME;
  if (codexDir) found.push({ id: 'codex', configRoot: codexDir });
  else if (await exists(join(input.home, '.codex')))
    found.push({ id: 'codex', configRoot: join(input.home, '.codex') });
  return found;
}

function pickOne(where: string, found: TargetGuess[]): TargetGuess | null {
  if (found.length > 1) throw new AmbiguousTargetError(where, found);
  return found[0] ?? null;
}

/**
 * Probe the machine for a known agent framework. Project-level markers in `cwd` win
 * (`.claude`/`.mcp.json` → claude-code, `openclaw.json` → openclaw, `config.yaml`+`SOUL.md` →
 * hermes, `installation_id` → codex; all install into cwd). Otherwise the user-level install decides:
 * `~/.claude` (installs into cwd), `$OPENCLAW_STATE_DIR` or `~/.openclaw/openclaw.json`,
 * `$HERMES_HOME` or `~/.hermes`, `$CODEX_HOME` or `~/.codex`. Throws AmbiguousTargetError when more than one framework is
 * found at the deciding level. Returns null if none is found (caller defaults to claude-code in
 * cwd and says so).
 */
export async function detectTarget(input: DetectInput): Promise<TargetGuess | null> {
  const project = await detectProject(input.cwd);
  if (project.length > 0) return pickOne(input.cwd, project);
  return pickOne(input.home, await detectHome(input));
}
