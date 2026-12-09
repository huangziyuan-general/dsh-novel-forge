<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
  <img src="assets/logo-light.svg" width="420" alt="Novel Forge" />
</picture>

# Novel Forge

**Let AI write the long form — code keeps the guardrails.**

![npm](https://img.shields.io/npm/v/dsh-novel-forge?label=npm&color=cb3837) ![release](https://img.shields.io/github/v/release/huangziyuan-general/dsh-novel-forge?color=2ea44f) [![tests](https://img.shields.io/github/actions/workflow/status/huangziyuan-general/dsh-novel-forge/ci.yml?branch=main&label=tests&color=2c8a55)](https://github.com/huangziyuan-general/dsh-novel-forge/actions/workflows/ci.yml) ![license](https://img.shields.io/github/license/huangziyuan-general/dsh-novel-forge?color=8250df) ![node.js](https://img.shields.io/badge/node.js-%E2%89%A522.19-43853d?logo=node.js&logoColor=white)

[English](./README.en.md) · [简体中文](./README.md) · [Install in 30 s](#installation) · [UI Tour](#ui-tour)

</div>

## Novel Forge in one picture

> The model only writes; **pre-write / mid-write / post-write** gates are all held by local deterministic engines — zero model cost, verifiable against source.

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

<sub>Light / dark theme follows the host · screenshots are real <code>lib/client.js</code> renders</sub>

<br/>

<table>
  <tr>
    <td align="center"><img src="assets/mockups/png/real-1-项目列表.png" width="300" alt="Project list"/></td>
    <td align="center"><img src="assets/mockups/png/real-2-详情-写作台.png" width="300" alt="Detail · Writing"/></td>
    <td align="center"><img src="assets/mockups/png/real-5-润色守卫拦下.png" width="300" alt="Polish guard rejects"/></td>
  </tr>
</table>

---

A long-form novel-writing plugin for DeepSeek Harness (DSH). It has exactly one design spine:

> **Code enforcement beats prompt discipline.** Any constraint that relies on the model "behaving itself" will eventually fail —
> consistency, gating, and auditing must be hard constraints at the tool/data layer.

**What it blocks for you** (all in code, verifiable against the source):

- Same-chapter value change → conflict rejection, never silent overwrite
- Hidden character → dossier stays out of context; if the name appears in the body, the content gate rejects it
- Missing outline scene → rejected; old versions → never overwritten
- Long-form search → zero-dependency local; even past 100 chapters you can still retrieve prior text

[Installation](#installation) ｜ [UI Tour](#ui-tour) ｜ [Hard-constraint table](#ai-writing-failure-modes) ｜ [24 tools](#24-tools)

## What it does (30 seconds)

- **Create a book**: `novel_project init` from one sentence; a nine-stage state machine guides premise → setting → characters → outline → volumes → chapter outlines → body, listing exactly what's missing at each stage.
- **Snowflake amplification chain**: one-line premise (logline) → five-sentence synopsis → character-arc triad (goal → change → outcome) → scene triad (goal / conflict / outcome) → beat sequence per scene — each layer flows into the pre-write briefing so the model sees "what this book is about, what this scene wants, what blocks it, what state it ends in" before it starts writing.
- **Write a chapter**: `novel_write_chapter` passes multi-stage commit gates (mechanical check / ledger / content gate / outline contract / circuit breaker) — bad or drifting writes are blocked before they hit disk.
- **Full-book health check**: `novel_audit` produces deterministic numbers at zero token cost — resurrected characters, ledger contradictions, overdue foreshadowing, and chapter-number gaps all listed at once.
- **Platform review**: `novel_audit platform` covers five platform tables (Qidian / Fanqie / Jinjiang / Qimao / Feilu); the seven-category sensitivity self-check returns line numbers and fixes.
- **Batch drafting**: concurrent generation, serial gating, checkpoint resume; a single-chapter failure never rolls back the batch.
- **Chapter TTS / polish / proofread**: side-channel engine in the panel; outputs are **proposals** you click "apply" to take effect.
- **Long-form search**: `novel_search` retrieves paragraphs by memory fragment — no more "can't see prior text" after 100 chapters.

If this is useful, star it so more long-form authors find it: [github.com/huangziyuan-general/dsh-novel-forge](https://github.com/huangziyuan-general/dsh-novel-forge)

## Why this isn't another "prompt collection"

Most writing plugins put their constraints in system prompts — the model obeys when it feels like it and routes around them under deadline pressure. This plugin encodes the parts with a clear right/wrong into code. Its single design spine:

Three verifiable facts (each checkable against the source in this repo):

1. **One judgment chain behind all three entrances**: the panel "💾 Save", `novel_write_chapter`, and REST writes all run the same gating code (mechanical check / ledger conflicts / content gate / outline contract) — no bypass; the single override switch is explicitly audited.
2. **The model cannot self-approve proposals**: for revisions, the model can only register a proposal, never apply it — "Apply" is the user's sovereign action in the panel (there is no apply tool on the model side); outline approvals record their channel, and the dashboard tracks the "tool self-approval ratio" (real-machine evidence: a serialized book once hit 168/168 self-approvals — the first gap that let its outline drift).
3. **Zero-token auditing**: mechanical checks, the AI-smell scan, platform reviews, consistency checks, and point-in-time ledger simulation are all pure local computation — per-chapter audit cost is 0, and the numbers never pass through the model's hands.

## Proof of results (verifiable in this repo)

No adjectives — three facts you can check against source and data:

| Evidence | What it means | Where to verify |
| --- | --- | --- |
| A serialized book ran all 151 chapters through the outline "scene count + beats" calibration | The word-count / scene estimation isn't guessed — it's fitted to real data | `lib/outline-overlap.js` calibration notes + `novel_outline` contract sections |
| A serialized book once hit 168/168 outline self-approvals | This is exactly the outline-drift gap the "tool self-approval ratio" dashboard is built to catch — at 100% self-approval the plugin raises the alarm | Dashboard "tool self-approval ratio" + `novel_project` audit section |
| 3 consecutive rejections on the same chapter triggers a write-block | The circuit breaker is a code behavior (not a reminder); it clears automatically once the outline/contract is fixed | `lib/gate.js` circuit-breaker logic |

> All examples use neutral placeholders ("a serialized book", "a finished book") — no book titles, character names, or model names. That's the privacy rule for release-facing docs.

## UI Tour

The right-sidebar "Forge" panel, rendered from the real `lib/client.js` (these are **fictional sample data**, not real books):

| | |
| --- | --- |
| **Project list**<br><img src="assets/mockups/png/dark-1-项目列表.png" width="440"> | **Detail · Writing** (write / edit / word count, next to Assets)<br><img src="assets/mockups/png/dark-2-详情-写作台.png" width="440"> |
| **Detail · Assets** (default landing: archive / outline / character cards / settings / timeline)<br><img src="assets/mockups/png/dark-2b-详情-资料.png" width="440"> | **Polish guard rejects** (core selling point: code says no, with full reasons)<br><img src="assets/mockups/png/dark-5-润色守卫拦下.png" width="440"> |
| **Batch drafting** (concurrent gen · serial gating · checkpoint resume)<br><img src="assets/mockups/png/dark-6-批量起草.png" width="440"> | **Chapter text-to-speech**<br><img src="assets/mockups/png/dark-3-章节听书.png" width="440"> |
| **Worldbook**<br><img src="assets/mockups/png/dark-4-世界书.png" width="440"> | |

> The screenshots above are **real renders** of `lib/client.js` (not hand-drawn mocks): run `npm run preview` to generate the preview page, then `assets/mockups/shoot-real.cjs` to reproduce — both light and dark themes track the host.
>
> The detail page is split into six tabs by workflow: **Assets / Writing / Health / Proposals / Batch / Chapters** — Assets is first and the default landing screen. "Assets" holds the reference material (archive, outline, character cards, settings, ledger & timeline); "Health" holds only the verification results (creation cockpit, full-book checkup, golden-three-chapter diagnosis). The breadcrumb and tab bar stick to the top, and switching tabs scrolls back to the content top.
>
> **Visual system (v1.10.0)**: the whole panel uses one set of monochrome linear SVG icons (`src/client/icons.js`, 15px / currentColor / 1.7 stroke), replacing the inconsistent colored emoji; the brand mark is a custom anvil + flame glyph. Gold is confined to three places — primary buttons, the active tab, and section markers — everything else uses host-neutral tokens. Both themes share one `color-mix`-derived palette: no icon library, no network requests. Cards gained a top-edge highlight plus two-tier themed shadows, and the active tab has a gold underline. Functional icons (chapter read 📖 / play ▶ / close ✕) keep their original glyphs — they are a test-locked accessibility contract.

## AI writing failure modes

The failure modes of AI long-form writing aren't magic — each has an engineering answer. Here are the five that hurt most; the full 22-row table is in the collapsible section below:

| Most painful | Hard constraint | Entry point |
| --- | --- | --- |
| Setting / power-scaling collapse | Fact ledger: same-chapter value change = conflict rejection | `novel_ledger` |
| Model can't see prior text | Pre-write briefing assembles the context pack within budget; even past 100 chapters you can still retrieve paragraphs | `novel_briefing` / `novel_search` |
| Spoiling the suspense early | Hidden-character dossiers stay out of context; if the name appears in the body, the content gate rejects it | `novel_scene` |
| AI smell | Eight-dimension structural scan (fully local, zero model cost) | `novel_noai_scan` |
| Every character sounds the same | Voice-gene cards injected structurally; review checks against taboo words | `novel_character voice` |

<details>
<summary>Full 22-row hard-constraint table (incl. word count, platform review, batch drafting, session fatigue, ineffective-rewrite, etc.)</summary>

| AI writing failure mode | This plugin's hard constraint | Entry point |
| --- | --- | --- |
| Skipping stages verbally | Stage gate: if the chapter outline isn't approved, `novel_write_chapter` rejects outright | `novel_outline approve` |
| Cross-chapter repetition / padding | 8-character shingle overlap detection against prior text; beyond threshold, save is rejected | `novel_write_chapter` mechanical check |
| Uncontrolled chapter length | Mechanical-check threshold defaults to 2000–4000 chars (serial-web novel standard, target 3000); the pre-write briefing carries a "target chapter length" section | `novel_write_chapter` / `novel_briefing` |
| No hook at chapter end | Chapter-end hook heuristic (question / suspense / ellipsis / exclamation); missing one raises a warning | `novel_audit` |
| Silent overwriting of text | Proposal system: edits go through a proposal → user confirms → new version is generated; old versions are never overwritten | `novel_propose` |
| Lax reviewing | Mechanical and model review are separated: the audit produces deterministic numbers, and model review must cite evidence | `novel_audit` |
| Drifting from / missing the outline | Outline contract sections (must-write scenes / forbidden deviations) are scored by code for coverage and deviation; hitting a forbidden item rejects the commit | `novel_write_chapter` |
| Context explosion in long works | When a contract is present, only cards of characters appearing in this chapter are injected; worldbook is fetched by whitelist | `novel_briefing` |
| Wanting to outline before settings are set | Nine-stage state machine: each stage's entry condition is judged by code, and what's missing is listed directly | `novel_project phase` |
| Chapter one comes out too short | The outline is scored on scene count + beats (calibrated on 151 real chapters); if it can't reach the floor it is rejected, naming which scene has only one beat; the pre-write briefing then gives a per-scene word budget |
| Editing in the panel bypasses the gates | The panel's save button shares **the same judgment chain** as chapter writing (only the outline stage gate is waived): short drafts, placeholders, resurrected characters and spoilers return 409 with the original text, with one explicit "save anyway (audited)" when needed | panel editor |
| Same chapter keeps going wrong | Circuit breaker: 3 consecutive rejections on the same chapter triggers a write-block (not a reminder); cleared automatically once the outline/contract is fixed | `novel_write_chapter` |
| Dialogue reads like a handoff / spec | Dialogue-stiffness check (⑬, zero token): when a chapter has enough dialogue, "low particle density + reciting rules/aphorisms inside dialogue" together flag it — single-chapter warning, batch debt if ≥2 of the last 3 chapters; the fix direction is emitted with the measurement (add colloquial friction / turn a recitation into a concrete challenge), no death sentence | `novel_write_chapter` ⑬ |
| Recurring low-level phrasing / aphorism tone | Book-level writing-rule ledger (⑭): a "forbidden" phrase the author registered (word-pair misuses / tautologies / aphorism set-phrases…) that hits ≥1 **rejects the commit**, reason carries the fix direction; a "risk" cluster warns + batch debt. New books get a default seed at `init`, editable per book | `novel_style rules` / ⑭ |
| Same version number, no real change | Ineffective-rewrite observation (the 31-chapter incident pattern): a same-chapter commit whose **substantive sentences are zero net-change** vs. the latest version (normalized sentence-set compare) → reported, not blocked, pointing at "change the input, not the resampling"; a genuine edit is never flagged | `novel_write_chapter` / `novel_propose` |
| Machine inertia keeps force-passing | Hard-debt settlement gate: a "should-have-rejected but force-passed" event is a hard debt — when an unsettled hard debt exists, the machine channel (model / batch) is deterministically blocked; the human channel just tops a review checklist (pass is logged, never locks you out) | `novel_write_chapter` |
| Doesn't fit platform taste | Five platform review tables: Qidian checks structure / chapter-end hook; Fanqie checks the first 1000 chars for payoffs; Jinjiang checks chapter-length floor and a no-suffering opening; Qimao checks strong emotion and the chapter-end hook; Feilu checks ultra-fast pacing / an early golden finger / payoff density | `novel_audit platform` |
| Crossing platform red lines | Seven-category sensitivity self-check; hits return line numbers and fixes | `novel_audit censor` |
| Internal chores flood the main chat | Side-channel direct calls: polish / proofread / annotate / draft run on independent flows — no main-chat occupation, no session-log writing; results surface only as proposals | `lib/engine.js` |
| Batch drafting bypassing gates | Concurrent generation, serial commit: every chapter still passes the same gate; a single-chapter failure doesn't roll back the whole batch | `draft-batch` |
| Batch drafting interrupted midway | Checkpoint: after each chapter commits, `.novel/batch-checkpoint.json` is written; `resume:true` continues from the checkpoint — committed chapters are skipped automatically, only unfinished ones retry | `draft-batch resume` |
| Same session keeps getting shorter | Session-fatigue detection: first drafts declining within the session (second half < 75% of the first half), or a session average under 70% of other sessions' first drafts, or ≥8 consecutive chapters in one session, triggers a warning; "create new session and hand off" builds a new session in one click (with archiving if available), and the handoff summary auto-copies to clipboard | Panel fatigue banner |
</details>

## Installation

The Forge supports two ways in. Pick your route, then follow the matching section:

- **DSH users**: install as a DeepSeek Harness plugin and get the full writing panel → [Option A](#option-a)
- **Claude Desktop / Cursor / any MCP client**: no DSH needed — mount the MCP server directly and call `novel_*` tools in conversation → [Option B](#option-b)

If you just want constrained AI long-form writing inside Cursor or Claude Desktop, take option B.

### Option A: DSH plugin install
<a id="option-a"></a>

**Prerequisites**: [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) installed with a working model; Node ≥ 22 (22.19+ / 24+ enables the search index, otherwise it auto-degrades without affecting other features).

**Step 1 · Install the plugin** (pick one):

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

Host version requirements and the dependency surface are in [COMPATIBILITY.md](./COMPATIBILITY.md).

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

`NOVEL_FORGE_ROOT` is the novel workspace root (one novel = one directory in the workspace); GUI clients have an uncontrollable cwd, so always set it explicitly. For Codex / any stdio client setup, global-install and source-path variants, the environment variables and troubleshooting: see **[docs/INSTALL-MCP.md](docs/INSTALL-MCP.md)**.

## Division of labor: session vs. panel

- **In a session (model + `novel_*` tools)**: all creative actions — create book, outline, detailed outline, write chapter, ledger, audit. Writing a chapter must go through the session (briefing + multi-stage commit gates form a multi-turn loop).
- **Panel (right-sidebar "Forge")**: read & listen, polish / proofread (side-channel engine, outputs proposals), full-book health check, golden-three-chapter diagnosis, batch drafting (with checkpoint resume), proposal approval (apply / discard), book-card management (rename / delete / clone), session-fatigue monitoring & one-click handoff.

Typical session flow:

```text
novel_project init → novel_project phase (see the nine-stage board, fill entry conditions per the prompts)
→ novel_project synopsis_update (five-sentence synopsis: protagonist / goal / obstacle / cost / outcome — the logline amplified; flows into the briefing's "whole-book direction" section)
→ novel_outline save_book → novel_character save (voice-gene card + character-arc triad via `arc`)
→ novel_worldbook add (lock in core settings) → novel_project phase stage:outline/volume (volumes)
→ loop:
    novel_outline save_chapter + approve → novel_scene save (scene triad goal/conflict/outcome + beat sequence)
    → novel_briefing (get the context pack; if a scene contract exists, trim by it)
    → draft per the outline → novel_write_chapter (gate / mechanical check / ledger / content gate / contract metrics / circuit breaker / commit)
    → novel_noai_scan + novel_audit (evidence) → you (or the model, citing evidence) review
    → before publishing: novel_audit platform:qidian|fanqie|jjwxc|qimao|feilu + novel_audit censor:true
    → revisions: novel_propose propose → user confirms in panel → v2 generated (old version never overwritten)
    → premise changed: novel_project logline_update / synopsis_update (advisory lists which **approved** outlines have zero overlap)
```

## Panel feature overview

| Feature | Entry | Description |
| --- | --- | --- |
| Project list | "🔨 Forge" tab | filtered by **session** (projects follow the session); rename / delete / clone; filter box appears above 8 books |
| Claim old books | bottom of list | books built before 0.5.0 with no owner, claim to current session in one click |
| 🎛 Creation cockpit | detail page | automatically aggregates progress, health checks, outline, proposals, diagnosis, and book-scoped char limits; samples the first 3 plus latest 12 chapters for platform review, so the next action comes before a pile of per-chapter tables |
| 📋 Overview | detail page | archive / outline / character cards / timeline summary; read chapter (📖 reading card), save, **export**, **golden-three-chapter diagnosis** |
| 🎧 Chapter TTS | detail page | TOC + continuous speech (pause / resume / stop, auto-advances to next chapter when done); each row has 📖 read / ▶ speak, reading and listening are independent |
| One-click polish / mechanical proofread | chapter | selectable review issues plus author guidance; unselected issues never enter the prompt; runs through the side-channel engine, output is a **proposal**, doesn't touch the body directly; proofread guard is stricter (length cap 1.06) |
| Persistent annotations | review issues | quotes, paragraph hashes, and neighboring context re-anchor after saves; only exact or unique-context matches move, otherwise the item becomes stale; resolve/reopen preserves history |
| Archive extraction proposals | detail-page proposal area | `novel_extract` creates evidence-backed character/worldbook candidates; edit and select items before applying, while unselected items remain pending and later manual edits are never overwritten |
| Full-book health check | detail page | dead-character revival / ledger contradictions / overdue foreshadowing / broken narrative pledges / chapter-number gaps / missing character cards, zero token |
| Golden-three-chapter diagnosis | overview card | four-axis numbers (hook / opening / conflict / infodump) + overall verdict, pure wordlist, zero token |
| Batch drafting | detail page | concurrent generation, serial commit; persisted per-chapter diagnostics and token usage; concurrency cap 4, default 1; checkpoint resume; context overflow retries once with optional context reduced, never the outline or hard constraints |
| Failed-draft recovery | batch card | failed or gate-rejected usable text remains a recovery candidate; restoring only fills the editor, never commits directly or overwrites an unsaved draft; candidates are auto-pruned by retention (latest 20 / 30 days) |
| Previous-chapter impact | chapter | source fingerprints identify direct, transitive, and undeterminable later chapters; review notice only, never automatic rewriting or finalization |
| Session fatigue & handoff | detail-page banner | within-session first-draft decline / session average under 70% of other sessions' first drafts / ≥8 consecutive chapters triggers a warning (the write-progress card carries a session-status line, labelled "first draft = pre-gate draft"); "create new session and hand off" builds + archives a new session in one click, handoff summary auto-copies to clipboard, paste into the new session to continue seamlessly |
| Proposal approval | detail page | apply / discard, or merge base, proposal, and current text paragraph by paragraph; conflicts default to current text and stale version/hash checks reject the write; old versions are never overwritten |

## 24 tools

| Tool | Responsibility | Hard constraint |
| --- | --- | --- |
| `novel_project` | init / status / **phase** / set_stage / repair / check (incl. **derived-surface drift reconciliation**: written chapters missing from the search index / style baseline lagging behind written count / malformed ledger rows — report-only, no auto-fix) / promise / promise_template / promise_review / preference / platform / chars / **logline_update** (change the one-line premise; advisory reports which outlines have zero literal overlap) / **synopsis_update** (change the five-sentence synopsis; advisory same tier) | templates and preferences are local; `promise_review` reuses `annotate`, checks the latest three chapters by default, verifies every quote, and remains advisory; preferences require explicit user confirmation and cannot weaken gates; `logline_update` / `synopsis_update` run `loglineCoverage` after the change — chapters whose **approved** outline has zero literal overlap are listed in the receipt (snowflake amplification-chain reaction; outlines not yet approved are not scanned) |
| `novel_outline` | full-book outline / chapter-N detailed outline / **approve** (the approve gate pre-checks the *not-yet-drafted* outline against the death ledger and the current relation lines — dead entity named or stale relation value → warning only; blocking stays with the write-chapter gates) | the key to the write-chapter gate |
| `novel_character` | character cards + **voice-gene cards** (voice: sentence length / logic / catchphrases / never-says / small gestures / register, structured storage) + **character-arc triad** (`arc`: one sentence "goal → change → outcome", auto-registered into the arc ledger as `dimension=character-arc`; `diagnoseArcStall` flags a 15-chapter stall as major debt) | injected as a block when writing; audit voice:true checks taboo words; `arc` omitted = no registration (zero regression for existing books) |
| `novel_worldbook` | worldbook entries (add/update/list/remove + import/export) + **world-rule ledger** (`rules`/`rules_add`/`rules_remove`/`rules_check`: setting-domain × conflict priority — "historical anchor / fictional adaptation / historical-first·fictional-first·balanced") | settings only recognized here; update preserves id; a missing trigger no longer errors — known entity names are derived from the content, otherwise the entry becomes always-on with a visible warning; **dual-key gate** (`selective:true` + `secondaryKeywords`): an entry only activates when a primary **and** a secondary keyword are both present, cutting single-generically-word false activations of big lore entries; world rules are per-book, report-only, no blocking (`rules_check` deterministically flags fictional-adaptation phrasing inside a historical-first domain, blocking stays with the content gate), and the priority lines flow into the pre-write briefing's "world-setting discipline" section |
| `novel_scene` | scene contract (save/get/list/delete): this-chapter scenes / cast / **hidden characters** / worldbook whitelist / forbidden items / **scene triad** (`goal/conflict/outcome`: what the scene wants / what's in the way / what state it ends in — flows into the pre-write briefing as the "is anything actually happening in this scene" structural anchor, snowflake layer 6) | hidden-character dossiers never enter context and their names are forbidden in the body; off-contract characters aren't injected (saves tokens); missing triad fields produce a warning on save (not a rejection); once filled, the briefing's "scene skeleton" section auto-injects them |
| `novel_briefing` | pre-write context pack (outline → pledge → **scene contract (incl. triad skeleton)** → character cards → **voice-gene cards** → ledger → foreshadowing → worldbook → previous chapter ending → anchor segments → **whole-book direction (logline + synopsis)** → **narrative pledges** (due and in-flight for this chapter) → **writing samples** (style calibration, rotated per chapter number) → **writing rules (this book's discipline)** → **related chapters** (four-dimension ledger reverse-lookup of earlier chapters worth re-reading, with a reason each) → **this chapter's emotional arc** (pre-write emotional shaping) → **world-setting discipline** (setting-domain × conflict priority) → **progress ladders (due vs. missed)** (book-level progress lines, overdue/stall flagged))) | consistency supply side; trims cast and worldbook by contract; "whole-book direction" is injected **after** the pack's core sections and the "target chapter length" section (pushed outside budget trimming so it can't be dropped); omitted entirely when logline and synopsis are both empty (zero regression for existing books) |
| `novel_write_chapter` | write & commit chapter | gate → mechanical check → ledger → **content gate (dead-character revival / un-redeemed debts with new hooks / hidden-character leak / unknown-fill / finished-draft defects / **book-level writing rules**: a "forbidden" phrase hit ≥1 rejects the commit, the reason carries the fix direction; a "risk" phrase cluster warns; "encourage" only feeds the briefing)** → **dialogue-stiffness check** (dialogue that reads like a handoff/spec: single-chapter warning, batch debt if ≥2 of the last 3 chapters) → **outline-contract metrics** → versioning; long verbatim overlap with the chapter outline only warns as minor debt; **ineffective-rewrite observation** (same-chapter re-save with zero net sentence change → reported, not blocked); **hard-debt settlement gate**: with an unsettled "hard gate force-passed" debt, the machine channel (model / batch) is deterministically blocked, the human channel only lists a review checklist |
| `novel_ledger` | fact ledger (with notes) + **point-in-time simulation** (`status_at` snapshot of chapter n / `timeline` evolution) + foreshadowing plant / payoff / reschedule + **payoff evidence check** + cognition ledger + **narrative pledges** (pledge/deadline/secret) + **writing-sample library** (six sample_* actions) + **emotion-beat cards** (`beat_set`/`beat_list`: pre-write planning of this chapter's emotional arc — "overall arc + scene goal / emotional tone / reader feeling / character change" per beat) + **progress-ladder ledger** (`ladder_add`/`ladder_reach`/`ladder_check`/`ladder_remove`/`ladder_list`: book-level "lines that progress over time" — power/catharsis/plot-thread ladders, plan-first-then-verify) | same-chapter value change rejected; chapter-number-ahead rejected; overdue foreshadowing warned; payoff chapter must already exist and the body must hit keywords (force is audited); due-but-unfulfilled pledges are named at each write, broken pledge with an overdue foreshadowing blocks the commit; backfill doesn't alter history; cognition regressions surfaced; one emotion-beat card per chapter (same-chapter overwrite, empty card deleted); ladders: overdue/stall judged by the **plan line as clock** (just-reached-with-next-rung-still-in-window is not a false stall, never-reached is not a stall), a reach must land in an already-written chapter, and the pre-write briefing surfaces a "progress ladders (due vs. missed)" section |
| `novel_relation` | relation ledger: **between-entity** state lines (ally/enemy/mentor/trust…): `update` / `query` / `status_at` / `timeline` | (A,B) and (B,A) auto-normalised to same pair; same-chapter same-pair same-dimension change rejected; body still using old value → content gate warning every chapter |
| `novel_arc` | arc ledger: per-character **dimension** progression (growth/confidence/suspicion…): `update` / `query` / `status_at` / `diagnose` | `stalled` (≥15 chapters without progress) auto-logs a **major** quality debt; `no-move` (single entry, ≥20 chapters) warning; zero-token |
| `novel_quality` | book-level quality debt: `view` (how much is owed / which chapter is heaviest / should you stop and re-plan, plus a **quality trend** — per-chapter noai score / gate coverage / debt-level series with direction read and risk flags: is this book getting better or worse?) / `settle` a chapter's debt | three-tier (minor / major / hard); local defects don't block the book; force-passed hard gates must be re-checked; trend is computed zero-cost from existing audit/index/debt data (no new writes) |
| `novel_noai_scan` | eight-dimension anti-AI-smell scan + **prose-register checks** (clustered micro-action complements / volume-contrast phrasing / negation parallelism / teaser-style endings — report-only, not in the eight-dimension score) + **book-level writing-rule counts** (`bookRules` section, deterministic counting, report-only) | fully local, zero cost; auto-applies the book's style whitelist (phrases registered via `novel_style whitelist` as "mine, don't flag") before scanning; the `bookRules` key is omitted when the book has no rules |
| `novel_audit` | deterministic chapter audit + contract metrics + `continuity` whole-book consistency + `voice` voice-gene check + `platform` **Qidian / Fanqie / Jinjiang / Qimao / Feilu five-platform review** + `censor` **seven-category sensitivity self-check** | mechanical evidence; platform health table gives actionable fixes |
| `novel_style` | prose six-axis baseline (μ±σ band) + **mood spectrum 12 axes**: build baseline / check against (incl. dominant-mood drift); `whitelist` / `whitelist_add` / `whitelist_remove` manage the **book's style whitelist** (literal phrases registered as "mine, don't flag", masked before AI-flavor scanning); `rules` / `rules_add` / `rules_remove` manage the **book-level writing-rule ledger** (forbidden / risk / encourage: a "forbidden" phrase hit ≥1 **rejects the write-commit chain** (force can pass and is logged + hard debt), a "risk" cluster warns + batch debt, "encourage" only feeds the briefing; an empty ledger leaves the whole check silent — zero regression for old books; `novel_project init` drops a default seed ledger into new books, which you can edit or delete) | fully local, zero cost; reports numbers only, no labels; the whitelist is per-book, exact-match, and only touches the AI-flavor evidence surface and briefing injection (creates no gate); the writing rules are this book's discipline — the match is deterministic literal matching: it blocks the exact strings *you registered*, not what the model "understands" |
| `novel_propose` | proposal / list | edits go through proposals, user applies in panel; old versions never overwritten |
| `novel_import` | local book import (preview/import/**backfill gate replay**; file supports `.md`/`.txt`/`.docx` — docx split by Word heading styles and "Chapter N" rules) | pure-function chapter split; create book + versioned commit; docx uses `readBytes` byte channel (text channel corrupts binary), rejects zip64, 48MB decompress cap |
| `novel_export` | export whole book (md/txt + stats) | assembled in version order, written to `导出/` |
| `novel_diagnose` | golden-three-chapter four-axis diagnosis (hook / opening / conflict / infodump) | deterministic numbers, mechanical and model review separated |
| `novel_polish` | paragraph-level lesion localization + polish proposal submission + review-quote grounding (`review_quotes`) | polish also uses proposals, never overwrites old text; quotes must be found verbatim (whitespace-insensitive) in the body, too-short or missing quotes reject the whole chapter |
| `novel_search` | long-work search (build / query / annotate / status): returns chapter number + excerpt + hit ratio | index is a **derivative** (`book/.novel/index.db`), re-runnable after deletion; degrades without sqlite |
| `novel_library` | **book-library feed** (import/list/read/analyze/semantic/delete): `analyze` profiles chapter length / dialogue / paragraph rhythm / hooks / imagery; `semantic` extracts transferable techniques across seven dimensions, each backed by chapter evidence, plus a **vocabulary bank** (distinctive words + source quotes, verbatim-grounded) | `analyze` is zero-token; `semantic` reuses the existing `annotate` model route (no extra key), defaults to 3 chapters and caps each run at 5 chapters / 30,000 chars; one conservative JSON syntax repair never changes evidence, and every quote is still verified before writing `书库/<id>/语义拆书-第N-M章.md`; never joins book consistency judgments |
| `novel_extract` | proposes character cards, aliases, and worldbook entries from existing chapters | reuses `annotate`; every item needs verbatim evidence containing its name or alias; creates proposals only—users edit, select, and apply them in the panel, with conflict protection for later manual edits |
| `novel_glossary` | glossary (add/remove/list) | injected with context pack, prevents proper-noun mistranslation |
| `novel_clone_project` | clone whole book as template | stage reset, proposal and circuit-breaker counters cleared; character cards / worldbook / the whole ledger directory (facts / foreshadowing / cognition / relations / arcs / pledges / samples) / glossary / scene contracts / voice genes all carried along |

> **Parameter convention**: tool parameters deliberately use only scalars (string / integer / boolean); structured data is expressed with delimiter rows
> (e.g. ledger update `entity|key|value[|note]`) — friendly even to small quantized models.

## Data layout (one book = one directory in the session workspace)

```text
我的书/
├─ novel.json            # machine state: nine stages / approvals / chapter index / cast / proposal index / circuit-breaker count
├─ 大纲/全书大纲.md
├─ 大纲/细纲/第3章.md
├─ 人物/测试角色.md           # character card (Markdown, injected verbatim into briefing)
├─ 设定/世界书.json        # [{id, keywords[], content, always, priority}]
├─ 设定/术语表.json        # [{term, definition}]
├─ 设定/场景契约.json      # per-chapter cast / hidden characters / worldbook whitelist / forbidden items
├─ 设定/语言基因.json      # per-character: sentence length / logic / catchphrases / never-says / small gestures / register
├─ 设定/故事承诺书.md      # free-form pledge or local genre template, injected into chapter context
├─ 正文/第3章-雨夜来客-v2.md   # versioned, never overwritten
├─ 账本/facts.json        # [{entity, key, value, chapter, note}]
├─ 账本/伏笔.json          # [{id, setup, chapter, plan, payoffChapter}]
├─ 账本/relations.json     # between-entity relation state lines (ally/enemy/mentor/trust…)
├─ 账本/arcs.json          # per-character dimension progression (growth/confidence/suspicion…)
├─ 账本/cognition.json     # cognition ledger: who knows what / doesn't know / reader-known
├─ 账本/pledges.json       # narrative pledges: pledge/deadline/secret with due chapter
├─ 账本/样稿.json          # writing-sample library: approved samples and injection opt-ins
└─ .novel/
   ├─ audit.jsonl         # full action audit (who did what in which chapter, when rejected)
   ├─ batch-checkpoint.json # batch checkpoint + per-chapter records for status/errors/model metrics (running→done|partial)
   ├─ index.db            # search index (derivative: re-run novel_search build after deletion)
   ├─ invocations/         # idempotency receipts (duplicate-request detection; latest 200 / 30 days kept)
   ├─ recovery-pruned.json # bounded index of pruned recovery candidates (404 distinguishes pruned vs missing)
   ├─ annotations.json    # re-anchorable review annotations (open / resolved / stale)
   ├─ extraction-proposals.json # candidates awaiting user edit, selection, and approval
   ├─ preferences.json    # explicitly confirmed book-scoped author preferences
   ├─ reader-promises.json # structured genre checklist, cleared by a manual pledge
   └─ proposals/P3-xxx.json
```

A `书库/` directory **sibling** to the books may also exist at the workspace root — external novel feed, shared across books
(`library.json` + raw txt + optional semantic-analysis Markdown reports; not injected into the book context pack, not part of this book's consistency judgment).

All files live inside the session workspace and go through the host's `ctx.fs` (subject to sandbox and approval policy), so they drop straight into Git / Obsidian.
Uninstalling the plugin does not affect any book data.

## Configuration (cordis.patch.yml)

| Item | Default | Description |
| --- | --- | --- |
| minChapterChars | 2000 | per-chapter lower bound (mechanical-reject line, serial-web standard) |
| maxChapterChars | 4000 | per-chapter upper bound (over prompts to split) |
| contextBudgetChars | 6000 | pre-write briefing context-pack budget |
| scanTopK | 8 | max problems listed per dimension in scan report |
| repetitionWindow | 10 | sliding window for cross-chapter repetition detection (compare against previous N chapters) |
| skipPresetDeploy | false | skip preset deploy |
| requireHumanApprove | false | **Gate tightening B**: on = outline approval is human-channel only (panel / REST); the model tool surface `novel_outline approve` and import backfill-approve are rejected; off (default) keeps behavior unchanged |
| requireHumanProject | false | **Gate tightening C**: on = the four project-loosening entries are human-channel only (stage reset / nine-phase force / promise-template override / foreshadow force-payoff); the model surface rejects, the REST human channel stays open |
| engine.channels.\* | inherit current route | side channels (polish/proofread/annotate/expand/draft) override per channel; long-text channels (polish/proofread/draft) `timeoutMs` default 600000, short tasks (annotate/expand) default 512 tok / 60s |
| engine.channels.\*.maxTokens | 0 | 0 = not passed, inherits host's model-calibrated cap (keep default recommended); setting small explicitly gets burned through by the reasoning model's thinking + full rewrite (reports `OUTPUT_TRUNCATED`) |
| engine.retries | 2 | exponential backoff retries for side-channel calls |
| engine.attachSession | false | whether the side-channel flow writes to the session log; default off (that's what "doesn't occupy the main chat" means) |
| allowedHosts | [] | extra allowlist for the panel API: array of bare hostnames (no port, case-insensitive, Origin shares the same set); default empty = localhost/127.0.0.1/[::1] only, byte-identical to unconfigured; wildcards rejected. A custom domain also needs the host's `--trusted-host` (since v1.14.1 REST is gated by host admission) |
| autoOpenPanel | true | auto-open the Forge tab when DSH web loads; false only stops the auto-open, the tab stays persistent |
| search.autoAnnotate | true | auto-tag new index chunks after chapter commit (background, capped at 4 chunks); false turns it off entirely |

> The entire `engine` block can be omitted — omitting means "use the current route, retry 2×, don't write session", the most worry-free default.
> The plugin still loads when the host has no model service; only when a side channel is actually called does it return a readable error.

## Troubleshooting FAQ

| Symptom | Fix |
| --- | --- |
| No "🔨 Forge" tab in the right sidebar | Restart DSH web (bundle is snapshotted at process start) → **hard-refresh** the browser. The console should show `[novel-forge] client apply v…` |
| Panel button does nothing when clicked | Hard-refresh first; check the console for `[novel-forge]` logs. Developers can run the button sweep in `npm run preview` to locate it |
| Polish / proofread returns `503 engine not ready` | The current dsh process has no usable model service: confirm the model route is configured, the plugin is the latest build, and it has been restarted to take effect |
| Polish / proofread returns `NO_PARENT_AGENT` | The plugin first tries to auto-materialize by the "book's owning session" candidate; if that still fails, send a message in the session that owns the book (so the session agent stays resident), then retry from the panel |
| Polish returns `OUTPUT_TRUNCATED` | Model output was cut off by the cap. Keep `engine.channels.*.maxTokens` at the default 0 (inherits the host-calibrated value); don't set it small explicitly |
| Write rejected "outline not approved" | Run `novel_outline approve` first. To force-skip use `force` (logged to audit), not recommended |
| Write rejected "chapter N circuit-breaker active" | Triggered by 3 consecutive rejections on the same chapter. Go fix the outline or scene contract; the counter clears automatically once done |
| Mechanical check says "no chapter-end hook" but there clearly is one | The last character of the chapter must be a bare `？` / `！` / `……` — a following closing quote (" / 」) causes a miss |
| Mechanical check says "dialogue ratio 0" | Use Chinese curly quotes "" for dialogue in the body; corner brackets aren't recognized |
| Outline coverage 0% but the scene was written | Coverage matches the outline's "must-write scene" titles lexically (heuristic); align the scene title wording with the outline entry |
| "One-click write chapter" button 501 | By design: writing a chapter requires the briefing + multi-stage commit gates, and can only be done in a session |
| "Continue last batch" returns 409 `BATCH_RUNNING` | The last batch may still be running: wait for it to finish, or only resume after >10 minutes (anti-double-run guard; a stale checkpoint from a web restart auto-releases after timeout) |
| Panel returns 403 `FORBIDDEN_HOST` | The access address isn't localhost (you used a LAN IP or domain) — the plugin API only allows localhost/127.0.0.1/[::1]; open DSH web with a local address (see "Known boundaries" for the security model). A custom domain needs both: the bare hostname in the plugin's `allowedHosts` (e.g. `"forge.example.cn"`; no port, case-insensitive; default empty = localhost only) **and** `--trusted-host <host[:port]>` on the host command line. SSH tunnels / port changes always need no config |
| Panel returns 401 `UNAUTHORIZED` / 403 `FORBIDDEN_BY_HOST` | The request carries no host-authenticated browser session (since v1.14.1 REST is gated by host admission): open the panel with the token URL `dsh web` prints to mint the cookie; `FORBIDDEN_BY_HOST` means the host does not trust this Host — add `--trusted-host` as above |
| The Forge tab auto-opens on every load | By design (the Forge is a persistent right-sidebar tab). To stop the auto-open: plugin config `autoOpenPanel: false` — the tab stays in the sidebar, it just won't pop open on its own; a failed config read falls back to true (auto-open is a nicety and must not be held hostage by service availability) |
| After a few dozen chapters the whole turn fails with 400 `CONTEXT_WINDOW_EXCEEDED` / model token limit | Session history only grows: every chapter draft (twice — tool call + receipt) plus each briefing pack and all tool receipts stay in history (real-machine evidence: 42 chapters ≈ 490k input tokens). **The book is fine** — click "Create new session and hand off" in the panel (or copy the handoff summary into a new session) and continue with the next chapter; don't retry the old session. The fatigue banner and the write-chapter receipt raise a hard warning early based on a volume estimate (default: 60% of a 256k budget; the estimate is conservative — real history is only larger) |

## Development and testing

```bash
npm run setup-dev   # symlink the host SDK real package from a DSH checkout into local node_modules
npm run build       # src/client/ → lib/client.js (must run after editing client source; npm test runs it automatically)
npm run audit       # static self-check: ① called-but-not-imported/declared ② orphan dataset.X reads (also run as npm test pre-step)
npm run preview     # generate interactive UI preview preview/forge-ui.html (inlines real build + real host token, opens offline)
npm test            # node --test full suite (pure-logic unit + fake-fs full-chain smoke + REST behavior + real-validator output contract + headless behavior; count in the tests badge above)
node scripts/demo.mjs   # end-to-end demo: init → outline → write → ledger → scan → propose full flow
```

Development conventions (pure-logic/io separation, output.schema field-by-field consistency, peerDependencies, client source/build separation,
the three-step panel-entry contract, etc.) are in [AGENTS.md](./AGENTS.md).

## Known boundaries

- **Panel REST is gated by host admission** (security model, since v1.14.1): the API still passes the plugin's two defenses first — the `x-dsh-novel-forge` fence header blocks ordinary cross-origin, and the `Host`/`Origin` allowlist (`localhost`/`127.0.0.1`/`[::1]`) blocks DNS rebinding — and then asks the host whether the request carries a **browser session** (`connection.requestRejection`; `connection.admit` on 0.2.3+), the same gate DSH's own `/api` uses. Requests therefore need the session cookie minted by opening the token URL `dsh web` prints — **another local process with just the fence header can no longer call write endpoints**. If the host offers no admission service (dsh < 0.2.2) the panel API answers 503 (fail-closed). Port changes and SSH tunnels still need no config; a custom domain needs both: the bare hostname in the plugin's `allowedHosts` (issue #7; default empty array = byte-identical behavior, wildcards rejected) **and** `--trusted-host <host[:port]>` on the host command line (otherwise the host gate returns 403 `FORBIDDEN_BY_HOST`).
- **REST request errors are classified**: malformed JSON returns `400 BAD_BODY`; bodies over 4 MiB return `413 BODY_TOO_LARGE`; `500 IO_FAILURE` is reserved for actual service/IO failures so clients can respond by error code.
- The anti-AI-smell wordlist and thresholds are **heuristic** — they catch only visible symptoms and don't promise a "cure"; the structural metrics (rhythm variance / information dilution) are what make it stronger than a pure wordlist.
- **Writing rules / dialogue-stiffness are deterministic literal matching, not semantic reading**: they block the exact strings *you registered* (rephrase it and it slips through). Dialogue-cause completeness ("this line has no setup") and personification/precision — the semantic class of bugs — are out of reach for a wordlist by construction; those lean on the worldbook setting entries + the cognition ledger + human review. Find the bad line → register it as a ⑭ phrase → it becomes a hard block; this loop needs you to feed it real-book evidence.
- `novel_audit` only produces deterministic evidence; "model review" happens in the session; the side-channel engine only serves internal chores (polish / proofread / annotate / draft) and doesn't change the line that "audit tools don't call the model".
- Batch-draft concurrency cap is **4** (default 1; forced down to 1 when the book has no scene contract); concurrency only applies to drafting, commit is always serial.
- `novel_search` is **lexical retrieval + LLM label enhancement**, not embedding semantic retrieval; the index is a single-file sqlite, not stress-tested on 100k-block mega-books; `annotate` incurs real token cost (default at most 20 blocks per run).
- Cross-chapter repetition detection is a sliding window (default previous 10 chapters, adjustable) — repetition beyond the window isn't caught; worldbook recursive activation is capped at 2 rounds.
- Panel TTS uses Web Speech synthesis, with body chunking to prevent Chrome long-text stalls; environments without a speech engine return a readable error.

## Community / feedback

- ⭐ Star: [huangziyuan-general/dsh-novel-forge](https://github.com/huangziyuan-general/dsh-novel-forge) (install count feeds the dshmarket Most installed board).
- Issues: install / gate / audit / panel problems — [open an issue](https://github.com/huangziyuan-general/dsh-novel-forge/issues). For button no-op reports, attach the `[novel-forge]` console log.
- Suggestions and discussion: same channel, just pick the enhancement / discussion label.
- Contributing: read the architecture invariants in [AGENTS.md](./AGENTS.md) before touching tools; after changing src/client/ run npm run build, and keep npm test + npm run audit clean before submitting.

## License

See [LICENSE](./LICENSE).
