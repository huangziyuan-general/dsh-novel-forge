> Extracted from the [main README](../../README.en.md) verbatim.
> For installation see [INSTALL.md](INSTALL.md); for tools see [TOOLS.md](TOOLS.md).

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
the three-step panel-entry contract, etc.) are in [AGENTS.md](../../AGENTS.md).

---

[← Back to main README](../../README.en.md)
