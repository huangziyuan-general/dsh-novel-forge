> Extracted from the [main README](../../README.en.md) verbatim.
> For installation see [INSTALL.md](INSTALL.md); for tools see [TOOLS.md](TOOLS.md).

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

---

[← Back to main README](../../README.en.md)
