# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What Uniqent is

Uniqent is a **complete, open-source platform for portable AI agents** — an n8n-inspired
workflow to **build, package, share, and install whole agent "brains."** A user composes a brain
(persona, memory, skills, MCP servers, tools, automations, channels, runtime config) in a
**local-first visual builder, Uniqent Studio**, and exports it as a single signed `.uniqent`
bundle (a gzipped tar). Anyone can then **install that bundle in one click into the agent
framework they run** (OpenClaw, Hermes, Claude Code, …); a per-framework **adapter** translates
the canonical bundle into that framework's native layout.

**Authoring from scratch in Studio is the primary path; capturing/exporting an existing agent is
secondary.** Uniqent is the builder + packager + translator + installer — NOT where the agent
runs (that's the framework). Unlike n8n (which builds and exports its own workflows), Uniqent sits
_above_ the frameworks so one brain travels between all of them. The headline use case is
**institutional-knowledge continuity** — keep a departing person's agent brain and hand it to the
next hire (see project memory).

Open source: the spec is **CC0** (`LICENSE-SPEC`), the code is **Apache-2.0** (`LICENSE`).

## Non-negotiable principles (these OVERRIDE convenience)

1. **Secrets never travel in a bundle.** Bundles declare credential _requirements_; the
   installer resolves real secrets locally into the target framework's own credential store.
2. **Bundles install from a raw file or URL** with zero dependency on a hosted registry. The
   registry is optional convenience, never required.
3. **Install is a translation, not a copy.** One canonical format → per-adapter native output.
4. **Trust is first-class.** Signing, a permission manifest, and a sandboxed dry-run ship in v1.
5. **Lossy is acceptable, silent loss is not.** When a target can't hold something (e.g. memory
   limits), truncate/transform AND report exactly what changed in the plan's `lossiness`.

A hard, **fail-closed `scanForSecrets()` gate** runs on pack/validate/sign — any likely secret
value (entropy + known prefixes like `sk-`, `ghp_`, `xoxb-`) anywhere in a bundle fails the op.

## Source-of-truth files

- **`packages/spec`** is the source of truth for the bundle format (zod schema → generated JSON
  Schema → `docs/SPEC.md`). Change the schema there; never hand-edit generated artifacts.
- **`docs/BUILD_PLAN.md`** is the full engineering spec and milestone plan. Read it before any
  substantial work. Build milestone by milestone (M0→M6); stop at each acceptance gate and
  report results before continuing. Open a PR per milestone.

## Repo conventions

- TypeScript 6.0.x (typescript-eslint supports <6.1), Node 22.13+ for the toolchain, pnpm 12, **ESM only**. pnpm workspaces monorepo (`packages/*`).
- Validation with **zod** 4; JSON Schema generated with its native `z.toJSONSchema`.
- Tests with **vitest**. Adapters additionally ship round-trip conformance tests.
- Conventional commits. Keep PRs small and milestone-scoped. Keep the CLI thin — logic lives
  in core packages, not in command handlers.
- License header expectations: code = Apache-2.0, spec text/schema = CC0.

## Commands

```bash
pnpm install                       # install workspace deps
pnpm build                         # tsc build all packages (pnpm -r build)
pnpm test                          # run all package tests (vitest)
pnpm typecheck                     # type-only check across packages
pnpm lint                          # eslint
pnpm format                        # prettier --write

# Single package / single test:
pnpm --filter @uniqent/spec test   # one package's tests
pnpm vitest run packages/spec/test/manifest.test.ts        # one file
pnpm vitest run packages/spec/test/manifest.test.ts -t "rejects embedded secret"  # one test by name

# Regenerate JSON Schema + SPEC.md from the zod schema (run after editing packages/spec):
pnpm --filter @uniqent/spec gen
```

## Architecture (big picture)

- **`packages/spec`** — the canonical `.uniqent` schema. Everything else depends on it.
- **`packages/core`** — bundle read/write, validation, canonical digest, the secret-scan gate,
  Ed25519 sign/verify, and secret-ref resolution helpers. Framework-agnostic.
- **`packages/builder`** — the framework-agnostic "assemble a brain" engine + catalogs (MCP,
  skills). Create/edit a Brain model → live-validate → emit a `Bundle`. **Both Studio and the CLI
  are thin front-ends over this — build the logic once here.**
- **`apps/studio`** — **Uniqent Studio**, the local-first visual builder (a native Tauri app:
  React UI + Rust backend) over `builder` + `core`. **The priority deliverable / product face.** A
  hosted version is a future, separate offering, NOT part of the open v1.
- **`packages/cli`** — the `uniqent` CLI. **Secondary / power-user + automation surface**, reusing
  `builder` + `core` + adapters. `install` is a 7-step flow
  (verify → pick target → plan/permissions → memory preview → resolve creds → sandbox dry-run → apply),
  shared with Studio.
- **`packages/adapter-sdk`** — the `Adapter` interface (`detect/plan/apply/export`) + a
  **conformance harness** that runs `export → pack → validate → plan → apply` into a sandbox and
  asserts: no secrets written, lossiness fully reported, apply idempotent on a second run.
- **`packages/adapter-{claude-code,openclaw,hermes}`** — one Adapter each. Hermes has bounded
  memory (`MEMORY.md` ~2200 chars, `USER.md` ~1375 chars) and MUST prioritize by `importance`
  and report truncation.
- **registry** — file-based, no package/service: a registry is just a hosted `index.json`
  (`registry/index.json` is the sample + format). The CLI's `src/registry.ts` resolves it for
  `search` and install-by-slug. Optional convenience, never a hard dependency.

The translation flow is the moat: a canonical `Bundle` is dry-analyzed by `adapter.plan()` into
an `InstallPlan` (writes + mcp/channel registrations + a lossiness report + required creds), then
`adapter.apply()` writes it idempotently using already-resolved credentials. `adapter.export()`
reverses a native setup back into a canonical bundle (scrubbing personal/episodic memory by
default).

## Current status

**M3 (Studio) + M4 (install, two adapters) complete — cross-framework proven.** Packages: `spec`,
`core`, `builder`, `adapter-sdk`, `adapter-claude-code`, `adapter-hermes`, `adapter-openclaw`, `adapter-codex`, `cli`; app: `studio`.

- **Studio** (`apps/studio`) — local-first React+Vite app with an **n8n-style react-flow canvas**:
  agent core node wired to component nodes (persona/MCP/skill/memory/channel/flow) +
  credential→consumer "needs" edges, a palette
  (catalog + custom/import for skills & MCP, channels, flows), and a side-panel inspector. Memory
  has single + bulk import (paste / `.txt`/`.md`/`.jsonl`), a **profile editor** (→ USER.md), and a
  **"Smart import"** that parses markdown into kinded items keeping Obsidian-style `[[entities]]` +
  `#tags`, plus a **"Memory brain"** force-directed graph (🧠 button) of memory↔entities↔tags
  (`packages/builder/src/memory/parse.ts` builds the graph; `d3-force` lays it out). Run:
  `pnpm --filter @uniqent/studio native:dev` (dev) or `native:build` (Studio.app + DMG); there is no
  browser/server mode. Rust owns files/session/crypto, the web UI runs the
  CLI's pure logic via the `@uniqent/core/pure`, `@uniqent/builder/{hubs,memory}` entries (no Node APIs —
  enforced by lint + `packages/builder/test/pure-entries.test.ts`) with an injected `fetch`.
  Studio also does **install-to-agent** (all four targets, auto-detected) and **capture**, plus
  Open/Save `.uniqent` and drag-and-drop. The adapters' pure cores (`@uniqent/adapter-*/pure`) are shared
  verbatim with the CLI; Rust does all file I/O. Install shows a "Review changes" step (plan, full
  lossiness, credential-dependent notes) and confirm installs only what was reviewed (refuses with
  "review again" if the brain or target files changed). Capture scrubs episodic/personal memory by
  default and REFUSES (error naming the path) symlinked entries inside skill dirs for all four targets,
  CLI included; dot-named entries are skipped. A captured skill keeps its whole folder (scripts,
  references, binaries). Byte-identical install trees are pinned by
  `apps/studio/fixtures/install/*.json` (regenerate: `pnpm --filter @uniqent/studio fixtures:install`).
  Security: strict CSP (no eval; zod runs jitless), minimal capabilities, no Node server, no localhost
  port. Gotchas: Finder-launched apps do not inherit shell env vars, so `$HERMES_HOME` /
  `$OPENCLAW_STATE_DIR` set in a shell rc are not seen (Studio falls back to `~/.hermes` / `~/.openclaw`
  and "Choose folder…"); an OpenClaw workspace outside every allowed folder requires "Choose folder…"
  (never auto-allowed); a relative OpenClaw `agents.defaults.workspace` resolves against the home
  folder in Studio but against the current directory in the CLI; a framework home that is relative,
  `/`, `$HOME` or an ancestor of `$HOME` is shown as unusable with its error, and a picked/dropped
  folder like that authorises no install/capture root. Known limitation: during install the webview
  reads the target's existing credential files (`.env`, `.mcp.json`) to merge them (translate runs
  in the webview by design); the strict CSP limits exposure to a compromised bundled dependency. Release: `.github/workflows/studio-release.yml` on `studio-v*` tags
  builds a universal DMG (`native:build:universal`; measured 13.5 MB; gates: DMG 15 MB, universal .app 30 MB), unsigned unless
  signing/notarization/updater secrets exist.
- **Install** — `@uniqent/adapter-sdk` (Adapter interface + conformance harness) +
  `@uniqent/adapter-claude-code` (skills→`.claude/skills`, persona+memory→a managed
  `<!-- uniqent:begin/end -->` section of `AGENTS.md` (+ an `@AGENTS.md` import when a `CLAUDE.md`
  exists, since Claude ignores AGENTS.md then), MCP→merged `.mcp.json` (0600 when it inlines
  creds); channels/tasks/tools/episodic reported as lossiness) + `@uniqent/cli` (`uniqent inspect|install <file> --target claude-code --root <dir>
--cred ref=val [--allow-unsigned] [--yes]`). Verified: a signed `.uniqent` installs into a
  sandbox `.claude/` end to end.
- **Hermes** — `@uniqent/adapter-hermes` (`--root` = `$HERMES_HOME`, default `~/.hermes`; layout
  verified against the hermes-agent source): persona→`SOUL.md`, **bounded memory**
  (`memories/MEMORY.md` ~2200 / `memories/USER.md` ~1375 chars, `\n§\n`-delimited entries, merged
  with existing ones, prioritized by `importance`, truncation reported in lossiness),
  skills→`skills/`, MCP→merged into `config.yaml` `mcp_servers` (only `${ENV}` refs), secrets
  merged into `.env` (0600, never rewritten); tasks → lossiness with a `hermes cron create … --paused` hint. Plain `hermes` loads
  `<root>/profiles/<name>` when `<root>/active_profile` names one: the CLI's default root follows it
  (`activeHermesHome` in `packages/builder/src/detect.ts`), as does Studio (`active_hermes_home` in
  `fs_io.rs`, same rules); an explicit root installs where told and reports the mismatch in lossiness.
  Lossiness also names an installed skill, at any depth, that clashes with a bundle skill's name. `uniqent install --target hermes` works. **Cross-framework proven:** the
  same `.uniqent` installs into both Claude Code and Hermes (a test asserts both, with Claude Code
  _transforming_ memory and Hermes _truncating_ it).
- **OpenClaw** — `@uniqent/adapter-openclaw` (`--root` = state dir, default `~/.openclaw`):
  `openclaw.json` (JSON5, strict schema — unknown keys stop the gateway) is merged with only
  `mcp.servers.<id>` + telegram/discord `channels`, `${VAR}` refs with values in `<root>/.env`
  (0600); persona/memory/profile/skills go to the workspace (the default agent's own `workspace`, else
  `agents.defaults.workspace`, else `<root>/workspace`; several agents with no default is an error) in
  managed sections; tasks → lossiness. All **three v1 adapters**
  install the same signed `.uniqent` end to end (verified via the CLI). Studio's in-app **Install**
  button and the `uniqent install --target <claude-code|hermes|openclaw|codex>` CLI both drive them.

- **Codex** — `@uniqent/adapter-codex` (`--root` = `$CODEX_HOME`, default `~/.codex`; layout verified against the
  openai/codex source and Codex 0.180.0): persona/policies/profile/memory→a managed section of `AGENTS.md`
  (of `AGENTS.override.md` when that is not blank, since Codex then ignores the other), skills→`skills/`,
  MCP→merged into `config.toml` (comments kept; the result is parsed back and compared). Codex expands no
  variables in `config.toml`, so credentials in env/args/url are written there (0600); bearer/header tokens go to
  `.env` (0600) and are referenced by name. SSE servers, channels and tasks → lossiness. `~/.agents/skills` is
  not captured.

**Wow first-run** — `npx @uniqent/cli try <brain>` auto-detects the running framework (filesystem probe in `packages/builder/src/detect.ts`) and one-command-installs a featured, signed, creds-free brain (the enriched `research-analyst`), ending with the manifest's `suggestedPrompts`. Featured bundles are packed+signed into `packages/cli/featured/` at build (`build:featured`); `uniqent try` reuses the shared `runInstall` pipeline in `packages/cli/src/run.ts`. Manifest gained optional `suggestedPrompts`.

**Hub discovery** — `packages/builder/src/hubs/` adds a framework-agnostic `CatalogSource` layer
(built once; CLI + Studio consume it). `searchMcpHubs`/`searchSkillHubs` fan out across sources
with per-source error isolation; sources: the official **MCP Registry** (MCP) and
**GitHub** repo search (skills), plus a zero-service **JSON-index** hub (`{ mcp, skills }` at any
URL). Registry mappers turn server rows into `McpServer` (remotes→streamable-http; packages→stdio;
secret env vars→`${credentialRef:…}` + explicit `CredentialRequirement`s — no secret value leaks).
Surfaces: CLI `uniqent hub mcp|skills <query>` and Studio palette **"Browse hubs…"** panels,
which add a result as a normal canvas node + its credentials. Mappers tested
against frozen fixtures of the real responses; verified live and in a browser.

CLI surface:
`uniqent try <brain> | inspect | install <file|url|slug> | validate <dir|file> | pack <dir> [-o] | search <q> | hub <mcp|skills> <q> | export [--from <id>] --root <dir> | import-vault <dir> | publish-memory <pack> | keygen | sign`.
`export` captures an existing framework setup back into a `.uniqent` (auto-detects the framework;
recovers MCP credential _requirements_ from auth headers without their values). `import-vault <dir>`
captures an Obsidian/"second-brain" vault folder into a signed `.uniqent` (SOUL.md→persona,
USER.md→profile, MEMORY.md+notes→memory, journal/dated notes→episodic, `[[links]]`/`#tags` kept);
Studio exposes the same via the Memory inspector's "Import a second-brain vault" panel.
The vault parser is `packages/builder/src/memory/vault.ts` (pure `importVault(files)`); the fs walk
lives in Studio's Rust `read_vault` / the CLI. UX-review +
roadmap of CLI gaps (no `sign`/`keygen`, no `install --dry-run`, no `init`): `docs/UX-REVIEW.md`.
`install` accepts a **raw http(s) URL** (no registry needed) **or a registry slug** resolved
against a JSON index (`--registry <url>` / `UNIQENT_REGISTRY`). The registry is just a hosted
`index.json` (`registry/index.json` is the sample + format) — **no service required**: `search`
filters it and `install <slug>` resolves slug→url→install. Three example brains live in
`examples/` (canonical source dirs, generated via the builder, guarded by tests).

**Left for v1: a hosted registry service (accounts/upload/web search UI) + the
`uniqent://install?bundle=<url>` OS protocol handler / web "Install" button (M6b).** Both need
infra/OS-registration decisions; the file-based registry + raw-URL install already satisfy the
"installable with zero hosted dependency" principle. Cursor/Gemini adapters are post-v1.
When a milestone's acceptance criteria in `docs/BUILD_PLAN.md` pass, update this status line and
add any newly-discovered exact commands or gotchas above.

Also left for v1: Studio signing/notarization/updater credentials (CI is wired on `studio-v*` tags).
