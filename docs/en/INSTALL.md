> Extracted from the [main README](../../README.en.md) verbatim.
> For installation see [INSTALL.md](INSTALL.md); for tools see [TOOLS.md](TOOLS.md).

## Installation

The Forge supports two ways in. Pick your route, then follow the matching section:

- **DSH users**: install as a DeepSeek Harness plugin and get the full writing panel → [Option A](#option-a)
- **Claude Desktop / Cursor / any MCP client**: no DSH needed — mount the MCP server directly and call `novel_*` tools in conversation → [Option B](#option-b)

If you just want constrained AI long-form writing inside Cursor or Claude Desktop, take option B.

### Option A: DSH plugin install
<a id="option-a"></a>

**Prerequisites**: [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) installed with a working model; Node ≥ 22 (22.19+ / 24+ enables the search index, otherwise it auto-degrades without affecting other features).

**Step 1 · Install the plugin** (pick one):

*Manual install* (three sources):

```bash
# from npm (published since 0.16.0; installs count toward dshmarket's "Most installed" board)
dsh plugin --profile web add npm:dsh-novel-forge

# from a public GitHub repo (⚠️ the github: shorthand goes through pnpm → SSH:
# the machine needs a GitHub SSH key plus github.com in ~/.ssh/known_hosts, otherwise
# updates fail with "Host key verification failed"; without SSH, use the npm source
# above — pulling a public package needs no credentials at all)
dsh plugin --profile web add github:huangziyuan-general/dsh-novel-forge

# local dev (symlink, edits take effect immediately)
dsh plugin --profile web add link:/path/to/dsh-novel-forge
```

*Hand the install to the Agent* (copy the whole block into a dsh session — the model runs steps 1–4 and reports back):

> ```text
> Install the dsh-novel-forge plugin on this machine and start my first book:
> 1. Confirm dsh is installed and the model is working; Node ≥ 22.
> 2. Run dsh plugin --profile web add npm:dsh-novel-forge, then dsh web to restart.
> 3. A "Forge" tab should appear in the right sidebar; ask the model to run novel_project init for a new book — you supply the one-line premise (e.g. "a good-for-nothing awakens a power that was never meant to be his").
> 4. Do not auto-write chapters after install — advance through the nine-phase board; novel_outline approve the outline before each chapter.
> ```

**Step 2 · Restart DSH web, then hard-refresh the browser** (the client bundle is snapshotted at process start; without a restart it's as if you never installed it).

**Step 3 · Verify the install**: a standalone "🔨 Forge" tab appears in the right sidebar; in a session, ask the model to "list the novel tools" — you should see 24 `novel_*` tools. The agent preset "Novel Forge" is also auto-deployed to `~/.dsh/.agent-presets/novel-forge/` (skipped if already present, never overwritten; `DSH_NOVEL_FORGE_REDEPLOY=1` forces a redeploy, `DSH_NOVEL_FORGE_SKIP_DEPLOY=1` disables it).

Installed and want to start writing? Three steps:

<details>
<summary>Steps 4–6 · Create a book → nine stages → collect results in the panel</summary>

**Step 4 · Create your first book**: just tell the model in a session, e.g.:

> Use novel_project init to create a fantasy book titled "Example Title", with the one-line premise "a good-for-nothing awakens a power that was never meant to be his".

**Step 5 · Follow the nine stages**: the model guides you through premise → setting → characters → outline → volumes → chapter outlines → body, in order; at each stage it directly lists what's missing. You must `novel_outline approve` the chapter outline before writing it — that's by design, not a bug.

**Step 6 · Collect results in the panel**: in the right-sidebar "Forge" tab you can read / listen, click polish / proofread (outputs are **proposals** — you click "apply" in the panel to make them take effect), run the full-book health check, and export the whole book.

</details>

Host version requirements and the dependency surface are in [COMPATIBILITY.md](../../COMPATIBILITY.md).

### Option B: MCP client install
<a id="option-b"></a>

No DSH required (Node ≥ 20). Put the following config into your client's MCP settings and all `novel_*` tools become available in conversation:

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "npx",
      "args": ["-y", "dsh-novel-forge@latest"],
      "env": { "NOVEL_FORGE_ROOT": "/your/novel/workspace" }
    }
  }
}
```

- **Claude Desktop**: write it into `~/Library/Application Support/Claude/claude_desktop_config.json` (Windows: `%APPDATA%\Claude\claude_desktop_config.json`), then restart.
- **Cursor**: write it into `~/.cursor/mcp.json`, then restart.
- **Claude Code**: one line — `claude mcp add novel-forge -e NOVEL_FORGE_ROOT=/your/novel/workspace -- npx -y dsh-novel-forge@latest` (add `-s user` for all projects; keep the explicit `@latest` — npm 11 mis-resolves the bare package name on direct run, failing with command not found / connection closed).

`NOVEL_FORGE_ROOT` is the novel workspace root (one novel = one directory in the workspace); GUI clients have an uncontrollable cwd, so always set it explicitly.

**Hand the MCP setup to an Agent** (copy the whole block into any MCP-capable client session — Claude Code / Cursor / Codex / generic stdio):

> ```text
> Set up the novel-forge MCP server on this machine (the MCP channel of the dsh-novel-forge plugin):
> 1. Confirm Node ≥ 20 and npx are available; decide my novel workspace root (one novel = one directory) and put that path into NOVEL_FORGE_ROOT.
> 2. Write the config per client:
>    - Claude Code: claude mcp add novel-forge -s user -e NOVEL_FORGE_ROOT=<workspace> -- npx -y dsh-novel-forge@latest
>    - Claude Desktop: add mcpServers.novel-forge (command=npx, args=["-y","dsh-novel-forge@latest"], env.NOVEL_FORGE_ROOT=<workspace>) to ~/Library/Application Support/Claude/claude_desktop_config.json, then restart.
>    - Cursor: add the same mcpServers block to ~/.cursor/mcp.json, then restart.
>    - Codex / other stdio: register the same entry in the mcp server list.
> 3. After setup, send "list the novel_* tools" in the session — you should see 24 tools; create a book via novel_project init (nine-phase board).
> 4. Do not auto-write chapters — novel_outline approve the outline before each chapter.
> ```

For Codex / any stdio client setup, global-install and source-path variants, the environment variables and troubleshooting: see **[INSTALL-MCP.md](../zh/INSTALL-MCP.md)**.

---

[← Back to main README](../../README.en.md)
