import { parse, stringify, type TomlTable, type TomlValue } from 'smol-toml';
import type { CodexMcpEntry } from './mcp.js';

/** Codex's default `project_doc_max_bytes` (codex-rs/config DEFAULT_PROJECT_DOC_MAX_BYTES). */
const DEFAULT_INSTRUCTIONS_BUDGET = 32 * 1024;

/** $CODEX_HOME/config.toml is unreadable as a Codex config, or cannot be merged into safely. */
export class CodexConfigError extends Error {
  constructor(message: string) {
    super(`config.toml: ${message}`);
    this.name = 'CodexConfigError';
  }
}

export function isTable(value: unknown): value is TomlTable {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function parseConfig(raw: string | undefined): TomlTable {
  try {
    return parse(raw ?? '', { integersAsBigInt: 'asNeeded' });
  } catch (err) {
    throw new CodexConfigError(`invalid TOML: ${(err as Error).message.trim()}`);
  }
}

/** The `mcp_servers` table of config.toml text (empty when absent). */
export function readMcpServers(raw: string | undefined): Record<string, TomlTable> {
  const servers = parseConfig(raw).mcp_servers ?? {};
  if (!isTable(servers)) throw new CodexConfigError('mcp_servers must be a table');
  return Object.fromEntries(
    Object.entries(servers).map(([id, entry]) => {
      if (!isTable(entry)) throw new CodexConfigError(`mcp_servers.${id} must be a table`);
      return [id, entry];
    }),
  );
}

/** Bytes of instructions above which Codex warns at startup. */
export function instructionsBudget(raw: string | undefined): number {
  const value = parseConfig(raw).project_doc_max_bytes;
  return typeof value === 'number' ? value : DEFAULT_INSTRUCTIONS_BUDGET;
}

/** Structural equality of two TOML values; key order does not matter. */
export function sameToml(a: TomlValue | undefined, b: TomlValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => sameToml(v, b[i]));
  if (isTable(a) && isTable(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => sameToml(a[k], b[k]));
  }
  if (a instanceof Date && b instanceof Date) return a.toString() === b.toString();
  return Object.is(a, b);
}

/** The key path a `[a.b."c.d"]` header line opens, or undefined for any other line. */
function headerPath(line: string): string[] | undefined {
  if (!/^\s*\[.*\]\s*(#.*)?$/.test(line)) return undefined;
  let node: TomlValue | undefined;
  try {
    node = parse(line);
  } catch {
    return undefined; // e.g. the last line of a multi-line array
  }
  const path: string[] = [];
  for (;;) {
    if (Array.isArray(node)) node = node[0];
    const key: string | undefined = isTable(node) ? Object.keys(node)[0] : undefined;
    if (key === undefined || !isTable(node)) return path;
    path.push(key);
    node = node[key];
  }
}

/** `text` without the `[mcp_servers.<id>]` table and its sub-tables; comments above the next table stay. */
function removeServer(text: string, id: string): string {
  const kept: string[] = [];
  let removing = false;
  let trailing: string[] = [];
  for (const line of text.split('\n')) {
    const path = headerPath(line);
    if (path !== undefined) {
      removing = path[0] === 'mcp_servers' && path[1] === id;
      kept.push(...trailing);
      trailing = [];
    }
    if (!removing) kept.push(line);
    else if (/^\s*#/.test(line) || (trailing.length > 0 && line.trim() === '')) trailing.push(line);
    else trailing = [];
  }
  return [...kept, ...trailing].join('\n');
}

/**
 * Set `mcp_servers.<id>` for each entry in config.toml text and return the new text. Every other
 * setting and comment survives; entries already equal are left alone, so re-merging is
 * byte-identical. The result is parsed back and compared, so a file laid out in a way this cannot edit is refused, not damaged.
 */
export function mergeMcpServers(
  raw: string | undefined,
  entries: Array<[string, CodexMcpEntry]>,
): string {
  const existing = readMcpServers(raw);
  const changed = entries.filter(([id, entry]) => !sameToml(existing[id], { ...entry }));
  if (changed.length === 0) return raw ?? '';
  const kept = changed
    .filter(([id]) => id in existing)
    .reduce((text, [id]) => removeServer(text, id), raw ?? '')
    .trimEnd();
  const added = stringify({ mcp_servers: Object.fromEntries(changed) }).trimEnd();
  const merged = `${kept === '' ? '' : `${kept}\n\n`}${added}\n`;

  const expected = {
    ...parseConfig(raw),
    mcp_servers: { ...existing, ...Object.fromEntries(changed) },
  };
  let actual: TomlTable | undefined;
  try {
    actual = parseConfig(merged);
  } catch (err) {
    if (!(err instanceof CodexConfigError)) throw err;
  }
  if (!sameToml(actual, expected))
    throw new CodexConfigError(
      `cannot add mcp_servers.${changed.map(([id]) => id).join(', ')} without disturbing the rest of the file; write your MCP servers as [mcp_servers.<name>] tables, then re-run the install`,
    );
  return merged;
}
