import type { CredentialRequirement, McpServer } from '@uniqent/spec';
import { isLikelySecretValue, resolvePlaceholders } from '@uniqent/core/pure';
import type { ResolvedCredentials } from '@uniqent/adapter-sdk/pure';
import type { TomlTable, TomlValue } from 'smol-toml';
import { CodexConfigError, isTable } from './config.js';
import { envName } from './env.js';

const CREDENTIAL_REF_RE = /\$\{credentialRef:([^}]+)\}/g;
/** Names Codex starts a server under (codex-rs/codex-mcp validate_mcp_server_name). */
const SERVER_NAME_RE = /^[a-zA-Z0-9_:@/.-]+$/;
const SECRET_KEY_RE = /key|token|secret|passw|credential|auth/i;

/** One `[mcp_servers.<name>]` table in Codex's config.toml (codex-rs/config mcp_types.rs). */
export type CodexMcpEntry = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  bearer_token_env_var?: string;
  env_http_headers?: Record<string, string>;
  enabled_tools?: string[];
};

/** Why Codex cannot run a server at all, if it cannot. */
export function unsupportedServer(server: McpServer): string | undefined {
  if (server.transport === 'sse')
    return 'Codex has no SSE transport, only stdio and streamable HTTP; not installed.';
  if (!SERVER_NAME_RE.test(server.id))
    return 'Codex server names allow only letters, digits and _ : @ / . -; not installed.';
  return undefined;
}

/** The credential Codex sends as an HTTP header; it reads the value from an environment variable. */
export function headerCredentialRef(server: McpServer): string | undefined {
  const { type, credentialRef } = server.auth;
  return server.transport !== 'stdio' && (type === 'bearer' || type === 'header')
    ? credentialRef
    : undefined;
}

/** Credentials written into config.toml itself: Codex does not expand variables in these fields. */
export function inlineCredentialRefs(server: McpServer): string[] {
  const strings = [
    ...(server.command === undefined ? [] : [server.command]),
    ...(server.url === undefined ? [] : [server.url]),
    ...(server.args ?? []),
    ...Object.values(server.env ?? {}),
  ];
  return [
    ...new Set(strings.flatMap((s) => [...s.matchAll(CREDENTIAL_REF_RE)].map((m) => m[1] ?? ''))),
  ];
}

/** What the install changes about a server's `auth`, if anything. */
export function authNote(server: McpServer): string | undefined {
  const ref = server.auth.credentialRef;
  if (server.auth.type === 'oauth2')
    return `uses OAuth; run \`codex mcp login ${server.id}\` to sign in (a bundle credential is not wired into the server).`;
  if (ref === undefined || headerCredentialRef(server) !== undefined) return undefined;
  if (inlineCredentialRefs(server).includes(ref)) return undefined;
  return `auth.credentialRef "${ref}" (${server.auth.type}) not installed: Codex gives stdio servers credentials only through env.`;
}

/**
 * Translate a canonical MCP server into its config.toml table. Header credentials become variable
 * names; `${credentialRef:x}` placeholders become the value in `resolved` (left as they are when it
 * has none), and `${HOME}` becomes `home`, since Codex expands neither.
 */
export function toCodexMcp(
  server: McpServer,
  resolved: ResolvedCredentials,
  home: string,
): CodexMcpEntry {
  const fill = (value: string): string =>
    resolvePlaceholders(value.replaceAll('${HOME}', home), resolved);
  const entry: CodexMcpEntry = {};
  if (server.transport === 'stdio') {
    if (server.command === undefined)
      throw new CodexConfigError(`mcp server "${server.id}": stdio transport has no command`);
    entry.command = fill(server.command);
    if (server.args) entry.args = server.args.map(fill);
    if (server.env)
      entry.env = Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, fill(v)]));
  } else {
    if (server.url === undefined)
      throw new CodexConfigError(`mcp server "${server.id}": ${server.transport} has no url`);
    entry.url = fill(server.url);
    const ref = headerCredentialRef(server);
    if (ref !== undefined && server.auth.type === 'bearer')
      entry.bearer_token_env_var = envName(ref);
    else if (ref !== undefined && server.auth.headerName)
      entry.env_http_headers = { [server.auth.headerName]: envName(ref) };
  }
  if (Array.isArray(server.tools.include)) entry.enabled_tools = [...server.tools.include];
  return entry;
}

/** A server setting that a bundle has no field for, and that would change what the server does. */
export class UncapturableServerError extends Error {
  constructor(
    readonly serverId: string,
    readonly setting: string,
  ) {
    super(
      `cannot capture mcp_servers.${serverId}: a bundle cannot hold its ${setting}. Remove the setting or the server from config.toml (or a copy of the folder), then re-run.`,
    );
    this.name = 'UncapturableServerError';
  }
}

function optionalString(value: TomlValue | undefined, where: string): string | undefined {
  if (value === undefined || typeof value === 'string') return value;
  throw new CodexConfigError(`${where} must be a string`);
}

function optionalStrings(value: TomlValue | undefined, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value;
  throw new CodexConfigError(`${where} must be an array of strings`);
}

function optionalStringTable(value: TomlValue | undefined, where: string): [string, string][] {
  if (value === undefined) return [];
  if (!isTable(value)) throw new CodexConfigError(`${where} must be a table`);
  return Object.entries(value).map(([k, v]) => {
    if (typeof v !== 'string') throw new CodexConfigError(`${where}.${k} must be a string`);
    return [k, v];
  });
}

/** `env_vars` items: a name, or `{ name, source }` where "remote" means another machine. */
function envVarNames(id: string, value: TomlValue | undefined): string[] {
  if (value === undefined) return [];
  const where = `mcp_servers.${id}.env_vars`;
  if (!Array.isArray(value)) throw new CodexConfigError(`${where} must be an array`);
  return value.map((item) => {
    if (typeof item === 'string') return item;
    if (!isTable(item) || typeof item.name !== 'string')
      throw new CodexConfigError(`${where} items must be a name or a table with a name`);
    if (item.source === 'remote') throw new UncapturableServerError(id, 'remote env_vars');
    return item.name;
  });
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'mcp';

/** A captured MCP server plus the credential requirements (never values) it needs. */
export interface CapturedMcp {
  server: McpServer;
  credentials: CredentialRequirement[];
}

/**
 * Reverse one `[mcp_servers.<id>]` table into a canonical server. Secret values are never copied:
 * token variables, auth headers and secret-looking env values become credential requirements.
 */
export function fromCodexMcp(id: string, cfg: TomlTable): CapturedMcp {
  const where = `mcp_servers.${id}`;
  for (const setting of ['cwd', 'disabled_tools', 'http_headers_helper'])
    if (cfg[setting] !== undefined) throw new UncapturableServerError(id, setting);

  const credentials: CredentialRequirement[] = [];
  const requirement = (ref: string, label: string, type: CredentialRequirement['type']): string => {
    credentials.push({
      ref,
      label,
      type,
      consumedBy: [`mcp:${id}`],
      required: true,
      help: 'Re-supplied locally at install; captured from Codex config.toml without its value.',
    });
    return ref;
  };
  const tools = {
    include: optionalStrings(cfg.enabled_tools, `${where}.enabled_tools`) ?? ('all' as const),
  };

  const command = optionalString(cfg.command, `${where}.command`);
  if (command !== undefined) {
    const literal = optionalStringTable(cfg.env, `${where}.env`).map(([key, value]) => {
      if (!SECRET_KEY_RE.test(key) && !isLikelySecretValue(value)) return [key, value];
      const ref = requirement(`${slug(id)}_${slug(key)}`, `${key} for MCP server ${id}`, 'envVar');
      return [key, `\${credentialRef:${ref}}`];
    });
    const forwarded = envVarNames(id, cfg.env_vars).map((name) => [
      name,
      `\${credentialRef:${requirement(slug(name), `${name} for MCP server ${id}`, 'envVar')}}`,
    ]);
    const env = Object.fromEntries([...forwarded, ...literal]) as Record<string, string>;
    const args = optionalStrings(cfg.args, `${where}.args`);
    return {
      server: {
        id,
        transport: 'stdio',
        command,
        ...(args === undefined ? {} : { args }),
        ...(Object.keys(env).length === 0 ? {} : { env }),
        auth: { type: 'none' },
        tools,
      },
      credentials,
    };
  }

  const url = optionalString(cfg.url, `${where}.url`);
  if (url === undefined) throw new CodexConfigError(`${where} has neither command nor url`);
  const bearerVar = optionalString(cfg.bearer_token_env_var, `${where}.bearer_token_env_var`);
  const headers: Array<{ name: string; ref: string }> = [
    ...(bearerVar === undefined ? [] : [{ name: 'Authorization', ref: slug(bearerVar) }]),
    ...optionalStringTable(cfg.env_http_headers, `${where}.env_http_headers`).map(
      ([name, variable]) => ({ name, ref: slug(variable) }),
    ),
    ...optionalStringTable(cfg.http_headers, `${where}.http_headers`).map(([name]) => ({
      name,
      ref: `${slug(id)}_${slug(name)}`,
    })),
  ];
  if (headers.length > 1)
    throw new UncapturableServerError(
      id,
      `${headers.length} HTTP headers (${headers.map((h) => h.name).join(', ')}), only one`,
    );
  const [header] = headers;
  const literalBearer = optionalStringTable(cfg.http_headers, `${where}.http_headers`).some(
    ([name, value]) => name.toLowerCase() === 'authorization' && /^Bearer\s/i.test(value),
  );
  let auth: McpServer['auth'] = { type: 'none' };
  if (header !== undefined && (bearerVar !== undefined || literalBearer))
    auth = {
      type: 'bearer',
      credentialRef: requirement(header.ref, `${id} bearer token`, 'bearer'),
    };
  else if (header !== undefined)
    auth = {
      type: 'header',
      headerName: header.name,
      credentialRef: requirement(header.ref, `${id} ${header.name} header`, 'header'),
    };
  else if (cfg.oauth !== undefined || cfg.scopes !== undefined) auth = { type: 'oauth2' };
  return { server: { id, transport: 'streamable-http', url, auth, tools }, credentials };
}
