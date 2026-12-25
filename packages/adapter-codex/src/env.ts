/**
 * Codex loads `$CODEX_HOME/.env` into its own environment at startup (codex-rs/arg0 load_dotenv),
 * and config.toml names the variables that hold tokens. The loader drops every `CODEX_*` name.
 */
const LOADABLE_NAME_RE = /^(?!CODEX_)[A-Z_][A-Z0-9_]*$/;

/** The .env variable holding credential `ref`, e.g. github_pat → GITHUB_PAT. */
export function envName(ref: string): string {
  const name = ref.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return LOADABLE_NAME_RE.test(name) ? name : `UNIQENT_${name}`;
}

/** `KEY=` prefix of a dotenv assignment line (optionally `export`-ed), capturing the key. */
const ASSIGNMENT_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
/** Values the dotenvy crate reads verbatim when unquoted. */
const BARE_VALUE_RE = /^[A-Za-z0-9_\-.:/+=@,~%]*$/;

/** Quote a value for dotenvy: single quotes are literal, double quotes take \\ \" \$ \n escapes. */
function formatValue(value: string): string {
  if (BARE_VALUE_RE.test(value)) return value;
  if (!value.includes("'") && !value.includes('\n')) return `'${value}'`;
  return `"${value.replace(/[\\"$]/g, '\\$&').replace(/\n/g, '\\n')}"`;
}

/** A merged .env text plus the existing keys whose assignment it changed. */
export interface EnvMerge {
  content: string;
  replaced: string[];
}

/**
 * Merge `values` into an existing .env text. A line assigning one of our keys gets its value
 * replaced in place (and is listed in `replaced` when that changes it), missing keys are appended,
 * every other line is kept.
 */
export function mergeEnv(existing: string | undefined, values: Map<string, string>): EnvMerge {
  const lines =
    existing === undefined || existing === '' ? [] : existing.replace(/\n$/, '').split('\n');
  const seen = new Set<string>();
  const replaced = new Set<string>();
  const merged = lines.map((line) => {
    const m = ASSIGNMENT_RE.exec(line);
    const key = m?.[1];
    const value = key === undefined ? undefined : values.get(key);
    if (m === null || key === undefined || value === undefined) return line;
    seen.add(key);
    const next = `${m[0]}${formatValue(value)}`;
    if (next !== line) replaced.add(key);
    return next;
  });
  for (const [key, value] of values)
    if (!seen.has(key)) merged.push(`${key}=${formatValue(value)}`);
  return { content: merged.join('\n') + '\n', replaced: [...replaced] };
}
