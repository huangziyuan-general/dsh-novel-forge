> Extracted from the [main README](../../README.en.md) verbatim.
> For installation see [INSTALL.md](INSTALL.md); for tools see [TOOLS.md](TOOLS.md).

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

---

[← Back to main README](../../README.en.md)
