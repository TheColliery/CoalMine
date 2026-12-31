<div align="center">

# 🐤 CoalMine

> *A mine's canary dies first so the miners live—these nine die first so your codebase lives.*

**9 Quality-Safeguard Canaries for AI Coding Agents**—Detect code rot, weak rules, hallucinations, supply-chain vulnerabilities, brittle architectures, and API contract drift before they pollute your codebase.

![version](https://img.shields.io/github/v/tag/TheColliery/CoalMine?label=version&color=blue)
![license](https://img.shields.io/badge/license-Apache_2.0-blue)
![status](https://img.shields.io/badge/status-live-brightgreen)
![SKILL.md](https://img.shields.io/badge/SKILL.md-open_standard_·_major_agents-success)
![skills](https://img.shields.io/badge/skills-9-success)
![CodeRabbit Pull Request Reviews](https://img.shields.io/coderabbit/prs/github/TheColliery/CoalMine?utm_source=oss&utm_medium=github&utm_campaign=TheColliery%2FCoalMine&labelColor=171717&color=FF570A&link=https%3A%2F%2Fcoderabbit.ai&label=CodeRabbit+Reviews)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16501/badge)](https://www.bestpractices.dev/projects/16501)

![Claude Code](https://img.shields.io/badge/Claude_Code-validated-brightgreen)
![Antigravity](https://img.shields.io/badge/Antigravity-validated_canaries_·_primed_auto--cadence-brightgreen)
![Cursor](https://img.shields.io/badge/Cursor-works_with-blue)
![Codex](https://img.shields.io/badge/Codex-works_with-blue)
![Gemini CLI](https://img.shields.io/badge/Gemini_CLI-works_with-blue)
![Cline](https://img.shields.io/badge/Cline-works_with-blue)
![Copilot](https://img.shields.io/badge/Copilot-works_with-blue)
![claude.ai](https://img.shields.io/badge/claude.ai-ZIP_upload_confirmed_2026--10--09-blue)

[Design Principles](https://github.com/TheColliery/.github/blob/main/DESIGN-PRINCIPLES.md) · [Benchmark](https://github.com/TheColliery/.github/tree/main/benchmarks/CoalMine) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Privacy](PRIVACY.md) · [Releases](https://github.com/TheColliery/CoalMine/releases)

**Docs:** [docs.thecolliery.org/tools](https://docs.thecolliery.org/tools)

**Part of [TheColliery](https://github.com/TheColliery)**—siblings: **[CoalTipple](https://github.com/TheColliery/CoalTipple)** (model/effort routing) · **[CoalBoard](https://github.com/TheColliery/CoalBoard)** (consensus & debate board) · **[CoalHearth](https://github.com/TheColliery/CoalHearth)** (session warm-resume) · **[CoalFace](https://github.com/TheColliery/CoalFace)** (fan-out discipline) · **[CoalWash](https://github.com/TheColliery/CoalWash)** (memory defrag) · **[CoalLedger](https://github.com/TheColliery/CoalLedger)** (docs health).

</div>

---

## 🐤 The 9 Canaries

| Skill Name | Catches | Run Mode |
|---|---|---|
| **`rot-canary`** | Dead code, bugs, resource leaks, race conditions, silent failures, stale docs | **Auto + Manual** (runs on session end / manual trigger) |
| **`gold-standard`** | Audits project completeness against world-class exemplars. Known issue: in a headless run, FILL may still try to write a rules file before FILL is chosen (measured on haiku: 1 of 5 on the maintainer's machine, 0 of 5 without its rules; a text rule and not enforced), so run it where a user can answer, or choose AUDIT only | **One-time** (triggered once, governs the session) |
| **`source-grounding`** | Prevents AI hallucinations by forcing cross-source verification | **Standing rule** (always on only where your own `CLAUDE.md` or `AGENTS.md` carries it; CoalMine writes no such file) · offered at session start on version-sensitive work · `/source-grounding` on demand |
| **`supply-chain-audit`** | Audits dependency vulnerabilities, licenses, install scripts, odd egress, and build/CI security | **On-demand** (manually run when relevant) |
| **`resilience-audit`** | Audits failure path handling (FMEA), rollbacks, retry limits, and idempotency | **On-demand** (manually run when relevant) |
| **`telemetry-canary`** | Audits observability, log structures, metrics, and telemetry quality, and flags sensitive data written to logs | **On-demand** (manually run when relevant) |
| **`testability-canary`** | Audits testing ease, code coupling, mockability, and Dependency Injection (DI) | **On-demand** (manually run when relevant) |
| **`scale-canary`** | Audits performance scaling issues, $O(N^2)$ loops, and duplicate (N+1) database queries | **On-demand** (manually run when relevant) |
| **`drift-canary`** | Prevents contract and schema drift (API/database contract inconsistencies) | **On-demand** (manually run when relevant) |

*Run Mode Details:*
* 📌 **Standing rule:** `source-grounding` is a rule for your agent, not a background process. It is always on where your own `CLAUDE.md` or `AGENTS.md` says so (CoalMine does not write that line for you); otherwise the session-start conductor offers it when you work on version-sensitive facts, and `/source-grounding` runs it on demand.
* 🔄 **Auto + Manual:** Scans affected files at session end via lifecycle hooks (auto-wired in Claude Code; manual snippets in [`platform-configs/hooks/`](platform-configs/hooks/) for other agents). Manual trigger via `/rot-canary`.
* ⚡ **One-time:** Governs the session by scanning and filling project-local rules.
* 🎯 **On-demand:** Manually run for specific tasks to conserve tokens.

*Canaries follow **grounding in evidence, zero grade inflation, and report before fixing**. Fixes apply through a safe loop: checkpoint, baseline build and tests, apply the fix, build and tests again, and auto-revert only on a NEW failure.*

*Em-dash typography (`unspaced`/`spaced`/`off`, house style) is not one of the 9—that rule belongs to [CoalLedger](https://github.com/TheColliery/CoalLedger)'s `doc-quality` canary (`emDash` config key, factory default `off`), never duplicated here.*

---

## 🔌 Universal Agent Support

`SKILL.md` is an **open standard** compatible with all major AI coding agents:

| AI Agent | Target Skills Folder | Installation Shortcut | Choice Tool Support |
|---|---|---|---|
| **Claude Code** | plugin cache (recommended) or `~/.claude/skills/` | `/plugin install coalmine@coalmine` | ✅ **Native:** `AskUserQuestion` |
| **Antigravity** | `.agents/skills/` | `node /path/to/CoalMine/scripts/install.mjs antigravity` | ✅ **Native:** built-in question prompt |
| **Cursor** | `.cursor/skills/` | `node /path/to/CoalMine/scripts/install.mjs cursor` | ✅ **Native:** built-in ask-question tool |
| **Devin Desktop (ex-Windsurf)** | `.windsurf/skills/` | `node /path/to/CoalMine/scripts/install.mjs windsurf` | ✅ **Native:** `suggested_responses` |
| **GitHub Copilot** | `.github/skills/` | `node /path/to/CoalMine/scripts/install.mjs copilot` | ✅ **Native:** `askQuestions` |
| **Cline** | `.claude/skills/` | `node /path/to/CoalMine/scripts/install.mjs cline` | ✅ **Native:** `ask_question` |
| **Gemini CLI (business-tier; individual tiers ended 2026-06-18 → Antigravity CLI)** | `.gemini/skills/` | `node /path/to/CoalMine/scripts/install.mjs gemini` | ✅ **Native:** `ask_user` |
| **Goose** | `.agents/skills/` | `node /path/to/CoalMine/scripts/install.mjs goose` | ⚠️ **Text Fallback:** no question tool |
| **Amp** | `.agents/skills/` | `node /path/to/CoalMine/scripts/install.mjs amp` | ⚠️ **Text Fallback:** tool not documented |
| **Junie** | `.junie/skills/` | `node /path/to/CoalMine/scripts/install.mjs junie` | ⚠️ **Text Fallback:** tool not documented |
| **Codex** | `.agents/skills/` | `node /path/to/CoalMine/scripts/install.mjs codex` | ✅ **Native:** `request_user_input` |
| **Kiro** | `.kiro/skills/` | `node /path/to/CoalMine/scripts/install.mjs kiro` | ⚠️ **Text Fallback:** tool not documented |
| **Augment Code** | `.augment/skills/` | `node /path/to/CoalMine/scripts/install.mjs augment` | ⚠️ **Text Fallback:** tool not documented |

*Skill paths follow the cross-vendor [Agent Skills spec](https://agentskills.io/specification). Cline reads `.claude/skills/`, Junie reads `.junie/skills/`, Kiro reads `.kiro/skills/`, Augment reads `.augment/skills/`, others use `.agents/skills/`.*

### What ports where

| Part | Portable? |
|---|---|
| The 9 skills (the audits) | ✅ All targets natively via Agent Skills spec |
| Interactive choice menus (`ask_question`) | ✅ Native question tools on most agents; text fallback on Goose/Amp/Junie |
| Sub-agent fan-out + tiers | ✅ Supported if host has sub-agent system; inline fallback |
| rot-canary **auto-cadence** | ✅ Auto-wired on Claude Code; 🔧 primed on Antigravity via the built `plugin/` folder or a one-time `hooks.json` copy (see Install) + manual snippets in [`platform-configs/hooks/`](platform-configs/hooks/) for other hook-capable agents; ⛔ unsupported on Cline/Junie |

**Manual Fallback:** Copy conformed skill body from [`plugin/skills/<name>/SKILL.md`](plugin/skills/) (strip YAML frontmatter) into `AGENTS.md` / rules file.

---

## 🚀 Install

**Node.js 22 or 24 is needed** for Option B and for the `node /path/to/CoalMine/scripts/install.mjs` routes below (the versions CI tests; 18 and 20 are end of life). On Node 26, use 26.15.1 or later: it fixes a memory fault in Node's own `JSON.parse` ([CVE-2026-143945](https://www.cve.org/CVERecord?id=CVE-2026-143945)). The claude.ai ZIP route needs no Node. The Claude Code plugin's hooks run `node`; on Windows without Node on your PATH, install the PowerShell fallback in `alt/powershell/` by hand (its two rot-canary hooks; the conductor needs Node).

**Per-platform, at a glance**—every canary is a read/analyze skill, so it runs wherever a `SKILL.md` loads; only the `rot-canary` auto-cadence hook is host-dependent (Claude Code auto-wires it; a manual snippet covers other hook-capable hosts).

| Platform | Tier | Install |
|---|---|---|
| **Claude Code** | validated | `/plugin marketplace add TheColliery/CoalMine` → `/plugin install coalmine@coalmine` (Option A)—auto-wires the `rot-canary` Stop-hook |
| **Antigravity** | validated (canaries) · **primed** (auto-cadence) | file-copy the skills to the global `~/.gemini/config/skills/` **or** per-project `<workspace>/.agents/skills/` (clone the repo, then from **your project's root** run (on Windows, in PowerShell) `node /path/to/CoalMine/scripts/install.mjs antigravity`, which writes `./.agents/skills/`; the default branch is what the updater tracks and what a version bump publishes, and a Release tag is the announcement of it); for the full auto-cadence (conductor + rot-canary) on AG 2.0's hook engine, copy the built `plugin/` folder to `<workspace>/.agents/plugins/coalmine` (measured 2026-10-09, below) or copy [`platform-configs/hooks/antigravity-hooks.json`](platform-configs/hooks/antigravity-hooks.json) to `<workspace>/.agents/hooks.json` or `~/.gemini/config/hooks.json` and adjust the CoalMine path |
| **Cursor · Codex · Cline · Copilot · Gemini CLI · …** | works with | clone the repo, then from **your project's root** run (on Windows, in PowerShell) `node /path/to/CoalMine/scripts/install.mjs <agent>` (steps: Option B below)—file-copy into the agent's skills folder (targets in [Universal Agent Support](#-universal-agent-support)) |
| **claude.ai** (web / app) | upload confirmed 2026-10-09 (`rot-canary.zip`) | Download the ZIP of the canary you want (`rot-canary.zip` if unsure) from [Releases](https://github.com/TheColliery/CoalMine/releases) and upload it as a custom skill (Option A3; Customize > Skills)—read/analyze skills only, manual invocation, no hooks. Confirmed 2026-10-09 by uploading `rot-canary.zip` (the v3.22.2 asset, one of nine ZIPs built the same way) in two accounts: accepted, security scan passed, listed under "Created by you". Not tested: a lower-case `skill.md`, a description over 200 bytes (`telemetry-canary`'s at v3.22.2: 199 characters, 201 bytes), the other eight ZIPs, and any ZIP from a release after v3.22.2 |

**primed** (the Antigravity auto-cadence status—a feature-automation marker, never a platform-trust tier; Antigravity's own platform tier is `validated` above, independent of this) = built + hermetically tested against the AG 2.0 hook spec (corroborated against the official docs 2026-07-13). **Firing itself is UNRESOLVED, not confirmed:** a 2026-07-12 pilot fired CoalMine's Stop cadence live on AG; a more isolated 2026-08-04 re-test on a real AG 2.0 install recorded ZERO fires across a real tool call. Neither measurement is retracted—see [`antigravity-hooks.json`](platform-configs/hooks/antigravity-hooks.json)'s own `$comment`—probe a copy of your own config before relying on it. Delivery of the injected context into the agent is separately unconfirmed end-to-end even when firing does occur. The 9 canaries themselves are already validated on AG—skill invocation, not the auto-cadence hooks, is what that covers.

**Antigravity native plugin folder (measured 2026-10-09).** Copy the built `plugin/` folder (not the repository root, whose `skills/` are unrendered templates) to `<project>/.agents/plugins/coalmine`. It carries `plugin.json` and `hooks.json`. Measured on agy 1.3.2, Windows, headless `agy -p`, in a throwaway project: the conductor line reached the model (a control without the plugin received none), the nine skills were listed, and `rot-canary` was read. With a global skills mirror (`.gemini/config/skills` in the home folder) also present, each CoalMine skill is listed twice. **Not measured:** `agy plugin install <git url>` (not supported: the repository root has no manifest), the interactive IDE, `PostToolUse` and `Stop` firing on a live run and AG acting on the Stop `continue` (no edit was made in the proof; their output shapes are pinned by unit tests), and the `commands/` (the two commands have no AG surface on this route). The AG manifest keeps the shell-string `command` form (`node hooks/<file> <Event>`), unlike the Claude Code hooks, which use the exec form (`command: node` with `args`): measured on agy 1.3.2, the exec form fired the conductor in 0 of 3 runs and the shell string in 2 of 2. One more run (2026-10-14, n = 1) put a decoy `hooks/coalmine-conductor.js` in the session folder: the shipped conductor line reached the model and the decoy did not, so Antigravity resolves the manifest's relative hook command against the plugin folder.

**Antigravity plugin facts (agy 1.4.8, 2026-10-27; the instrument is `agy plugin validate` on the dist, not a live Antigravity session).** Antigravity never loads `commands/`; `agy plugin install` converts the two commands into skills, as its own warning says ("plugins have no commands. Make each one a skill in skills/<name>/SKILL.md (`plugin install` converts Claude Code and Gemini CLI commands)"). It reads plugin hooks only from the root `hooks.json` that this folder carries, and ignores `hooks/hooks.json`. `agy plugin validate` counts the `coalmine-scanner` agent from 3.23.6; before that it skipped the agent for its `tools:` string. No live Antigravity session has spawned it.

### Option A — Claude Code Plugin (No clone needed)
```text
/plugin marketplace add TheColliery/CoalMine
/plugin install coalmine@coalmine
```

The plugin's hooks need Claude Code 2.1.139 or later (the exec form).

> 🔧 **Maintainers:** `plugin/` is generated output. After edits in `skills/`, `skills/_shared/`, `hooks/`, or `.claude-plugin/plugin.json`, run `node scripts/build-plugin.mjs`.

### Option A2 — skills.sh (One line)
```bash
npx skills add TheColliery/CoalMine/plugin
```
Installs the 9 rendered skills from `plugin/skills/` as files: manual invocation only, no hooks. Point it at `/plugin`. The bare `TheColliery/CoalMine` form installs the unrendered `skills/` templates. Confirmed by a run on 2026-11-04 with `skills` 1.7.6, adding `--skill '*' --agent claude-code --copy -y` to the command above: 38 of 38 installed files were byte-identical to `plugin/skills` (checked with `git hash-object` per file).

### Option A2b — APM (skills, agent and commands; hooks cannot run)
```bash
apm install TheColliery/CoalMine/plugin --target claude
```
Measured with `apm-cli` 0.35.0 from PyPI (the `microsoft/apm` project): installs the rendered skills, the agent and the 2 commands. **The hooks cannot run.** APM writes them into `.claude/settings.json`, but APM 0.35.0 rewrites `${CLAUDE_PLUGIN_ROOT}` only in a hook's command-string keys (`command`, `bash`, `powershell`, `windows`, `linux`, `osx`), and CoalMine's hooks use the exec form (`"command": "node"`, the path in `args`). In one run (2026-11-04, WSL Ubuntu, Claude Code 2.1.318) the SessionStart hook ended with exit 1 and Claude Code's own message, "Failed to run: Hook command references ${CLAUDE_PLUGIN_ROOT} but the hook is not associated with a plugin", no touch marker was written, and the Stop hook reported an error; the session itself carried on. Option A's plugin install (`claude plugin install coalmine@coalmine`) ran all three hooks in the same setup. Use Option A if you want the hooks. The bare `TheColliery/CoalMine` form is not a path to use: it installs the unrendered `skills/` templates and writes two hook sets into `.claude/settings.json`. One run each; this path carries no platform-tier word (validated or "works with").

### Option A3 — claude.ai (web / desktop app)
Download a canary's ZIP from the [Releases page](https://github.com/TheColliery/CoalMine/releases) (one asset per skill, built by CI on every tag) and upload it as a custom skill, then turn it on under **Customize > Skills** in claude.ai or the desktop app (the path Anthropic's skills guide documents). Each ZIP is named after its canary (`rot-canary.zip` holds `rot-canary`): take the one for the check you want, or start with `rot-canary.zip`, the general code-health scan and the ZIP confirmed by upload. Manual invocation only—no hooks there. **Status: confirmed 2026-10-09 by uploading `rot-canary.zip`** (the v3.22.2 asset; one of the nine ZIPs, all built the same way) in two accounts. claude.ai accepted it, the security scan passed, and it is listed under "Created by you" with its name and description. The upload box says a `.zip` or `.skill` file must include a `SKILL.md`, and that the `.md` file must hold the skill name and description as YAML; the upper-case `SKILL.md` passed, `skill-meta.json` caused no refusal, and the description is read decoded (rot-canary's quoted triggers showed as real quotes). The synced skill reached a Claude Code session as `anthropic-skills:rot-canary` within minutes. **Not tested:** a lower-case `skill.md`, a description over 200 bytes (`telemetry-canary`'s at v3.22.2: 199 characters, 201 bytes), the other eight ZIPs (not uploaded), and any ZIP from a release after v3.22.2. Anthropic's guide says the ZIP must hold the skill's folder at its top level, so the archive contains `<skill-name>/SKILL.md`, and that a `SKILL.md` at the root of the ZIP is not recognized as a skill. CoalMine's CI zips each skill folder from its parent and checks every archive entry before upload (`scripts/build-claude-ai-zips.mjs` and the release workflow), and that workflow built the v3.22.2 asset above. One uploaded ZIP is not a platform run of the suite, so this path still carries no platform-tier word (validated or "works with"). ZIPs from Releases before this fix put `SKILL.md` at the archive root, which Anthropic's guide says is not recognized: download again. To check a ZIP yourself, run `unzip -l rot-canary.zip` (swap in your ZIP): every entry should start with `rot-canary/`. **Don't hand-zip `skills/` yourself**—those are unrendered templates (their shared sections are still markers); the Release ZIPs are built from the rendered `plugin/skills/` copies. Each ZIP carries the skill description trimmed to 200 characters, a conservative house cap (Anthropic documents 1,024), until one real upload at the longer length is on record. Each Release also carries a `SHA256SUMS.txt` covering every ZIP—you'll typically have just the one skill's ZIP, not all nine, so verify with `sha256sum --ignore-missing -c SHA256SUMS.txt` (the plain `-c` form reports the other eight as FAILED). On Windows: `$f='rot-canary.zip'; (Get-FileHash $f).Hash -ieq (Select-String $f SHA256SUMS.txt).Line.Split()[0]` (swap in the ZIP you downloaded). Steps + capability notes: [CLAUDE-AI-INSTALL](https://github.com/TheColliery/.github/blob/main/CLAUDE-AI-INSTALL.md).

**Verifying one ZIP:** `sha256sum --ignore-missing -c SHA256SUMS.txt`—the plain `-c` form prints eight `FAILED open or read` lines for the ZIPs you did not download; that is not a corrupt download.

### Option B — Universal Installer

#### 1. Clone the Repository
```bash
git clone https://github.com/TheColliery/CoalMine.git
```

#### 2. Run the Installer
Run from **your project's root folder** (not inside the CoalMine clone):
```bash
cd /path/to/your-project
node /path/to/CoalMine/scripts/install.mjs <agent|all|PATH>
```
* Supported `<agent>`: `antigravity`, `cursor`, `codex`, `cline`, `copilot`, `windsurf`, `amp`, `goose`, `junie`, `gemini`, `kiro`, `augment` (for `claude`, prefer the plugin above)—see [Universal Agent Support](#-universal-agent-support) for target folders + choice-tool support.
* `all` auto-detects and installs to all configured agents in the directory.
* CoalMine installs no git hook. A hook that an earlier version installed is taken away the next time you install or uninstall, if it is exactly the text an earlier CoalMine wrote and sits in the project's own `.git/hooks`, and your own hook is put back when it is the one the installer recorded; until then the old hook goes on working. The installer looks only in your repository's hooks folder for that. A git hook that CoalMine did not write is never changed, moved or deleted. It also writes the trigger rules and a default settings file, `coal/coalmine.json` inside the project's agent folder (see Configure). Every write stays inside the project (or the install target you named), with one exception: the record of the skill folders the installer wrote, `~/.claude/coal/coalmine/install-record.json`, in your home folder. With no home folder (see Configure), an install is not recorded: the installer says so and exits 1, and a later uninstall keeps those skill folders. A skill folder is written whole or not at all: the installer builds it in a work folder beside it (`.<skill>.coalmine-tmp-<pid>`, marked `.coalmine-installing`), checks that every expected file is there, then renames it into place, putting a previous folder back if the rename fails. A killed install leaves only a work folder, never a partial skill folder under the skill's name. The next install or uninstall removes a leftover work folder when it is a real folder directly inside the same parent, its process is gone, and it either carries the marker or is empty (a kill before the marker is written leaves an empty folder; a non-empty folder without the marker is kept). It also removes a dead installer's `.coalmine-manifest.json.coalmine-tmp-<pid>` file in the skills folder. The installer writes a skill folder only when it can show CoalMine installed it: it keeps a record of the folders it wrote (`~/.claude/coal/coalmine/install-record.json`, with each file's hash) and replaces a folder only while every file in it still matches the record. Where a target has no record yet, a folder whose files are byte-identical to what the installer would write is adopted into the record. Any other folder (one you edited, one with a file added, or one the installer did not write) is left as it is: the installer prints `[kept] <path>: <reason>` and exits 1, and you remove the whole folder, or move it aside, and run the installer again. Delete the record file to return to the byte-match check. A trigger file (`.cursor/rules/coalmine-trigger.mdc`, `.windsurf/rules/coalmine-trigger.md`, `.agents/rules/coalmine-trigger.md`, `.gemini/rules/coalmine-trigger.md`, `.clinerules`, or the Copilot instructions file) keeps CoalMine's section between two marker lines. An install updates every section of CoalMine's text in the file in its place, wherever its markers stand; a marker without its other half does not stop it, and is named by its line. It looks at the file once more just before it puts the new text in place: a file that changed while the run was at work is left as it is, and the run exits 1. Text between two markers that CoalMine did not write is left as it is (blanks and line ends do not count in the comparison): the installer prints a line for each place it leaves, with what to do; where such text stands and no section of CoalMine's does, the file stays as it was and the run exits 1. A file with no marker in it gets the section at its foot. Put your own rules outside the two markers. A path that is a symbolic link, or that resolves outside it, is refused with `[refused] <path>: <reason>` and exit 1—the installer never writes through a link ([security advisory](https://github.com/TheColliery/CoalMine/security/advisories)). A rules file that is not plain UTF-8 text is left as it is: the installer says so and exits 1.

#### 3. Verify & Uninstall
* **Verify:** `node /path/to/CoalMine/scripts/verify.mjs <agent|PATH>`
* **Uninstall:** `node /path/to/CoalMine/scripts/install.mjs --uninstall <agent|PATH>`—takes away an old CoalMine git hook from the project's own `.git/hooks` only when it is exactly the text an earlier CoalMine wrote. A hook that carries a line starting `# CoalMine` but is not that text, your own or one you edited, is kept and named with one sentence; read it, and delete it if you do not need it. When it takes away a hook from before v3.21.2 it prints one line more: such a hook ran the project's `scripts/test.mjs` and `scripts/verify.mjs` before each commit; call them from your own hook if you want that. Where `.git` is not a plain folder (a git worktree, a separate git folder, most submodules or a link), the installer looks at no hook and changes nothing. Where git reads the hooks from another folder, the installer touches none there. Uninstall puts your backed-up hook back (`<hook>.pre-coalmine`) by one rename over a hook that is CoalMine's, only when the backup still matches the fingerprint the installer recorded, and compares the moved file with the bytes it read (a difference warns, names both files and exits 1); if you wrote a new hook there since, both files stay, it prints `[kept] <hook>: <reason>` and exits non-zero, and you merge them yourself. If our old hook still stands beside a `.pre-coalmine` file that is not the one recorded: from v3.21.2 on, both files stay and the printed line says how to end it (move the backup over the hook if it is yours, or delete both); a hook from before v3.21.2 is taken away even then, the `.pre-coalmine` file is left untouched, and the printed line says to move it to `<hook>` if it is your hook, or to delete it. The exit is non-zero in both cases. A skill folder is removed only when the install record names it and every file in it still matches the hash the record holds, or when the folder is empty; any other folder, including one whose files are identical to the shipped ones but which the record does not name, is kept with a `[kept]` line and a non-zero exit, and a folder is never removed because the project manifest lists it. A linked path is refused the same way on uninstall, and so is a read-only hook, backup or trigger config (named, nothing written, exit non-zero). Uninstall takes out every section of CoalMine's text in a trigger config (`.clinerules`, the Copilot instructions file), wherever its markers stand. Every other byte of the file stays, but for one blank line right above a section: that line goes with the section only where the section's first line is taken whole and a blank line or the end of the file stands right below it. Text between two markers that CoalMine did not write is kept, and so is a marker without its other half; each is named by its line, and the run exits 1. A line of yours that holds the whole first marker (`# COALMINE:START`, or `<!-- COALMINE:START -->`) and is no marker is named by its line too, and left as it is; one that stands between two markers that are kept is named once those are gone. Where something is taken out, the file is first copied to `<file>.bak` and then replaced by the text without the section, and the run says where the backup is; a copy from an earlier run is replaced, and the run says so. The backup is yours to keep or delete. Only where nothing but blanks would be left is the file moved to `<file>.bak` instead. A failed copy or move leaves the file in place and exits 1. A file that changed while the run was at work is left as it is and named, and the run exits 1. The run prints them from the bottom of the file up; follow them in the order they are printed, the first one first: each line's number is right when its turn comes. A run after that keeps nothing and exits 0, but for a marker that shared its line with a section taken out: that run names it. A trigger config that is not plain UTF-8 text is left as it is, and uninstall says so and exits 1.
* **The note:** at every install and every uninstall, last of the hook lines and whatever the installer found, it prints these two lines:
  ```text
    Only if a CoalMine older than 3.29.0 was ever installed for this project:
    its two git hooks, pre-commit and pre-push, may still lie in the hooks folder that git reads for this project. The README, "Uninstall", says how to find them and what to do.
  ```
  To find that folder, run `git rev-parse --git-path hooks` in the project. It prints the folder git reads: a path relative to the project, a full path in a git worktree, or the folder that `core.hooksPath` names. Where `.git` is not a plain folder the note still tells you, and the installer looks at no hook. In that folder, a `pre-commit` or `pre-push` whose second line starts `# CoalMine pre-commit hook` or `# CoalMine pre-push hook` came from CoalMine. An old hook stays there and goes on working until you remove it by hand. One from before v3.21.2 runs the project's own scripts and not your hook (see 3.21.2). Read it, delete it if you added nothing to it, and if `<hook>.pre-coalmine` stands beside it, read that too: where it is your own hook, rename it back; where its second line starts the same way, delete it.

---

## Commands

| Command | What it does |
|---|---|
| **the 9 canaries** | See [The 9 Canaries](#-the-9-canaries)—each triggers on its own name/keywords (e.g. `/rot-canary`) or matching conversation context |
| `/coalmine:stats` | Measurement dashboard—canary activity this session + rule-freshness status across the project's rules home |
| `/coalmine:update` | Self-update—check for a newer CoalMine version and offer to apply it, or set how updates are handled |

---

## 🔋 One button: install — the suite drives itself

Installing is the power button. The agent conducts the canaries and asks for consent before running expensive tasks:

| What | When it fires | Your part |
|---|---|---|
| **gold-standard** | Offered once on new projects, and again when a rule's `revalidate` date passes | Run now / Queue / Skip |
| **rot-canary** | Auto-scans touched files at session end (QUICK); findings end with a fix menu | Choose a fix option |
| **memory-drift advisory** | One quiet `systemMessage` (reaches the session transcript and an interactive user) at session end when code changed but no MEMORY.md update was recorded—not part of the scan report, never blocks; needs a root MEMORY.md, off via `memoryDriftNudge=false` | Update MEMORY + crystallize if worth keeping |
| **Specialists** | Offered when conversation enters their domain (deps, schemas, async, loops, etc.) | Accept / Skip |
| **source-grounding** | Standing rule for version-sensitive facts: always on where your `CLAUDE.md` or `AGENTS.md` carries it, offered at session start, `/source-grounding` on demand |—|

*Consent Rule:* Nothing expensive runs silently. Revocable via `.coalmine.json`, `~/.claude/.rot-canary-off`, or `--uninstall`.

---

## ⚙️ Configure (.coalmine.json)

Zero-config to start—and two config levels when you want them: a global `~/.claude/.coalmine.json` overlaid per key by the project config (project wins), so a globally-installed CoalMine can be tuned or **shut off per project**—a project that doesn't need it stops loading (and burning tokens) there (`disabledCanaries: ["all"]` is the full off-switch; `enableConductor: false` silences only the session-start conductor, leaving rot-canary's auto-scan running). The Node hooks and scripts treat a home folder that is empty or not an absolute path as no home: they then read and write nothing global and find your project folder as usual, and the scripts that need your home folder say so and exit 1, so set `HOME` (`USERPROFILE` on Windows) to a full path.

<!-- namespace-campaign rail: this wording is copied verbatim into every sibling room's README Configure section, one flock -->
**Where the per-project config lives—the read order (identical across the series, one flock):** (1) `<project>/.<the running agent's own dir>/coal/coalmine.json`—the dir of the agent actually executing (Claude Code: `.claude`, i.e. `<project>/.claude/coal/coalmine.json`—the canonical path); (2) other known agent dirs, fixed order `.claude` → `.agents` → `.gemini` (first found wins); (3) LEGACY, both **DEPRECATED**: `<project>/.claude/.coalmine.json`, then `<project>/.coalmine.json` at the project root (the pre-2026-08-08 shape)—first found wins after the three above, both still read normally, no breakage for an existing config. **Deprecation notice:** the replacement is the canonical path `<project>/.claude/coal/coalmine.json`; both legacy paths are deprecated as of the release named by the `### Deprecated` entry in [CHANGELOG.md](CHANGELOG.md) and removable no earlier than the next MAJOR (deprecated at a MINOR, removable at a MAJOR—this series' SemVer boundary, not a calendar window); CoalMine owns the migration (`configure.mjs`, below). **No runtime warning is printed:** hooks stay silent (Phoenix #13), so nothing appears in your terminal—this note and the CHANGELOG are the channel. The one runtime signal is a single line in the session-start conductor's context asking the agent to relay the move, and a config sitting at a path the walk never reads (for example `<project>/.agents/.coalmine.json`) is reported the same way as IGNORED, since its settings have no effect. The installer generates the default at the new own-dir home for a never-configured project (an existing config at any candidate, including either legacy path, is left alone); `node /path/to/CoalMine/scripts/configure.mjs` writes back wherever the config was found, migrating a legacy-location config to the new own-dir home on that write (nothing is auto-moved on a mere read). A setting is changed where it stands: every other byte of the file stays, but for an old name, which is renamed where it stands; your comments, your layout and your line ends are kept, and a setting that is not there yet goes in as the last one. Where a file holds an old name and its new one side by side, the old one is touched only by a run that sets that very setting, and then both get the new value (conductor and enableConductor; disable and disabledCanaries; mode and rotCanaryMode; antivirusStalenessDays and ruleRevalidateDays). The migration moves the old file aside to `<legacy>.bak` beside it by one rename and removes nothing; it says where the backup is and whether it replaced an earlier one, compares the moved bytes with what it read (a difference warns and exits 1), and a failed move leaves the file where it was and exits 1. A legacy file that git tracks gets a line on what to commit. The backup is yours to keep or delete: nothing sweeps it. Write the global layer with `node /path/to/CoalMine/scripts/configure.mjs --global <flags>`. The high-impact keys:

| Key | Default | What it does |
|---|---|---|
| `language` | `auto` | Language for prompts and nudges (`auto` \| `en` \| `th` \| `ja` \| `zh` \| `es`) |
| `enableConductor` | `true` | Master switch for rules injection at session start |
| `rotCanaryMode` | `auto` | rot-canary session-end auto-scan (`auto` \| `manual` \| `off`), in any letter case. A value in your global config that the key does not know reads as `off`; a project's is ignored |
| `updateCheckDays` | `14` | Days between self-update checks or reminders (1-365; a value outside that range falls back to 14) |
| `memoryDriftNudge` | `true` | Quiet session-end advisory when code changed but MEMORY.md didn't—no report, never blocks (needs a root MEMORY.md) |
| `defaultTier` | `auto` | Force an execution tier (`Light` \| `Standard` \| `Heavy` \| `auto`) |
| `disabledCanaries` | `[]` | Canaries to disable (e.g. `["rot-canary"]` or `["all"]`) |
| `scanExcludePaths` | `[]` | Path fragments/globs (`*` wildcard, `/` separator on every OS), matched against the project-relative path, so `**/scratchpad/**` works at any depth, skipped by the session-end auto-scan. Meant for lab tooling (scratch probes, one-shot harnesses). Only the list in your global `~/.claude/.coalmine.json` is applied: a project's list, a cloned repository's included, is not applied. In Claude Code, when the session-end scan runs, its message says how many of the project's fragments were not applied. A fragment that matches tracked source skips it too. Set it with `node /path/to/CoalMine/scripts/configure.mjs --global --scan-exclude <paths>`. The global list applies in every project, so its fragments should name lab folders. |
| `scanEverything` | `false` | **The override.** `true` bypasses EVERY scan-scope cut for the run—`scanExcludePaths` ignored, `autoScanFileCap` not applied. Positive polarity: `true` = more scanning. Does NOT re-enable a disabled canary, and does not reach the recording-side cuts (`watchedExtensions`, tmpdir) or the tripwire's own `tripwireMaxFileSizeKb` cap (that file is still recorded and still scanned—only its edit-time pre-flag is skipped). **Clamped safer-value-wins:** a project-level `true` is forced to `false` unless your global layer also says `true`, so a cloned repo cannot force a full scan on your machine |

**A value with a comment in it.** An edit does not change a value that holds a comment, such as a `scanExcludePaths` list with a note inside it. Where an edit would change one, it writes none of the settings asked for, names the setting and the file in one line and exits 1. Change the value by hand, or move the comment out of it first. An edit of a file that reads as settings makes no `.bak` and leaves one that stands there as it is. A run that moves the file to its new home does change such a value: the old file, its comments included, is kept whole as `<file>.bak`; an earlier `.bak` there is replaced, and the run says so. A run writes nothing that would make a file larger than the size the tool reads (1 MiB), and says so and exits 1. If the file changes while the run is at work, the run leaves it as it is, says so and exits 1. After it has written, the run reads each setting back once; where one is not in force, the run says so and exits 1. One limit: a save by another program, or by a second run of CoalMine, in the moment after the last look and before the new file is put in place is lost, and a save made after the read-back is not seen.

<!-- flock-canonical sentence (UMB-174), DIVERGED in CoalMine: CoalMine clamps autoFixMode since CWK2-044 (a project may only lower it); the siblings' copies still say "not clamped" and are the chief's to route -->
**`autoFixMode` is clamped by the hooks: a project may only lower it.** The order is `off` < `interactive` < `safe`, and `safe` counts only when it comes from your global config (`~/.claude/.coalmine.json`). A project value can keep the mode or lower it, never raise it; with no global `safe`, a project `"safe"` reads as `interactive`, so a cloned repository's `.coalmine.json` cannot turn on automatic edits. The hooks apply this on every run and always say what is in effect, with no config included, in the Claude Code plugin's hooks (the PowerShell fallback prints no such line) (`[CoalMine] autoFixMode in effect: ...` on the session-start context and on the session-end scan report). A manual `/rot-canary` run has no hook in front of it: the skill text applies the same rule there, which is a mitigation an agent follows, not a clamp a machine enforces. The other keys: `updateMode`, `enableConductor`, `rotCanaryMode` and `scanEverything` are clamped the same way, and `disabledCanaries` by union (a project adds to it and never removes); `scanExcludePaths` is read from your global config only. Still read every project config the read order above lists (all five paths) in a clone you did not write before you open it there.

**How the hooks read your global values.** `enableConductor`, `updateMode`, `scanEverything` and `autoFixMode` (and `rotCanaryMode`, above) are read in any letter case in `~/.claude/.coalmine.json`. A value the key does not know, such as a typo, reads as its quiet value (`enableConductor` and `scanEverything` `false`, `updateMode` `off`, `autoFixMode` `interactive`), and `null` reads as not set. A single canary name in `disabledCanaries` may be written without brackets. A project's unknown value for these keys is ignored.

After a report, rot-canary tells the agent to sort each finding's file as a throwaway (made for one job) or an instrument (still used or shipped), to fix only instruments as the effective `autoFixMode` allows, and to offer a cleanup choice for each throwaway instead of deleting it; the agent applies this, no hook enforces it. Under `safe` or `interactive`, the Stop hook tells the agent to fix or offer fixes only when Claude Code reports a user who can answer; a headless run (`claude -p`, a child session) gets report only. A manual `/rot-canary` run still leaves that call to the agent. Other agents (Antigravity, Codex, Cursor and the rest) set no such variable, so the Stop hook and the session-start line always say report only there; run /rot-canary by hand for fix mode.

**`tempSweepStaleDays` (the age at which the Stop hook sweeps old session temp files) comes from your global config, else 7, and a project may only raise it.** A session's own stop does not sweep that session's own list of edited files. A project value below the global one (or below 7 when you set none) is ignored, because a cloned repository ships its own config and a low value there would delete your session markers from every project on the machine. The minimum on either level is 1.

**`autoScanFileCap` and `autoScanFileCapSlice` can only be lowered by a project.** The ceiling is your global value (`~/.claude/.coalmine.json`), or the default (10 and 5) when you set none, so a cloned repository's `.coalmine.json` cannot widen the session-end auto-scan; a project value that is not a number is ignored. The node hooks and the PowerShell fallback apply this. A manual `/rot-canary` run has no hook in front of it and this limit does not reach it.

**Which folder counts as "the project".** The `rot-canary` Stop and touch hooks start from the folder the agent started them in (their working directory), not from a workspace path in the hook's event data. The session-start conductor's Antigravity and Gemini CLI adapters do read the workspace path from the event. From that folder the hooks and `configure.mjs` look upward for the project folder.

- **Inside your home folder:** the nearest folder that holds a `.git` or a CoalMine config file. The search never goes above your home folder.
- **Outside your home folder:** only a `.git` counts. A `.git` in the start folder itself counts. A folder above it counts only when you own both the folder and its `.git`. On Windows no owner can be read, so no folder above the start folder counts.
- **Through a link:** a folder counts by where it really is, so a link in your home folder to a folder elsewhere is outside your home folder.
- **If nothing counts,** the start folder is the project folder.
- Outside your home folder, where the host sets `CLAUDE_PROJECT_DIR`, a command that moves the session into a subfolder does not change the project folder the hooks use. `configure.mjs` does not read that variable: run it in the project's top folder.

To use a repository's config, start the session in the repository's top folder. When a folder that used to count no longer does, the conductor says it once per session, in a line that holds `CoalMine config: NOT READ:`. If your agent starts hooks in a different folder from the one you work in, put the config where the hooks find it, or use the global `~/.claude/.coalmine.json`.

**A config that exists but cannot be read.** If the project config the read order above selects, or the global config, is malformed JSON, is a directory, cannot be opened (permissions), or is valid JSON that is not an object, the session-start context carries one line in exactly this wording, and the file is skipped as if it were absent: `UNREADABLE: <path> exists but is not a readable config (<reason>); it was skipped — canonical = <canonical>`. `<reason>` is `malformed JSON`, `a directory`, `unreadable` or `not a JSON object`; `<canonical>` is the config path for that level (`.claude/coal/coalmine.json` for a project, `~/.claude/.coalmine.json` for the global file). Fix the file, or delete it, and start a new session. The line never changes which config is used, and a config refused by the link and size rule below stays silent. `node /path/to/CoalMine/scripts/configure.mjs` stops at a config file that is not plain UTF-8 text: it names the file and the reason, writes nothing and exits 1. It rebuilds a malformed config outside the legacy paths only after writing the `.bak` backup, and the run exits 1; a `.bak` with other content is left as it is while the run writes nothing and exits 1.

**A config that is a link, or oversized.** The project config, and the rule files the conductor scans (`AGENTS.md`, `.claude/rules/**`), come with a cloned repository, so a repo can plant a link at any of those paths. The hooks read such a file only when every folder between the project root and the file is a real folder (a link at `.claude` or `.claude/coal` is refused wherever it points) and the file is a regular file, or a symlink whose target stays inside the file's own folder and is a regular file; a link that escapes that folder, a FIFO or device, or a file over 1 MiB (configs) or 4 MiB (governance docs) is **ignored** as if absent (the hooks print nothing—Phoenix #13). A link's identity is taken from the target its one realpath resolved, and the opened file's device and inode are compared with it, so a file swapped, or a link retargeted, after the check is refused and never read; where a volume reports no inode the compare is skipped. Not closed: a timed multi-swap of a folder in the chain, back and forth around the check and the open (see SECURITY.md). `node /path/to/CoalMine/scripts/configure.mjs` **refuses** such a path instead (exit 1, the path named), never reading, backing up or overwriting through it. It refuses a config, or a backup path, that has no write bit the same way (a read-only LEGACY config is the exception: the migration only moves it aside, so it is moved to `<legacy>.bak` with its mode kept, and the line ends `the old file is kept as <bak>, read-only as it was`), by name and with the line `<file> is read-only; nothing was written -- make the file writable if you mean to change it`: the run writes nothing, exits 1, and the file keeps its bytes and its mode. Stated limit: a file made read-only after that check is still replaced on POSIX, because a rename needs only the folder's write bit. `--global` still writes through a link at `~/.claude/.coalmine.json`, on purpose, since dotfile managers link that file. The PowerShell fallback hooks refuse every reparse point, even one that stays inside the project. See the [security advisory](https://github.com/TheColliery/CoalMine/security/advisories).

Full key reference: every key + default lives in [`scripts/lib/config-schema.mjs`](scripts/lib/config-schema.mjs) and the commented template [`platform-configs/.coalmine.json`](platform-configs/.coalmine.json)—or run `node /path/to/CoalMine/scripts/configure.mjs --help`.

## Troubleshooting

If a CoalMine hook misbehaves, switch on the debug hatch: set `COALMINE_DEBUG=1` in the shell that starts your agent, then start a new session and reproduce the fault. Each of the three Node hooks then adds two or three short lines per run to `~/.claude/coal/coalmine/debug-hatch.jsonl` (and a rotated `debug-hatch.1.jsonl`): which hook ran, which guard refused, whether it crashed and where in the hook's own code. It records structure only, never file contents or paths, and writes nothing to the screen. Unset the variable to switch it off; the files clear themselves at a later session stop once they are older than `tempSweepStaleDays` days in your global config (7 if unset), or you can delete them. The PowerShell twins in `alt/powershell/` and any install that does not use the Node hooks do not carry the hatch. One limit: the hatch needs the host to pass `COALMINE_DEBUG` on to the hooks it starts; this was measured only with a plain Node spawn, so a host that starts hooks with a cleaned environment would not pass it.

The update check reads the newest release. For up to about an hour around a release the plugin manager may already offer the newer version.

---

## Permissions

CoalMine asks for the least it needs: **read** (main + spawned scan workers, repo-scoped) · **exec** for the commands of a scan (builds, tests and linters in check mode, dead-code checks, your package manager's audit and outdated commands) and for the build and tests around a fix · **scratch-write** by the hooks, confined to `os.tmpdir()` session state, one `~/.claude` update-check stamp and, only when you set `COALMINE_DEBUG`, the debug-hatch files under `~/.claude/coal/coalmine/` · **ask** before a fix, but for safe fixes under `autoFixMode` `safe` from your global config. Some work starts without a question: the session-end scan (`rotCanaryMode`), a skill's look-ups, and the update check where you chose `auto`. A skill changes or removes a file of yours when you pick a fix, a rule change or a removal, or applies safe fixes under that mode; your update choice is saved in `~/.claude/.coalmine.json`. The hooks, `install.mjs` and `configure.mjs` never touch the network. A canary's web check (source-grounding, CVE lookups) is a request the skill makes of your agent, which uses its normal tools: `PRIVACY.md` names each. A spawned scan worker gets strictly less than the orchestrator: no Agent or Task tool of its own, no Edit or Write tool, no prompts to the user. It does hold `Bash` for read-only probes, and a shell can write, so its read-only rule is an instruction it follows, not a sandbox. Hooks auto-wire on Claude Code and carry a tested Antigravity 2.0 contract on the same files—capability-keyed, never a hardcoded platform list.

Full series matrix + the must-fail set: [Permission Matrix](https://github.com/TheColliery/.github/blob/main/PERMISSION-MATRIX.md)

---

## 📝 Ultra-Short Summary Format

Canaries report in a lean shape (one-line verdict + severity table of confirmed findings) to save tokens. Seven canaries (all but `gold-standard`/`source-grounding`, whose output isn't per-defect) call Claude Code's `ReportFindings` panel when it's callable—click-to-file, fix-lifecycle tracking, no chat duplication; the table below is the fallback wherever the panel tool isn't available:
```text
| # | path:line | category | severity | finding | evidence |
```
*Severity levels:* CRITICAL · HIGH · MEDIUM · LOW. Clean scan outputs a single line.

---

## ⚡ Escalation Tiers

| Tier | Trigger | Orchestration | Token Cost |
|---|---|---|---|
| **Light** | Small scope / targeted review | Primary agent, quick | Very Low 🟢 |
| **Standard** | Moderate scope / module review | Multi-threaded routing, detailed | Moderate 🟡 |
| **Heavy** | Large scope / release prep | Sub-agent fan-out, deep paths | High 🔴 |

---

## 📊 Benchmark

**Headline (measured 2026-07-03, skill v3.8.4):** 7 canaries measured over 82 fixtures (60 planted defects + 22 clean decoys) × 4 engines (Claude Fable 5 / Opus 4.8 / Sonnet 5 + Gemini 3.5 Flash), K=3-5 repeated runs per arm—**recall at 100% on 5 of 7 suites for every engine · zero decoy false alarms across the entire batch (~200 clean-file opportunities)** · the two suites that separate engines are drift-canary (88% median—engines split on which side is authoritative) and rot-canary (92% median on opus/haiku/AG—the one item needs whole-file reachability reasoning).

Each canary is measured AV-Comparatives-style—recall, precision, decoy false-positives, and severity accuracy over fixed fixture corpora, scored mechanically, cross-engine, with repeated runs (flips extend K per the locked methodology). **Honest scope:** small, dated samples authored in-project—a regression floor, not an independent benchmark; re-run on model/skill changes.

Full method, per-category scoring, and the cross-engine comparison live in the series records: [`TheColliery/.github/benchmarks/CoalMine`](https://github.com/TheColliery/.github/tree/main/benchmarks/CoalMine).

---

## 🧭 Design Principles

Bound by the 11 principles of the [Quantum Computer Spec](https://github.com/TheColliery/.github/blob/main/DESIGN-PRINCIPLES.md): maximum performance, zero visible errors, single-brand, minimum power, essential accessories, error correction, determinism, isolation, measurement, trustworthiness, and entanglement.

---

## 🧭 Part of TheColliery

CoalMine is the quality-safeguard canary suite of a family of sibling skills built to one engineering doctrine:

- [CoalTipple](https://github.com/TheColliery/CoalTipple)—model/effort routing
- [CoalBoard](https://github.com/TheColliery/CoalBoard)—consensus & debate board
- [CoalHearth](https://github.com/TheColliery/CoalHearth)—session warm-resume
- [CoalFace](https://github.com/TheColliery/CoalFace)—fan-out discipline
- [CoalWash](https://github.com/TheColliery/CoalWash)—memory defrag
- [CoalLedger](https://github.com/TheColliery/CoalLedger)—docs health

Install one, it stands alone; install all, they compose without conflict.

Also part of the family, not yet installable: **[CoalGob](https://github.com/TheColliery/CoalGob)**
(OS-trash delete guard, PUBLIC BETA v0.1.0-beta.1)—engine + tests ship, no skill/hook surface yet.

The shared doctrine: Phoenix-13 hooks (zero-dependency, no network, fail-silent, no child processes, deterministic), single-source-of-truth config schemas, and a strict no-overkill discipline. More at [TheColliery](https://github.com/TheColliery).

---

## 📄 License

Apache License 2.0. See [LICENSE](LICENSE) for details.

Code and documentation: Apache License 2.0. The drawings are reserved: see `DRAWINGS.md`.
