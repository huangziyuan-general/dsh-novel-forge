> Extracted from the [main README](../../README.en.md).

## AI writing failure modes

The failure modes of AI long-form writing aren't magic — each has an engineering answer. Here are the five that hurt most; the full 23-row table is in the collapsible section below:

| Most painful | Hard constraint | Entry point |
| --- | --- | --- |
| Setting / power-scaling collapse | Fact ledger: same-chapter value change = conflict rejection | `novel_ledger` |
| Model can't see prior text | Pre-write briefing assembles the context pack within budget; even past 100 chapters you can still retrieve paragraphs | `novel_briefing` / `novel_search` |
| Spoiling the suspense early | Hidden-character dossiers stay out of context; if the name appears in the body, the content gate rejects it | `novel_scene` |
| AI smell | Eight-dimension structural scan (fully local, zero model cost) | `novel_noai_scan` |
| Every character sounds the same | Voice-gene cards injected structurally; review checks against taboo words | `novel_character voice` |

<details>
<summary>Full 23-row hard-constraint table (incl. word count, platform review, batch drafting, session fatigue, ineffective-rewrite, etc.)</summary>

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
| Writing into someone else's head | POV-intrusion check (⑮, zero token): the viewpoint character comes from the scene contract's pov / povMode fields (otherwise inferred from the text); narration entering a **non-viewpoint** character's mind is named with line number and quote — warning level (does not block the commit); "he thought…" inside dialogue and the narrator's own speculation are not flagged | `novel_write_chapter` ⑮ |
| Same version number, no real change | Ineffective-rewrite observation (the 31-chapter incident pattern): a same-chapter commit whose **substantive sentences are zero net-change** vs. the latest version (normalized sentence-set compare) → reported, not blocked, pointing at "change the input, not the resampling"; a genuine edit is never flagged | `novel_write_chapter` / `novel_propose` |
| Machine inertia keeps force-passing | Hard-debt settlement gate: a "should-have-rejected but force-passed" event is a hard debt — when an unsettled hard debt exists, the machine channel (model / batch) is deterministically blocked; the human channel just tops a review checklist (pass is logged, never locks you out) | `novel_write_chapter` |
| Doesn't fit platform taste | Five platform review tables: Qidian checks structure / chapter-end hook; Fanqie checks the first 1000 chars for payoffs; Jinjiang checks chapter-length floor and a no-suffering opening; Qimao checks strong emotion and the chapter-end hook; Feilu checks ultra-fast pacing / an early golden finger / payoff density | `novel_audit platform` |
| Crossing platform red lines | Seven-category sensitivity self-check; hits return line numbers and fixes | `novel_audit censor` |
| Internal chores flood the main chat | Side-channel direct calls: polish / proofread / annotate / draft run on independent flows — no main-chat occupation, no session-log writing; results surface only as proposals | `lib/engine.js` |
| Batch drafting bypassing gates | Concurrent generation, serial commit: every chapter still passes the same gate; a single-chapter failure doesn't roll back the whole batch | `draft-batch` |
| Batch drafting interrupted midway | Checkpoint: after each chapter commits, `.novel/batch-checkpoint.json` is written; `resume:true` continues from the checkpoint — committed chapters are skipped automatically, only unfinished ones retry | `draft-batch resume` |
| Same session keeps getting shorter | Session-fatigue detection: first drafts declining within the session (second half < 75% of the first half), or a session average under 70% of other sessions' first drafts, or ≥8 consecutive chapters in one session, triggers a warning; "create new session and hand off" builds a new session in one click (with archiving if available), and the handoff summary auto-copies to clipboard | Panel fatigue banner |
</details>

---

[← Back to main README](../../README.en.md)
