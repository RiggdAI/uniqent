# @uniqent/adapter-codex

> Install a `.uniqent` agent brain into **OpenAI Codex**.

Part of **[Uniqent](https://github.com/maxlibin/uniqent)** — _any brain, any agent_: package an AI agent's whole brain into one open, signed `.uniqent` file and install it into whatever framework you run.

## What it does

Translates a canonical `.uniqent` bundle into a Codex home. `root` is **`$CODEX_HOME`** (normally
`~/.codex`), so the brain is active in every Codex session of that home; existing files are merged,
never wiped. To keep a brain apart from your own setup, install into another folder and start Codex
with `CODEX_HOME=<folder>`.

| Bundle component                           | Codex output                         | Notes                                                                                                                           |
| ------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| persona, policies, profile, memory facts   | `AGENTS.md`                          | A managed section; text outside it is kept. Goes to `AGENTS.override.md` when that exists, because Codex then ignores the other |
| skills                                     | `skills/<name>/…`                    | Copied verbatim. A skill without a description, or whose name is taken, is reported                                             |
| MCP servers (stdio, streamable HTTP)       | `config.toml` → `[mcp_servers.<id>]` | Merged; other settings and comments survive. A tool allowlist becomes `enabled_tools`                                           |
| credentials in a server's env, args or URL | `config.toml`                        | Codex does not expand variables there, so the value is written in and the file becomes mode `0600`                              |
| bearer and header credentials              | `.env`                               | `config.toml` names the variable; Codex loads `.env` at startup. Mode `0600`, other lines kept                                  |
| SSE servers                                | —                                    | Reported as lossiness: Codex has no SSE transport                                                                               |
| channels, tasks, tools, runtime, episodic  | —                                    | Reported as lossiness                                                                                                           |

**Lossy is acceptable — silent loss is not.** Everything above that is dropped or changed is listed in the `InstallPlan`'s `lossiness` before anything is written.

## Install

```bash
npx @uniqent/cli install my-brain.uniqent --target codex
```

Or use the [`Adapter`](https://www.npmjs.com/package/@uniqent/adapter-sdk) from code:

```ts
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { unpack } from '@uniqent/core';
import { codexAdapter } from '@uniqent/adapter-codex';

const root = join(homedir(), '.codex');
const bundle = await unpack(await readFile('./my-brain.uniqent'));
const plan = await codexAdapter.plan(bundle, { root }); // inspect plan.lossiness first
await codexAdapter.apply(bundle, plan, { github_pat: process.env.GITHUB_PAT ?? '' }, { root });
```

## Exporting an existing Codex setup

`codexAdapter.export({ root })` (or `uniqent export --from codex --root ~/.codex`) returns a bundle
with the instructions as persona, the skills and the MCP servers. Secrets become credential
requirements, never values.

- Only `<root>/skills` is read. Skills in `~/.agents/skills`, which Codex shares with other agents, are not captured.
- A server with a setting that a bundle has no field for (`cwd`, `disabled_tools`, `http_headers_helper`, several HTTP headers) is refused with an error that names it.

## License

Apache-2.0. See the [Uniqent monorepo](https://github.com/maxlibin/uniqent).
