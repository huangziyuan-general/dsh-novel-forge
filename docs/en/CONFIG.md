> Extracted from the [main README](../../README.en.md) verbatim.
> For installation see [INSTALL.md](INSTALL.md); for tools see [TOOLS.md](TOOLS.md).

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

---

[← Back to main README](../../README.en.md)
