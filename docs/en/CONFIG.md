> Extracted from the [main README](../../README.en.md).

## Configuration (cordis.patch.yml)

| Item | Default | Description |
| --- | --- | --- |
| minChapterChars | 2000 | per-chapter lower bound (mechanical-reject line, serial-web standard) |
| maxChapterChars | 4000 | per-chapter upper bound (over prompts to split) |
| contextBudgetChars | 6000 | pre-write briefing **core pack** budget (outline/contracts/ledgers/character cards etc.). The ~20 append sections pushed after the core pack (char target, writing rules, samples, health checks…) get a separate hard budget = half this value (floor 1200 chars): essential sections always fit, the rest are dropped over budget and named in `dropped`/warnings. The briefing receipt's "budget accounting" line reports both ledgers (used/limit) and the total; `totalChars` is what the model actually sees |
| scanTopK | 8 | max problems listed per dimension in scan report |
| repetitionWindow | 10 | sliding window for cross-chapter repetition detection (compare against previous N chapters) |
| skipPresetDeploy | false | skip preset deploy |
| requireHumanApprove | false | **Gate tightening B**: on = outline approval is human-channel only (panel / REST); the model tool surface `novel_outline approve` and import backfill-approve are rejected; off (default) keeps behavior unchanged |
| requireHumanProject | false | **Gate tightening C**: on = the four project-loosening entries are human-channel only (stage reset / nine-phase force / promise-template override / foreshadow force-payoff); the model surface rejects, the REST human channel stays open |
| engine.channels.\* | inherit the selected model | side channels (polish/proofread/annotate/expand/draft/ledger/consistency) override per channel; when omitted, uses the current session's model selection (`agent.model.current()`), then the DSH default model service (`agentDefaultModel.currentSelection()`, plain-object compatible with older hosts); long-text channels (polish/proofread/draft) `timeoutMs` default 600000, short tasks (annotate/expand/ledger) default 512 tok (ledger timeout 120s; consistency 2048 tok / 120s, only called when `consistencyReview.enabled`) |
| engine.channels.\*.maxTokens | 0 | 0 = not passed, inherits host's model-calibrated cap (keep default recommended); setting small explicitly gets burned through by the reasoning model's thinking + full rewrite (reports `OUTPUT_TRUNCATED`) |
| engine.retries | 2 | exponential backoff retries for side-channel calls |
| engine.attachSession | false | whether the side-channel flow writes to the session log; default off (that's what "doesn't occupy the main chat" means) |
| allowedHosts | [] | extra allowlist for the panel API: array of bare hostnames (no port, case-insensitive, Origin shares the same set); default empty = localhost/127.0.0.1/[::1] only, byte-identical to unconfigured; wildcards rejected. A custom domain also needs the host's `--trusted-host` (since v1.14.1 REST is gated by host admission) |
| autoOpenPanel | true | auto-open the Forge tab when DSH web loads; false only stops the auto-open, the tab stays persistent |
| search.autoAnnotate | true | auto-tag new index chunks after chapter commit (background, capped at 4 chunks); false turns it off entirely |
| ledgerExtract.enabled | true | after any of the three write paths (batch drafting / panel save / proposal apply) auto-extract ledger rows in the background: extract "state changes that actually happened in the body" → dual evidence verification → pending fact rows, replacing `batch-no-ledger` debt with `ledger-pending` (awaiting your review); set `false` explicitly to return to lite (only the `batch-no-ledger` major debt, zero model cost) |
| ledgerExtract.maxLines | 8 | cap on extracted rows per chapter (overflow is dropped and the debt remains — prevents a model from flooding the ledger in one go) |
| consistencyReview.enabled | false | **character consistency review** (one model call per chapter comparing "setting cards vs this chapter's behavior" — semantic constraints like behavior rules can't be caught by word lists): hits become warnings + `character-inconsistency` major debt, **never blocks**; silently skipped when engine is unavailable. Off by default = zero model cost; on adds one call per chapter (consistency short channel) |
| draftRepair.enabled | false | batch drafting **bounded repair loop**: when the body gate rejects a commit (mechanical audit / content gate / outline bans), feed the rejection reason back to the model for a full rewrite and resubmit; off by default (keeps "rejected chapters stay candidates, resume manually") |
| draftRepair.rounds | 2 | repair rounds per chapter cap (1–3; the 3rd rejection trips the same-chapter breaker, hard cap 3). Budget exhausted and still rejected → chapter settles as a `needs-attention` checkpoint (fix outline/contract and resume), no runaway calls |
| includeHostCompensation | false | **host-compensation discipline switch**: entries marked `compensation` in `lib/discipline.js` (present-delivery degradation, turn output budget eaten by preamble) are not injected by default — they compensate for host/protocol problems, not writing discipline, and cost resident tokens every turn. Turn on when an older host still hits those shapes (finish deadlock / a write turn truncated by preamble); behavior returns to 1.15.x. Originals stay in the single source — no knowledge lost |

> The entire `engine` block can be omitted — omitting means "use the current route, retry 2×, don't write session", the most worry-free default.
> The plugin still loads when the host has no model service; only when a side channel is actually called does it return a readable error.

---

[← Back to main README](../../README.en.md)
