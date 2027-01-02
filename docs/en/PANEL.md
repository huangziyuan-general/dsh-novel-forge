> Extracted from the [main README](../../README.en.md).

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
| Maintenance (danger zone) | bottom of the detail page's "Check" tab | the **author channel** for destructive / restore actions: restore from a book-state snapshot, purge the trash, execute a rollback (archives chapters after `to` as an old line — chapter files and ledger rows are all kept), cancel a rollback, restore an older promise version. The model face locks this family while the human gate is on — without a matching human channel those actions would be unreachable in the host. First click arms, second click executes; a rollback only archives the old line, it never deletes chapter version files |
| 📋 Overview | detail page | archive / outline / character cards / timeline summary; read chapter (📖 reading card), save, **export**, **golden-three-chapter diagnosis** |
| Ledger changes (optional) | writing desk / every proposal card | submit `facts_updates` / `facts_evidence` / `cognition_updates` alongside a save or a proposal apply (same shape as chapter writing and the REST input); evidence is verified verbatim, same-chapter value conflicts are rejected, failures show the reason and keep your input. **Empty = nothing is sent**, so background extraction (`ledgerExtract`) still runs. Proposal-card drafts are keyed by proposal id (lines typed for chapter 3 never leak to chapter 5) and travel with either "apply" or "apply merged draft" |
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
| Proposal approval | detail page | apply / discard, or merge base, proposal, and current text paragraph by paragraph; conflicts default to current text and stale version/hash checks reject the write; old versions are never overwritten. Both apply paths take the optional ledger block above; the receipt reports how many rows landed, and when evidence fails or a same-chapter conflict occurs the input is kept and the server's reason plus the old value are shown |

---

[← Back to main README](../../README.en.md)
