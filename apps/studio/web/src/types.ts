export interface ValidationIssue {
  path?: string;
  code: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface CredentialRequirement {
  ref: string;
  label: string;
  type: string;
  required: boolean;
  consumedBy: string[];
  help?: string;
}

export interface PermissionScope {
  filesystem: { read: string[]; write: string[] };
  network: { endpoints: string[] };
  autonomy: string;
  spawnsProcesses: boolean;
  notes?: string;
}

export interface Manifest {
  name: string;
  displayName: string;
  version: string;
  description: string;
  license: string;
  tags: string[];
  components: {
    identity: boolean;
    memory: { facts: number; episodic: number; hasProfile: boolean };
    skills: string[];
    mcp: string[];
    tools: string[];
    tasks: string[];
    channels: string[];
  };
  credentials: CredentialRequirement[];
  permissions: PermissionScope;
  compatibility: { targets: string[] };
}

export interface StudioState {
  manifest: Manifest;
  validation: ValidationResult;
  /** Current persona markdown (so the editor preloads instead of opening blank). */
  persona?: string;
  /** Long-form "about this brain" README markdown (travels in the bundle as README.md). */
  readme?: string;
  /** Avatar image as a data: URL for preview (stored in the bundle as avatar.<ext>). */
  avatar?: string;
}

export interface CatalogView {
  mcp: Array<{
    id: string;
    name: string;
    description: string;
    transport: string;
    credential?: string;
  }>;
  skills: Array<{ name: string; description: string }>;
  channels: Array<{
    id: string;
    name: string;
    description: string;
    kind: string;
    credential?: string;
  }>;
  targets: string[];
}

export interface InstallPlan {
  writes: Array<{ path: string; summary: string }>;
  mcpRegistrations: string[];
  /** describeMcpServers: the command each MCP server runs or the URL it contacts (refs, no values). */
  mcpServers: string[];
  channelRegistrations: string[];
  lossiness: Array<{ component: string; issue: string; action: string }>;
  requiresCredentials: string[];
}

export interface InstallResult {
  written: string[];
  notes: string[];
}

/** Rust `framework_homes`: where Hermes, OpenClaw and Codex live on this machine. */
export interface FrameworkHomes {
  home: string;
  /** `error` (else null) says why a home is unusable; `present` is then false. */
  targets: Array<{
    id: 'hermes' | 'openclaw' | 'codex';
    root: string;
    present: boolean;
    error: string | null;
  }>;
  /** `~/.claude` exists (Claude Code itself installs into a picked project folder). */
  claudeCodeUser: boolean;
}

/** Rust `load_bundle_files`: the new session state and every line the session could not hold. */
export interface LoadedBundle {
  state: StudioState;
  dropped: string[];
}

/** Rust `open_bundle` / `open_dropped_bundle` (a signed bundle that fails to verify is refused). */
export interface OpenedBundle extends LoadedBundle {
  signature: 'valid' | 'unsigned';
}

export interface TaskInput {
  name?: string;
  triggerType?: 'schedule' | 'event' | 'manual';
  cron?: string;
  event?: string;
  actionKind?: string;
  prompt?: string;
}

export interface McpHubResult {
  source: string;
  entry: {
    id: string;
    name: string;
    description: string;
    server: { transport: string; url?: string; command?: string };
  };
  credentials: CredentialRequirement[];
  homepage?: string;
  popularity?: number;
}

export interface SkillHubResult {
  source: string;
  name: string;
  description: string;
  skillUrl?: string;
  repo?: string;
  stars?: number;
}

export interface McpNormalizePreview {
  servers: Array<{ id: string; transport: string; command?: string; url?: string }>;
  credentials: CredentialRequirement[];
  lossiness: string[];
}

export interface HubSearch<T> {
  results: T[];
  errors: Array<{ source: string; message: string }>;
  /** Entries a hub found but could not represent, each with its reason. */
  skipped: Array<{ source: string; name: string; reason: string }>;
}

export interface MemoryGraphNode {
  id: string;
  label: string;
  type: 'memory' | 'entity' | 'tag';
  kind?: string;
  degree: number;
}
export interface MemoryGraphEdge {
  source: string;
  target: string;
}
export interface MemoryGraph {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
}
export interface ImportedMemoryItem {
  text: string;
  kind: string;
  entities: string[];
  tags: string[];
}

export interface MemoryPackResult {
  source: string;
  slug: string;
  name: string;
  description: string;
  tags: string[];
  factCount: number;
  url: string;
}
export interface MemoryHubSearch {
  results: MemoryPackResult[];
  errors: Array<{ source: string; message: string }>;
}

export interface VaultImportStats {
  files: number;
  personaFrom?: string;
  profileFrom?: string;
  memoryFiles: number;
  items: number;
  episodic: number;
}
export interface VaultImport {
  persona?: string;
  profile?: Record<string, string>;
  items: Array<ImportedMemoryItem & { source: string }>;
  stats: VaultImportStats;
}
