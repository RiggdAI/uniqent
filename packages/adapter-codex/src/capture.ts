import type { Bundle } from '@uniqent/core/pure';
import { Brain } from '@uniqent/builder/brain';
import {
  joinPath,
  MANAGED_BEGIN,
  MANAGED_END,
  readText,
  skillFolderFind,
  skillSupportFiles,
  type InputRequest,
  type ReadFiles,
  type TargetContext,
} from '@uniqent/adapter-sdk/pure';
import type { CredentialRequirement } from '@uniqent/spec';
import { readMcpServers } from './config.js';
import { fromCodexMcp } from './mcp.js';
import {
  AGENTS_MD,
  AGENTS_OVERRIDE_MD,
  CONFIG_FILE,
  instructionsFile,
  SKILL_FILE,
  SKILLS_DIR,
  skillFind,
} from './translate.js';

/** Two skill directories under skills/ share a name, which a bundle cannot hold. */
export class DuplicateSkillError extends Error {
  constructor(
    readonly skillName: string,
    readonly dirs: [string, string],
  ) {
    super(`two Codex skills are both named "${skillName}": ${dirs[0]} and ${dirs[1]}`);
    this.name = 'DuplicateSkillError';
  }
}

/** Files a capture reads: the $CODEX_HOME files it maps, every SKILL.md under skills/, then those skills' folders. */
export function captureInputs(read: ReadFiles, ctx: TargetContext): InputRequest {
  const { root } = ctx;
  return {
    files: [AGENTS_MD, AGENTS_OVERRIDE_MD, CONFIG_FILE].map((path) => ({ root, path })),
    finds: [
      skillFind(root, 'refuse'),
      ...skillDirs(read, root).map((path) => skillFolderFind({ root, path }, [])),
    ],
  };
}

/** Every outermost directory under skills/ that holds a SKILL.md, root-relative and sorted. */
function skillDirs(read: ReadFiles, root: string): string[] {
  const base = joinPath(root, '');
  const suffix = `/${SKILL_FILE}`;
  const dirs = [...read.keys()]
    .filter((k) => k.startsWith(`${base}${SKILLS_DIR}/`) && k.endsWith(suffix))
    .map((k) => k.slice(base.length, -suffix.length));
  return dirs.filter((d) => !dirs.some((other) => d.startsWith(`${other}/`))).sort();
}

/** The instructions Codex loads, without our marker lines. */
function capturePersona(read: ReadFiles, root: string): string | undefined {
  const text = readText(read, root, instructionsFile(read, root))
    ?.split('\n')
    .filter((line) => line.trim() !== MANAGED_BEGIN && line.trim() !== MANAGED_END)
    .join('\n')
    .trim();
  return text ? `${text}\n` : undefined;
}

/**
 * Capture a $CODEX_HOME back into a canonical bundle: AGENTS.md → persona, skills/ → skills,
 * config.toml mcp_servers → MCP servers with credential REQUIREMENTS, never their values.
 */
export function capture(read: ReadFiles, ctx: TargetContext): Bundle {
  const { root } = ctx;
  const brain = Brain.create({
    name: 'captured-codex-agent',
    displayName: 'Captured Codex Agent',
    version: '0.1.0',
    description: 'Captured from a Codex setup.',
    author: { name: 'unknown' },
    license: 'CC0-1.0',
    tags: [],
  });

  const persona = capturePersona(read, root);
  if (persona !== undefined) brain.setPersona(persona);

  const seen = new Map<string, string>();
  for (const dir of skillDirs(read, root)) {
    const name = dir.slice(dir.lastIndexOf('/') + 1);
    const other = seen.get(name);
    if (other !== undefined) throw new DuplicateSkillError(name, [other, dir]);
    seen.set(name, dir);
    // skillDirs() only lists directories whose SKILL.md was read.
    brain.addSkill(
      name,
      readText(read, root, `${dir}/${SKILL_FILE}`)!,
      skillSupportFiles(read, { root, path: dir }),
    );
  }

  const credentials = new Map<string, CredentialRequirement>();
  for (const [id, cfg] of Object.entries(readMcpServers(readText(read, root, CONFIG_FILE)))) {
    const captured = fromCodexMcp(id, cfg);
    brain.addMcpServer(captured.server);
    for (const c of captured.credentials) {
      const prev = credentials.get(c.ref);
      credentials.set(
        c.ref,
        prev === undefined
          ? c
          : { ...prev, consumedBy: [...new Set([...prev.consumedBy, ...c.consumedBy])] },
      );
    }
  }
  for (const c of credentials.values()) brain.addCredential(c);

  return brain.toBundle();
}
