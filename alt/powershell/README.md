# PowerShell hooks (fallback — for setups without Node.js)

The plugin's **default** hooks are cross-platform Node scripts in [`../../hooks/`](../../hooks/) and activate automatically when you install the plugin — that's the recommended path.

These PowerShell versions are a **fallback** for Windows setups that don't have Node.js on `PATH` (e.g. the native installer of Claude Code without Node). Same trigger semantics and temp-file scheme, wired **manually** via your own `settings.json`. Known differences (deliberate, not port gaps): these twins carry no debug hatch (`COALMINE_DEBUG`); the stop-hook nudge is **English-only** here, while the Node version localizes to th/ja/zh/es; and these twins cover the code-rot **scan only** — the quiet memory-drift advisory (`memoryDriftNudge`), the `os.tmpdir()` scratch-space exclude, the size-tripwire exemptions (test files + declared over-runs), and the `scanExcludePaths` lab-tooling scan-scope exclude are Node-hook-only; and the per-project config read order (added 2026-08-08) — `.claude`/`.agents`/`.gemini` agent-dir candidates before the legacy root dotfile — is also Node-hook-only, these twins find the project folder by the same markers as the Node hooks inside your home folder (outside it they read no owner, so no folder above the start folder counts, apart from the one `CLAUDE_PROJECT_DIR` names), but still read only the legacy `.coalmine.json` at that folder's root, so a project config at the canonical path or at the second legacy shape `<gitroot>/.claude/.coalmine.json` (added 2026-09-21) is invisible to them (the canonical path always was; the second legacy shape adds to the gap), and the conductor's migration / `IGNORED` config-path notes exist only on the Node conductor (there is no PowerShell conductor to carry them); and the **session-marker folder** (the Node hooks keep `.touched`/`.smells`/`.scanned`/`.memmoved` in an owner-checked `coalmine/` folder inside the OS temp folder, read without blocking and written without following links) — these twins keep the flat `rot-canary-<session>.touched` style files directly in `$env:TEMP`; and the **sweep-throttle marker hardening** (2026-08-31) — a private `os.tmpdir()/coalmine/` subdir at mode `0o700`, an `lstat` symlink guard on that dir, and a per-pid-temp + `rename` re-stamp instead of a plain write — is Node-hook-only too, deliberately: Windows `$env:TEMP` is per-user and ACL'd, so the shared-`/tmp` precondition that made the Node path exploitable is absent here — as is the **explicit `mode: 0o600` on every temp write** the Node twins gained with it, which `[System.IO.File]::WriteAllText` has no parameter for and which would carry no meaning on NTFS, where ACLs and not POSIX modes are the access model (full reason for both halves, including the same-user residual, in the header comment above the marker code in `rot-canary-stop.ps1`). The **bounded reader** is a deliberate difference in the other direction: `Test-CoalmineSafeFile` (`hooks/_shared/ps-config.ps1`) is **stricter than the Node reader** — PowerShell 5.1 has no `realpath.native`, so it refuses every reparse point (symlink or junction) on the file itself and, for a repo-derived path, on any directory between the file and the project root — even one that resolves inside the project, where the Node hooks let a contained link through. The consequence for a home file is that a symlinked global config (a dotfile manager's), which the Node hooks accept, is ignored by these twins; the config and mode-file bound is the same 1 MiB (the tripwire's read keeps its own `tripwireMaxFileSizeKb` bound). It covers the project and global config reads, both `Get-RcMode` mode-file reads and the touch tripwire's read, and deliberately not the session-state reads under `%TEMP%`, which are the fallback's own state. One more difference: Windows PowerShell 5.1 cannot tell an empty `USERPROFILE` from an unset one, so these twins use your account's own folder there, where the Node hooks treat it as no home.

## What they do

| Hook | Event | Behavior |
|---|---|---|
| `rot-canary-touch.ps1` | `PostToolUse` (Write/Edit/MultiEdit) | Records the code files touched this session to a per-session temp marker; flags unambiguous tripwires (merge-conflict markers, >800-line files). Always exits 0 (non-blocking). |
| `rot-canary-stop.ps1` | `Stop` | At a natural stop, if code was edited this session, asks the agent to run the code-health scan at `DEPTH=QUICK` on the touched files. **Loop-guarded** (`stop_hook_active`), **one-shot per edit-batch** (a `.scanned` marker), and **kill-switchable**. It reads no autoFixMode: with CLAUDE_CODE_SESSION_ATTENDED=1 it asks for the fix menu, otherwise report only. |

## Manual install (Windows, no Node)

1. Copy both `.ps1` files to `~/.claude/hooks/` (or any path you like).
2. Merge [`settings.snippet.json`](settings.snippet.json) into `~/.claude/settings.json` under `hooks` — replace `<HOME>` with your home path (e.g. `C:\Users\you`). Keep any hooks you already have.
3. Restart your Claude Code session (hooks load at session start).

> If you have Node, ignore this folder — just install the plugin (see the root README) and the Node hooks handle everything with no manual wiring.

## Modes — auto / manual / off

Set `~/.claude/.rot-canary-mode` to one word — these PowerShell hooks honor it just like the Node hooks:

- **auto** (default, or absent) — tripwire records edits + the `Stop` hook runs the audit at session end.
- **manual** — tripwire still records touched files, but the `Stop` hook does **not** auto-run; you run the audit yourself.
- **off** — silent (tripwire records nothing, no auto-run).

Back-compat: `~/.claude/.rot-canary-off` (any contents) forces **off**.

## How the loop guard works

The `Stop` hook would re-fire after the agent finishes the scan it requested. It avoids an infinite loop by:
- bailing when `stop_hook_active` is true (the stop is already a continuation), and
- writing a `.scanned` marker holding the byte length of the `.touched` list read at nudge time; the next stop nudges again only when the list has another length (i.e. new edits happened since the last scan), and names only the files added since. Unknown/legacy marker content re-nudges rather than being swallowed.

## Cleanup (Phoenix #1 — zero garbage)

Once a batch is acknowledged (next stop with no new edits), the hook deletes the session's `.touched`/`.smells`/`.scanned` files. At most once a day a stop also sweeps the `rot-canary-*` temp files of other sessions older than `tempSweepStaleDays` (7 by default), so sessions killed mid-way can't leak state forever.
