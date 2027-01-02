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
| requireHumanApprove | true | **Gate B**: on by default — outline approval is human-only (panel/REST); model-side `novel_outline approve` and import backfill approval are rejected. Toggle in panel Settings → Human gates (off = model may self-approve, fully automatic) |
| requireHumanProject | true | **Gate C**: on by default — project loosening actions (stage reset / phase force / promise overwrite / foreshadow payoff force / approved strategy blueprint overwrite & approval / destructive-restore actions: snapshot restore, purge trash, execute rollback, cancel rollback, promise version restore) are human-only. The model face refuses; the human channel (REST, and the panel's "Maintenance" card) always works. Toggle in panel Settings |
| strategyGate | block | **Strategy blueprint gate**: `block` = a new book with no chapters written cannot write prose without a complete, approved strategy blueprint (existing books downgrade to warning + `strategy-gap` major debt); `warn` = warn only; `off` = strategy layer disabled |
| engine.channels.\* | inherit the selected model | side channels (polish/proofread/annotate/expand/draft/ledger/consistency) override per channel; when omitted, uses the current session's model selection (`agent.model.current()`), then the DSH default model service (`agentDefaultModel.currentSelection()`, plain-object compatible with older hosts); long-text channels (polish/proofread/draft) `timeoutMs` default 600000, short-task timeouts annotate/expand 60s and ledger 120s; all channels inherit the host's model-calibrated output cap by default (`maxTokens: 0`), only consistency defaults to 2048 tok / 120s (called only when `consistencyReview.enabled`) |
| engine.channels.\*.maxTokens | 0 | 0 = not passed, inherits host's model-calibrated cap (keep default recommended); setting small explicitly gets burned through by the reasoning model's thinking + full rewrite (reports `OUTPUT_TRUNCATED`) |
| engine.retries | 2 | exponential backoff retries for side-channel calls |
| engine.attachSession | false | whether the side-channel flow writes to the session log; default off (that's what "doesn't occupy the main chat" means) |
| allowedHosts | [] | extra allowlist for the panel API: array of bare hostnames (no port, case-insensitive, Origin shares the same set); default empty = localhost/127.0.0.1/[::1] only, byte-identical to unconfigured; wildcards rejected. A custom domain also needs the host's `--trusted-host` (since v1.14.1 REST is gated by host admission) |
| autoOpenPanel | true | auto-open the Forge tab when DSH web loads; false only stops the auto-open, the tab stays persistent |
| search.autoAnnotate | true | auto-tag new index chunks after chapter commit (foreground write paths wait for this pass; at most 12 chunks per run, current chapter first, leftover budget fills older untagged chapters); false turns it off entirely |
| ledgerExtract.enabled | true | after any of the three write paths (batch drafting / panel save / proposal apply) auto-extract ledger rows in the background: extract "state changes that actually happened in the body" → dual evidence verification → pending fact rows, replacing `batch-no-ledger` debt with `ledger-pending` (awaiting your review); set `false` explicitly to return to lite (only the `batch-no-ledger` major debt, zero model cost) |
| ledgerExtract.maxLines | 8 | cap on extracted rows per chapter (overflow is dropped and the debt remains — prevents a model from flooding the ledger in one go) |
| consistencyReview.enabled | false | **character consistency review** (one model call per chapter comparing "setting cards vs this chapter's behavior" — semantic constraints like behavior rules can't be caught by word lists): hits become warnings + `character-inconsistency` major debt, **never blocks**; silently skipped when engine is unavailable. Off by default = zero model cost; on adds one call per chapter (consistency short channel) |
| draftRepair.enabled | false | batch drafting **bounded repair loop**: when the body gate rejects a commit (mechanical audit / content gate / outline bans), feed the rejection reason back to the model for a full rewrite and resubmit; off by default (keeps "rejected chapters stay candidates, resume manually") |
| draftRepair.rounds | 2 | repair rounds per chapter cap (1–3; the 3rd rejection trips the same-chapter breaker, hard cap 3). Budget exhausted and still rejected → chapter settles as a `needs-attention` checkpoint (fix outline/contract and resume), no runaway calls |
| includeHostCompensation | false | **host-compensation discipline switch**: entries marked `compensation` in `lib/discipline.js` (present-delivery degradation, turn output budget eaten by preamble) are not injected by default — they compensate for host/protocol problems, not writing discipline, and cost resident tokens every turn. Turn on when an older host still hits those shapes (finish deadlock / a write turn truncated by preamble); behavior returns to 1.15.x. Originals stay in the single source — no knowledge lost |
| engine.http.baseUrl | (empty = off) | **BYO direct HTTP**: side channels (polish / proofread / annotate / expand / draft / ledger extract / consistency review) call your own OpenAI-compatible endpoint instead of the host route. Give the root **including the version segment** (e.g. `https://<your-endpoint>/v1`; the plugin appends `/chat/completions`); protocol must be http/https. When the host has a model service the **host route wins** — this block only matters when the host has none |
| engine.http.apiKey | (empty) | Bearer credential for that endpoint. Empty = the endpoint needs no credential (common for local inference servers). **The panel does not offer this knob** — secret-bearing knobs stay out of the panel whitelist; edit `~/.dsh/cordis.patch.yml` by hand |
| engine.http.model | (empty) | Model name. On the HTTP transport the model has a single source: per-channel `engine.channels.*.model` overrides do not apply on this line |
| search.embedding.enabled | false | **Retrieval vector layer**: adds a semantic recall route to long-form search (a paraphrase still finds the original paragraph). On = body chunks are sent to your embedding endpoint to be vectorized; off = purely local lexical retrieval, zero outbound traffic |
| search.embedding.baseUrl | (empty) | Embedding endpoint root (including the version segment; the plugin appends `/embeddings`). Required when `enabled=true` |
| search.embedding.model | (empty) | Embedding model name. Required when `enabled=true`. **Changing the model invalidates the whole vector cache** (cache keys carry the model identity, so vectors from one model are never mixed into another model's coordinate space — that would silently retrieve the wrong passage) |
| search.embedding.apiKey | (empty) | Embedding endpoint credential. Also not in the panel — edit the patch file by hand |
| search.embedding.dims | 0 | 0 = take the dimension from the endpoint's response (no pre-check); a positive number = verify dimensions up front, skip and report the batch on mismatch (keeps wrong-dimension vectors out of the cache) |

> The entire `engine` block can be omitted — omitting means "use the current route, retry 2×, don't write session", the most worry-free default.
> The plugin still loads when the host has no model service; only when a side channel is actually called does it return a readable error.

### Outbound traffic (what leaves your machine once you configure an endpoint)

By default **nothing leaves**: when the host route is available, every model call goes through the host;
retrieval, gates and audits are computed locally. The plugin only talks to the network on its own when you
**explicitly configure** one of the two endpoint kinds below — and those requests **bypass the host** and go
straight to the address you wrote.

| Channel | What leaves the machine | When | How to turn it off |
| --- | --- | --- | --- |
| `engine.http` (BYO direct HTTP) | prompts and model output of the side channels (polish / proofread / annotate / expand / draft / ledger extract / consistency review input fragments) | when those side channels are called | drop the whole `engine.http` block → back to the host route |
| `search.embedding` (retrieval vector layer) | **chunks of your own manuscript** (~300 chars each) and your search queries | during index build / after a chapter write / panel save / proposal apply (vector backfill), and on every `novel_search query` | `search.embedding.enabled: false` → local lexical retrieval only |

Two things worth knowing: vector backfill runs in the **background** (the chapter commit returns immediately,
it does not wait for embeddings), and an embedding failure only disables the semantic route — lexical
retrieval keeps working. The vector cache is a **derived artifact**: delete `book/.novel/index.db` and re-run
`novel_search build` to rebuild it.

The MCP channel configures both endpoint kinds through environment variables
(`NOVEL_FORGE_API_BASE/KEY/MODEL`, `NOVEL_FORGE_EMBED_BASE/KEY/MODEL`) — see the MCP install guide.

---

[← Back to main README](../../README.en.md)
