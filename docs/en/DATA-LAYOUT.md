> Extracted from the [main README](../../README.en.md).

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
   ├─ commit-journal.json # commit transaction log (pending ledger deltas shared by chapter
   │                        writes / proposal applies / panel saves; after a crash between
   │                        novel.json and the ledger, the next commit replays them;
   │                        conflicts become a hard debt for manual review. Safe to delete
   │                        once confirmed useless)
   └─ proposals/P3-xxx.json
```

A `书库/` directory **sibling** to the books may also exist at the workspace root — external novel feed, shared across books
(`library.json` + raw txt + optional semantic-analysis Markdown reports; not injected into the book context pack, not part of this book's consistency judgment).

All files live inside the session workspace and go through the host's `ctx.fs` (subject to sandbox and approval policy), so they drop straight into Git / Obsidian.
Uninstalling the plugin does not affect any book data.

---

[← Back to main README](../../README.en.md)
