import type { Bundle } from '@uniqent/core/pure';
import type { McpServer } from '@uniqent/spec';
import {
  assertMcpCredentialScope,
  assertNoEnvReferences,
  confineRelative,
  describeAgentsBody,
  joinPath,
  OWNER_ONLY,
  readText,
  renderAgentsBody,
  sameBytes,
  shellQuote,
  upsertManagedSection,
  type FindRef,
  type InputRequest,
  type InstallPlan,
  type Lossiness,
  type OutputWrite,
  type PlanWrite,
  type ReadFiles,
  type ResolvedCredentials,
  type TargetContext,
  type Translation,
} from '@uniqent/adapter-sdk/pure';
import { frontmatterName } from '@uniqent/builder/brain';
import type { TomlValue } from 'smol-toml';
import {
  instructionsBudget,
  isTable,
  mergeMcpServers,
  readMcpServers,
  sameToml,
} from './config.js';
import { envName, mergeEnv } from './env.js';
import {
  authNote,
  headerCredentialRef,
  inlineCredentialRefs,
  toCodexMcp,
  unsupportedServer,
} from './mcp.js';

/** Codex's layout under $CODEX_HOME (codex-rs/codex-home, config, ext/skills). */
export const AGENTS_MD = 'AGENTS.md';
/** Codex reads this instead of AGENTS.md whenever it is not blank. */
export const AGENTS_OVERRIDE_MD = 'AGENTS.override.md';
export const CONFIG_FILE = 'config.toml';
export const ENV_FILE = '.env';
export const SKILLS_DIR = 'skills';
export const SKILL_FILE = 'SKILL.md';

const SKILL_NAME_MAX = 64;

/** Two different credential refs would be written to the same .env variable. */
export class EnvKeyConflictError extends Error {
  constructor(
    readonly key: string,
    readonly refs: [string, string],
  ) {
    super(`.env key ${key} would hold both credential "${refs[0]}" and "${refs[1]}"`);
    this.name = 'EnvKeyConflictError';
  }
}

/** translate() was called without a value for a credential the plan requires. */
export class MissingCredentialError extends Error {
  constructor(readonly refs: string[]) {
    super(`missing resolved credential(s) for Codex install: ${refs.join(', ')}`);
    this.name = 'MissingCredentialError';
  }
}

const bundleSkillFiles = (bundle: Bundle): string[] =>
  bundle.list().filter((p) => p.startsWith(`${SKILLS_DIR}/`));

/** Root-relative target of a bundle `skills/...` path; throws PathEscapeError if it leaves skills/. */
function skillPath(root: string, path: string): string {
  const rel = path.slice(`${SKILLS_DIR}/`.length);
  return `${SKILLS_DIR}/${confineRelative(joinPath(root, SKILLS_DIR), rel)}`;
}

/** Every SKILL.md under skills/. Codex finds them at any depth and skips dot folders. */
export const skillFind = (root: string, symlinks: FindRef['symlinks']): FindRef => ({
  root,
  dir: SKILLS_DIR,
  fileName: SKILL_FILE,
  skipDirs: [],
  symlinks,
});

/**
 * Files the install reads: the $CODEX_HOME files it merges into, the target of every bundle skill
 * file (a hostile path throws PathEscapeError here, before anything is read), and the skills already
 * installed, whose names can clash.
 */
export function inputs(bundle: Bundle, _read: ReadFiles, ctx: TargetContext): InputRequest {
  const { root } = ctx;
  return {
    files: [
      ...[AGENTS_MD, AGENTS_OVERRIDE_MD, CONFIG_FILE, ENV_FILE],
      ...bundleSkillFiles(bundle).map((path) => skillPath(root, path)),
    ].map((path) => ({ root, path })),
    finds: bundle.skillNames().length === 0 ? [] : [skillFind(root, 'skip')],
  };
}

/** The instructions file Codex loads from this home. */
export function instructionsFile(read: ReadFiles, root: string): string {
  const override = readText(read, root, AGENTS_OVERRIDE_MD);
  return override === undefined || override.trim() === '' ? AGENTS_MD : AGENTS_OVERRIDE_MD;
}

const UTF8 = new TextDecoder();
const ENCODER = new TextEncoder();

/** Problems with a bundle skill: files it replaces, a SKILL.md Codex rejects, or a name already taken. */
function skillLossiness(bundle: Bundle, read: ReadFiles, root: string): Lossiness[] {
  const replaced = bundleSkillFiles(bundle).flatMap((path): Lossiness[] => {
    const bytes = bundle.get(path);
    const prior = read.get(joinPath(root, skillPath(root, path)));
    if (bytes === undefined || prior === undefined || sameBytes(prior, bytes)) return [];
    return [
      {
        component: `skill ${path}`,
        action: 'transformed',
        issue: 'replaces an existing, different skill file.',
      },
    ];
  });

  const base = joinPath(root, '');
  const nameOf = (path: string, text: string) => frontmatterName(text) ?? path.split('/').at(-2);
  const installed = [...read]
    .filter(([p]) => p.startsWith(`${base}${SKILLS_DIR}/`) && p.endsWith(`/${SKILL_FILE}`))
    .map(([p, bytes]) => ({ path: p.slice(base.length), text: UTF8.decode(bytes) }));
  const perSkill = bundle.skillNames().flatMap((folder): Lossiness[] => {
    const component = `skill ${folder}`;
    const path = `${SKILLS_DIR}/${folder}/${SKILL_FILE}`;
    const text = UTF8.decode(bundle.get(path));
    const name = nameOf(path, text) ?? folder;
    const frontmatter = /^---\s*\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
    const found: Lossiness[] = [];
    if (!/^description\s*:\s*\S/m.test(frontmatter))
      found.push({
        component,
        action: 'dropped',
        issue: `copied, but Codex will not load it until ${path} has a description in its frontmatter.`,
      });
    if ([...name].length > SKILL_NAME_MAX)
      found.push({
        component,
        action: 'dropped',
        issue: `copied, but Codex will not load it: its name is longer than ${SKILL_NAME_MAX} characters.`,
      });
    const clashes = installed
      .filter((other) => other.path !== path && nameOf(other.path, other.text) === name)
      .map((other) => other.path);
    if (clashes.length > 0)
      found.push({
        component,
        action: 'transformed',
        issue: `you already have a skill named "${name}" at ${clashes.sort().join(', ')}; Codex lists both, and $${name} picks neither until you rename or remove one.`,
      });
    return found;
  });
  return [...replaced, ...perSkill];
}

/** Lossiness for every component Codex has no file for. */
function unmappedLossiness(bundle: Bundle): Lossiness[] {
  const lossiness: Lossiness[] = [];
  const dropped = (component: string, issue: string) =>
    lossiness.push({ component, issue, action: 'dropped' });
  for (const c of bundle.channels())
    dropped(`channel:${c.id}`, `Codex has no ${c.kind} channel; not installed.`);
  for (const t of bundle.tasks())
    dropped(
      `task:${t.id}`,
      t.trigger.type === 'schedule'
        ? `Codex has no schedule file; run \`codex exec ${t.action.prompt === undefined ? '<prompt>' : shellQuote(t.action.prompt)}\` from your own scheduler (cron ${t.trigger.cron}).`
        : `Codex has no ${t.trigger.type} triggers; not installed.`,
    );
  if (bundle.tools().length > 0)
    dropped(
      'tools',
      `${bundle
        .tools()
        .map((t) => t.id)
        .join(', ')} not installed: Codex's built-in tools are not declared per tool.`,
    );
  const runtime = bundle.runtime();
  if (runtime !== undefined)
    dropped(
      'runtime config',
      `${Object.keys(runtime).join(', ') || 'runtime settings'} not installed: choose the model and approval policy in Codex.`,
    );
  const episodic = bundle.memoryEpisodic().length;
  if (episodic > 0)
    dropped(
      'episodic memory',
      `${episodic} episodic item(s) not installed: Codex writes its own memories from past sessions.`,
    );
  const profile = bundle.memoryProfile();
  if (bundle.memoryFacts().length > 0 || (profile && Object.keys(profile).length > 0))
    lossiness.push({
      component: 'memory',
      action: 'transformed',
      issue:
        'facts and profile are written as text into the instructions file, read in every session.',
    });
  return lossiness;
}

/** Whether `existing` is what `planned` would write; a planned value holding a credential matches any string. */
function sameServer(existing: TomlValue | undefined, planned: TomlValue | undefined): boolean {
  if (typeof planned === 'string' && planned.includes('${credentialRef:'))
    return typeof existing === 'string';
  if (Array.isArray(existing) && Array.isArray(planned))
    return (
      existing.length === planned.length && planned.every((v, i) => sameServer(existing[i], v))
    );
  if (isTable(existing) && isTable(planned)) {
    const keys = Object.keys(planned);
    return (
      keys.length === Object.keys(existing).length &&
      keys.every((k) => sameServer(existing[k], planned[k]))
    );
  }
  return sameToml(existing, planned);
}

const usableServers = (bundle: Bundle): McpServer[] =>
  bundle.mcpServers().filter((s) => unsupportedServer(s) === undefined);

/** `.env` variable → the credential ref it holds, for every HTTP server with a header credential. */
function envBindings(servers: McpServer[]): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const ref of servers.map(headerCredentialRef)) {
    if (ref === undefined) continue;
    const key = envName(ref);
    const bound = bindings.get(key);
    if (bound !== undefined && bound !== ref) throw new EnvKeyConflictError(key, [bound, ref]);
    bindings.set(key, ref);
  }
  return bindings;
}

/**
 * Dry-analyze an install against the files `inputs()` read: validates every path, credential scope
 * and the existing config.toml up front (throwing before anything is written).
 */
export function planInstall(bundle: Bundle, read: ReadFiles, ctx: TargetContext): InstallPlan {
  const { root, home } = ctx;
  assertNoEnvReferences(bundle);
  const lossiness: Lossiness[] = [
    ...skillLossiness(bundle, read, root),
    ...unmappedLossiness(bundle),
  ];
  const writes: PlanWrite[] = bundleSkillFiles(bundle).map((path) => ({
    path: skillPath(root, path),
    summary: 'skill file',
  }));

  const config = readText(read, root, CONFIG_FILE);
  const body = renderAgentsBody(bundle);
  if (body !== undefined) {
    const file = instructionsFile(read, root);
    const existing = readText(read, root, file);
    const parts = describeAgentsBody(bundle);
    writes.push({
      path: file,
      summary:
        existing === undefined
          ? `create: ${parts}; used in every Codex session`
          : `modify existing: replace the uniqent-managed section (${parts}); content outside it is preserved`,
    });
    const bytes = ENCODER.encode(upsertManagedSection(joinPath(root, file), existing, body)).length;
    const budget = instructionsBudget(config);
    if (bytes > budget)
      lossiness.push({
        component: file,
        action: 'transformed',
        issue: `is ${bytes} bytes, above Codex's ${budget}-byte instruction budget; Codex loads all of it but warns at every start.`,
      });
  }

  const servers = usableServers(bundle);
  const existingServers = readMcpServers(config);
  for (const s of bundle.mcpServers()) {
    const component = `mcp:${s.id}`;
    const unsupported = unsupportedServer(s);
    if (unsupported !== undefined) {
      lossiness.push({ component, action: 'dropped', issue: unsupported });
      continue;
    }
    const headerRef = headerCredentialRef(s);
    assertMcpCredentialScope(bundle, s.id, [
      ...inlineCredentialRefs(s),
      ...(headerRef === undefined ? [] : [headerRef]),
    ]);
    const auth = authNote(s);
    if (auth !== undefined) lossiness.push({ component, action: 'transformed', issue: auth });
    const prior = existingServers[s.id];
    if (prior !== undefined && !sameServer(prior, toCodexMcp(s, {}, home)))
      lossiness.push({
        component,
        action: 'transformed',
        issue: `replaces your existing, different mcp_servers.${s.id} entry in config.toml.`,
      });
  }
  const inlined = [...new Set(servers.flatMap(inlineCredentialRefs))];
  if (servers.length > 0) {
    mergeMcpServers(
      config,
      servers.map((s) => [s.id, toCodexMcp(s, {}, home)]),
    );
    writes.push({
      path: CONFIG_FILE,
      summary:
        `mcp_servers: ${servers.map((s) => s.id).join(', ')} (merged; other settings and comments kept)` +
        (inlined.length > 0 ? '; will contain resolved credentials (mode 0600)' : ''),
    });
  }
  const bindings = envBindings(servers);
  if (bindings.size > 0)
    writes.push({
      path: ENV_FILE,
      summary: `sets ${[...bindings.keys()].join(', ')} (merged; other lines kept, mode 0600)`,
    });

  return {
    writes,
    mcpRegistrations: servers.map((s) => s.id),
    channelRegistrations: [],
    lossiness,
    requiresCredentials: [...new Set([...inlined, ...bindings.values()])],
  };
}

/**
 * Every file the install writes, in order: skills, the instructions file, config.toml, then .env.
 * Throws MissingCredentialError unless every required credential has a value in `resolved`.
 */
export function translate(
  bundle: Bundle,
  read: ReadFiles,
  resolved: ResolvedCredentials,
  ctx: TargetContext,
): Translation {
  const { root, home } = ctx;
  const plan = planInstall(bundle, read, ctx);
  const missing = plan.requiresCredentials.filter((ref) => !resolved[ref]);
  if (missing.length > 0) throw new MissingCredentialError(missing);

  const writes: OutputWrite[] = [];
  const write = (path: string, bytes: Uint8Array, mode: OutputWrite['mode']) =>
    writes.push({ root, path, bytes, mode });
  const notes: string[] = [];

  for (const path of bundleSkillFiles(bundle)) {
    const bytes = bundle.get(path);
    if (bytes !== undefined) write(skillPath(root, path), bytes, null);
  }

  const body = renderAgentsBody(bundle);
  if (body !== undefined) {
    const file = instructionsFile(read, root);
    const text = upsertManagedSection(joinPath(root, file), readText(read, root, file), body);
    write(file, ENCODER.encode(text), null);
    if (file === AGENTS_OVERRIDE_MD)
      notes.push(`${file} exists, so Codex ignores ${AGENTS_MD}; the brain was added to ${file}`);
  }

  const servers = usableServers(bundle);
  if (servers.length > 0) {
    const inlinesSecrets = servers.some((s) => inlineCredentialRefs(s).length > 0);
    const text = mergeMcpServers(
      readText(read, root, CONFIG_FILE),
      servers.map((s) => [s.id, toCodexMcp(s, resolved, home)]),
    );
    // Owner-only also tightens a pre-existing file; otherwise its mode is kept.
    write(CONFIG_FILE, ENCODER.encode(text), inlinesSecrets ? OWNER_ONLY : null);
    if (inlinesSecrets)
      notes.push(
        `${CONFIG_FILE} contains resolved credentials (written with mode 0600) — do not commit or share it`,
      );
  }

  const bindings = envBindings(servers);
  if (bindings.size > 0) {
    const merge = mergeEnv(
      readText(read, root, ENV_FILE),
      new Map([...bindings].map(([key, ref]) => [key, resolved[ref] ?? ''])),
    );
    write(ENV_FILE, ENCODER.encode(merge.content), OWNER_ONLY);
    notes.push(
      `${ENV_FILE} holds ${[...bindings.keys()].join(', ')}; Codex loads it at startup, so commands Codex runs can read it too`,
    );
    if (merge.replaced.length > 0)
      notes.push(
        `transformed: ${ENV_FILE} — replaces your existing, different value of ${merge.replaced.join(', ')}.`,
      );
  }

  notes.push(...plan.lossiness.map((l) => `${l.action}: ${l.component} — ${l.issue}`));
  return { plan, writes, notes };
}
