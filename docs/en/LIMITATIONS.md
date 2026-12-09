> Extracted from the [main README](../../README.en.md) verbatim.
> For installation see [INSTALL.md](INSTALL.md); for tools see [TOOLS.md](TOOLS.md).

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

---

[← Back to main README](../../README.en.md)
