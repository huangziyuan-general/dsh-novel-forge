<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
  <img src="assets/logo-light.svg" width="420" alt="Novel Forge" />
</picture>

# Novel Forge

**Let AI write the long form — code keeps the guardrails.**

[![npm](https://img.shields.io/npm/v/dsh-novel-forge?label=npm&color=cb3837)](https://www.npmjs.com/package/dsh-novel-forge) [![downloads](https://img.shields.io/npm/dt/dsh-novel-forge?label=downloads&color=2c8a55)](https://www.npmjs.com/package/dsh-novel-forge) [![release](https://img.shields.io/github/v/release/huangziyuan-general/dsh-novel-forge?color=2ea44f)](https://github.com/huangziyuan-general/dsh-novel-forge/releases) [![tests](https://img.shields.io/github/actions/workflow/status/huangziyuan-general/dsh-novel-forge/ci.yml?branch=main&label=tests&color=2c8a55)](https://github.com/huangziyuan-general/dsh-novel-forge/actions/workflows/ci.yml) [![license](https://img.shields.io/github/license/huangziyuan-general/dsh-novel-forge?color=8250df)](https://github.com/huangziyuan-general/dsh-novel-forge/blob/main/LICENSE) [![node.js](https://img.shields.io/badge/node.js-%E2%89%A522.19-43853d?logo=node.js&logoColor=white)](https://nodejs.org/) [![MCP](https://img.shields.io/badge/Protocol-MCP-007ec6)](https://modelcontextprotocol.io/)

English · [简体中文](./README.md) · [Install in 30 s](#install-in-30-seconds) · [UI tour](#ui-tour) · [Full docs](#full-documentation)

**If it ever caught a broken setting, filler chapter, or AI-sounding paragraph for you, [open the repo and hit the Star ⭐ button at the top right](https://github.com/huangziyuan-general/dsh-novel-forge) so more long-form authors can find it**

<a href="https://github.com/huangziyuan-general/dsh-novel-forge"><img src="https://img.shields.io/github/stars/huangziyuan-general/dsh-novel-forge?style=social&label=Star" alt="GitHub Stars"></a>

</div>

---

By chapter 60 the protagonist's brother has vanished from the book — the protagonist got rewritten as an only child.

You read back. Three revisions. Nobody remembers which one is canon.

A model never admits it lost track; it keeps writing, and the crack widens. Forge keeps the ledger instead: who was in what state, in which chapter. Before a new chapter it runs a point-in-time check (the leg broken in ch. 40 — can he still run in ch. 50?); after it, a full-book audit (characters back from the dead, foreshadowing paid before it was planted, missing chapter numbers). Change the same value twice in one chapter and it is rejected outright; text is versioned, old drafts are never overwritten — the canonical version is provable.

Long books don't die at chapter 300 from bad prose. They die from a bad ledger.

It is not a longer prompt. Gates, audits and the ledger live in the tool and data layers; the model only writes. Gates and audits cost zero tokens, and every rule can be checked against the source.

**Who it's for:** the person who wants to write a novel of their own and hasn't started yet — and the serial author already at chapter 300, stuck on broken continuity, "forgotten" earlier chapters, leaked twists, or a heavy AI voice. On your first long book it stands in front of the traps; by your 100th chapter it remembers the other 99.

## Install in 30 seconds

Three routes — pick one:

| Route | Prereqs | Best for |
| --- | --- | --- |
| ① Manual (DSH host) | [DeepSeek Harness](https://github.com/deepseek-ai) installed with a working model; Node ≥ 22 | already on DSH — two commands |
| ② Agent-installed (DSH host) | same | copy one block into a dsh session and let the agent do it |
| ③ MCP (no DSH needed) | Node ≥ 20 | Claude Desktop / Cursor / any MCP client |

No DSH? Fine: ③ is a zero-dependency stdio MCP Server exposing the same `novel_*` tools, with identical gate / ledger / audit behavior as the host.

### ① Manual install (DSH host)

**Prereqs**: [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) installed with a working model; Node ≥ 22.

```bash
dsh plugin --profile web add npm:dsh-novel-forge   # install the plugin
dsh web                                            # start; a "🔨 Forge" tab appears in the right sidebar
```

Then tell the model "use novel_project init to create a book" and follow the nine-phase board.

### ② Agent-installed: let the Agent install it (DSH host)

Copy the whole block into a dsh session:

```text
Install the dsh-novel-forge plugin on this machine and start my first book:
1. Confirm dsh is installed and the model is working; Node ≥ 22.
2. Run dsh plugin --profile web add npm:dsh-novel-forge, then dsh web to restart.
3. A "Forge" tab should appear in the right sidebar; ask the model to run novel_project init for a new book — you supply the one-line premise (e.g. "a good-for-nothing awakens a power that was never meant to be his").
4. Do not auto-write chapters after install — advance through the nine-phase board; novel_outline approve the outline before each chapter.
```

### ③ MCP install (no DSH needed)

No DSH? Use the MCP channel (Node ≥ 20) — zero-install npx:

```json
{
  "mcpServers": {
    "novel-forge": {
      "command": "npx",
      "args": ["-y", "dsh-novel-forge@latest"],
      "env": { "NOVEL_FORGE_ROOT": "/path/to/your/novel-workspace" }
    }
  }
}
```

Works with Claude Desktop / Cursor / any stdio client. Full config (global install variant, workspace env, verification) in [MCP install guide](docs/zh/INSTALL-MCP.md).

## Three gates, all local

> The model only writes; **pre-write / mid-write / post-write** gates are all held by local deterministic engines — zero model cost, verifiable against the source.

<table>
  <tr>
    <th align="center">📐 Pre-write<br/><sub>nine phases + snowflake</sub></th>
    <th align="center">⚙️ Mid-write<br/><sub>commit gates</sub></th>
    <th align="center">📊 Post-write<br/><sub>zero-token audit</sub></th>
  </tr>
  <tr>
    <td align="center">
      <b>One-line premise → five-sentence synopsis → character-arc triad → scene triad → beat sequence</b><br/>
      Each layer flows into the pre-write briefing, so the model sees "what this book is about, what this scene wants, what blocks it" before it starts
    </td>
    <td align="center">
      <b>Mechanical check / ledger conflict / content gate / outline contract / circuit breaker</b><br/>
      Same-chapter value change = conflict rejection; hidden character = name appearing in body is blocked; old versions never overwritten
    </td>
    <td align="center">
      <b>Resurrected characters / ledger contradictions / overdue foreshadowing / chapter gaps / platform review</b><br/>
      All numbers computed locally, never through the model; five platform tables with line-numbered fixes
    </td>
  </tr>
</table>

What it blocks for you (all in code, verifiable against the source):

- Same-chapter value change → conflict rejection, never silent overwrite
- Hidden character → dossier stays out of context; if the name appears in the body, the content gate rejects it
- Missing outline scene → rejected; old versions → never overwritten
- Cross-chapter repetition / filler → 8-gram shingle detection rejects saving past threshold
- Long-form search → zero-dependency local; even past 100 chapters you can still retrieve prior text

Full 22 hard constraints in [hard-constraints table](docs/en/HARD-RULES.md).

## UI tour

Real renders of the "Forge" sidebar panel (all **fictional sample data**, not real books):

<table>
  <tr>
    <td align="center"><img src="assets/mockups/png/real-5-润色守卫拦下.png" width="420" alt="Polish guard rejects"/></td>
    <td align="center"><img src="assets/mockups/png/real-2-详情-写作台.png" width="420" alt="Detail · Writing"/></td>
  </tr>
  <tr>
    <td align="center"><b>Polish guard rejects</b>: the core selling point — code refuses, with the full reason</td>
    <td align="center"><b>Detail · Writing</b>: write / edit / word count, next to reference material</td>
  </tr>
  <tr>
    <td align="center"><img src="assets/mockups/png/real-6-批量起草.png" width="420" alt="Batch drafting"/></td>
    <td align="center"><img src="assets/mockups/png/real-3-章节听书.png" width="420" alt="Chapter TTS"/></td>
  </tr>
  <tr>
    <td align="center"><b>Batch drafting</b>: concurrent generation · serial gating · checkpoint resume</td>
    <td align="center"><b>Chapter TTS</b></td>
  </tr>
</table>

> These are **real renders** of `lib/client.js` (not hand-drawn mockups); light / dark themes follow the host. More screens (project list / reference / worldbook / golden-three-chapters diagnosis) in [panel features](docs/en/PANEL.md).

Useful? [Open the repo and hit the Star ⭐ button at the top right](https://github.com/huangziyuan-general/dsh-novel-forge)

<a href="https://github.com/huangziyuan-general/dsh-novel-forge"><img src="https://img.shields.io/github/stars/huangziyuan-general/dsh-novel-forge?style=social&label=Star" alt="GitHub Stars"></a>

[![Star History Chart](https://api.star-history.com/svg?repos=huangziyuan-general/dsh-novel-forge&type=Date)](https://star-history.com/#huangziyuan-general/dsh-novel-forge&Date)

## What it does

- **Create a book**: `novel_project init` from one sentence; a nine-stage state machine guides premise → setting → characters → outline → volumes → chapter outlines → body, listing exactly what's missing.
- **Write a chapter**: `novel_write_chapter` passes multi-stage commit gates (mechanical / ledger / content / outline contract / circuit breaker) — bad or drifting writes are blocked before they hit disk.
- **Full-book health check**: `novel_audit` produces deterministic numbers at zero token cost — resurrected characters, ledger contradictions, overdue foreshadowing, chapter-number gaps.
- **Platform review**: `novel_audit platform` covers five platform tables (Qidian / Fanqie / Jinjiang / Qimao / Feilu); seven-category sensitivity self-check with line-numbered fixes.
- **Long-form search**: `novel_search` retrieves paragraphs by memory fragment — no more "can't see prior text" after 100 chapters.
- **Batch drafting**: concurrent generation, serial gating, checkpoint resume; a single-chapter failure never rolls back the batch.
- **TTS / polish / proofread**: side-channel engine in the panel; outputs are proposals you click "apply" to take effect.

## Why not another "prompt collection"

Most writing plugins put their constraints in the system prompt — the model obeys when it feels like it, and skips when it's rushing. This plugin moves everything with a definite right/wrong into code:

> **Code enforcement beats prompt discipline.** Any constraint that relies on the model "behaving itself" will eventually fail — consistency, gating, and auditing must be hard constraints at the tool/data layer.

Three facts you can verify against the source:

1. **Three entry points share one decision chain**: panel "💾 Save", `novel_write_chapter`, and REST writes all run the same gate code — no bypass; the only override switch is explicitly audited.
2. **The model cannot approve its own proposals**: revision proposals can be registered but not applied — "apply" is a user action in the panel.
3. **Auditing costs zero tokens**: mechanical checks, AI-voice scans, platform review, and consistency checks are pure local computation — per-chapter audit cost is 0.

Evidence and calibration data in [design philosophy](docs/en/PHILOSOPHY.md).

## Full documentation

| Topic | Contents |
| --- | --- |
| [Installation](docs/en/INSTALL.md) | DSH plugin, three sources / hard refresh / verification / preset deploy / MCP clients |
| [MCP setup](docs/zh/INSTALL-MCP.md) | Claude Desktop / Cursor / Codex / any stdio client |
| [24 tools](docs/en/TOOLS.md) | Every `novel_*` tool: parameters, responsibilities, hard constraints |
| [Hard constraints](docs/en/HARD-RULES.md) | 22 AI-writing failure modes and their code-level fixes |
| [Design philosophy](docs/en/PHILOSOPHY.md) | Why code enforcement beats prompt discipline + real-book evidence |
| [Panel features](docs/en/PANEL.md) | Session vs panel / typical session flow / panel feature overview |
| [Data layout](docs/en/DATA-LAYOUT.md) | One book's directory, ledgers, index, proposals |
| [Configuration](docs/en/CONFIG.md) | Full `cordis.patch.yml` reference |
| [Troubleshooting](docs/en/FAQ.md) | No tab / unresponsive buttons / gate rejections / 403 |
| [Development](docs/en/DEVELOPMENT.md) | Local dev, build, test commands |
| [Known boundaries](docs/en/LIMITATIONS.md) | Security model, heuristic checks, concurrency limits |
| [Compatibility](COMPATIBILITY.md) | Host versions and dependency surface |
| [Changelog](CHANGELOG.md) | Version history |

## Community / feedback

- ⭐ Star: [Open the repo and hit Star at the top right](https://github.com/huangziyuan-general/dsh-novel-forge)
- Issue: installation / gating / auditing / panel problems — [open an issue](https://github.com/huangziyuan-general/dsh-novel-forge/issues); for "button does nothing" attach the `[novel-forge]` console log.
- Suggestions & discussion: same channel (label enhancement / discussion).
- Contributing: read [AGENTS.md](./AGENTS.md) architecture invariants first; after editing `src/client/` run `npm run build`, and `npm test && npm run audit` before committing.

## License

See [LICENSE](./LICENSE).
