# Contributing to CoalMine

CoalMine is the 9-canary quality-safeguard suite of the [TheColliery](https://github.com/TheColliery) series. Issues, bug reports, and pull requests are welcome.

---

## 🤝 Proposing a Change

1. **Open an issue first** describing the bug, false positive/negative, or proposed canary/rule change (especially for any `SKILL.md` edit).
2. Make the change and keep the verification gates green (below).
3. For detection behaviour, validate it against a real fixture—a finding must be grounded in evidence, never inflated.

---

## 💻 Developing & Testing

CoalMine is **zero-dependency** (Node.js built-ins only, Node 22+). No `npm install` is required.

Keep the gates green before and after editing:

```bash
node scripts/build-plugin.mjs   # re-inject the _shared regions into each skill + rebuild plugin/
node scripts/verify.mjs         # validate config, plugin sync, version pins, and dist-vs-CHANGELOG coverage
node scripts/test.mjs           # zero-dep unit + hermetic hook tests (node --test)
node scripts/consistency.mjs    # cross-doc counts, doctrine mirrors, well-formed stamps — gated via .githooks, not CI
```

This repo's own gates are tracked in `.githooks/`. Enable them once per clone—a fresh clone is ungated until you do (check with `git config --get core.hooksPath`):

```bash
git config core.hooksPath .githooks
```

pre-commit and pre-push run, in this order: the secret scan (`scripts/secret-gate.mjs`); `scripts/test.mjs`; the PowerShell parity tests when `pwsh` is on PATH (otherwise the hook prints a `SKIP` line); `scripts/verify.mjs`; `scripts/consistency.mjs`. A commit then scans the tree it is about to record, as its last step. A hook that reaches its end prints one last line (`pre-commit: the gate finished, every check passed`, or `pre-push: ...`), and a commit or a push counts as checked only with that line. `consistency.mjs`'s doctrine-mirror check compares `.claude/rules/ecc/`/`.agents/rules/ecc/` at a resolved base—the cwd when it holds a rule home and is not inside this repo, otherwise this repo's own root if it carries both trees, else its parent directory if that's where they live (the umbrella, `TheColliery/`, on the layout CoalMine ships from), else it silently compares nothing (a standalone clone with no rule home has nothing to check). `--base <dir>` compares the rule homes under `<dir>` instead, and fails loud when neither home is there. It stays out of `verify.mjs`/CI on purpose—CI checks out only this repo, with no umbrella sibling to find.

`verify.mjs` also gates a missing `CHANGELOG.md` entry when the shipped `plugin/` dist changes (task #38)—it needs a reachable version tag as its baseline. `.github/workflows/ci.yml`'s checkout step now sets `fetch-depth: 0` (all history and tags—a CI run had no tag to compare against before this), so a tag should be reachable there too; that is a fact about the checkout step's configured inputs, not a confirmed CI result, since it hasn't been observed on a real run. The local pre-commit/pre-push gate is the one proven to catch a missing entry today. An advisory `skill-checks` workflow (NVIDIA SkillEvaluator Tier 1) runs on pull requests (or by hand), not on a push to `main`: a named divergence whose reason is in the workflow file; it is advisory, not a required check.

### Development Rules
* **`skills/_shared/` is the Single Source of Truth** for shared blocks (language header, escalation footer, orchestration). Edit there, then run `node scripts/build-plugin.mjs` to re-inject; never hand-edit the generated regions inside a skill.
* **Rebuild `plugin/`** after editing `skills/`, `hooks/`, or `.claude-plugin/plugin.json`—it is generated output.
* **Keep hooks Phoenix-pure:** zero dependencies, fail-silent (wrap in try/catch, never set a non-zero exit, never call `process.exit()`), no network, 100% local. Every hook ships a hermetic spawn test.
* **Add unit tests:** a helper in `scripts/lib/` gets a `*.test.mjs` beside it; some helpers have none yet. After a new test, run `node scripts/test.mjs --write-floors`: it writes `scripts/test-expect.json` anew, the fewest tests each test file may report, and never lowers one.
* **Trigger-file texts:** a template in `platform-configs/` that carries CoalMine's markers has every block it ever shipped listed in `scripts/lib/trigger-block-texts.mjs`. A change to a template adds its new block there first: the gate refuses the change until the row is in, and its message says so.
* **Sandbox `HOME` in every installer/configure spawn:** a test or a manual probe of `install.mjs`/`configure.mjs` points `TEMP`/`TMP`/`TMPDIR`/`USERPROFILE`/`HOME` at an explicit throwaway sandbox directory—it may equal the call's own fixture `cwd`, never a real tree—and never the operator's real machine. **The fixture `cwd` itself lives outside the operator's real home tree (on Windows, `os.tmpdir()` is inside it: use a drive-root lab directory), or `HOME` stays real:** a sandboxed `HOME` makes the real profile look like any other directory, so a walk upward from a fixture under it can find the real `~/.claude/.coalmine.json` (this is how the 2026-09-26 incident moved a real global config). `configure.mjs` now anchors on a nested legacy config only at its own cwd, but a probe does not rely on that. **Unsandboxed**, a bare `claude` target (or a regression in `targets.mjs`'s `ALL_EXCLUDE`, which excludes `claude` from `all` today) writes into the real `~/.claude/skills/`, and `configure.mjs --global` writes `~/.claude/.coalmine.json`; sandboxed, both resolve harmlessly inside the fixture.
* **Code style:** 2-space indent, semicolons, single quotes, Node built-ins only.
* **Language:** shipped source and docs stay in English.

---

## 🖥️ Supported Platforms

`SKILL.md` is an open standard. CoalMine installs on Claude Code (plugin `coalmine@coalmine`) and any subagent-capable agent via `node /path/to/CoalMine/scripts/install.mjs <agent|all>` (writes to that agent's skills folder, e.g. `.agents/skills/`). See the [README](README.md#-universal-agent-support) for the full agent matrix and what ports where.

**Two tiers, honestly.** Any subagent agent **works with** CoalMine through the open `SKILL.md` standard (the canaries just run)—usable today with no probe. The canaries are **validated** on Claude Code (full, with the auto-trigger hooks) and Antigravity (skills run; the auto-trigger hooks auto-wire on Claude Code only, and the Antigravity 2.0 and Gemini CLI hook adapters in the same files are built and tested but not yet confirmed by a live session, which the README calls *primed*). Validation follows *access*, not a request queue: if you run a platform we haven't, open an issue and we'll walk you through a one-off capability probe **you run** on your side, then we confirm it and add it to the validated matrix. The probe prompts stay private, and we never mark a platform "validated" until it's actually been run there—the free, open-standard path is always there; "validated" is earned by whoever has the platform.

---

## 🗂️ Project Layout

| Path | Purpose |
|---|---|
| `skills/<canary>/SKILL.md` | The 9 canary skills (the audits). |
| `skills/_shared/` | Shared blocks injected into each skill at build time. |
| `hooks/` | Phoenix-pure lifecycle hooks that ship (rot-canary auto-scan, conductor). |
| `.githooks/` | This repo's own pre-commit/pre-push gates: the secret scan, the tests, `verify.mjs` and `consistency.mjs`; tracked, enabled via `core.hooksPath`. |
| `commands/` | Slash-commands (`/coalmine:stats`, `/coalmine:update`). |
| `scripts/` | `build-plugin`, `verify`, `consistency`, `install`, `configure` + `lib/`. |
| `plugin/` | Generated Claude Code plugin distribution. |
| `platform-configs/` | Per-agent install templates + manual hook snippets. |
| `alt/` | PowerShell fallback hooks for Node-less Windows setups. |
| `agents/coalmine-scanner.md` | Read-only scan worker for Heavy-tier fan-out. |

---

## 🚀 Releasing (Maintainers)

Bump the version in `.claude-plugin/plugin.json` → add a `CHANGELOG.md` entry → ensure `verify.mjs`, the test suite, and `consistency.mjs` pass (all three run automatically on commit/push once `.githooks/` is enabled, per above) → commit → create a signed annotated git tag (`vX.Y.Z`) → push `--follow-tags`. Do not create the Release by hand: the tag push runs `.github/workflows/claude-ai-zips.yml`, the sole creator of this repo's Releases. It derives the Release title (`vX.Y.Z - <summary>`) and body from the `CHANGELOG.md` entry, builds and attaches one ZIP per skill and `SHA256SUMS.txt`, and re-reads the Release by hash. So the top `CHANGELOG.md` entry must be a dated `## [X.Y.Z]` heading (never `[Unreleased]`) that matches the tag, and its first line must be a one-line summary above the first `###` section; without one, `scripts/release-notes.mjs` throws a `ChangelogShapeError` and the run fails. After the push, read that workflow run, then GET the Release and re-read its title and body by SHA256 against the derived text. A tag with a hyphen (a pre-release) gets no Release.

---

## 📄 License & Conduct

Contributions are licensed under the [Apache License 2.0](LICENSE). Assume good faith and be respectful. Report security issues per [SECURITY.md](SECURITY.md); if a canary itself misbehaves, file it via the repo issues.
